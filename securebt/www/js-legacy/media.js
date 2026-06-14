"use strict";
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
  pendingMedia: null,
  // { blob, type }
  // ─── Медиа меню ───────────────────────────────────────────────
  showMediaMenu() {
    document.getElementById("media-menu").classList.remove("hidden");
  },
  hideMediaMenu() {
    document.getElementById("media-menu").classList.add("hidden");
  },
  // ─── Фото ──────────────────────────────────────────────────────
  pickPhoto() {
    this.hideMediaMenu();
    if (typeof App !== "undefined") App.suspendBlur(8e3);
    document.getElementById("file-photo").click();
  },
  async onPhotoSelected(event) {
    const file = event.target.files[0];
    if (!file) return;
    event.target.value = "";
    const compressed = await this._compressImage(file, 1024, 0.8);
    this.pendingMedia = { blob: compressed, type: "image" };
    this._showPreview("img", URL.createObjectURL(compressed));
  },
  async _compressImage(file, maxPx, quality) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        let w = img.width, h = img.height;
        if (w > maxPx || h > maxPx) {
          if (w > h) {
            h = h / w * maxPx;
            w = maxPx;
          } else {
            w = w / h * maxPx;
            h = maxPx;
          }
        }
        canvas.width = w;
        canvas.height = h;
        canvas.getContext("2d").drawImage(img, 0, 0, w, h);
        canvas.toBlob((b) => resolve(b), "image/jpeg", quality);
      };
      img.src = URL.createObjectURL(file);
    });
  },
  // ─── Видео ─────────────────────────────────────────────────────
  pickVideo() {
    this.hideMediaMenu();
    if (typeof App !== "undefined") App.suspendBlur(8e3);
    document.getElementById("file-video").click();
  },
  async onVideoSelected(event) {
    const file = event.target.files[0];
    if (!file) return;
    event.target.value = "";
    if (file.size > 10 * 1024 * 1024) {
      UI.showToast("\u274C \u0412\u0438\u0434\u0435\u043E \u0441\u043B\u0438\u0448\u043A\u043E\u043C \u0431\u043E\u043B\u044C\u0448\u043E\u0435 (\u043C\u0430\u043A\u0441. 10MB)");
      return;
    }
    this.pendingMedia = { blob: file, type: "video" };
    this._showPreview("video", URL.createObjectURL(file));
  },
  // ─── Файл ──────────────────────────────────────────────────────
  pickFile() {
    this.hideMediaMenu();
    if (typeof App !== "undefined") App.suspendBlur(8e3);
    document.getElementById("file-any").click();
  },
  async onFileSelected(event) {
    const file = event.target.files[0];
    if (!file) return;
    event.target.value = "";
    if (file.size > 10 * 1024 * 1024) {
      UI.showToast("\u274C \u0424\u0430\u0439\u043B \u0441\u043B\u0438\u0448\u043A\u043E\u043C \u0431\u043E\u043B\u044C\u0448\u043E\u0439 (\u043C\u0430\u043A\u0441. 10MB)");
      return;
    }
    this.pendingMedia = { blob: file, type: "file", name: file.name, size: file.size };
    this._showPreview("audio", null, file.name + " \xB7 " + this._formatSize(file.size));
  },
  // ─── Голосовое сообщение ──────────────────────────────────────
  async startVoice(event) {
    var _a, _b;
    event.preventDefault();
    if (typeof App !== "undefined") App.suspendBlur(3e3);
    if (((_a = this.voiceRecorder) == null ? void 0 : _a.state) === "recording") return;
    const voiceBtn = document.getElementById("btn-voice");
    try {
      if (!((_b = navigator.mediaDevices) == null ? void 0 : _b.getUserMedia)) {
        throw new Error("getUserMedia unavailable");
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      this.voiceChunks = [];
      this.voiceStart = Date.now();
      const options = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? { mimeType: "audio/webm;codecs=opus" } : {};
      this.voiceRecorder = new MediaRecorder(stream, options);
      this.voiceRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) this.voiceChunks.push(e.data);
      };
      this.voiceRecorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(this.voiceChunks, { type: "audio/webm" });
        const duration = Math.round((Date.now() - this.voiceStart) / 1e3);
        this.pendingMedia = { blob, type: "voice", duration };
        this._showPreview("audio", null, "\u{1F3A4} ".concat(this._formatDuration(duration)));
      };
      this.voiceRecorder.start(100);
      voiceBtn.classList.add("recording");
      voiceBtn.textContent = "\u{1F534}";
      this._startVoiceTimer();
    } catch (e) {
      console.error("Voice recording error:", e);
      UI.showToast("\u274C \u041D\u0435\u0442 \u0434\u043E\u0441\u0442\u0443\u043F\u0430 \u043A \u043C\u0438\u043A\u0440\u043E\u0444\u043E\u043D\u0443");
    }
  },
  stopVoice(event) {
    var _a;
    event.preventDefault();
    const voiceBtn = document.getElementById("btn-voice");
    if (((_a = this.voiceRecorder) == null ? void 0 : _a.state) === "recording") {
      this.voiceRecorder.stop();
    }
    voiceBtn.classList.remove("recording");
    voiceBtn.textContent = "\u{1F3A4}";
    this._stopVoiceTimer();
  },
  _startVoiceTimer() {
    let sec = 0;
    this.voiceTimer = setInterval(() => {
      sec++;
      const voiceBtn = document.getElementById("btn-voice");
      if (voiceBtn) voiceBtn.textContent = "\u{1F534} " + this._formatDuration(sec);
    }, 1e3);
  },
  _stopVoiceTimer() {
    clearInterval(this.voiceTimer);
  },
  // ─── Кружочек ─────────────────────────────────────────────────
  async startCircle() {
    var _a;
    this.hideMediaMenu();
    if (typeof App !== "undefined") App.suspendBlur(3e4);
    try {
      if (!((_a = navigator.mediaDevices) == null ? void 0 : _a.getUserMedia)) {
        throw new Error("getUserMedia unavailable");
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: 480, height: 480 },
        audio: true
      });
      this._resetCircleState(false);
      this.circleStream = stream;
      const preview = document.getElementById("circle-preview-video");
      if (preview) {
        preview.srcObject = stream;
        preview.muted = true;
        preview.playsInline = true;
        preview.play().catch(() => {
        });
      }
      this._updateCircleTimer(0);
      const btn = document.getElementById("btn-circle-record");
      if (btn) btn.textContent = "REC";
      UI.showScreen("screen-circle");
    } catch (e) {
      UI.showToast("\u274C \u041D\u0435\u0442 \u0434\u043E\u0441\u0442\u0443\u043F\u0430 \u043A \u043A\u0430\u043C\u0435\u0440\u0435: " + e.message);
    }
  },
  startCircleRecord(event) {
    return this._startCircleRecordFixed(event);
  },
  _startCircleRecordOld() {
    if (typeof App !== "undefined") App.suspendBlur(7e4);
    if (!this.circleStream) return;
    this.circleChunks = [];
    this.circleStart = Date.now();
    let mimeType = "";
    const types = [
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm",
      "video/mp4",
      ""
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
    } catch (e) {
      this.circleRecorder = new MediaRecorder(this.circleStream);
    }
    this.circleRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) this.circleChunks.push(e.data);
    };
    this.circleRecorder.onstop = () => {
      const mimeUsed = this.circleRecorder.mimeType || "video/webm";
      const blob = new Blob(this.circleChunks, { type: mimeUsed });
      const duration = Math.round((Date.now() - this.circleStart) / 1e3);
      this.circleReady = { blob, duration };
      document.getElementById("btn-circle-record").textContent = "\u2705";
    };
    this.circleRecorder.start(100);
    let sec = 0;
    this.circleTimer = setInterval(() => {
      sec++;
      const el = document.getElementById("circle-timer");
      if (el) el.textContent = this._formatDuration(sec);
      if (sec >= 60) this.stopCircleRecord();
    }, 1e3);
  },
  _startCircleRecordFixed(event) {
    var _a;
    (_a = event == null ? void 0 : event.preventDefault) == null ? void 0 : _a.call(event);
    if (typeof App !== "undefined") App.suspendBlur(7e4);
    if (!this.circleStream || this.circleRecording) return;
    this.circleChunks = [];
    this.circleReady = null;
    this.circleRecording = true;
    this.circleStart = Date.now();
    clearInterval(this.circleTimer);
    let mimeType = "";
    const types = [
      "video/webm;codecs=vp8,opus",
      "video/webm;codecs=vp9,opus",
      "video/webm",
      "video/mp4",
      ""
    ];
    for (const type of types) {
      if (!type || MediaRecorder.isTypeSupported(type)) {
        mimeType = type;
        break;
      }
    }
    const options = mimeType ? { mimeType, videoBitsPerSecond: 36e4, audioBitsPerSecond: 32e3 } : { videoBitsPerSecond: 36e4, audioBitsPerSecond: 32e3 };
    try {
      this.circleRecorder = new MediaRecorder(this.circleStream, options);
    } catch (e) {
      this.circleRecorder = new MediaRecorder(this.circleStream);
    }
    this.circleStopPromise = new Promise((resolve) => {
      this.circleRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) this.circleChunks.push(e.data);
      };
      this.circleRecorder.onstop = () => {
        var _a2;
        const mimeUsed = ((_a2 = this.circleRecorder) == null ? void 0 : _a2.mimeType) || mimeType || "video/webm";
        const blob = new Blob(this.circleChunks, { type: mimeUsed });
        const duration = Math.max(1, Math.round((Date.now() - this.circleStart) / 1e3));
        this.circleRecording = false;
        if (blob.size > 0) {
          if (this.circlePreviewUrl) URL.revokeObjectURL(this.circlePreviewUrl);
          this.circlePreviewUrl = URL.createObjectURL(blob);
          this.circleReady = { blob, duration, previewUrl: this.circlePreviewUrl };
          const btn2 = document.getElementById("btn-circle-record");
          if (btn2) btn2.textContent = "OK";
        } else {
          this.circleReady = null;
          UI.showToast("\u041A\u0440\u0443\u0436\u043E\u0447\u0435\u043A \u043D\u0435 \u0437\u0430\u043F\u0438\u0441\u0430\u043B\u0441\u044F");
        }
        this._updateCircleTimer(duration);
        resolve(this.circleReady);
      };
    });
    this.circleRecorder.start(250);
    const btn = document.getElementById("btn-circle-record");
    if (btn) btn.textContent = "STOP";
    this._updateCircleTimer(0);
    this.circleTimer = setInterval(() => {
      const elapsed = Math.floor((Date.now() - this.circleStart) / 1e3);
      this._updateCircleTimer(elapsed);
      if (elapsed >= 60) this.stopCircleRecord();
    }, 250);
  },
  stopCircleRecord(event) {
    var _a, _b;
    (_a = event == null ? void 0 : event.preventDefault) == null ? void 0 : _a.call(event);
    if ((event == null ? void 0 : event.type) === "pointerleave") return;
    if (typeof App !== "undefined") App.suspendBlur(1e4);
    clearInterval(this.circleTimer);
    if (((_b = this.circleRecorder) == null ? void 0 : _b.state) === "recording") {
      this.circleRecorder.stop();
    }
    this.circleRecording = false;
  },
  async sendCircle() {
    return this._sendCircleFixed();
  },
  sendCircleOld() {
    if (!this.circleReady) {
      UI.showToast("\u0421\u043D\u0430\u0447\u0430\u043B\u0430 \u0437\u0430\u043F\u0438\u0448\u0438 \u043A\u0440\u0443\u0436\u043E\u0447\u0435\u043A");
      return;
    }
    this.pendingMedia = { blob: this.circleReady.blob, type: "circle", duration: this.circleReady.duration };
    this.cancelCircle();
    this._showPreview("circle");
  },
  async _sendCircleFixed() {
    var _a, _b;
    if (this.circleRecording) this.stopCircleRecord();
    if (!this.circleReady && this.circleStopPromise) {
      await this.circleStopPromise;
    }
    if (!((_a = this.circleReady) == null ? void 0 : _a.blob)) {
      UI.showToast("\u0421\u043D\u0430\u0447\u0430\u043B\u0430 \u0437\u0430\u043F\u0438\u0448\u0438 \u043A\u0440\u0443\u0436\u043E\u0447\u0435\u043A");
      return;
    }
    this.pendingMedia = {
      blob: this.circleReady.blob,
      type: "circle",
      duration: this.circleReady.duration,
      previewUrl: this.circleReady.previewUrl
    };
    this.cancelCircle({ keepPending: true });
    this._showPreview("circle", this.pendingMedia.previewUrl);
    if (typeof ChatUI !== "undefined" && ((_b = ChatUI.currentChat) == null ? void 0 : _b.id)) {
      ChatUI.sendMessage().catch((e) => {
        console.error("Circle send error:", e);
        UI.showToast("\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043E\u0442\u043F\u0440\u0430\u0432\u0438\u0442\u044C \u043A\u0440\u0443\u0436\u043E\u0447\u0435\u043A");
      });
    }
  },
  cancelCircle(opts = {}) {
    var _a;
    if (this.circleStream) {
      this.circleStream.getTracks().forEach((t) => t.stop());
      this.circleStream = null;
    }
    if (((_a = this.circleRecorder) == null ? void 0 : _a.state) === "recording") {
      try {
        this.circleRecorder.stop();
      } catch (_) {
      }
    }
    this.circleRecorder = null;
    this._resetCircleState(!!opts.keepPending);
    const preview = document.getElementById("circle-preview-video");
    if (preview) preview.srcObject = null;
    UI.showScreen("screen-chat");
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
    const timer = document.getElementById("circle-timer");
    if (timer) timer.textContent = "0:00";
    const progress = document.getElementById("circle-progress");
    if (progress) progress.style.transform = "rotate(0deg)";
    const btn = document.getElementById("btn-circle-record");
    if (btn) btn.textContent = "REC";
    if (!keepPending && this.circlePreviewUrl) {
      URL.revokeObjectURL(this.circlePreviewUrl);
      this.circlePreviewUrl = null;
    }
  },
  _updateCircleTimer(sec) {
    const safeSec = Math.max(0, Math.min(60, sec || 0));
    const timer = document.getElementById("circle-timer");
    if (timer) timer.textContent = this._formatDuration(safeSec);
    const progress = document.getElementById("circle-progress");
    if (progress) progress.style.transform = "rotate(".concat(safeSec * 6, "deg)");
  },
  async startVoiceCall() {
    if (typeof InternetManager === "undefined") {
      UI.showToast('\u{1F50A} \u0412\u043A\u043B\u044E\u0447\u0438\u0442\u0435 "\u0427\u0435\u0440\u0435\u0437 \u0418\u043D\u0442\u0435\u0440\u043D\u0435\u0442" \u0432 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430\u0445');
      return;
    }
    const chat = typeof ChatUI !== "undefined" ? ChatUI.currentChat : null;
    if (!chat || chat.isGroup) {
      UI.showToast("\u{1F50A} \u0417\u0432\u043E\u043D\u043A\u0438 \u0434\u043E\u0441\u0442\u0443\u043F\u043D\u044B \u0442\u043E\u043B\u044C\u043A\u043E \u0432 \u043B\u0438\u0447\u043D\u044B\u0445 \u0447\u0430\u0442\u0430\u0445");
      return;
    }
    InternetManager.startCall(chat.id, false);
  },
  async startVideoCall() {
    if (typeof InternetManager === "undefined") {
      UI.showToast('\u{1F3A5} \u0412\u043A\u043B\u044E\u0447\u0438\u0442\u0435 "\u0427\u0435\u0440\u0435\u0437 \u0418\u043D\u0442\u0435\u0440\u043D\u0435\u0442" \u0432 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430\u0445');
      return;
    }
    const chat = typeof ChatUI !== "undefined" ? ChatUI.currentChat : null;
    if (!chat || chat.isGroup) {
      UI.showToast("\u{1F3A5} \u0417\u0432\u043E\u043D\u043A\u0438 \u0434\u043E\u0441\u0442\u0443\u043F\u043D\u044B \u0442\u043E\u043B\u044C\u043A\u043E \u0432 \u043B\u0438\u0447\u043D\u044B\u0445 \u0447\u0430\u0442\u0430\u0445");
      return;
    }
    InternetManager.startCall(chat.id, true);
  },
  // ─── Предпросмотр ─────────────────────────────────────────────
  _showPreview(mediaType, url = null, text = null) {
    const wrap = document.getElementById("media-preview");
    const img = document.getElementById("preview-img");
    const video = document.getElementById("preview-video");
    const audio = document.getElementById("preview-audio");
    const circle = document.getElementById("preview-circle");
    [img, video, audio, circle].forEach((el) => el == null ? void 0 : el.classList.add("hidden"));
    wrap.classList.remove("hidden");
    if (mediaType === "img" && url) {
      img.src = url;
      img.classList.remove("hidden");
    } else if (mediaType === "video" && url) {
      video.src = url;
      video.classList.remove("hidden");
    } else if (mediaType === "audio") {
      audio.classList.remove("hidden");
      if (text) document.getElementById("preview-audio-duration").textContent = text;
    } else if (mediaType === "circle") {
      if (url) {
        video.src = url;
        video.loop = true;
        video.muted = true;
        video.playsInline = true;
        video.classList.remove("hidden");
        video.play().catch(() => {
        });
      } else {
        circle.classList.remove("hidden");
      }
    }
    document.getElementById("btn-send").classList.remove("hidden");
    document.getElementById("btn-voice").classList.add("hidden");
  },
  clearPreview() {
    var _a;
    if ((_a = this.pendingMedia) == null ? void 0 : _a.previewUrl) {
      URL.revokeObjectURL(this.pendingMedia.previewUrl);
    }
    document.getElementById("media-preview").classList.add("hidden");
    const video = document.getElementById("preview-video");
    if (video) {
      video.src = "";
      video.load();
    }
    const img = document.getElementById("preview-img");
    if (img) img.src = "";
    this.pendingMedia = null;
    document.getElementById("btn-send").classList.add("hidden");
    document.getElementById("btn-voice").classList.remove("hidden");
  },
  // ─── Утилиты ─────────────────────────────────────────────────
  _formatDuration(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return m + ":" + String(s).padStart(2, "0");
  },
  _formatSize(bytes) {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / 1024 / 1024).toFixed(1) + " MB";
  }
};
window.MediaManager = MediaManager;
