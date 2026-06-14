"use strict";
const NotifyManager = {
  enabled: true,
  permissionAsked: false,
  async init() {
    this.enabled = localStorage.getItem("sbt_notifications") !== "0";
    const toggle = document.getElementById("toggle-notifications");
    if (toggle) toggle.checked = this.enabled;
    if (this.enabled) await this.requestPermission(false);
  },
  async setEnabled(value) {
    this.enabled = !!value;
    localStorage.setItem("sbt_notifications", this.enabled ? "1" : "0");
    if (this.enabled) await this.requestPermission(true);
  },
  async requestPermission(showToast = true) {
    var _a;
    if ((_a = window.SecureBTNative) == null ? void 0 : _a.showNotification) return true;
    if (!("Notification" in window)) return false;
    if (Notification.permission === "granted") return true;
    if (Notification.permission === "denied") return false;
    if (!showToast && this.permissionAsked) return false;
    this.permissionAsked = true;
    const res = await Notification.requestPermission();
    return res === "granted";
  },
  async message(title, body) {
    var _a;
    if (!this.enabled || !document.hidden) return;
    const cleanTitle = String(title || "SecureBT").slice(0, 80);
    const cleanBody = String(body || "\u041D\u043E\u0432\u043E\u0435 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u0435").slice(0, 160);
    if ((_a = window.SecureBTNative) == null ? void 0 : _a.showNotification) {
      window.SecureBTNative.showNotification(cleanTitle, cleanBody);
      return;
    }
    if (await this.requestPermission(false)) {
      new Notification(cleanTitle, {
        body: cleanBody,
        icon: "icon.svg",
        tag: "securebt-message"
      });
    }
  },
  minimize() {
    var _a;
    if ((_a = window.SecureBTNative) == null ? void 0 : _a.moveToBackground) {
      window.SecureBTNative.moveToBackground();
    } else {
      UI.showToast("\u0421\u0432\u0435\u0440\u043D\u0438 \u043F\u0440\u0438\u043B\u043E\u0436\u0435\u043D\u0438\u0435 \u043A\u043D\u043E\u043F\u043A\u043E\u0439 Home, \u0444\u043E\u043D \u043E\u0441\u0442\u0430\u043D\u0435\u0442\u0441\u044F \u0430\u043A\u0442\u0438\u0432\u0435\u043D");
    }
  },
  closeApp() {
    var _a;
    if ((_a = window.SecureBTNative) == null ? void 0 : _a.closeApp) {
      window.SecureBTNative.closeApp();
    } else {
      window.close();
    }
  }
};
window.NotifyManager = NotifyManager;
