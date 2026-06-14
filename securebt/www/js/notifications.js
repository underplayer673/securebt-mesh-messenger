'use strict';

const NotifyManager = {
    enabled: true,
    permissionAsked: false,

    async init() {
        this.enabled = localStorage.getItem('sbt_notifications') !== '0';
        const toggle = document.getElementById('toggle-notifications');
        if (toggle) toggle.checked = this.enabled;
        if (this.enabled) await this.requestPermission(false);
    },

    async setEnabled(value) {
        this.enabled = !!value;
        localStorage.setItem('sbt_notifications', this.enabled ? '1' : '0');
        if (this.enabled) await this.requestPermission(true);
    },

    async requestPermission(showToast = true) {
        if (window.SecureBTNative?.showNotification) return true;
        if (!('Notification' in window)) return false;
        if (Notification.permission === 'granted') return true;
        if (Notification.permission === 'denied') return false;
        if (!showToast && this.permissionAsked) return false;
        this.permissionAsked = true;
        const res = await Notification.requestPermission();
        return res === 'granted';
    },

    async message(title, body) {
        if (!this.enabled || !document.hidden) return;
        const cleanTitle = String(title || 'SecureBT').slice(0, 80);
        const cleanBody = String(body || 'Новое сообщение').slice(0, 160);

        if (window.SecureBTNative?.showNotification) {
            window.SecureBTNative.showNotification(cleanTitle, cleanBody);
            return;
        }

        if (await this.requestPermission(false)) {
            new Notification(cleanTitle, {
                body: cleanBody,
                icon: 'icon.svg',
                tag: 'securebt-message'
            });
        }
    },

    minimize() {
        if (window.SecureBTNative?.moveToBackground) {
            window.SecureBTNative.moveToBackground();
        } else {
            UI.showToast('Сверни приложение кнопкой Home, фон останется активен');
        }
    },

    closeApp() {
        if (window.SecureBTNative?.closeApp) {
            window.SecureBTNative.closeApp();
        } else {
            window.close();
        }
    }
};

window.NotifyManager = NotifyManager;
