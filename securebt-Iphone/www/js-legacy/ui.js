"use strict";
const UI = {
  contacts: {},
  groups: {},
  unread: {},
  // ─── Экраны ──────────────────────────────────────────────────
  showScreen(id) {
    document.querySelectorAll(".screen").forEach((s) => {
      s.classList.remove("active");
    });
    const el = document.getElementById(id);
    if (el) el.classList.add("active");
  },
  switchTab(tab) {
    document.querySelectorAll(".tab").forEach((t) => {
      t.classList.toggle("active", t.dataset.tab === tab);
    });
    document.querySelectorAll(".tab-content").forEach((c) => {
      c.classList.remove("active");
    });
    const content = document.getElementById("tab-" + tab);
    if (content) content.classList.add("active");
  },
  // ─── Контакты ────────────────────────────────────────────────
  // conn содержит: { peerId, name, verified, deviceId? device? }
  addContact(conn) {
    var _a, _b, _c;
    if (!(conn == null ? void 0 : conn.peerId)) return;
    const deviceId = conn.deviceId || ((_a = conn.device) == null ? void 0 : _a.id) || conn.peerId;
    const existing = this.contacts[conn.peerId] || {};
    this.contacts[conn.peerId] = {
      peerId: conn.peerId,
      deviceId,
      name: conn.name || existing.name || "\u041A\u043E\u043D\u0442\u0430\u043A\u0442",
      verified: !!conn.verified,
      online: true,
      lastMsg: existing.lastMsg || null,
      avatar: conn.avatar || existing.avatar || null
    };
    this.unread[conn.peerId] = this.unread[conn.peerId] || 0;
    this.renderContacts();
    if (typeof ChatUI !== "undefined" && ((_b = ChatUI.currentChat) == null ? void 0 : _b.id) === conn.peerId && !((_c = ChatUI.currentChat) == null ? void 0 : _c.isGroup)) {
      const nameEl = document.getElementById("chat-peer-name");
      const avatarEl = document.getElementById("chat-avatar");
      if (nameEl) nameEl.textContent = this.contacts[conn.peerId].name;
      if (avatarEl) this._fillAvatar(avatarEl, this.contacts[conn.peerId]);
    }
    Storage.saveContact(this.contacts[conn.peerId]);
    if (conn.verified && typeof InternetManager !== "undefined" && InternetManager.enabled) {
      InternetManager.initiateConnection(conn.peerId).catch(() => {
      });
    }
  },
  renderContacts() {
    const list = document.getElementById("contacts-list");
    if (!list) return;
    const ids = Object.keys(this.contacts);
    if (!ids.length) {
      list.innerHTML = '\n                <div class="empty-state">\n                    <div class="empty-icon">\u{1F4E1}</div>\n                    <p>\u041D\u0435\u0442 \u043A\u043E\u043D\u0442\u0430\u043A\u0442\u043E\u0432</p>\n                    <small>\u041F\u0435\u0440\u0435\u0439\u0434\u0438 \u0432 "\u0421\u0435\u0442\u044C" \u0434\u043B\u044F \u043F\u043E\u0438\u0441\u043A\u0430</small>\n                </div>';
      return;
    }
    list.innerHTML = "";
    ids.forEach((peerId) => {
      const c = this.contacts[peerId];
      if (!c) return;
      const item = this._createContactItem(c);
      list.appendChild(item);
    });
  },
  _createContactItem(c) {
    const item = document.createElement("div");
    item.className = "contact-item";
    const avatar = document.createElement("div");
    avatar.className = "avatar" + (c.online ? "" : " offline");
    this._fillAvatar(avatar, c);
    if (!c.verified) {
      const badge = document.createElement("span");
      badge.style.cssText = "position:absolute;top:-2px;right:-2px;font-size:10px";
      badge.textContent = "\u26A0\uFE0F";
      avatar.style.position = "relative";
      avatar.appendChild(badge);
    }
    const info = document.createElement("div");
    info.className = "item-info";
    const name = document.createElement("div");
    name.className = "item-name";
    name.textContent = c.name || "\u041A\u043E\u043D\u0442\u0430\u043A\u0442";
    const sub = document.createElement("div");
    sub.className = "item-sub";
    sub.textContent = c.lastMsg ? this._lastMsgPreview(c.lastMsg) : "\u{1F510} \u0417\u0430\u0448\u0438\u0444\u0440\u043E\u0432\u0430\u043D\u043D\u044B\u0439 \u043A\u0430\u043D\u0430\u043B";
    info.appendChild(name);
    info.appendChild(sub);
    const meta = document.createElement("div");
    meta.className = "item-meta";
    if (c.lastMsg) {
      const time = document.createElement("span");
      time.className = "item-time";
      time.textContent = this._timeStr(c.lastMsg.ts);
      meta.appendChild(time);
    }
    const unread = this.unread[c.peerId] || 0;
    if (unread > 0) {
      const badge = document.createElement("span");
      badge.className = "unread-badge";
      badge.textContent = unread > 99 ? "99+" : unread;
      meta.appendChild(badge);
    }
    item.appendChild(avatar);
    item.appendChild(info);
    item.appendChild(meta);
    item.addEventListener("click", () => {
      if (typeof ChatUI !== "undefined") {
        ChatUI.openChat(c.peerId, false);
      }
    });
    return item;
  },
  // ─── Группы ──────────────────────────────────────────────────
  addGroup(group) {
    if (!(group == null ? void 0 : group.groupId)) return;
    this.groups[group.groupId] = {
      groupId: group.groupId,
      name: group.name || "\u0413\u0440\u0443\u043F\u043F\u0430",
      members: group.members || [],
      myRole: group.myRole || "member",
      adminId: group.adminId || null,
      lastMsg: null
    };
    this.unread[group.groupId] = 0;
    this.renderGroups();
  },
  renderGroups() {
    const list = document.getElementById("groups-list");
    if (!list) return;
    const ids = Object.keys(this.groups);
    if (!ids.length) {
      list.innerHTML = '\n                <div class="empty-state">\n                    <div class="empty-icon">\u{1F465}</div>\n                    <p>\u041D\u0435\u0442 \u0433\u0440\u0443\u043F\u043F</p>\n                    <small>\u0421\u043E\u0437\u0434\u0430\u0439 \u0433\u0440\u0443\u043F\u043F\u0443 \u0438\u043B\u0438 \u043F\u043E\u043B\u0443\u0447\u0438 \u043F\u0440\u0438\u0433\u043B\u0430\u0448\u0435\u043D\u0438\u0435</small>\n                </div>';
      return;
    }
    list.innerHTML = "";
    ids.forEach((groupId) => {
      const g = this.groups[groupId];
      if (!g) return;
      const item = this._createGroupItem(g);
      list.appendChild(item);
    });
  },
  _createGroupItem(g) {
    const item = document.createElement("div");
    item.className = "group-item";
    const avatar = document.createElement("div");
    avatar.className = "avatar group-avatar";
    avatar.textContent = "\u{1F465}";
    const info = document.createElement("div");
    info.className = "item-info";
    const name = document.createElement("div");
    name.className = "item-name";
    name.textContent = g.name || "\u0413\u0440\u0443\u043F\u043F\u0430";
    const sub = document.createElement("div");
    sub.className = "item-sub";
    sub.textContent = g.lastMsg ? this._lastMsgPreview(g.lastMsg) : "".concat((g.members || []).length, " \u0443\u0447\u0430\u0441\u0442\u043D\u0438\u043A\u043E\u0432");
    info.appendChild(name);
    info.appendChild(sub);
    const meta = document.createElement("div");
    meta.className = "item-meta";
    const unread = this.unread[g.groupId] || 0;
    if (unread > 0) {
      const badge = document.createElement("span");
      badge.className = "unread-badge";
      badge.textContent = unread > 99 ? "99+" : unread;
      meta.appendChild(badge);
    }
    item.appendChild(avatar);
    item.appendChild(info);
    item.appendChild(meta);
    item.addEventListener("click", () => {
      if (typeof ChatUI !== "undefined") {
        ChatUI.openChat(g.groupId, true);
      }
    });
    return item;
  },
  _fillAvatar(el, entity) {
    el.textContent = "";
    el.style.backgroundImage = "";
    if (entity == null ? void 0 : entity.avatar) {
      el.classList.add("avatar-photo");
      el.style.backgroundImage = 'url("'.concat(entity.avatar, '")');
      return;
    }
    el.classList.remove("avatar-photo");
    el.textContent = ((entity == null ? void 0 : entity.name) || "?").slice(0, 2).toUpperCase();
  },
  // ─── Создание группы ─────────────────────────────────────────
  showCreateGroup() {
    const wrap = document.getElementById("group-members-select");
    if (!wrap) return;
    wrap.innerHTML = "";
    const contacts = Object.values(this.contacts).filter((c) => c.verified).sort((a, b) => {
      if (!!b.online !== !!a.online) return b.online ? 1 : -1;
      return (a.name || "").localeCompare(b.name || "", "ru");
    });
    if (!contacts.length) {
      const row = document.createElement("div");
      row.className = "setting-row";
      row.textContent = "\u041D\u0435\u0442 \u0432\u0435\u0440\u0438\u0444\u0438\u0446\u0438\u0440\u043E\u0432\u0430\u043D\u043D\u044B\u0445 \u043A\u043E\u043D\u0442\u0430\u043A\u0442\u043E\u0432";
      wrap.appendChild(row);
    } else {
      contacts.forEach((c) => {
        const item = document.createElement("div");
        item.className = "member-select-item";
        item.dataset.peer = c.peerId;
        item.dataset.selected = "0";
        const check = document.createElement("span");
        check.className = "member-check";
        check.textContent = "\u2B1C";
        const nameEl = document.createElement("span");
        nameEl.textContent = (c.name || c.peerId) + (c.online ? " \xB7 \u043E\u043D\u043B\u0430\u0439\u043D" : " \xB7 \u043E\u0444\u0444\u043B\u0430\u0439\u043D");
        item.appendChild(check);
        item.appendChild(nameEl);
        item.addEventListener("click", () => {
          const sel = item.dataset.selected === "1";
          item.dataset.selected = sel ? "0" : "1";
          check.textContent = sel ? "\u2B1C" : "\u2705";
        });
        wrap.appendChild(item);
      });
    }
    this.showScreen("screen-create-group");
  },
  // ─── Mesh визуализация ───────────────────────────────────────
  renderMeshVisual(nodes) {
    const wrap = document.getElementById("mesh-visual");
    if (!wrap) return;
    wrap.querySelectorAll(".mesh-node, .mesh-line").forEach(
      (el) => el.remove()
    );
    const nodeList = Object.entries(nodes).filter(
      ([id]) => id !== (typeof App !== "undefined" ? App.myId : "")
    );
    if (!nodeList.length) return;
    const cx = 100, cy = 100, r = 75;
    nodeList.forEach(([nodeId, info], i) => {
      const angle = i / nodeList.length * Math.PI * 2 - Math.PI / 2;
      const x = cx + r * Math.cos(angle);
      const y = cy + r * Math.sin(angle);
      const dx = x - cx, dy = y - cy;
      const len = Math.sqrt(dx * dx + dy * dy);
      const ang = Math.atan2(dy, dx) * 180 / Math.PI;
      const line = document.createElement("div");
      line.className = "mesh-line";
      line.style.cssText = "left:".concat(cx, "px;top:").concat(cy, "px;width:").concat(len, "px;") + "transform:rotate(".concat(ang, "deg);");
      wrap.appendChild(line);
      const node = document.createElement("div");
      node.className = "mesh-node";
      node.style.cssText = "left:".concat(x - 20, "px;top:").concat(y - 20, "px;");
      node.title = "".concat(nodeId, " \xB7 ").concat(info.hops || 0, " \u0445\u043E\u043F(\u043E\u0432)");
      const label = document.createElement("span");
      label.textContent = nodeId.slice(-2);
      node.appendChild(label);
      if (info.hops > 1) {
        const hopBadge = document.createElement("div");
        hopBadge.className = "mesh-hop-badge";
        hopBadge.textContent = info.hops + "\u{1F517}";
        node.appendChild(hopBadge);
      }
      node.addEventListener("click", () => {
        this.showToast("\u0423\u0437\u0435\u043B: ".concat(nodeId, " \xB7 ").concat(info.hops, " \u0445\u043E\u043F(\u043E\u0432)"));
      });
      wrap.appendChild(node);
    });
  },
  // ─── События ─────────────────────────────────────────────────
  onDisconnect(conn) {
    var _a;
    if (!conn) return;
    const peerId = conn.peerId;
    if (peerId && this.contacts[peerId]) {
      this.contacts[peerId].online = false;
      this.renderContacts();
    }
    if (typeof ChatUI !== "undefined" && ((_a = ChatUI.currentChat) == null ? void 0 : _a.id) === peerId) {
      const statusEl = document.getElementById("chat-peer-status");
      if (statusEl) {
        statusEl.textContent = "\u26AB \u043E\u0444\u0444\u043B\u0430\u0439\u043D";
        statusEl.style.color = "#888";
      }
    }
  },
  backFromChat() {
    if (typeof ChatUI !== "undefined") {
      ChatUI.currentChat = null;
    }
    this.showScreen("screen-main");
  },
  showChatInfo() {
    if (typeof ChatUI === "undefined") return;
    const chat = ChatUI.currentChat;
    if (!chat) return;
    if (chat.isGroup) {
      const g = this.groups[chat.id];
      if (g) {
        this.showToast(
          "\u0413\u0440\u0443\u043F\u043F\u0430: ".concat(g.name, " \xB7 ").concat(g.members.length, " \u0443\u0447.")
        );
      }
    } else {
      const c = this.contacts[chat.id];
      if (c) {
        this.showToast(
          "".concat(c.name, " \xB7 ").concat(c.verified ? "\u2705 \u0412\u0435\u0440\u0438\u0444\u0438\u0446\u0438\u0440\u043E\u0432\u0430\u043D" : "\u26A0\uFE0F \u041D\u0435\u0442")
        );
      }
    }
  },
  // ─── Toast ───────────────────────────────────────────────────
  showToast(msg, ms = 2800) {
    const t = document.getElementById("toast");
    if (!t) return;
    t.textContent = String(msg).slice(0, 100);
    t.classList.remove("hidden");
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => t.classList.add("hidden"), ms);
  },
  // ─── Утилиты ─────────────────────────────────────────────────
  _lastMsgPreview(msg) {
    if (!msg) return "";
    const icons = {
      text: "",
      image: "\u{1F4F7} ",
      video: "\u{1F3A5} ",
      voice: "\u{1F3A4} ",
      circle: "\u2B55 ",
      file: "\u{1F4C1} "
    };
    const prefix = (msg.out ? "\u27A4 " : "") + (icons[msg.type] || "");
    if (msg.type === "text") {
      return prefix + (msg.text || "").slice(0, 35);
    }
    return prefix + (msg.text || msg.type || "");
  },
  _timeStr(ts) {
    if (!ts) return "";
    const d = new Date(ts);
    const now = /* @__PURE__ */ new Date();
    if (d.toDateString() === now.toDateString()) {
      return d.toLocaleTimeString("ru", {
        hour: "2-digit",
        minute: "2-digit"
      });
    }
    return d.toLocaleDateString("ru", {
      day: "2-digit",
      month: "2-digit"
    });
  }
};
