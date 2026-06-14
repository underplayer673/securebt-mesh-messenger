'use strict';
const MediaManager = {
    voiceRecorder: null,
    voiceChunks: [],
    voiceStart: 0,
    voiceTimer: null,

    circleStream: null,
    circleRecorder: null,
    circleChunks: [],
    circleStart: 0,
    circleTimer: null,
    circleReady: null,
    circleRecording: false,
    circleStopPromise: null,
    circlePreviewUrl: null,

    pendingMedia: null,  // { blob, type }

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
        const compressed = await this._compressImage(file, 1024, 0.8);
        this.pendingMedia = { blob: compressed, type: 'image' };
        this._showPreview('img', URL.createObjectURL(compressed));
    },

    async _compressImage(file, maxPx, quality) {
        return new Promise(resolve => {
            const img = new Image();
            img.onload = () => {
                const canvas = document.createElement('canvas');
                let w = img.width, h = img.height;
                if (w > maxPx || h > maxPx) {
                    if (w > h) { h = h/w*maxPx; w = maxPx; }
                    else { w = w/h*maxPx; h = maxPx; }
                }
                canvas.width = w; canvas.height = h;
                canvas.getContext('2d').drawImage(img, 0, 0, w, h);
                canvas.toBlob(b => resolve(b), 'image/jpeg', quality);
            };
            img.src = URL.createObjectURL(file);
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
        this.pendingMedia = { blob: file, type: 'video' };
        this._showPreview('video', URL.createObjectURL(file));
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
    async startVoice(event) {
        event.preventDefault();
        if (typeof App !== 'undefined') App.suspendBlur(3000);
        if (this.voiceRecorder?.state === 'recording') return;
        const voiceBtn = document.getElementById('btn-voice');

        try {
            if (!navigator.mediaDevices?.getUserMedia) {
                throw new Error('getUserMedia unavailable');
            }
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            this.voiceChunks = [];
            this.voiceStart = Date.now();

            const options = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
                ? { mimeType: 'audio/webm;codecs=opus' }
                : {};
            this.voiceRecorder = new MediaRecorder(stream, options);

            this.voiceRecorder.ondataavailable = e => {
                if (e.data.size > 0) this.voiceChunks.push(e.data);
            };

            this.voiceRecorder.onstop = () => {
                stream.getTracks().forEach(t => t.stop());
                const blob = new Blob(this.voiceChunks, { type: 'audio/webm' });
                const duration = Math.round((Date.now() - this.voiceStart) / 1000);
                this.pendingMedia = { blob, type: 'voice', duration };
                this._showPreview('audio', null, `🎤 ${this._formatDuration(duration)}`);
            };

            this.voiceRecorder.start(100);
            voiceBtn.classList.add('recording');
            voiceBtn.textContent = '🔴';

            // Показываем таймер
            this._startVoiceTimer();

        } catch(e) {
            console.error('Voice recording error:', e);
            UI.showToast('❌ Нет доступа к микрофону');
        }
    },

    stopVoice(event) {
        event.preventDefault();
        const voiceBtn = document.getElementById('btn-voice');

        if (this.voiceRecorder?.state === 'recording') {
            this.voiceRecorder.stop();
        }
        voiceBtn.classList.remove('recording');
        voiceBtn.textContent = '🎤';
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
        if (typeof App !== 'undefined') App.suspendBlur(30000);
        try {
            if (!navigator.mediaDevices?.getUserMedia) {
                throw new Error('getUserMedia unavailable');
            }
            const stream = await navigator.mediaDevices.getUserMedia({
                video: { facingMode: 'user', width:480, height:480 },
                audio: true
            });
            this._resetCircleState(false);
            this.circleStream = stream;
            const preview = document.getElementById('circle-preview-video');
            if (preview) {
                preview.srcObject = stream;
                preview.muted = true;
                preview.playsInline = true;
                preview.play().catch(() => {});
            }
            this._updateCircleTimer(0);
            const btn = document.getElementById('btn-circle-record');
            if (btn) btn.textContent = 'REC';
            UI.showScreen('screen-circle');
        } catch(e) {
            UI.showToast('❌ Нет доступа к камере: ' + e.message);
        }
    },

    startCircleRecord(event) {
        return this._startCircleRecordFixed(event);
    },

    _startCircleRecordOld() {
    if (typeof App !== 'undefined') App.suspendBlur(70000);
    if (!this.circleStream) return;
    this.circleChunks = [];
    this.circleStart = Date.now();

    // Выбираем поддерживаемый формат
    let mimeType = '';
    const types = [
        'video/webm;codecs=vp9,opus',
        'video/webm;codecs=vp8,opus', 
        'video/webm',
        'video/mp4',
        ''
    ];
    for (const type of types) {
        if (!type || MediaRecorder.isTypeSupported(type)) {
            mimeType = type;
            break;
        }
    }

    const options = mimeType ? { mimeType } : {};
    
    try {
        this.circleRecorder = new MediaRecorder(this.circleStream, options);
    } catch(e) {
        this.circleRecorder = new MediaRecorder(this.circleStream);
    }

    this.circleRecorder.ondataavailable = e => {
        if (e.data.size > 0) this.circleChunks.push(e.data);
    };
    
    this.circleRecorder.onstop = () => {
        const mimeUsed = this.circleRecorder.mimeType || 'video/webm';
        const blob = new Blob(this.circleChunks, { type: mimeUsed });
        const duration = Math.round((Date.now() - this.circleStart) / 1000);
        this.circleReady = { blob, duration };
        document.getElementById('btn-circle-record').textContent = '✅';
    };

    this.circleRecorder.start(100);

    let sec = 0;
    this.circleTimer = setInterval(() => {
        sec++;
        const el = document.getElementById('circle-timer');
        if (el) el.textContent = this._formatDuration(sec);
        if (sec >= 60) this.stopCircleRecord();
    }, 1000);
},

    _startCircleRecordFixed(event) {
        event?.preventDefault?.();
        if (typeof App !== 'undefined') App.suspendBlur(70000);
        if (!this.circleStream || this.circleRecording) return;

        this.circleChunks = [];
        this.circleReady = null;
        this.circleRecording = true;
        this.circleStart = Date.now();
        clearInterval(this.circleTimer);

        let mimeType = '';
        const types = [
            'video/webm;codecs=vp8,opus',
            'video/webm;codecs=vp9,opus',
            'video/webm',
            'video/mp4',
            ''
        ];
        for (const type of types) {
            if (!type || MediaRecorder.isTypeSupported(type)) {
                mimeType = type;
                break;
            }
        }

        const options = mimeType
            ? { mimeType, videoBitsPerSecond: 360000, audioBitsPerSecond: 32000 }
            : { videoBitsPerSecond: 360000, audioBitsPerSecond: 32000 };

        try {
            this.circleRecorder = new MediaRecorder(this.circleStream, options);
        } catch(e) {
            this.circleRecorder = new MediaRecorder(this.circleStream);
        }

        this.circleStopPromise = new Promise(resolve => {
            this.circleRecorder.ondataavailable = e => {
                if (e.data.size > 0) this.circleChunks.push(e.data);
            };

            this.circleRecorder.onstop = () => {
                const mimeUsed = this.circleRecorder?.mimeType || mimeType || 'video/webm';
                const blob = new Blob(this.circleChunks, { type: mimeUsed });
                const duration = Math.max(1, Math.round((Date.now() - this.circleStart) / 1000));
                this.circleRecording = false;
                if (blob.size > 0) {
                    if (this.circlePreviewUrl) URL.revokeObjectURL(this.circlePreviewUrl);
                    this.circlePreviewUrl = URL.createObjectURL(blob);
                    this.circleReady = { blob, duration, previewUrl: this.circlePreviewUrl };
                    const btn = document.getElementById('btn-circle-record');
                    if (btn) btn.textContent = 'OK';
                } else {
                    this.circleReady = null;
                    UI.showToast('Кружочек не записался');
                }
                this._updateCircleTimer(duration);
                resolve(this.circleReady);
            };
        });

        this.circleRecorder.start(250);
        const btn = document.getElementById('btn-circle-record');
        if (btn) btn.textContent = 'STOP';
        this._updateCircleTimer(0);
        this.circleTimer = setInterval(() => {
            const elapsed = Math.floor((Date.now() - this.circleStart) / 1000);
            this._updateCircleTimer(elapsed);
            if (elapsed >= 60) this.stopCircleRecord();
        }, 250);
    },

    stopCircleRecord(event) {
        event?.preventDefault?.();
        if (event?.type === 'pointerleave') return;
        if (typeof App !== 'undefined') App.suspendBlur(10000);
        clearInterval(this.circleTimer);
        if (this.circleRecorder?.state === 'recording') {
            this.circleRecorder.stop();
        }
        this.circleRecording = false;
    },

    async sendCircle() {
        return this._sendCircleFixed();
    },

    sendCircleOld() {
        if (!this.circleReady) { UI.showToast('Сначала запиши кружочек'); return; }
        this.pendingMedia = { blob: this.circleReady.blob, type: 'circle', duration: this.circleReady.duration };
        this.cancelCircle();
        this._showPreview('circle');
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
        if (preview) preview.srcObject = null;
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
        const timer = document.getElementById('circle-timer');
        if (timer) timer.textContent = '0:00';
        const progress = document.getElementById('circle-progress');
        if (progress) progress.style.transform = 'rotate(0deg)';
        const btn = document.getElementById('btn-circle-record');
        if (btn) btn.textContent = 'REC';
        if (!keepPending && this.circlePreviewUrl) {
            URL.revokeObjectURL(this.circlePreviewUrl);
            this.circlePreviewUrl = null;
        }
    },

    _updateCircleTimer(sec) {
        const safeSec = Math.max(0, Math.min(60, sec || 0));
        const timer = document.getElementById('circle-timer');
        if (timer) timer.textContent = this._formatDuration(safeSec);
        const progress = document.getElementById('circle-progress');
        if (progress) progress.style.transform = `rotate(${safeSec * 6}deg)`;
    },

    async startVoiceCall() {
        if (typeof InternetManager === 'undefined') {
            UI.showToast('🔊 Включите "Через Интернет" в настройках');
            return;
        }
        const chat = typeof ChatUI !== 'undefined' ? ChatUI.currentChat : null;
        if (!chat || chat.isGroup) {
            UI.showToast('🔊 Звонки доступны только в личных чатах');
            return;
        }
        InternetManager.startCall(chat.id, false);
    },

    async startVideoCall() {
        if (typeof InternetManager === 'undefined') {
            UI.showToast('🎥 Включите "Через Интернет" в настройках');
            return;
        }
        const chat = typeof ChatUI !== 'undefined' ? ChatUI.currentChat : null;
        if (!chat || chat.isGroup) {
            UI.showToast('🎥 Звонки доступны только в личных чатах');
            return;
        }
        InternetManager.startCall(chat.id, true);
    },

    // ─── Предпросмотр ─────────────────────────────────────────────
    _showPreview(mediaType, url=null, text=null) {
        const wrap = document.getElementById('media-preview');
        const img = document.getElementById('preview-img');
        const video = document.getElementById('preview-video');
        const audio = document.getElementById('preview-audio');
        const circle = document.getElementById('preview-circle');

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
