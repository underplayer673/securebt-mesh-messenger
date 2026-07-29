"use strict";
const ChatUI = {
  currentChat: null,
  typingTimer: null,
  _typingHideTimer: null,
  _blobUrls: [],
  MAX_BLOB_URLS: 150,
  MAX_MSGS_IN_DOM: 100,
  _localSeq: 0,
  _mediaSending: false,
  // ─── Blob URL менеджмент ──────────────────────────────────────
  _createBlobUrl(blob) {
    if (!blob) return null;
    const url = URL.createObjectURL(blob);
    this._blobUrls.push(url);
    if (this._blobUrls.length > this.MAX_BLOB_URLS) {
      const old = this._blobUrls.splice(0, 30);
      old.forEach((u) => {
        try {
          URL.revokeObjectURL(u);
        } catch (_) {
        }
      });
    }
    return url;
  },
  _revokeAll() {
    this._blobUrls.forEach((u) => {
      try {
        URL.revokeObjectURL(u);
      } catch (_) {
      }
    });
    this._blobUrls = [];
  },
  // ─── Открытие чата ───────────────────────────────────────────
  async openChat(id, isGroup) {
    var _a, _b, _c, _d;
    if (!id) return;
    this.currentChat = { id, isGroup: !!isGroup };
    const entity = isGroup ? UI.groups[id] : UI.contacts[id];
    const name = (entity == null ? void 0 : entity.name) || id.slice(0, 12);
    const nameEl = document.getElementById("chat-peer-name");
    const avatarEl = document.getElementById("chat-avatar");
    const statusEl = document.getElementById("chat-peer-status");
    if (nameEl) nameEl.textContent = name;
    if (avatarEl) UI._fillAvatar(avatarEl, entity || { name });
    if (isGroup) {
      const cnt = ((_b = (_a = UI.groups[id]) == null ? void 0 : _a.members) == null ? void 0 : _b.length) || 0;
      if (statusEl) {
        statusEl.textContent = "\u{1F465} ".concat(cnt, " \u0443\u0447\u0430\u0441\u0442\u043D\u0438\u043A\u043E\u0432");
        statusEl.style.color = "";
      }
    } else {
      const online = (_d = (_c = UI.contacts[id]) == null ? void 0 : _c.online) != null ? _d : false;
      if (statusEl) {
        statusEl.textContent = online ? "\u{1F510} \u043E\u043D\u043B\u0430\u0439\u043D" : "\u26AB \u043E\u0444\u0444\u043B\u0430\u0439\u043D";
        statusEl.style.color = online ? "" : "#888";
      }
    }
    UI.unread[id] = 0;
    UI.renderContacts();
    UI.renderGroups();
    const messages = await Storage.getMessages(id, this.MAX_MSGS_IN_DOM);
    this._renderHistory(messages);
    UI.showScreen("screen-chat");
    setTimeout(() => {
      var _a2;
      (_a2 = document.getElementById("message-input")) == null ? void 0 : _a2.focus();
      this._scrollBottom();
    }, 150);
  },
  _renderHistory(messages) {
    const container = document.getElementById("messages-container");
    if (!container) return;
    container.innerHTML = '<div class="system-msg">\u{1F510} E2E \xB7 AES-256-GCM</div>';
    let lastDate = null;
    messages.forEach((msg) => {
      const dateStr = new Date(msg.ts || 0).toDateString();
      if (dateStr !== lastDate) {
        lastDate = dateStr;
        const sep = document.createElement("div");
        sep.className = "date-separator";
        sep.textContent = new Date(msg.ts || 0).toLocaleDateString("ru", {
          day: "numeric",
          month: "long"
        });
        container.appendChild(sep);
      }
      container.appendChild(this._createMsgEl(msg));
    });
    this._scrollBottom();
  },
  // ─── Отправка текста ─────────────────────────────────────────
  async sendMessage() {
    const chat = this.currentChat;
    if (!(chat == null ? void 0 : chat.id)) return;
    if (MediaManager.pendingMedia) {
      if (this._mediaSending) {
        UI.showToast("\u23F3 \u0414\u043E\u0436\u0434\u0438\u0442\u0435\u0441\u044C \u043E\u043A\u043E\u043D\u0447\u0430\u043D\u0438\u044F \u0442\u0435\u043A\u0443\u0449\u0435\u0439 \u043E\u0442\u043F\u0440\u0430\u0432\u043A\u0438");
        return;
      }
      const pending = MediaManager.pendingMedia;
      MediaManager.clearPreview();
      this._mediaSending = true;
      (async () => {
        try {
          await this._sendMedia(chat.id, chat.isGroup, pending);
        } catch (e) {
          console.error("media background send error:", e);
        } finally {
          this._mediaSending = false;
        }
      })();
      return;
    }
    const input = document.getElementById("message-input");
    if (!input) return;
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    this._toggleSendVoice(false);
    const msg = {
      chatId: chat.id,
      messageId: CryptoEngine.safeUUID(),
      text,
      type: "text",
      out: true,
      ts: Date.now(),
      status: "sending"
    };
    this._appendMsg(msg);
    this._scrollBottom();
    try {
      let ok = false;
      if (chat.isGroup) {
        ok = await BT.sendGroupMessage(chat.id, text, "text", msg.messageId);
      } else {
        ok = await BT.sendMessage(chat.id, text, "text", msg.messageId);
      }
      if (!ok && typeof InternetManager !== "undefined" && InternetManager.enabled) {
        if (chat.isGroup) {
          ok = await (async () => {
            const payload = await CryptoEngine.encrypt(chat.id, text, true);
            return InternetManager.broadcastRaw(
              MeshRouter.createPacket("GROUP_MSG", {
                groupId: chat.id,
                payload,
                type: "text",
                messageId: msg.messageId
              })
            );
          })();
        } else {
          const payload = await CryptoEngine.encrypt(chat.id, text, false);
          ok = InternetManager.sendRaw(
            chat.id,
            MeshRouter.createPacket(
              "MSG",
              { payload, type: "text", messageId: msg.messageId },
              chat.id
            )
          );
        }
      }
      this._updateMsgStatus(msg, ok ? "sent" : "error");
      if (!ok) UI.showToast("\u274C \u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043E\u0442\u043F\u0440\u0430\u0432\u0438\u0442\u044C (\u043D\u0435\u0442 \u0441\u0432\u044F\u0437\u0438)");
    } catch (e) {
      this._updateMsgStatus(msg, "error");
      UI.showToast("\u274C " + e.message);
    }
    await Storage.saveMessage(chat.id, msg);
    this._updateLastMsg(chat.id, chat.isGroup, msg);
  },
  // ─── Отправка медиа ──────────────────────────────────────────
  async _sendMedia(id, isGroup, pending = MediaManager.pendingMedia) {
    if (!pending) return;
    const { blob, type, name, size, duration } = pending;
    const blobUrl = this._createBlobUrl(blob);
    const msg = {
      chatId: id,
      messageId: CryptoEngine.safeUUID(),
      type,
      text: this._mediaLabel(type, duration, name),
      out: true,
      ts: Date.now(),
      status: "sending",
      blobUrl,
      duration: duration || null,
      fileName: name || null,
      fileSize: size || null,
      mime: blob.type || ""
    };
    this._appendMsg(msg);
    this._scrollBottom();
    try {
      if (typeof App !== "undefined") App.suspendBlur(15e3);
      const mediaId = await Storage.saveMedia(blob, type);
      msg.mediaId = mediaId;
      if (isGroup) {
        const ok = await BT.sendGroupMedia(id, blob, type, {
          name,
          size,
          duration,
          messageId: msg.messageId
        });
        if (!ok) throw new Error("Media send failed");
      } else {
        const ok = await BT.sendMedia(id, blob, type, {
          name,
          size,
          duration,
          messageId: msg.messageId
        });
        if (!ok) throw new Error("Media send failed");
      }
      this._updateMsgStatus(msg, "sent");
    } catch (e) {
      this._updateMsgStatus(msg, "error");
      UI.showToast("\u274C " + e.message);
    }
    await Storage.saveMessage(id, msg);
    this._updateLastMsg(id, isGroup, msg);
  },
  // ─── Получение сообщения ─────────────────────────────────────
  pinLocalMessage(msg, broadcast = true) {
    const bar = document.getElementById("pinned-msg-bar");
    const text = document.getElementById("pinned-msg-text");
    if (bar && text) {
      bar.classList.remove("hidden");
      let prevText = msg.text || "";
      if (msg.type === "image") prevText = "\u0424\u043E\u0442\u043E";
      if (msg.type === "video") prevText = "\u0412\u0438\u0434\u0435\u043E";
      if (msg.type === "voice") prevText = "\u0413\u043E\u043B\u043E\u0441\u043E\u0432\u043E\u0435";
      if (msg.type === "circle") prevText = "\u041A\u0440\u0443\u0436\u043E\u0447\u0435\u043A";
      if (msg.type === "file") prevText = "\u0424\u0430\u0439\u043B";
      text.textContent = "\u{1F4CC} \u0417\u0430\u043A\u0440\u0435\u043F: " + prevText.slice(0, 50);
    }
    if (broadcast && this.currentChat) {
      const data = { text: msg.text, type: msg.type, groupId: this.currentChat.isGroup ? this.currentChat.id : null };
      if (this.currentChat.isGroup) {
        MeshRouter.broadcast("GROUP_PIN", data);
      } else {
        MeshRouter.sendViaMesh("PIN_MSG", data, this.currentChat.id);
      }
      UI.showToast("\u{1F4CC} \u0421\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u0435 \u0437\u0430\u043A\u0440\u0435\u043F\u043B\u0435\u043D\u043E");
    }
  },
  async receiveMessage(peerId, content, type = "text", meta = {}) {
    var _a, _b, _c, _d;
    if (!peerId) return;
    let text = "";
    let blobUrl = null;
    let mediaId = null;
    if (type === "text") {
      text = typeof content === "string" ? content : "";
    } else if (content == null ? void 0 : content.blobUrl) {
      blobUrl = content.blobUrl;
      text = this._mediaLabel(
        type,
        content.duration,
        content.fileName
      );
      if (content.blob) mediaId = await Storage.saveMedia(content.blob, type);
    } else if (content == null ? void 0 : content.blob) {
      blobUrl = this._createBlobUrl(content.blob);
      mediaId = await Storage.saveMedia(content.blob, type);
      text = this._mediaLabel(
        type,
        content.duration,
        content.fileName
      );
    } else if (content == null ? void 0 : content.buf) {
      const blob = new Blob([content.buf], {
        type: content.mime || ""
      });
      blobUrl = this._createBlobUrl(blob);
      mediaId = await Storage.saveMedia(blob, type);
      text = this._mediaLabel(
        type,
        content.duration,
        content.fileName
      );
    }
    const msg = {
      chatId: peerId,
      messageId: meta.messageId || (content == null ? void 0 : content.messageId) || CryptoEngine.safeUUID(),
      text,
      type,
      out: false,
      ts: Date.now(),
      status: "received",
      blobUrl,
      sender: peerId,
      duration: (content == null ? void 0 : content.duration) || null,
      fileName: (content == null ? void 0 : content.fileName) || null,
      fileSize: (content == null ? void 0 : content.fileSize) || null,
      mime: (content == null ? void 0 : content.mime) || ((_a = content == null ? void 0 : content.blob) == null ? void 0 : _a.type) || "",
      mediaId
    };
    await Storage.saveMessage(peerId, msg);
    if (((_b = this.currentChat) == null ? void 0 : _b.id) === peerId && !((_c = this.currentChat) == null ? void 0 : _c.isGroup)) {
      this._appendMsg(msg);
      this._trimMessages();
      this._scrollBottom();
    } else {
      UI.unread[peerId] = (UI.unread[peerId] || 0) + 1;
      const peerName = ((_d = UI.contacts[peerId]) == null ? void 0 : _d.name) || peerId.slice(0, 8);
      UI.showToast("\u{1F4AC} ".concat(peerName, ": ").concat(text.slice(0, 30)));
      if (typeof NotifyManager !== "undefined") {
        NotifyManager.message(peerName, text || this._mediaLabel(type));
      }
    }
    this._updateLastMsg(peerId, false, msg);
    UI.renderContacts();
  },
  // ─── Typing ──────────────────────────────────────────────────
  onTyping() {
    const input = document.getElementById("message-input");
    const has = (input == null ? void 0 : input.value.trim().length) > 0 || !!MediaManager.pendingMedia;
    this._toggleSendVoice(has);
    if (!this.currentChat || this.currentChat.isGroup) return;
    clearTimeout(this.typingTimer);
    this.typingTimer = setTimeout(() => {
      var _a;
      if ((_a = this.currentChat) == null ? void 0 : _a.id) {
        MeshRouter.sendViaMesh("TYPING", {}, this.currentChat.id).catch(() => {
        });
      }
    }, 500);
  },
  showTyping(peerId) {
    var _a;
    if (((_a = this.currentChat) == null ? void 0 : _a.id) !== peerId) return;
    const container = document.getElementById("messages-container");
    if (!container) return;
    let typer = document.getElementById("typing-indicator");
    if (!typer) {
      typer = document.createElement("div");
      typer.id = "typing-indicator";
      typer.className = "typing-indicator";
      for (let i = 0; i < 3; i++) {
        const d = document.createElement("div");
        d.className = "typing-dot";
        typer.appendChild(d);
      }
      container.appendChild(typer);
    }
    this._scrollBottom();
    clearTimeout(this._typingHideTimer);
    this._typingHideTimer = setTimeout(() => {
      var _a2;
      (_a2 = document.getElementById("typing-indicator")) == null ? void 0 : _a2.remove();
    }, 3e3);
  },
  // ─── DOM ─────────────────────────────────────────────────────
  _appendMsg(msg) {
    var _a;
    const container = document.getElementById("messages-container");
    if (!container) return;
    this._ensureLocalId(msg);
    (_a = document.getElementById("typing-indicator")) == null ? void 0 : _a.remove();
    container.appendChild(this._createMsgEl(msg));
    this._trimMessages();
  },
  _trimMessages() {
    const container = document.getElementById("messages-container");
    if (!container) return;
    const msgs = container.querySelectorAll(".message");
    if (msgs.length > this.MAX_MSGS_IN_DOM) {
      const excess = msgs.length - this.MAX_MSGS_IN_DOM;
      for (let i = 0; i < excess; i++) msgs[i].remove();
    }
  },
  _createMsgEl(msg) {
    var _a;
    this._ensureLocalId(msg);
    const wrap = document.createElement("div");
    wrap.className = "message ".concat(msg.out ? "out" : "in");
    wrap.dataset.localMsgId = msg.localId;
    if (msg.messageId) wrap.dataset.messageId = msg.messageId;
    if (!msg.out && msg.sender) {
      const senderEl = document.createElement("div");
      senderEl.className = "message-sender";
      senderEl.textContent = ((_a = UI.contacts[msg.sender]) == null ? void 0 : _a.name) || msg.sender.slice(0, 8);
      wrap.appendChild(senderEl);
    }
    const bubble = document.createElement("div");
    bubble.className = "message-bubble";
    this._fillBubble(bubble, msg);
    bubble.addEventListener("dblclick", () => ChatUI.pinLocalMessage(msg));
    wrap.appendChild(bubble);
    const timeEl = document.createElement("div");
    timeEl.className = "message-time";
    const timeStr = new Date(msg.ts || 0).toLocaleTimeString("ru", {
      hour: "2-digit",
      minute: "2-digit"
    });
    timeEl.textContent = timeStr;
    if (msg.out) {
      const st = document.createElement("span");
      st.className = "msg-status";
      st.textContent = " " + this._statusIcon(msg.status);
      timeEl.appendChild(st);
    }
    wrap.appendChild(timeEl);
    const actions = document.createElement("div");
    actions.className = "message-actions";
    if ((msg.type || "text") === "text") {
      actions.appendChild(this._createMessageAction(
        "\u041A\u043E\u043F\u0438\u0440\u043E\u0432\u0430\u0442\u044C",
        "copy",
        () => this.copyMessageText(msg.text || "")
      ));
    }
    if (msg.out) {
      actions.appendChild(this._createMessageAction(
        "\u0423\u0434\u0430\u043B\u0438\u0442\u044C \u0443 \u0441\u0435\u0431\u044F",
        "delete-local",
        () => this.deleteMessage(msg, false)
      ));
      actions.appendChild(this._createMessageAction(
        "\u0423\u0434\u0430\u043B\u0438\u0442\u044C \u0443 \u0432\u0441\u0435\u0445",
        "delete-all",
        () => this.deleteMessage(msg, true)
      ));
    }
    if (actions.childElementCount) wrap.appendChild(actions);
    return wrap;
  },
  _createMessageAction(label, action, handler) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "message-action message-action-".concat(action);
    button.textContent = label;
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      Promise.resolve(handler()).catch((error) => {
        console.error("message action failed:", error);
        UI.showToast("\u274C " + ((error == null ? void 0 : error.message) || "\u041E\u0448\u0438\u0431\u043A\u0430"));
      });
    });
    return button;
  },
  async copyMessageText(text) {
    var _a;
    const value = String(text || "");
    if (!value) return;
    try {
      if ((_a = navigator.clipboard) == null ? void 0 : _a.writeText) {
        await navigator.clipboard.writeText(value);
      } else {
        const input = document.createElement("textarea");
        input.value = value;
        input.setAttribute("readonly", "");
        input.style.position = "fixed";
        input.style.opacity = "0";
        document.body.appendChild(input);
        let copied = false;
        try {
          input.select();
          copied = document.execCommand("copy");
        } finally {
          input.remove();
        }
        if (!copied) throw new Error("\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0441\u043A\u043E\u043F\u0438\u0440\u043E\u0432\u0430\u0442\u044C");
      }
      UI.showToast("\u{1F4CB} \u0421\u043A\u043E\u043F\u0438\u0440\u043E\u0432\u0430\u043D\u043E");
    } catch (error) {
      console.error("copy message failed:", error);
      UI.showToast("\u274C \u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0441\u043A\u043E\u043F\u0438\u0440\u043E\u0432\u0430\u0442\u044C");
      return false;
    }
    return true;
  },
  async deleteMessage(msg, forEveryone = false) {
    var _a;
    if (!(msg == null ? void 0 : msg.chatId)) {
      UI.showToast("\u274C \u0421\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u0435 \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D\u043E");
      return false;
    }
    if (forEveryone && !msg.messageId) {
      UI.showToast("\u274C \u0421\u0442\u0430\u0440\u043E\u0435 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u0435 \u043C\u043E\u0436\u043D\u043E \u0443\u0434\u0430\u043B\u0438\u0442\u044C \u0442\u043E\u043B\u044C\u043A\u043E \u0443 \u0441\u0435\u0431\u044F");
      return false;
    }
    if (forEveryone && !window.confirm("\u0423\u0434\u0430\u043B\u0438\u0442\u044C \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u0435 \u0443 \u0432\u0441\u0435\u0445?")) {
      return false;
    }
    try {
      if (forEveryone) {
        if (typeof (BT == null ? void 0 : BT.deleteMessage) !== "function") {
          throw new Error("\u0423\u0434\u0430\u043B\u0435\u043D\u0438\u0435 \u0443 \u0432\u0441\u0435\u0445 \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u043D\u043E");
        }
        const sent = await BT.deleteMessage(
          msg.chatId,
          msg,
          !!((_a = this.currentChat) == null ? void 0 : _a.isGroup)
        );
        if (sent === false) throw new Error("\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043E\u0442\u043F\u0440\u0430\u0432\u0438\u0442\u044C \u0443\u0434\u0430\u043B\u0435\u043D\u0438\u0435");
      }
      if (typeof (Storage == null ? void 0 : Storage.deleteMessage) !== "function") {
        throw new Error("\u0423\u0434\u0430\u043B\u0435\u043D\u0438\u0435 \u0438\u0437 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0430 \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u043D\u043E");
      }
      await Storage.deleteMessage(msg.chatId, msg);
      if (msg.localId) {
        const nodes = document.querySelectorAll(".message");
        for (const node of nodes) {
          if (node.dataset.localMsgId === msg.localId) {
            node.remove();
            break;
          }
        }
      }
      UI.showToast(forEveryone ? "\u{1F5D1} \u0423\u0434\u0430\u043B\u0435\u043D\u043E \u0443 \u0432\u0441\u0435\u0445" : "\u{1F5D1} \u0423\u0434\u0430\u043B\u0435\u043D\u043E \u0443 \u0441\u0435\u0431\u044F");
      return true;
    } catch (error) {
      UI.showToast("\u274C " + ((error == null ? void 0 : error.message) || "\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0443\u0434\u0430\u043B\u0438\u0442\u044C"));
      return false;
    }
  },
  async applyRemoteDelete(chatId, messageId, senderPeerId) {
    if (!chatId || !messageId || !senderPeerId) return false;
    const messages = await Storage.getMessages(chatId, 500);
    const msg = messages.find(
      (item) => item.messageId === messageId && !item.out && item.sender === senderPeerId
    );
    if (!msg) return false;
    await Storage.deleteMessage(chatId, msg);
    document.querySelectorAll(".message").forEach((node) => {
      if (node.dataset.messageId === messageId) node.remove();
    });
    UI.showToast("\u{1F5D1} \u0421\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u0435 \u0443\u0434\u0430\u043B\u0435\u043D\u043E \u043E\u0442\u043F\u0440\u0430\u0432\u0438\u0442\u0435\u043B\u0435\u043C");
    return true;
  },
  // Безопасное заполнение bubble (только через DOM API)
  _fillBubble(bubble, msg) {
    const url = msg.blobUrl || null;
    switch (msg.type) {
      case "image":
        if (url) {
          const img = document.createElement("img");
          img.className = "msg-image";
          img.src = url;
          img.loading = "lazy";
          img.alt = "\u0424\u043E\u0442\u043E";
          img.addEventListener("click", () => UiMedia.openImage(url));
          bubble.appendChild(img);
        } else {
          this._fillStoredMediaPlaceholder(bubble, msg, "\u{1F4F7} \u0424\u043E\u0442\u043E");
        }
        break;
      case "video":
        if (url) {
          const video = document.createElement("video");
          video.className = "msg-video";
          video.src = url;
          video.controls = true;
          video.playsInline = true;
          bubble.appendChild(video);
        } else {
          this._fillStoredMediaPlaceholder(bubble, msg, "\u{1F3A5} \u0412\u0438\u0434\u0435\u043E");
        }
        break;
      case "voice": {
        const wrap = document.createElement("div");
        wrap.className = "msg-audio";
        const playBtn = document.createElement("span");
        playBtn.className = "audio-play-btn";
        playBtn.textContent = "\u25B6\uFE0F";
        const waveDiv = document.createElement("div");
        waveDiv.className = "audio-waveform";
        waveDiv.innerHTML = this._waveform();
        const dur = document.createElement("span");
        dur.className = "audio-duration";
        dur.textContent = this._durStr(msg.duration);
        wrap.appendChild(playBtn);
        wrap.appendChild(waveDiv);
        wrap.appendChild(dur);
        if (url) {
          wrap.style.cursor = "pointer";
          wrap.addEventListener("click", () => UiMedia.playAudio(url, wrap));
        } else if (msg.mediaId) {
          wrap.style.cursor = "pointer";
          wrap.addEventListener("click", async () => {
            const loadedUrl = await this._loadStoredMediaUrl(msg);
            if (loadedUrl) UiMedia.playAudio(loadedUrl, wrap);
          });
        }
        bubble.appendChild(wrap);
        break;
      }
      case "circle":
        if (url) {
          const video = document.createElement("video");
          video.className = "msg-circle";
          video.src = url;
          video.loop = true;
          video.playsInline = true;
          video.addEventListener("click", () => video.paused ? video.play() : video.pause());
          bubble.appendChild(video);
        } else {
          this._fillStoredMediaPlaceholder(bubble, msg, "\u2B55 \u041A\u0440\u0443\u0436\u043E\u0447\u0435\u043A");
        }
        break;
      case "file": {
        const wrap = document.createElement("div");
        wrap.className = "msg-file";
        const icon = document.createElement("span");
        icon.className = "msg-file-icon";
        icon.textContent = "\u{1F4C1}";
        const info = document.createElement("div");
        info.className = "msg-file-info";
        const fname = document.createElement("div");
        fname.className = "msg-file-name";
        fname.textContent = msg.fileName || "\u0424\u0430\u0439\u043B";
        const fsize = document.createElement("div");
        fsize.className = "msg-file-size";
        fsize.textContent = msg.fileSize ? MediaManager._formatSize(msg.fileSize) : "";
        info.appendChild(fname);
        info.appendChild(fsize);
        const arrow = document.createElement("span");
        arrow.textContent = "\u2B07\uFE0F";
        wrap.appendChild(icon);
        wrap.appendChild(info);
        wrap.appendChild(arrow);
        if (url) {
          wrap.style.cursor = "pointer";
          wrap.addEventListener("click", () => UiMedia.downloadFile(url, msg.fileName || "file", msg.mime || ""));
        } else if (msg.mediaId) {
          wrap.style.cursor = "pointer";
          wrap.addEventListener("click", async () => {
            const loadedUrl = await this._loadStoredMediaUrl(msg);
            if (loadedUrl) {
              UiMedia.downloadFile(loadedUrl, msg.fileName || "file", msg.mime || "");
            }
          });
        }
        bubble.appendChild(wrap);
        break;
      }
      default:
        this._fillRichText(bubble, msg.text || "");
        break;
    }
  },
  // ─── Утилиты ─────────────────────────────────────────────────
  _fillStoredMediaPlaceholder(bubble, msg, label) {
    bubble.textContent = label;
    if (!msg.mediaId) return;
    bubble.style.cursor = "pointer";
    bubble.title = "\u041E\u0442\u043A\u0440\u044B\u0442\u044C \u0438\u0437 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0430";
    bubble.addEventListener("click", async () => {
      const url = await this._loadStoredMediaUrl(msg);
      if (!url) return;
      if (msg.type === "image") UiMedia.openImage(url);
      else if (msg.type === "video" || msg.type === "circle") UiMedia.openVideo(url);
      else if (msg.type === "voice") UiMedia.playAudio(url, bubble);
      else if (msg.type === "file") UiMedia.downloadFile(url, msg.fileName || "file", msg.mime || "");
    });
  },
  async _loadStoredMediaUrl(msg) {
    if (msg.blobUrl) return msg.blobUrl;
    if (!msg.mediaId) {
      UI.showToast("\u0424\u0430\u0439\u043B \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D \u0432 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435");
      return null;
    }
    const item = await Storage.getMedia(msg.mediaId);
    if (!(item == null ? void 0 : item.blob)) {
      UI.showToast("\u0424\u0430\u0439\u043B \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D \u0432 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435");
      return null;
    }
    msg.blobUrl = this._createBlobUrl(item.blob);
    msg.mime = item.blob.type || item.type || msg.mime || "";
    return msg.blobUrl;
  },
  _fillRichText(root, text) {
    const source = String(text || "");
    const tokenRe = /(\|\|[\s\S]+?\|\|)|(\[([^\]\n]{1,80})\]\((https?:\/\/[^\s)]+)\))|(https?:\/\/[^\s<>()"]+)/gi;
    let pos = 0;
    let match;
    while ((match = tokenRe.exec(source)) !== null) {
      if (match.index > pos) {
        root.appendChild(document.createTextNode(source.slice(pos, match.index)));
      }
      const raw = match[0];
      if (raw.startsWith("||") && raw.endsWith("||")) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "msg-spoiler";
        btn.textContent = "\u041F\u043E\u043A\u0430\u0437\u0430\u0442\u044C";
        const hidden = raw.slice(2, -2);
        btn.addEventListener("click", () => {
          btn.textContent = hidden;
          btn.classList.add("revealed");
        }, { once: true });
        root.appendChild(btn);
      } else {
        const label = match[3] || raw;
        const href = match[4] || raw;
        const safe = UiMedia._safeUrl(href);
        if (safe) {
          const a = document.createElement("a");
          a.className = "msg-link";
          a.href = safe;
          a.textContent = label;
          a.rel = "noopener noreferrer";
          a.target = "_blank";
          a.addEventListener("click", (e) => {
            e.preventDefault();
            UiMedia.openLink(safe);
          });
          root.appendChild(a);
        } else {
          root.appendChild(document.createTextNode(raw));
        }
      }
      pos = match.index + raw.length;
    }
    if (pos < source.length) {
      root.appendChild(document.createTextNode(source.slice(pos)));
    }
  },
  _waveform() {
    return Array.from({ length: 20 }, () => {
      const h = 4 + Math.floor(Math.random() * 18);
      return '<span style="height:'.concat(h, 'px"></span>');
    }).join("");
  },
  _durStr(sec) {
    if (!sec && sec !== 0) return "0:00";
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return "".concat(m, ":").concat(String(s).padStart(2, "0"));
  },
  _statusIcon(s) {
    return { sending: "\u23F3", sent: "\u2713", received: "\u2713\u2713", error: "\u274C" }[s] || "";
  },
  _ensureLocalId(msg) {
    if (!msg.localId) {
      this._localSeq++;
      msg.localId = "m_" + Date.now().toString(36) + "_" + this._localSeq.toString(36);
    }
    return msg.localId;
  },
  _updateMsgStatus(msg, status) {
    if (!msg) return;
    msg.status = status;
    if (!msg.localId) return;
    const nodes = document.querySelectorAll(".message");
    for (const node of nodes) {
      if (node.dataset.localMsgId === msg.localId) {
        const st = node.querySelector(".msg-status");
        if (st) st.textContent = " " + this._statusIcon(status);
        break;
      }
    }
  },
  _setComposerBusy(busy) {
    ["message-input", "btn-send", "btn-voice"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.disabled = !!busy;
    });
    document.querySelectorAll(".media-btn, #media-menu button").forEach((el) => {
      el.disabled = !!busy;
    });
  },
  _mediaLabel(type, duration, name) {
    const map = {
      image: "\u{1F4F7} \u0424\u043E\u0442\u043E",
      video: "\u{1F3A5} \u0412\u0438\u0434\u0435\u043E",
      voice: "\u{1F3A4} " + this._durStr(duration),
      circle: "\u2B55 \u041A\u0440\u0443\u0436\u043E\u0447\u0435\u043A",
      file: "\u{1F4C1} " + (name || "\u0424\u0430\u0439\u043B")
    };
    return map[type] || type;
  },
  _toggleSendVoice(showSend) {
    var _a, _b;
    (_a = document.getElementById("btn-send")) == null ? void 0 : _a.classList.toggle("hidden", !showSend);
    (_b = document.getElementById("btn-voice")) == null ? void 0 : _b.classList.toggle("hidden", showSend);
  },
  _updateLastMsg(id, isGroup, msg) {
    if (isGroup && UI.groups[id]) {
      UI.groups[id].lastMsg = msg;
      UI.renderGroups();
    } else if (!isGroup && UI.contacts[id]) {
      UI.contacts[id].lastMsg = msg;
      UI.renderContacts();
    }
  },
  _scrollBottom() {
    const c = document.getElementById("messages-container");
    if (c) requestAnimationFrame(() => {
      c.scrollTop = c.scrollHeight;
    });
  }
};
