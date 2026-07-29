'use strict';
const MediaManager = {
    economyMode: false,
    voiceRecorder: null,
    voiceChunks: [],
    voiceStart: 0,
    voiceTimer: null,
    voiceStream: null,
    voiceStarting: false,
    voiceStopRequested: false,

    circleStream: null,
    circleRecorder: null,
    circleChunks: [],
    circleStart: 0,
    circleTimer: null,
    circleReady: null,
    circleRecording: false,
    circleStopPromise: null,
    circlePreviewUrl: null,
    circleSession: 0,
    circleSendTimer: null,
    circleSendUnlockAt: 0,
    CIRCLE_MAX_SECONDS: 30,

    pendingMedia: null,  // { blob, type }

    init() {
        this.economyMode = localStorage.getItem('sbt_media_economy') === '1';
        const toggle = document.getElementById('toggle-media-economy');
        if (toggle) toggle.checked = this.economyMode;
    },

    setEconomyMode(enabled) {
        this.economyMode = !!enabled;
        localStorage.setItem('sbt_media_economy', this.economyMode ? '1' : '0');
        UI.showToast(this.economyMode
            ? 'Экономия медиа включена: звук будет легче и быстрее'
            : 'Экономия выключена: звук будет качественнее');
    },

    // ─── Медиа меню ───────────────────────────────────────────────
    showMediaMenu() {
        document.getElementById('media-menu').classList.remove('hidden');
    },
    hideMediaMenu() {
        document.getElementById('media-menu').classList.add('hidden');
    },

    // ─── Фото ──────────────────────────────────────────────────────
    pickPhoto() {
        this.hideMediaMenu();
        if (typeof App !== 'undefined') App.suspendBlur(8000);
        document.getElementById('file-photo').click();
    },

    async onPhotoSelected(event) {
        const file = event.target.files[0];
        if (!file) return;
        event.target.value = '';

        // Сжимаем фото
        // Bluetooth first: smaller image transfers faster and is safer on Android 8.
        const compressed = await this._compressImage(file, 720, 0.7);
        const previewUrl = URL.createObjectURL(compressed);
        this.pendingMedia = { blob: compressed, type: 'image', previewUrl };
        this._showPreview('img', previewUrl);
    },

    async _compressImage(file, maxPx, quality) {
        return new Promise(resolve => {
            const img = new Image();
            const sourceUrl = URL.createObjectURL(file);
            img.onload = () => {
                const canvas = document.createElement('canvas');
                let w = img.width, h = img.height;
                if (w > maxPx || h > maxPx) {
                    if (w > h) { h = h/w*maxPx; w = maxPx; }
                    else { w = w/h*maxPx; h = maxPx; }
                }
                canvas.width = w; canvas.height = h;
                canvas.getContext('2d').drawImage(img, 0, 0, w, h);
                canvas.toBlob(b => {
                    URL.revokeObjectURL(sourceUrl);
                    resolve(b || file);
                }, 'image/jpeg', quality);
            };
            img.onerror = () => {
                URL.revokeObjectURL(sourceUrl);
                resolve(file);
            };
            img.src = sourceUrl;
        });
    },

    // ─── Видео ─────────────────────────────────────────────────────
    pickVideo() {
        this.hideMediaMenu();
        if (typeof App !== 'undefined') App.suspendBlur(8000);
        document.getElementById('file-video').click();
    },

    async onVideoSelected(event) {
        const file = event.target.files[0];
        if (!file) return;
        event.target.value = '';

        // BLE не любит огромные передачи: держим лимит маленьким и предсказуемым.
        if (file.size > 10*1024*1024) {
            UI.showToast('❌ Видео слишком большое (макс. 10MB)');
            return;
        }
        UI.showToast('⏳ Сжимаю видео для Bluetooth...');
        const compressed = await this._compressVideo(file);
        if (!compressed) return;
        const previewUrl = URL.createObjectURL(compressed);
        this.pendingMedia = { blob: compressed, type: 'video', previewUrl };
        this._showPreview('video', previewUrl);
        UI.showToast(`Видео готово: ${this._formatSize(compressed.size)}`);
    },

    async _compressVideo(file) {
        const canvas = document.createElement('canvas');
        if (typeof canvas.captureStream !== 'function' ||
            typeof MediaRecorder === 'undefined') {
            if (file.size <= 1500 * 1024) return file;
            UI.showToast('❌ Это устройство не умеет сжимать такое видео');
            return null;
        }

        const sourceUrl = URL.createObjectURL(file);
        const video = document.createElement('video');
        video.preload = 'auto';
        video.playsInline = true;
        video.muted = true;
        video.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;';
        document.body.appendChild(video);

        let audioContext = null;
        let timer = null;
        let outputStream = null;
        let videoRecorder = null;
        try {
            video.src = sourceUrl;
            await new Promise((resolve, reject) => {
                video.onloadedmetadata = resolve;
                video.onerror = () => reject(new Error('Видео не читается'));
            });

            if (!Number.isFinite(video.duration) || video.duration <= 0) {
                throw new Error('Не удалось определить длину видео');
            }
            if (video.duration > 45) {
                throw new Error('Для Bluetooth выберите видео до 45 секунд');
            }

            const maxSide = 360;
            const scale = Math.min(1, maxSide / Math.max(video.videoWidth, video.videoHeight));
            canvas.width = Math.max(2, Math.round(video.videoWidth * scale / 2) * 2);
            canvas.height = Math.max(2, Math.round(video.videoHeight * scale / 2) * 2);
            const ctx = canvas.getContext('2d', { alpha: false });
            if (!ctx) throw new Error('Нет видеокодировщика');

            outputStream = canvas.captureStream(12);
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (AudioCtx) {
                try {
                    audioContext = new AudioCtx();
                    const source = audioContext.createMediaElementSource(video);
                    const destination = audioContext.createMediaStreamDestination();
                    source.connect(destination);
                    destination.stream.getAudioTracks().forEach(track =>
                        outputStream.addTrack(track)
                    );
                    await audioContext.resume().catch(() => {});
                } catch (e) {
                    console.warn('Video audio compression unavailable:', e);
                }
            }

            const supported = typeof MediaRecorder.isTypeSupported === 'function'
                ? type => MediaRecorder.isTypeSupported(type)
                : () => false;
            const mimeType = [
                'video/webm;codecs=vp8,opus',
                'video/webm;codecs=vp8',
                'video/webm'
            ].find(supported) || '';
            const options = {
                videoBitsPerSecond: 160000,
                audioBitsPerSecond: 24000
            };
            if (mimeType) options.mimeType = mimeType;

            const recorder = new MediaRecorder(outputStream, options);
            videoRecorder = recorder;
            const chunks = [];
            const ready = new Promise((resolve, reject) => {
                recorder.ondataavailable = e => {
                    if (e.data.size > 0) chunks.push(e.data);
                };
                recorder.onerror = e => reject(e?.error || new Error('Ошибка сжатия'));
                recorder.onstop = () => {
                    const type = recorder.mimeType || mimeType || 'video/webm';
                    resolve(new Blob(chunks, { type }));
                };
            });

            video.currentTime = 0;
            const ended = new Promise((resolve, reject) => {
                video.onended = resolve;
                video.onerror = () => reject(new Error('Ошибка чтения видео'));
            });
            recorder.start();
            timer = setInterval(() => {
                if (!video.paused && !video.ended) {
                    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                }
            }, 1000 / 12);
            await video.play();
            await ended;
            clearInterval(timer);
            timer = null;
            if (recorder.state === 'recording') recorder.stop();
            const compressed = await ready;
            if (!compressed.size) throw new Error('Получилось пустое видео');
            return compressed;
        } catch (e) {
            console.error('Video compression error:', e);
            UI.showToast('❌ ' + e.message);
            return null;
        } finally {
            if (timer) clearInterval(timer);
            if (videoRecorder?.state === 'recording') {
                try { videoRecorder.stop(); } catch (_) {}
            }
            outputStream?.getTracks().forEach(track => track.stop());
            video.pause();
            video.removeAttribute('src');
            video.load();
            video.remove();
            URL.revokeObjectURL(sourceUrl);
            if (audioContext) audioContext.close().catch(() => {});
        }
    },

    // ─── Файл ──────────────────────────────────────────────────────
    pickFile() {
        this.hideMediaMenu();
        if (typeof App !== 'undefined') App.suspendBlur(8000);
        document.getElementById('file-any').click();
    },

    async onFileSelected(event) {
        const file = event.target.files[0];
        if (!file) return;
        event.target.value = '';

        if (file.size > 10*1024*1024) {
            UI.showToast('❌ Файл слишком большой (макс. 10MB)');
            return;
        }
        this.pendingMedia = { blob: file, type: 'file', name: file.name, size: file.size };
        this._showPreview('audio', null, file.name + ' · ' + this._formatSize(file.size));
    },

    // ─── Голосовое сообщение ──────────────────────────────────────
    toggleVoice(event) {
        event?.preventDefault();
        if (this.voiceStarting) {
            this.voiceStopRequested = true;
            return;
        }
        if (this.voiceRecorder?.state === 'recording') {
            this.stopVoice(event);
            return;
        }
        if (this.voiceRecorder) return;
        this.startVoice(event);
    },

    async startVoice(event) {
        event?.preventDefault();
        if (typeof App !== 'undefined') App.suspendBlur(3000);
        if (this.voiceStarting || this.voiceRecorder) return;
        this.voiceStarting = true;
        this.voiceStopRequested = false;
        const voiceBtn = document.getElementById('btn-voice');

        try {
            if (!navigator.mediaDevices?.getUserMedia) {
                throw new Error('getUserMedia unavailable');
            }
            // Let Android choose native microphone rate/processing. Forcing
            // 24 kHz produced nearly silent or distorted audio on Android 14.
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            if (this.voiceStopRequested) {
                stream.getTracks().forEach(t => t.stop());
                return;
            }
            this.voiceStream = stream;
            this.voiceChunks = [];
            this.voiceStart = Date.now();
            clearInterval(this.voiceTimer);

            const supported = typeof MediaRecorder.isTypeSupported === 'function'
                ? type => MediaRecorder.isTypeSupported(type)
                : () => false;
            const mimeType = [
                'audio/webm;codecs=opus',
                'audio/webm',
                'audio/mp4'
            ].find(supported) || '';
            const options = {
                audioBitsPerSecond: this.economyMode ? 24000 : 64000
            };
            if (mimeType) options.mimeType = mimeType;
            this.voiceRecorder = new MediaRecorder(stream, options);
            const recorder = this.voiceRecorder;

            recorder.ondataavailable = e => {
                if (e.data.size > 0) this.voiceChunks.push(e.data);
            };

            recorder.onstop = () => {
                stream.getTracks().forEach(t => t.stop());
                this.voiceStream = null;
                this.voiceRecorder = null;
                const actualMime = recorder.mimeType || mimeType || 'audio/webm';
                const blob = new Blob(this.voiceChunks, { type: actualMime });
                const duration = Math.max(1, Math.round((Date.now() - this.voiceStart) / 1000));
                if (blob.size < 512) {
                    this.pendingMedia = null;
                    UI.showToast('❌ Голосовое пустое. Запишите чуть дольше.');
                    return;
                }
                this.pendingMedia = { blob, type: 'voice', duration };
                this._showPreview('audio', null, `🎤 ${this._formatDuration(duration)}`);
            };

            recorder.onerror = e => {
                console.error('Voice recorder error:', e?.error || e);
                stream.getTracks().forEach(t => t.stop());
                this.voiceStream = null;
                this.voiceRecorder = null;
                this.pendingMedia = null;
                UI.showToast('❌ Голосовое не записалось');
            };

            // One complete container. Android 14 can produce broken/distorted
            // playback when many timed WebM fragments are concatenated.
            recorder.start();
            voiceBtn?.classList.add('recording');
            if (voiceBtn) voiceBtn.textContent = '🔴';

            // Показываем таймер
            this._startVoiceTimer();

        } catch(e) {
            console.error('Voice recording error:', e);
            UI.showToast('❌ Нет доступа к микрофону');
        } finally {
            this.voiceStarting = false;
        }
    },

    stopVoice(event) {
        event?.preventDefault();
        this.voiceStopRequested = true;
        const voiceBtn = document.getElementById('btn-voice');

        if (this.voiceRecorder?.state === 'recording') {
            try { this.voiceRecorder.stop(); } catch (_) {}
        }
        voiceBtn?.classList.remove('recording');
        if (voiceBtn) voiceBtn.textContent = '🎤';
        this._stopVoiceTimer();
    },

    _startVoiceTimer() {
        let sec = 0;
        this.voiceTimer = setInterval(() => {
            sec++;
            // Показываем в кнопке
            const voiceBtn = document.getElementById('btn-voice');
            if (voiceBtn) voiceBtn.textContent = '🔴 ' + this._formatDuration(sec);
        }, 1000);
    },

    _stopVoiceTimer() {
        clearInterval(this.voiceTimer);
    },

    // ─── Кружочек ─────────────────────────────────────────────────
    async startCircle() {
        this.hideMediaMenu();
        if (typeof App !== 'undefined') App.suspendBlur(45000);
        try {
            if (!navigator.mediaDevices?.getUserMedia) {
                throw new Error('getUserMedia unavailable');
            }
            const stream = await navigator.mediaDevices.getUserMedia({
                video: {
                    facingMode: 'user',
                    width: { ideal: 240, max: 240 },
                    height: { ideal: 240, max: 240 },
                    frameRate: { ideal: 12, max: 15 }
                },
                audio: true
            });
            this.circleSession++;
            this._resetCircleState(false);
            this.circleStream = stream;
            const preview = document.getElementById('circle-preview-video');
            if (preview) {
                preview.pause();
                preview.removeAttribute('src');
                preview.load();
                preview.srcObject = stream;
                preview.muted = true;
                preview.playsInline = true;
                preview.loop = false;
                preview.play().catch(() => {});
            }
            this._updateCircleTimer(0);
            this._setCircleRecordButton('REC', false);
            this._resetCircleSendDelay();
            UI.showScreen('screen-circle');
        } catch(e) {
            UI.showToast('❌ Нет доступа к камере: ' + e.message);
        }
    },

    startCircleRecord(event) {
        event?.preventDefault?.();
        if (this.circleRecording || this.circleRecorder?.state === 'recording') {
            this.stopCircleRecord();
            return;
        }
        if (this.circleRecorder && this.circleRecorder.state !== 'inactive') return;
        return this._startCircleRecord();
    },

    _startCircleRecord() {
        if (typeof App !== 'undefined') App.suspendBlur(40000);
        if (!this.circleStream || this.circleRecording) return;

        const session = this.circleSession;
        this.circleChunks = [];
        this.circleReady = null;
        this.circleRecording = true;
        this.circleStart = Date.now();
        clearInterval(this.circleTimer);

        if (this.circlePreviewUrl) {
            URL.revokeObjectURL(this.circlePreviewUrl);
            this.circlePreviewUrl = null;
        }
        const preview = document.getElementById('circle-preview-video');
        if (preview) {
            preview.pause();
            preview.removeAttribute('src');
            preview.load();
            preview.srcObject = this.circleStream;
            preview.loop = false;
            preview.muted = true;
            preview.play().catch(() => {});
        }

        const mimeType = this._circleMimeType();
        const options = {
            videoBitsPerSecond: 120000,
            audioBitsPerSecond: this.economyMode ? 24000 : 64000
        };
        if (mimeType) options.mimeType = mimeType;

        this.circleRecorder = this._createCircleRecorder(options, mimeType);
        if (!this.circleRecorder) {
            this.circleRecording = false;
            this._setCircleRecordButton('REC', false);
            UI.showToast('Запись кружочка не поддерживается на этом устройстве');
            return;
        }

        const recorder = this.circleRecorder;
        let recordingFailed = false;
        this.circleStopPromise = new Promise(resolve => {
            recorder.ondataavailable = e => {
                if (e.data.size > 0) this.circleChunks.push(e.data);
            };

            recorder.onstop = () => {
                if (session !== this.circleSession) {
                    resolve(null);
                    return;
                }
                if (recordingFailed) {
                    this.circleRecording = false;
                    this.circleRecorder = null;
                    this.circleReady = null;
                    this._setCircleRecordButton('REC', false);
                    resolve(null);
                    return;
                }
                const mimeUsed = recorder.mimeType || mimeType || 'video/webm';
                const blob = new Blob(this.circleChunks, { type: mimeUsed });
                const duration = Math.max(1, Math.min(
                    this.CIRCLE_MAX_SECONDS,
                    Math.round((Date.now() - this.circleStart) / 1000)
                ));
                this.circleRecording = false;
                this.circleRecorder = null;
                if (blob.size >= 1024) {
                    if (this.circlePreviewUrl) URL.revokeObjectURL(this.circlePreviewUrl);
                    this.circlePreviewUrl = URL.createObjectURL(blob);
                    this.circleReady = { blob, duration, previewUrl: this.circlePreviewUrl };
                    this._showCircleRecordedPreview(this.circlePreviewUrl);
                    this._setCircleRecordButton('↻', false);
                    this._startCircleSendDelay();
                } else {
                    this.circleReady = null;
                    UI.showToast('Кружочек не записался, попробуйте ещё раз');
                    this._setCircleRecordButton('REC', false);
                }
                this._updateCircleTimer(duration);
                resolve(this.circleReady);
            };

            recorder.onerror = e => {
                recordingFailed = true;
                console.error('Circle recorder error:', e?.error || e);
                UI.showToast('Ошибка записи кружочка, попробуйте ещё раз');
                if (recorder.state === 'recording') {
                    try { recorder.stop(); } catch (_) {}
                } else {
                    this.circleRecording = false;
                    this.circleRecorder = null;
                    this._setCircleRecordButton('REC', false);
                    resolve(null);
                }
            };
        });

        try {
            recorder.start();
            this._setCircleRecordButton('STOP', false);
            this._updateCircleTimer(0);
            this.circleTimer = setInterval(() => {
                const elapsed = Math.floor((Date.now() - this.circleStart) / 1000);
                this._updateCircleTimer(elapsed);
                if (elapsed >= this.CIRCLE_MAX_SECONDS) this.stopCircleRecord();
            }, 250);
        } catch (e) {
            this.circleRecording = false;
            this.circleRecorder = null;
            this.circleStopPromise = null;
            this._setCircleRecordButton('REC', false);
            UI.showToast('Не удалось начать запись кружочка');
            console.error('Circle recorder start error:', e);
        }
    },

    stopCircleRecord(event) {
        event?.preventDefault?.();
        if (typeof App !== 'undefined') App.suspendBlur(10000);
        clearInterval(this.circleTimer);
        this.circleTimer = null;
        if (this.circleRecorder?.state === 'recording') {
            this._setCircleRecordButton('…', true);
            try { this.circleRecorder.stop(); } catch (e) {
                console.error('Circle recorder stop error:', e);
            }
        }
    },

    async sendCircle() {
        return this._sendCircleFixed();
    },

    async _sendCircleFixed() {
        if (this.circleRecording) this.stopCircleRecord();
        if (!this.circleReady && this.circleStopPromise) {
            await this.circleStopPromise;
        }
        if (!this.circleReady?.blob) {
            UI.showToast('Сначала запиши кружочек');
            return;
        }
        const waitMs = this.circleSendUnlockAt - Date.now();
        if (waitMs > 0) {
            UI.showToast(`Прочитайте предупреждение: ещё ${Math.ceil(waitMs / 1000)} сек.`);
            return;
        }
        this.pendingMedia = {
            blob: this.circleReady.blob,
            type: 'circle',
            duration: this.circleReady.duration,
            previewUrl: this.circleReady.previewUrl
        };
        this.cancelCircle({ keepPending: true });
        this._showPreview('circle', this.pendingMedia.previewUrl);
        if (typeof ChatUI !== 'undefined' && ChatUI.currentChat?.id) {
            ChatUI.sendMessage().catch(e => {
                console.error('Circle send error:', e);
                UI.showToast('Не удалось отправить кружочек');
            });
        }
    },

    cancelCircle(opts = {}) {
        this.circleSession++;
        if (this.circleStream) {
            this.circleStream.getTracks().forEach(t => t.stop());
            this.circleStream = null;
        }
        if (this.circleRecorder?.state === 'recording') {
            try { this.circleRecorder.stop(); } catch (_) {}
        }
        this.circleRecorder = null;
        this._resetCircleState(!!opts.keepPending);
        const preview = document.getElementById('circle-preview-video');
        if (preview) {
            preview.pause();
            preview.srcObject = null;
            preview.removeAttribute('src');
            preview.load();
        }
        UI.showScreen('screen-chat');
    },

    // ─── Голосовой и Видео Звонки ─────────────────────────────────────────
    _resetCircleState(keepPending = false) {
        clearInterval(this.circleTimer);
        this.circleTimer = null;
        this.circleRecording = false;
        this.circleStopPromise = null;
        this.circleChunks = [];
        this.circleStart = 0;
        this.circleReady = null;
        this._resetCircleSendDelay();
        const timer = document.getElementById('circle-timer');
        if (timer) timer.textContent = '0:00';
        const progress = document.getElementById('circle-progress');
        if (progress) progress.style.transform = 'rotate(0deg)';
        const btn = document.getElementById('btn-circle-record');
        if (btn) {
            btn.textContent = 'REC';
            btn.disabled = false;
        }
        if (!keepPending && this.circlePreviewUrl) {
            URL.revokeObjectURL(this.circlePreviewUrl);
            this.circlePreviewUrl = null;
        }
    },

    _updateCircleTimer(sec) {
        const safeSec = Math.max(0, Math.min(this.CIRCLE_MAX_SECONDS, sec || 0));
        const timer = document.getElementById('circle-timer');
        if (timer) timer.textContent = this._formatDuration(safeSec);
        const progress = document.getElementById('circle-progress');
        if (progress) {
            progress.style.transform = `rotate(${safeSec * (360 / this.CIRCLE_MAX_SECONDS)}deg)`;
        }
    },

    _circleMimeType() {
        const supported = typeof MediaRecorder.isTypeSupported === 'function'
            ? type => MediaRecorder.isTypeSupported(type)
            : () => false;
        return [
            'video/webm;codecs=vp8,opus',
            'video/webm;codecs=vp8',
            'video/webm',
            'video/mp4'
        ].find(supported) || '';
    },

    _createCircleRecorder(options, mimeType) {
        const variants = [
            options,
            mimeType ? { mimeType } : null,
            undefined
        ];
        for (const variant of variants) {
            if (variant === null) continue;
            try {
                return variant === undefined
                    ? new MediaRecorder(this.circleStream)
                    : new MediaRecorder(this.circleStream, variant);
            } catch (_) {}
        }
        return null;
    },

    _showCircleRecordedPreview(url) {
        const preview = document.getElementById('circle-preview-video');
        if (!preview || !url) return;
        preview.pause();
        preview.srcObject = null;
        preview.src = url;
        preview.loop = true;
        preview.muted = true;
        preview.playsInline = true;
        preview.play().catch(() => {});
    },

    _setCircleRecordButton(text, disabled) {
        const btn = document.getElementById('btn-circle-record');
        if (!btn) return;
        btn.textContent = text;
        btn.disabled = !!disabled;
    },

    _resetCircleSendDelay() {
        clearInterval(this.circleSendTimer);
        this.circleSendTimer = null;
        this.circleSendUnlockAt = 0;
        const btn = document.getElementById('btn-circle-send');
        if (btn) {
            btn.disabled = true;
            btn.textContent = 'Отправить';
        }
    },

    _startCircleSendDelay() {
        this._resetCircleSendDelay();
        this.circleSendUnlockAt = Date.now() + 3000;
        const update = () => {
            const btn = document.getElementById('btn-circle-send');
            if (!btn) return;
            const left = Math.max(
                0,
                Math.ceil((this.circleSendUnlockAt - Date.now()) / 1000)
            );
            btn.disabled = left > 0;
            btn.textContent = left > 0 ? `Отправить (${left})` : 'Отправить';
            if (!left) {
                clearInterval(this.circleSendTimer);
                this.circleSendTimer = null;
            }
        };
        update();
        this.circleSendTimer = setInterval(update, 250);
    },

    // ─── Предпросмотр ─────────────────────────────────────────────
    _showPreview(mediaType, url=null, text=null) {
        const wrap = document.getElementById('media-preview');
        const img = document.getElementById('preview-img');
        const video = document.getElementById('preview-video');
        const audio = document.getElementById('preview-audio');
        const circle = document.getElementById('preview-circle');

        if (video) {
            video.pause();
            video.removeAttribute('src');
            video.load();
        }
        if (img) img.removeAttribute('src');
        [img, video, audio, circle].forEach(el => el?.classList.add('hidden'));
        wrap.classList.remove('hidden');

        if (mediaType === 'img' && url) {
            img.src = url;
            img.classList.remove('hidden');
        } else if (mediaType === 'video' && url) {
            video.src = url;
            video.classList.remove('hidden');
        } else if (mediaType === 'audio') {
            audio.classList.remove('hidden');
            if (text) document.getElementById('preview-audio-duration').textContent = text;
        } else if (mediaType === 'circle') {
            if (url) {
                video.src = url;
                video.loop = true;
                video.muted = true;
                video.playsInline = true;
                video.classList.remove('hidden');
                video.play().catch(() => {});
            } else {
                circle.classList.remove('hidden');
            }
        }

        // Показываем кнопку отправить
        document.getElementById('btn-send').classList.remove('hidden');
        document.getElementById('btn-voice').classList.add('hidden');
    },

    clearPreview() {
        if (this.pendingMedia?.previewUrl) {
            URL.revokeObjectURL(this.pendingMedia.previewUrl);
        }
        document.getElementById('media-preview').classList.add('hidden');
        const video = document.getElementById('preview-video');
        if (video) { video.src = ''; video.load(); }
        const img = document.getElementById('preview-img');
        if (img) img.src = '';
        this.pendingMedia = null;
        document.getElementById('btn-send').classList.add('hidden');
        document.getElementById('btn-voice').classList.remove('hidden');
    },

    // ─── Утилиты ─────────────────────────────────────────────────
    _formatDuration(sec) {
        const m = Math.floor(sec/60);
        const s = sec%60;
        return m + ':' + String(s).padStart(2,'0');
    },

    _formatSize(bytes) {
        if (bytes < 1024) return bytes + ' B';
        if (bytes < 1024*1024) return (bytes/1024).toFixed(1) + ' KB';
        return (bytes/1024/1024).toFixed(1) + ' MB';
    }
};

window.MediaManager = MediaManager;
