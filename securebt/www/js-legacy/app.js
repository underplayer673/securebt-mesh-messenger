"use strict";
const GroupChat = {
  async createGroup() {
    const nameInput = document.getElementById("group-name-input");
    const name = nameInput == null ? void 0 : nameInput.value.trim();
    if (!name) {
      UI.showToast("\u0412\u0432\u0435\u0434\u0438 \u043D\u0430\u0437\u0432\u0430\u043D\u0438\u0435 \u0433\u0440\u0443\u043F\u043F\u044B");
      return;
    }
    const selected = [];
    document.querySelectorAll('[data-peer][data-selected="1"]').forEach((el) => {
      if (el.dataset.peer) selected.push(el.dataset.peer);
    });
    if (!selected.length) {
      UI.showToast("\u0412\u044B\u0431\u0435\u0440\u0438 \u0445\u043E\u0442\u044F \u0431\u044B \u043E\u0434\u043D\u043E\u0433\u043E \u0443\u0447\u0430\u0441\u0442\u043D\u0438\u043A\u0430");
      return;
    }
    const groupId = "grp_" + CryptoEngine.safeUUID().slice(0, 16);
    const members = [App.myId, ...selected];
    await CryptoEngine.generateGroupKey(groupId);
    const groupData = {
      groupId,
      name,
      members,
      myRole: "admin",
      adminId: App.myId
    };
    UI.addGroup(groupData);
    await Storage.saveGroup(groupData);
    let sent = 0;
    for (const peerId of selected) {
      try {
        if (await this._sendInviteToPeer(groupId, peerId)) sent++;
      } catch (e) {
        console.warn("Invite error for", peerId, e);
      }
    }
    if (nameInput) nameInput.value = "";
    UI.showScreen("screen-main");
    UI.switchTab("groups");
    UI.showToast(
      '\u2705 \u0413\u0440\u0443\u043F\u043F\u0430 "'.concat(name, '" \xB7 ').concat(sent, "/").concat(selected.length, " \u043F\u0440\u0438\u0433\u043B\u0430\u0448\u0435\u043D\u0438\u0439 \u0441\u0435\u0439\u0447\u0430\u0441")
    );
  },
  async _sendInviteToPeer(groupId, peerId) {
    const group = UI.groups[groupId];
    if (!group || !peerId || peerId === App.myId) return false;
    if (!CryptoEngine.sharedSecrets[peerId]) return false;
    const encryptedKey = await CryptoEngine.encryptGroupKeyForPeer(peerId, groupId);
    return await MeshRouter.sendViaMesh("GROUP_INVITE", {
      groupId,
      groupName: group.name,
      encryptedKey,
      members: group.members || [],
      adminId: group.adminId || App.myId
    }, peerId);
  },
  async sendPendingInvitesTo(peerId) {
    var _a;
    if (!peerId || !CryptoEngine.sharedSecrets[peerId]) return;
    for (const group of Object.values(UI.groups)) {
      if (!((_a = group == null ? void 0 : group.members) == null ? void 0 : _a.includes(peerId))) continue;
      if (group.adminId !== App.myId) continue;
      try {
        await this._sendInviteToPeer(group.groupId, peerId);
      } catch (e) {
        console.warn("Pending invite error for", peerId, e);
      }
    }
  },
  // Вызывается из BT._processPacket при GROUP_INVITE
  addGroup(groupData) {
    if (!(groupData == null ? void 0 : groupData.groupId)) return;
    UI.addGroup(groupData);
    Storage.saveGroup(groupData);
  },
  async receiveMessage(groupId, senderPeerId, content, type, meta = {}) {
    var _a, _b;
    if (!groupId || !senderPeerId) return;
    const group = UI.groups[groupId];
    if (!group) {
      console.warn("\u0421\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u0435 \u0434\u043B\u044F \u043D\u0435\u0438\u0437\u0432\u0435\u0441\u0442\u043D\u043E\u0439 \u0433\u0440\u0443\u043F\u043F\u044B:", groupId);
      return;
    }
    if (group.members && !group.members.includes(senderPeerId)) {
      console.warn("\u0421\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u0435 \u043E\u0442 \u043D\u0435-\u0443\u0447\u0430\u0441\u0442\u043D\u0438\u043A\u0430 \u043E\u0442\u043A\u043B\u043E\u043D\u0435\u043D\u043E:", senderPeerId);
      return;
    }
    let text = "";
    let blobUrl = null;
    let mediaId = null;
    if (type === "text") {
      text = typeof content === "string" ? content : "";
    } else if (content == null ? void 0 : content.blobUrl) {
      blobUrl = content.blobUrl;
      text = ChatUI._mediaLabel(type, content.duration, content.fileName);
      if (content.blob) mediaId = await Storage.saveMedia(content.blob, type);
    } else if (content == null ? void 0 : content.blob) {
      blobUrl = ChatUI._createBlobUrl(content.blob);
      mediaId = await Storage.saveMedia(content.blob, type);
      text = ChatUI._mediaLabel(type, content.duration, content.fileName);
    } else if (content == null ? void 0 : content.buf) {
      const blob = new Blob([content.buf], { type: content.mime || "" });
      blobUrl = ChatUI._createBlobUrl(blob);
      mediaId = await Storage.saveMedia(blob, type);
      text = ChatUI._mediaLabel(type, content.duration, content.fileName);
    }
    const msg = {
      chatId: groupId,
      messageId: meta.messageId || (content == null ? void 0 : content.messageId) || CryptoEngine.safeUUID(),
      text,
      type,
      out: false,
      ts: Date.now(),
      status: "received",
      sender: senderPeerId,
      blobUrl,
      duration: (content == null ? void 0 : content.duration) || null,
      fileName: (content == null ? void 0 : content.fileName) || null,
      fileSize: (content == null ? void 0 : content.fileSize) || null,
      mime: (content == null ? void 0 : content.mime) || ((_a = content == null ? void 0 : content.blob) == null ? void 0 : _a.type) || "",
      mediaId
    };
    await Storage.saveMessage(groupId, msg);
    const { id, isGroup } = ChatUI.currentChat || {};
    if (isGroup && id === groupId) {
      ChatUI._appendMsg(msg);
      ChatUI._trimMessages();
      ChatUI._scrollBottom();
    } else {
      UI.unread[groupId] = (UI.unread[groupId] || 0) + 1;
      const sName = ((_b = UI.contacts[senderPeerId]) == null ? void 0 : _b.name) || senderPeerId.slice(0, 8);
      UI.showToast("\u{1F465} ".concat(group.name, ": ").concat(sName));
      if (typeof NotifyManager !== "undefined") {
        NotifyManager.message(group.name, "".concat(sName, ": ").concat(text || ChatUI._mediaLabel(type)));
      }
    }
    if (group) group.lastMsg = msg;
    UI.renderGroups();
  }
};
const App = {
  myId: "",
  displayName: "",
  avatar: null,
  blurEnabled: true,
  lockPassword: null,
  blurSuspendedUntil: 0,
  theme: "theme-dark",
  _initialized: false,
  async _withTimeout(promise, ms, label) {
    let timer;
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error((label || "operation") + " timeout")),
            ms
          );
        })
      ]);
    } finally {
      clearTimeout(timer);
    }
  },
  async init() {
    var _a, _b, _c, _d;
    if (this._initialized) return;
    this._setLoading("\u0413\u0435\u043D\u0435\u0440\u0430\u0446\u0438\u044F \u043A\u043B\u044E\u0447\u0435\u0439...");
    await this._sleep(300);
    const ok = await this._withTimeout(
      CryptoEngine.generateKeys(),
      1e4,
      "crypto init"
    ).catch((e) => {
      console.error("Crypto init timeout/error:", e);
      return false;
    });
    if (!ok) {
      this._setLoading("Crypto error. Update Android System WebView or Chrome.");
      return;
    }
    this._setLoading("\u0418\u043D\u0438\u0446\u0438\u0430\u043B\u0438\u0437\u0430\u0446\u0438\u044F \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0430...");
    await this._withTimeout(Storage.init(), 9e3, "storage init").catch((e) => {
      console.warn("Storage init skipped:", e);
      Storage.enabled = false;
      Storage.db = null;
    });
    this.lockPassword = await Storage.getSetting("lockPassword", null);
    const legacyPassword = localStorage.getItem("app_password");
    if (!this.lockPassword && legacyPassword) {
      this.lockPassword = await this._encryptLockChallenge(legacyPassword);
      await Storage.saveSetting("lockPassword", this.lockPassword);
      localStorage.removeItem("app_password");
    }
    this.theme = await Storage.getSetting("theme", "theme-dark");
    this.applyTheme(this.theme, false);
    this._setLoading("\u0421\u043E\u0437\u0434\u0430\u043D\u0438\u0435 \u0430\u043D\u043E\u043D\u0438\u043C\u043D\u043E\u0433\u043E ID...");
    await this._sleep(150);
    const myKeys = await CryptoEngine.exportPublicKey();
    this.myId = await CryptoEngine.peerIdFromKey(myKeys.ecdh);
    this.displayName = await Storage.getSetting("displayName", null) || this._genId();
    this.avatar = await Storage.getSetting("avatar", null);
    await Storage.saveSetting("displayName", this.displayName);
    MeshRouter.init(this.myId);
    const fp = await CryptoEngine.getFingerprint();
    const els = {
      "my-id-display": "".concat(this.displayName, " \xB7 ").concat(this.myId.slice(0, 10)),
      "settings-my-id": this.myId,
      "settings-fp": fp
    };
    Object.entries(els).forEach(([id, val]) => {
      const el = document.getElementById(id);
      if (el) el.textContent = val;
    });
    const nickInput = document.getElementById("settings-display-name");
    if (nickInput) nickInput.value = this.displayName;
    const themeSelect = document.getElementById("settings-theme");
    if (themeSelect) themeSelect.value = this.theme;
    this._refreshOwnAvatar();
    this._setLoading("\u0417\u0430\u0433\u0440\u0443\u0437\u043A\u0430 \u0438\u0441\u0442\u043E\u0440\u0438\u0438...");
    const [contacts, groups] = await Promise.all([
      Storage.getContacts(),
      Storage.getGroups()
    ]);
    for (const c of contacts) {
      if (c == null ? void 0 : c.peerId) {
        UI.contacts[c.peerId] = { ...c, online: false };
        UI.unread[c.peerId] = 0;
        if (c.verified && ((_a = c.keys) == null ? void 0 : _a.ecdh) && ((_b = c.keys) == null ? void 0 : _b.ecdsa)) {
          try {
            const derived = await CryptoEngine.peerIdFromKey(c.keys.ecdh);
            if (derived === c.peerId) {
              await CryptoEngine.importPeerKey(c.peerId, c.keys);
              await CryptoEngine.deriveSecret(c.peerId);
            }
          } catch (e) {
            console.warn("Stored contact key restore failed:", c.peerId, e);
          }
        }
      }
    }
    for (const g of groups) {
      if (g == null ? void 0 : g.groupId) {
        if (g.keyB64) {
          try {
            await CryptoEngine.importGroupKey(g.groupId, g.keyB64);
          } catch (e) {
            console.warn("Stored group key restore failed:", g.groupId, e);
          }
        }
        UI.groups[g.groupId] = { ...g };
        UI.unread[g.groupId] = 0;
      }
    }
    UI.renderContacts();
    UI.renderGroups();
    if (typeof NotifyManager !== "undefined") await NotifyManager.init();
    const size = await Storage.getSize();
    const sizeEl = document.getElementById("storage-size");
    if (sizeEl) sizeEl.textContent = size;
    document.addEventListener("visibilitychange", () => {
      var _a2, _b2, _c2;
      if (document.hidden && this.blurEnabled) {
        this._showBlurOverlay();
      } else if (!document.hidden) {
        try {
          (_b2 = (_a2 = window.SecureBTNative) == null ? void 0 : _a2.startBleServer) == null ? void 0 : _b2.call(_a2);
        } catch (_) {
        }
        if (typeof BT !== "undefined") (_c2 = BT._backgroundScan) == null ? void 0 : _c2.call(BT);
        if (typeof InternetManager !== "undefined" && InternetManager.enabled && (!InternetManager.ws || InternetManager.ws.readyState > 1)) {
          InternetManager.connectSignaling();
        }
      }
    });
    setInterval(() => {
      if (typeof BT !== "undefined" && BT.isSupported() && BT._backgroundScan) {
        const vc = Object.values(UI.contacts).filter((c) => c.verified).length;
        const cc = Object.keys(BT.connections).length;
        if (vc > 0 && cc < vc) BT._backgroundScan();
      }
    }, 15e3);
    this._setLoading("\u0413\u043E\u0442\u043E\u0432\u043E! \u2705");
    setInterval(() => {
      if (document.hidden) return;
      if (typeof GroupChat === "undefined") return;
      Object.values(UI.contacts).filter((c) => c.verified && CryptoEngine.sharedSecrets[c.peerId]).forEach((c) => GroupChat.sendPendingInvitesTo(c.peerId).catch(() => {
      }));
    }, 6e4);
    await this._sleep(350);
    UI.showScreen("screen-main");
    this._initialized = true;
    try {
      (_d = (_c = window.SecureBTNative) == null ? void 0 : _c.startBleServer) == null ? void 0 : _d.call(_c);
    } catch (_) {
    }
    if (typeof MediaManager !== "undefined") MediaManager.init();
    if (typeof InternetManager !== "undefined") InternetManager.init();
    setTimeout(() => {
      var _a2;
      return (_a2 = BT._backgroundScan) == null ? void 0 : _a2.call(BT);
    }, 800);
    if (this.lockPassword) this._showBlurOverlay();
    setTimeout(() => {
      if (!BT.isSupported()) {
        UI.showToast("\u26A0\uFE0F BT: \u043D\u0443\u0436\u0435\u043D Chrome Android \u0438\u043B\u0438 APK");
      } else {
        UI.showToast("\u2705 SecureBT \u0433\u043E\u0442\u043E\u0432 \xB7 " + this.displayName);
      }
    }, 500);
  },
  async regenerateIdentity() {
    if (!confirm("\u0421\u0433\u0435\u043D\u0435\u0440\u0438\u0440\u043E\u0432\u0430\u0442\u044C \u043D\u043E\u0432\u044B\u0435 \u043A\u043B\u044E\u0447\u0438?\n\u0412\u0441\u0435 \u0441\u0435\u0441\u0441\u0438\u0438 \u0431\u0443\u0434\u0443\u0442 \u0440\u0430\u0437\u043E\u0440\u0432\u0430\u043D\u044B.")) return;
    Object.keys(BT.connections).forEach((id) => BT.disconnect(id));
    BT.connections = {};
    CryptoEngine.clearAll();
    await CryptoEngine.destroyIdentity();
    await CryptoEngine.generateKeys();
    const myKeys = await CryptoEngine.exportPublicKey();
    this.myId = await CryptoEngine.peerIdFromKey(myKeys.ecdh);
    this.displayName = await Storage.getSetting("displayName", null) || this._genId();
    await Storage.saveSetting("displayName", this.displayName);
    MeshRouter.init(this.myId);
    const fp = await CryptoEngine.getFingerprint();
    const mainId = document.getElementById("my-id-display");
    if (mainId) {
      mainId.textContent = "".concat(this.displayName, " \xB7 ").concat(this.myId.slice(0, 10));
    }
    const settingsId = document.getElementById("settings-my-id");
    if (settingsId) settingsId.textContent = this.myId;
    const fpEl = document.getElementById("settings-fp");
    if (fpEl) fpEl.textContent = fp;
    UI.contacts = {};
    UI.unread = {};
    UI.renderContacts();
    UI.showToast("\u2705 \u041D\u043E\u0432\u044B\u0439 ID: " + this.myId);
  },
  toggleBlur(v) {
    this.blurEnabled = !!v;
  },
  suspendBlur(ms = 5e3) {
    this.blurSuspendedUntil = Math.max(
      this.blurSuspendedUntil,
      Date.now() + ms
    );
  },
  _showBlurOverlay() {
    if (Date.now() < this.blurSuspendedUntil) return;
    const overlay = document.getElementById("blur-overlay");
    if (!overlay) return;
    const passWrap = document.getElementById("unlock-password-wrap");
    const passInput = document.getElementById("unlock-password");
    const passError = document.getElementById("unlock-password-error");
    if (passWrap) passWrap.classList.toggle("hidden", !this.lockPassword);
    if (passInput) passInput.value = "";
    if (passError) passError.textContent = "";
    overlay.classList.remove("hidden");
    if (this.lockPassword) setTimeout(() => passInput == null ? void 0 : passInput.focus(), 100);
  },
  async hideBlur() {
    var _a;
    if (this.lockPassword) {
      const input = document.getElementById("unlock-password");
      const error = document.getElementById("unlock-password-error");
      const ok = await this._verifyLockPassword((input == null ? void 0 : input.value) || "");
      if (!ok) {
        if (error) error.textContent = "\u041D\u0435\u0432\u0435\u0440\u043D\u044B\u0439 \u043F\u0430\u0440\u043E\u043B\u044C";
        return;
      }
    }
    (_a = document.getElementById("blur-overlay")) == null ? void 0 : _a.classList.add("hidden");
  },
  async setLockPassword() {
    const input = document.getElementById("settings-lock-password");
    const pass = (input == null ? void 0 : input.value) || "";
    if (pass.length < 4) {
      UI.showToast("\u274C \u041F\u0430\u0440\u043E\u043B\u044C \u043C\u0438\u043D\u0438\u043C\u0443\u043C 4 \u0441\u0438\u043C\u0432\u043E\u043B\u0430");
      return;
    }
    const record = await this._encryptLockChallenge(pass);
    await Storage.saveSetting("lockPassword", record);
    this.lockPassword = record;
    if (input) input.value = "";
    UI.showToast("\u2705 \u041F\u0430\u0440\u043E\u043B\u044C AES-256 \u0441\u043E\u0445\u0440\u0430\u043D\u0451\u043D");
  },
  async clearLockPassword() {
    await Storage.deleteSetting("lockPassword");
    this.lockPassword = null;
    const input = document.getElementById("settings-lock-password");
    if (input) input.value = "";
    UI.showToast("\u2705 \u041F\u0430\u0440\u043E\u043B\u044C \u043E\u0442\u043A\u043B\u044E\u0447\u0451\u043D");
  },
  async _deriveLockKey(pass, saltB64) {
    const material = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(pass),
      "PBKDF2",
      false,
      ["deriveKey"]
    );
    return crypto.subtle.deriveKey(
      {
        name: "PBKDF2",
        salt: CryptoEngine.unb64(saltB64),
        iterations: 15e4,
        hash: "SHA-256"
      },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
  },
  async _encryptLockChallenge(pass) {
    const salt = CryptoEngine.b64(crypto.getRandomValues(new Uint8Array(16)));
    const ivBytes = crypto.getRandomValues(new Uint8Array(12));
    const key = await this._deriveLockKey(pass, salt);
    const challenge = "securebt-lock-v1:".concat(this.myId || "pending");
    const ct = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: ivBytes },
      key,
      new TextEncoder().encode(challenge)
    );
    return {
      version: 1,
      cipher: "AES-256-GCM",
      kdf: "PBKDF2-SHA256",
      iterations: 15e4,
      salt,
      iv: CryptoEngine.b64(ivBytes),
      ct: CryptoEngine.b64(ct)
    };
  },
  async _verifyLockPassword(pass) {
    try {
      const record = this.lockPassword;
      if (!(record == null ? void 0 : record.salt) || !(record == null ? void 0 : record.iv) || !(record == null ? void 0 : record.ct)) return false;
      const key = await this._deriveLockKey(pass, record.salt);
      const plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: CryptoEngine.unb64(record.iv) },
        key,
        CryptoEngine.unb64(record.ct)
      );
      return new TextDecoder().decode(plain).startsWith("securebt-lock-v1:");
    } catch (_) {
      return false;
    }
  },
  async setDisplayName(name) {
    const clean = String(name || "").trim().slice(0, 24);
    if (!clean) {
      UI.showToast("\u274C \u041D\u0438\u043A \u043D\u0435 \u043C\u043E\u0436\u0435\u0442 \u0431\u044B\u0442\u044C \u043F\u0443\u0441\u0442\u044B\u043C");
      return;
    }
    this.displayName = clean;
    await Storage.saveSetting("displayName", clean);
    const mainId = document.getElementById("my-id-display");
    if (mainId) mainId.textContent = "".concat(clean, " \xB7 ").concat(this.myId.slice(0, 10));
    UI.showToast("\u2705 \u041D\u0438\u043A \u0441\u043E\u0445\u0440\u0430\u043D\u0451\u043D");
    try {
      await MeshRouter.broadcast("NODE_ANNOUNCE", {
        nodeId: App.myId,
        name: clean,
        avatar: App.avatar || null,
        keys: await CryptoEngine.exportPublicKey()
      });
    } catch (_) {
    }
  },
  async setAvatarFromFile(file) {
    if (!file) return;
    const blob = await MediaManager._compressImage(file, 128, 0.68);
    const dataUrl = await this._blobToDataUrl(blob);
    this.avatar = dataUrl;
    await Storage.saveSetting("avatar", dataUrl);
    this._refreshOwnAvatar();
    UI.showToast("\u2705 \u0410\u0432\u0430\u0442\u0430\u0440 \u0441\u043E\u0445\u0440\u0430\u043D\u0451\u043D");
    try {
      await MeshRouter.broadcast("NODE_ANNOUNCE", {
        nodeId: App.myId,
        name: App.displayName,
        avatar: dataUrl,
        keys: await CryptoEngine.exportPublicKey()
      });
    } catch (_) {
    }
  },
  async clearAvatar() {
    this.avatar = null;
    await Storage.deleteSetting("avatar");
    this._refreshOwnAvatar();
    UI.showToast("\u2705 \u0410\u0432\u0430\u0442\u0430\u0440 \u0443\u0434\u0430\u043B\u0451\u043D");
    try {
      await MeshRouter.broadcast("NODE_ANNOUNCE", {
        nodeId: App.myId,
        name: App.displayName,
        avatar: null,
        keys: await CryptoEngine.exportPublicKey()
      });
    } catch (_) {
    }
  },
  _refreshOwnAvatar() {
    const preview = document.getElementById("settings-avatar-preview");
    if (preview) UI._fillAvatar(preview, { name: this.displayName, avatar: this.avatar });
  },
  _blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  },
  async setTheme(theme) {
    this.applyTheme(theme, true);
  },
  async applyTheme(theme, persist = true) {
    const allowed = [
      "theme-dark",
      "theme-purple",
      "theme-blue",
      "theme-red",
      "theme-green",
      "theme-contrast"
    ];
    this.theme = allowed.includes(theme) ? theme : "theme-dark";
    document.body.classList.remove(...allowed);
    document.body.classList.add(this.theme);
    if (persist) {
      await Storage.saveSetting("theme", this.theme);
      UI.showToast("\u2705 \u0422\u0435\u043C\u0430 \u043F\u0440\u0438\u043C\u0435\u043D\u0435\u043D\u0430");
    }
  },
  async nukeAll() {
    if (!confirm(
      "\u26A0\uFE0F \u0423\u041D\u0418\u0427\u0422\u041E\u0416\u0418\u0422\u042C \u0412\u0421\u0415 \u0414\u0410\u041D\u041D\u042B\u0415?\n\n\u041A\u043B\u044E\u0447\u0438, \u0438\u0441\u0442\u043E\u0440\u0438\u044F, \u043A\u043E\u043D\u0442\u0430\u043A\u0442\u044B, \u0433\u0440\u0443\u043F\u043F\u044B.\n\u041D\u0435\u043E\u0431\u0440\u0430\u0442\u0438\u043C\u043E!"
    )) return;
    Object.keys(BT.connections).forEach((id) => BT.disconnect(id));
    BT.connections = {};
    MeshRouter.setEnabled(false);
    CryptoEngine.clearAll();
    await CryptoEngine.destroyIdentity();
    await Storage.destroyAll();
    UI.contacts = {};
    UI.groups = {};
    UI.unread = {};
    if (typeof ChatUI !== "undefined") {
      ChatUI.currentChat = null;
      ChatUI._revokeAll();
    }
    this._initialized = false;
    UI.showScreen("screen-loading");
    setTimeout(() => {
      MeshRouter.setEnabled(true);
      this.init();
    }, 500);
  },
  _genId() {
    const adj = [
      "Swift",
      "Dark",
      "Ghost",
      "Stealth",
      "Shadow",
      "Cyber",
      "Neon",
      "Crypto",
      "Silent",
      "Storm",
      "Iron",
      "Void",
      "Quantum",
      "Lunar",
      "Razor"
    ];
    const noun = [
      "Fox",
      "Wolf",
      "Hawk",
      "Bear",
      "Tiger",
      "Eagle",
      "Panther",
      "Falcon",
      "Lynx",
      "Raven",
      "Viper",
      "Cobra",
      "Drake",
      "Hydra",
      "Phoenix"
    ];
    const bytes = crypto.getRandomValues(new Uint8Array(3));
    return adj[bytes[0] % adj.length] + noun[bytes[1] % noun.length] + bytes[2] % 1e3;
  },
  _setLoading(text) {
    const el = document.getElementById("loading-text");
    if (el) el.textContent = String(text);
  },
  _sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }
};
document.addEventListener("DOMContentLoaded", () => App.init());
