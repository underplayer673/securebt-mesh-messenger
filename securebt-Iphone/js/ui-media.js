'use strict';
const UiMedia = {
    currentAudio: null,

    openImage(url) {
        const modal = document.getElementById('modal-image');
        const img = document.getElementById('modal-image-src');
        img.src = url;
        modal.classList.remove('hidden');
    },

    openVideo(url) {
        const modal = document.getElementById('modal-video');
        const video = document.getElementById('modal-video-src');
        video.src = url;
        modal.classList.remove('hidden');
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

        const btn = containerEl?.querySelector('.audio-play-btn');
        if (btn) btn.textContent = '⏸️';

        audio.play();
        audio.onended = () => {
            if (btn) btn.textContent = '▶️';
            this.currentAudio = null;
        };
        audio.onerror = () => {
            UI.showToast('❌ Не удалось воспроизвести аудио');
        };
    },

    downloadFile(url, name) {
        if (!url) return;
        const a = document.createElement('a');
        a.href = url;
        a.download = name || 'file';
        a.click();
    }
};
