"use strict";
const UiMedia = {
  currentAudio: null,
  openImage(url) {
    const modal = document.getElementById("modal-image");
    const img = document.getElementById("modal-image-src");
    img.src = url;
    modal.classList.remove("hidden");
  },
  openVideo(url) {
    const modal = document.getElementById("modal-video");
    const video = document.getElementById("modal-video-src");
    video.src = url;
    modal.classList.remove("hidden");
    video.play();
  },
  playAudio(url, containerEl) {
    if (this.currentAudio) {
      this.currentAudio.pause();
      this.currentAudio = null;
    }
    if (!url) return;
    const audio = new Audio(url);
    this.currentAudio = audio;
    const btn = containerEl == null ? void 0 : containerEl.querySelector(".audio-play-btn");
    if (btn) btn.textContent = "\u23F8\uFE0F";
    const play = audio.play();
    if (play == null ? void 0 : play.catch) {
      play.catch(() => {
        if (btn) btn.textContent = "\u25B6\uFE0F";
        this.currentAudio = null;
        UI.showToast("\u274C \u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0432\u043E\u0441\u043F\u0440\u043E\u0438\u0437\u0432\u0435\u0441\u0442\u0438 \u0430\u0443\u0434\u0438\u043E");
      });
    }
    audio.onended = () => {
      if (btn) btn.textContent = "\u25B6\uFE0F";
      this.currentAudio = null;
    };
    audio.onerror = () => {
      UI.showToast("\u274C \u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0432\u043E\u0441\u043F\u0440\u043E\u0438\u0437\u0432\u0435\u0441\u0442\u0438 \u0430\u0443\u0434\u0438\u043E");
    };
  },
  async downloadFile(url, name, mime = "") {
    var _a;
    if (!url) return;
    const fileName = name || "file";
    if ((_a = window.SecureBTNative) == null ? void 0 : _a.saveFile) {
      try {
        const blob = await fetch(url).then((r) => r.blob());
        const dataUrl = await this._blobToDataUrl(blob);
        const b64 = String(dataUrl).split(",")[1] || "";
        const finalMime = mime || blob.type || this._mimeFromName(fileName);
        const openAfter = this._isHtml(fileName, finalMime);
        window.SecureBTNative.saveFile(fileName, finalMime, b64, openAfter);
        UI.showToast(openAfter ? "HTML \u0441\u043E\u0445\u0440\u0430\u043D\u0451\u043D \u0438 \u043E\u0442\u043A\u0440\u044B\u0442" : "\u0424\u0430\u0439\u043B \u0441\u043E\u0445\u0440\u0430\u043D\u0451\u043D \u0432 Download/SecureBT");
        return;
      } catch (e) {
        console.warn("Native save failed:", e);
        UI.showToast("\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0441\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C \u043D\u0430\u0442\u0438\u0432\u043D\u043E, \u043F\u0440\u043E\u0431\u0443\u044E \u0431\u0440\u0430\u0443\u0437\u0435\u0440");
      }
    }
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.click();
  },
  openLink(url) {
    var _a;
    const safe = this._safeUrl(url);
    if (!safe) return;
    if ((_a = window.SecureBTNative) == null ? void 0 : _a.openUrl) {
      window.SecureBTNative.openUrl(safe);
    } else {
      window.open(safe, "_blank", "noopener,noreferrer");
    }
  },
  _blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  },
  _isHtml(name, mime = "") {
    const n = String(name || "").toLowerCase();
    const m = String(mime || "").toLowerCase();
    return m.includes("text/html") || n.endsWith(".html") || n.endsWith(".htm");
  },
  _mimeFromName(name) {
    const n = String(name || "").toLowerCase();
    if (n.endsWith(".html") || n.endsWith(".htm")) return "text/html";
    if (n.endsWith(".txt")) return "text/plain";
    if (n.endsWith(".pdf")) return "application/pdf";
    if (n.endsWith(".jpg") || n.endsWith(".jpeg")) return "image/jpeg";
    if (n.endsWith(".png")) return "image/png";
    if (n.endsWith(".webp")) return "image/webp";
    return "application/octet-stream";
  },
  _safeUrl(url) {
    try {
      const u = new URL(String(url), window.location.href);
      if (u.protocol === "http:" || u.protocol === "https:") return u.href;
    } catch (_) {
    }
    return null;
  }
};
