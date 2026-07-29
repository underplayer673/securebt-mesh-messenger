"use strict";
const InternetManager = {
  enabled: false,
  betaEnabled: false,
  ws: null,
  peers: {},
  pendingPackets: {},
  pendingIce: {},
  callPendingIce: {},
  DEFAULT_SIGNALING_SERVER: "wss://socketsbay.com/wss/v2/1/demo/",
  SIGNALING_SERVER: "wss://socketsbay.com/wss/v2/1/demo/",
  reconnectTimer: null,
  connectTimer: null,
  healthTimer: null,
  reconnectAttempt: 0,
  maxReconnectAttempts: 6,
  connectStartedAt: 0,
  lastToastAt: 0,
  callPc: null,
  localStream: null,
  currentCallPeer: null,
  pendingVideo: false,
  _rtcConfig() {
    return {
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
    };
  },
  init() {
    window.addEventListener("offline", () => {
      if (this.enabled) {
        this._setStatus("\u041D\u0435\u0442 \u0438\u043D\u0442\u0435\u0440\u043D\u0435\u0442\u0430", "#aa3333");
        UI.showToast("\u0412\u043A\u043B\u044E\u0447\u0438\u0442\u0435 \u0438\u043D\u0442\u0435\u0440\u043D\u0435\u0442");
      }
    });
    window.addEventListener("online", () => {
      if (this.enabled) this.connectSignaling();
    });
    this.betaEnabled = localStorage.getItem("sbt_beta_features") === "1";
    const betaToggle = document.getElementById("toggle-beta-features");
    if (betaToggle) betaToggle.checked = this.betaEnabled;
    this._applyBetaUi();
    const saved = localStorage.getItem("sbt_internet");
    this.SIGNALING_SERVER = localStorage.getItem("sbt_signal_server") || this.DEFAULT_SIGNALING_SERVER;
    const serverInput = document.getElementById("internet-signal-server");
    if (serverInput) serverInput.value = this.SIGNALING_SERVER;
    if (this.betaEnabled && saved === "1") {
      const t = document.getElementById("toggle-internet");
      if (t) t.checked = true;
      this.setEnabled(true);
    } else if (!this.betaEnabled) {
      localStorage.setItem("sbt_internet", "0");
    }
  },
  _applyBetaUi() {
    const section = document.getElementById("settings-internet-section");
    section == null ? void 0 : section.classList.toggle("hidden", !this.betaEnabled);
  },
  setBetaEnabled(val) {
    this.betaEnabled = !!val;
    localStorage.setItem("sbt_beta_features", this.betaEnabled ? "1" : "0");
    this._applyBetaUi();
    if (!this.betaEnabled) {
      const internetToggle = document.getElementById("toggle-internet");
      if (internetToggle) internetToggle.checked = false;
      this.setEnabled(false);
      return;
    }
    UI.showToast("\u26A0\uFE0F \u0411\u0435\u0442\u0430: \u0438\u043D\u0442\u0435\u0440\u043D\u0435\u0442-\u0440\u0435\u0436\u0438\u043C\u0443 \u043D\u0443\u0436\u0435\u043D \u0440\u0430\u0431\u043E\u0447\u0438\u0439 wss:// signaling-\u0441\u0435\u0440\u0432\u0435\u0440");
  },
  _setStatus(text, color) {
    const status = document.getElementById("internet-status");
    if (status) {
      status.textContent = text;
      status.style.background = color;
    }
  },
  _toast(message, minGap = 6e3) {
    const now = Date.now();
    if (now - this.lastToastAt < minGap) return;
    this.lastToastAt = now;
    UI.showToast(message);
  },
  setSignalServer(url) {
    const clean = String(url || "").trim();
    if (!/^wss:\/\/[^ ]+$/i.test(clean)) {
      UI.showToast("\u041D\u0443\u0436\u0435\u043D wss:// signaling \u0441\u0435\u0440\u0432\u0435\u0440");
      return;
    }
    this.SIGNALING_SERVER = clean;
    localStorage.setItem("sbt_signal_server", clean);
    UI.showToast("Signaling \u0441\u043E\u0445\u0440\u0430\u043D\u0451\u043D");
    if (this.enabled) this.connectSignaling();
  },
  setEnabled(val) {
    if (val && !this.betaEnabled) {
      const toggle = document.getElementById("toggle-internet");
      if (toggle) toggle.checked = false;
      UI.showToast("\u0421\u043D\u0430\u0447\u0430\u043B\u0430 \u0432\u043A\u043B\u044E\u0447\u0438\u0442\u0435 \xAB\u0411\u0435\u0442\u0430-\u0444\u0443\u043D\u043A\u0446\u0438\u0438\xBB");
      return;
    }
    this.enabled = !!val;
    localStorage.setItem("sbt_internet", this.enabled ? "1" : "0");
    const status = document.getElementById("internet-status");
    if (status) {
      status.textContent = this.enabled ? "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435..." : "\u041E\u0444\u0444\u043B\u0430\u0439\u043D";
      status.style.background = this.enabled ? "#aaaa00" : "#555";
    }
    if (this.enabled) {
      if (navigator.onLine === false) {
        this._setStatus("\u041D\u0435\u0442 \u0438\u043D\u0442\u0435\u0440\u043D\u0435\u0442\u0430", "#aa3333");
        this._toast("\u0412\u043A\u043B\u044E\u0447\u0438\u0442\u0435 \u0438\u043D\u0442\u0435\u0440\u043D\u0435\u0442", 1e3);
        return;
      }
      this.reconnectAttempt = 0;
      this.connectSignaling();
    } else {
      this.disconnectAll();
    }
  },
  connectSignaling() {
    if (!this.enabled) return;
    if (navigator.onLine === false) {
      this._setStatus("\u041D\u0435\u0442 \u0438\u043D\u0442\u0435\u0440\u043D\u0435\u0442\u0430", "#aa3333");
      this._toast("\u0412\u043A\u043B\u044E\u0447\u0438\u0442\u0435 \u0438\u043D\u0442\u0435\u0440\u043D\u0435\u0442", 1e3);
      return;
    }
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
    }
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.connectTimer);
    this.connectStartedAt = Date.now();
    try {
      if (typeof WebSocket === "undefined") {
        throw new Error("WebSocket unavailable");
      }
      this._setStatus("\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435 \u043A signaling...", "#aaaa00");
      this.ws = new WebSocket(this.SIGNALING_SERVER);
      this.connectTimer = setTimeout(() => {
        if (this.ws && this.ws.readyState !== 1) {
          this._setStatus("Signaling \u043D\u0435 \u043E\u0442\u0432\u0435\u0447\u0430\u0435\u0442", "#aa3333");
          try {
            this.ws.close();
          } catch (_) {
          }
        }
      }, 12e3);
      this.ws.onopen = () => {
        clearTimeout(this.connectTimer);
        this.reconnectAttempt = 0;
        this._setStatus("\u041E\u043D\u043B\u0430\u0439\u043D (P2P best-effort)", "#00aa00");
        this.ws.send(JSON.stringify({ type: "HELLO", id: App.myId }));
        this._startHealth();
        this.connectKnownPeers();
      };
      this.ws.onmessage = async (e) => {
        try {
          const msg = JSON.parse(e.data);
          if (!msg || msg.src === App.myId || msg.target !== App.myId) return;
          if (["OFFER", "ANSWER", "CANDIDATE"].includes(msg.type) && !await this._verifySignal(msg)) return;
          if (msg.type === "OFFER") await this.handleOffer(msg);
          if (msg.type === "ANSWER") await this.handleAnswer(msg);
          if (msg.type === "CANDIDATE") await this.handleCandidate(msg);
          if (msg.type === "RELAY_PACKET") await this.handleRelayPacket(msg);
        } catch (err) {
          console.warn("Internet signaling message error:", err);
        }
      };
      this.ws.onerror = () => {
        this._setStatus("\u041E\u0448\u0438\u0431\u043A\u0430 signaling", "#aa3333");
        this._toast("\u0418\u043D\u0442\u0435\u0440\u043D\u0435\u0442-\u0440\u0435\u0436\u0438\u043C: \u043F\u0440\u043E\u0432\u0435\u0440\u044C \u0441\u0435\u0442\u044C \u0438\u043B\u0438 signaling \u0441\u0435\u0440\u0432\u0435\u0440");
      };
      this.ws.onclose = () => {
        clearTimeout(this.connectTimer);
        this._stopHealth();
        if (this.enabled) this._scheduleReconnect();
      };
    } catch (e) {
      console.warn("WS error", e);
      this._setStatus("\u041D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u043D\u043E", "#aa3333");
      this._scheduleReconnect();
    }
  },
  _scheduleReconnect() {
    if (!this.enabled || navigator.onLine === false) return;
    clearTimeout(this.reconnectTimer);
    if (this.reconnectAttempt >= this.maxReconnectAttempts) {
      this._setStatus("Signaling \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D", "#aa3333");
      this._toast("\u0418\u043D\u0442\u0435\u0440\u043D\u0435\u0442-\u0440\u0435\u0436\u0438\u043C \u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D: \u043D\u0443\u0436\u0435\u043D \u0440\u0430\u0431\u043E\u0447\u0438\u0439 wss:// signaling \u0441\u0435\u0440\u0432\u0435\u0440", 1e3);
      return;
    }
    this.reconnectAttempt++;
    const delay = Math.min(6e4, 2e3 * Math.pow(2, this.reconnectAttempt - 1));
    this._setStatus(
      "\u041F\u0435\u0440\u0435\u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435 \u0447\u0435\u0440\u0435\u0437 ".concat(Math.ceil(delay / 1e3), "\u0441 (").concat(this.reconnectAttempt, "/").concat(this.maxReconnectAttempts, ")"),
      "#aaaa00"
    );
    this.reconnectTimer = setTimeout(() => this.connectSignaling(), delay);
  },
  _startHealth() {
    this._stopHealth();
    this.healthTimer = setInterval(() => {
      if (!this.enabled) return;
      if (!this.ws || this.ws.readyState !== 1) {
        this._scheduleReconnect();
        return;
      }
      try {
        this.ws.send(JSON.stringify({ type: "PING", src: App.myId, ts: Date.now() }));
      } catch (_) {
        try {
          this.ws.close();
        } catch (e) {
        }
      }
    }, 3e4);
  },
  _stopHealth() {
    if (this.healthTimer) clearInterval(this.healthTimer);
    this.healthTimer = null;
  },
  async initiateConnection(peerId) {
    if (!this.enabled || !this.ws || this.ws.readyState !== 1) return;
    if (this.peers[peerId]) return;
    const pc = new RTCPeerConnection(this._rtcConfig());
    this.peers[peerId] = { pc, channel: null };
    this._watchPeer(peerId, pc);
    pc.onicecandidate = async (e) => {
      var _a;
      if (e.candidate && ((_a = this.ws) == null ? void 0 : _a.readyState) === 1) {
        this.ws.send(JSON.stringify(await this._signSignal({
          type: "CANDIDATE",
          target: peerId,
          src: App.myId,
          candidate: e.candidate
        })));
      }
    };
    const channel = pc.createDataChannel("securebt");
    this.setupChannel(peerId, channel);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    this.ws.send(JSON.stringify(await this._signSignal({
      type: "OFFER",
      target: peerId,
      src: App.myId,
      offer
    })));
  },
  async handleOffer(msg) {
    const existing = this.peers[msg.src];
    if (existing == null ? void 0 : existing.pc) {
      if (App.myId < msg.src && existing.pc.signalingState !== "closed") return;
      clearTimeout(existing.timer);
      try {
        existing.pc.close();
      } catch (_) {
      }
    }
    const pc = new RTCPeerConnection(this._rtcConfig());
    this.peers[msg.src] = { pc, channel: null };
    this._watchPeer(msg.src, pc);
    pc.onicecandidate = async (e) => {
      var _a;
      if (e.candidate && ((_a = this.ws) == null ? void 0 : _a.readyState) === 1) {
        this.ws.send(JSON.stringify(await this._signSignal({
          type: "CANDIDATE",
          target: msg.src,
          src: App.myId,
          candidate: e.candidate
        })));
      }
    };
    pc.ondatachannel = (e) => this.setupChannel(msg.src, e.channel);
    await pc.setRemoteDescription(msg.offer);
    await this.flushIce(msg.src);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    this.ws.send(JSON.stringify(await this._signSignal({
      type: "ANSWER",
      target: msg.src,
      src: App.myId,
      answer
    })));
  },
  async handleAnswer(msg) {
    if (this.peers[msg.src]) {
      await this.peers[msg.src].pc.setRemoteDescription(msg.answer);
      await this.flushIce(msg.src);
    }
  },
  async handleCandidate(msg) {
    await this.addIce(msg.src, msg.candidate);
  },
  async addIce(peerId, candidate) {
    var _a;
    if (!candidate) return;
    const pc = ((_a = this.peers[peerId]) == null ? void 0 : _a.pc) || (this.currentCallPeer === peerId ? this.callPc : null);
    if (!pc || !pc.remoteDescription) {
      if (!this.pendingIce[peerId]) this.pendingIce[peerId] = [];
      this.pendingIce[peerId].push(candidate);
      return;
    }
    try {
      await pc.addIceCandidate(candidate);
    } catch (e) {
      console.warn("ICE candidate error:", e);
    }
  },
  async flushIce(peerId) {
    const queued = this.pendingIce[peerId] || [];
    delete this.pendingIce[peerId];
    for (const candidate of queued) {
      await this.addIce(peerId, candidate);
    }
  },
  async _signSignal(msg) {
    const keys = await CryptoEngine.exportPublicKey();
    const signed = { ...msg, keys, ts: Date.now() };
    signed.sig = await CryptoEngine.signObject(signed);
    return signed;
  },
  async _verifySignal(msg) {
    var _a, _b, _c, _d;
    if (!(msg == null ? void 0 : msg.src) || !((_a = msg == null ? void 0 : msg.keys) == null ? void 0 : _a.ecdh) || !((_b = msg == null ? void 0 : msg.keys) == null ? void 0 : _b.ecdsa) || !msg.sig) return false;
    if (Math.abs(Date.now() - Number(msg.ts || 0)) > 12e4) return false;
    try {
      const derived = await CryptoEngine.peerIdFromKey(msg.keys.ecdh);
      if (derived !== msg.src || !((_d = (_c = UI.contacts) == null ? void 0 : _c[msg.src]) == null ? void 0 : _d.verified)) return false;
      const unsigned = { ...msg };
      delete unsigned.sig;
      const valid = await CryptoEngine.verifyObject(unsigned, msg.sig, msg.keys.ecdsa);
      if (!valid) return false;
      if (!CryptoEngine.publicKeys[msg.src]) {
        await CryptoEngine.importPeerKey(msg.src, msg.keys);
        await CryptoEngine.deriveSecret(msg.src);
      }
      return true;
    } catch (e) {
      console.warn("Signal verification failed:", e);
      return false;
    }
  },
  _watchPeer(peerId, pc) {
    const entry = this.peers[peerId];
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      var _a, _b;
      if (pc.connectionState === "connected") return;
      try {
        pc.close();
      } catch (_) {
      }
      if (((_a = this.peers[peerId]) == null ? void 0 : _a.pc) === pc) delete this.peers[peerId];
      if (this.enabled && ((_b = this.ws) == null ? void 0 : _b.readyState) === 1 && App.myId < peerId) {
        setTimeout(() => this.initiateConnection(peerId).catch(() => {
        }), 1500);
      }
    }, 2e4);
    pc.onconnectionstatechange = () => {
      var _a, _b, _c;
      if (pc.connectionState === "connected") {
        clearTimeout((_a = this.peers[peerId]) == null ? void 0 : _a.timer);
      } else if (["failed", "closed"].includes(pc.connectionState)) {
        clearTimeout((_b = this.peers[peerId]) == null ? void 0 : _b.timer);
        if (((_c = this.peers[peerId]) == null ? void 0 : _c.pc) === pc) delete this.peers[peerId];
      }
    };
  },
  setupChannel(peerId, channel) {
    if (!this.peers[peerId]) this.peers[peerId] = { pc: null, channel: null };
    this.peers[peerId].channel = channel;
    channel.onopen = async () => {
      var _a, _b, _c, _d;
      this._setStatus("P2P \u043E\u043D\u043B\u0430\u0439\u043D", "#00aa00");
      UI.showToast("\u{1F310} WebRTC: " + peerId.slice(0, 6));
      try {
        if (window.CryptoEngine) {
          const keys = await CryptoEngine.exportPublicKey();
          const announce = MeshRouter.createPacket("NODE_ANNOUNCE", {
            nodeId: App.myId,
            name: App.displayName,
            avatar: App.avatar || null,
            keys
          });
          this.sendRaw(peerId, announce);
        }
      } catch (e) {
      }
      const pending = this.pendingPackets[peerId] || [];
      delete this.pendingPackets[peerId];
      pending.forEach((packet) => {
        try {
          channel.send(JSON.stringify(packet));
        } catch (_) {
        }
      });
      if ((_b = (_a = UI.contacts) == null ? void 0 : _a[peerId]) == null ? void 0 : _b.verified) {
        MeshRouter.addNeighbor(peerId, peerId + "_webrtc");
      }
      if (((_d = (_c = UI.contacts) == null ? void 0 : _c[peerId]) == null ? void 0 : _d.verified) && typeof GroupChat !== "undefined") {
        GroupChat.sendPendingInvitesTo(peerId).catch(() => {
        });
      }
      if (typeof BT !== "undefined") BT._flushPendingDeletes().catch(() => {
      });
    };
    channel.onmessage = async (e) => {
      var _a;
      try {
        const packet = JSON.parse(e.data);
        if (((_a = packet.type) == null ? void 0 : _a.startsWith("CALL_")) && packet.type !== "CALL_SIGNAL") {
          console.warn("Rejected unauthenticated call signal");
          return;
        }
        const forMe = MeshRouter.receivePacket(packet, peerId + "_webrtc");
        if (forMe && typeof BT !== "undefined") BT._processPacket(forMe, peerId + "_webrtc");
      } catch (err) {
      }
    };
    channel.onclose = () => {
      var _a, _b;
      if (((_a = this.peers[peerId]) == null ? void 0 : _a.channel) === channel) {
        delete this.peers[peerId];
        MeshRouter.removeNeighbor(peerId);
      }
      if (this.enabled && ((_b = this.ws) == null ? void 0 : _b.readyState) === 1) {
        this._setStatus("\u041E\u043D\u043B\u0430\u0439\u043D (P2P best-effort)", "#00aa00");
      }
    };
  },
  sendRaw(peerId, packet) {
    var _a, _b;
    const p = this.peers[peerId];
    if (p && ((_a = p.channel) == null ? void 0 : _a.readyState) === "open") {
      p.channel.send(JSON.stringify(packet));
      return true;
    }
    if (((_b = this.ws) == null ? void 0 : _b.readyState) === 1) {
      try {
        this.ws.send(JSON.stringify({
          type: "RELAY_PACKET",
          target: peerId,
          src: App.myId,
          packet
        }));
        return true;
      } catch (_) {
      }
    }
    if (!this.pendingPackets[peerId]) this.pendingPackets[peerId] = [];
    this.pendingPackets[peerId].push(packet);
    if (this.pendingPackets[peerId].length > 50) {
      this.pendingPackets[peerId].splice(0, this.pendingPackets[peerId].length - 50);
    }
    if (!this.peers[peerId]) {
      this.initiateConnection(peerId);
    }
    return true;
  },
  connectKnownPeers() {
    if (!this.enabled) return;
    Object.values(UI.contacts || {}).filter((c) => (c == null ? void 0 : c.peerId) && c.verified && App.myId < c.peerId).forEach((c) => this.initiateConnection(c.peerId).catch(() => {
    }));
  },
  async sendCallSignal(peerId, msg) {
    var _a;
    if (!((_a = CryptoEngine.sharedSecrets) == null ? void 0 : _a[peerId])) return false;
    try {
      const payload = await CryptoEngine.encrypt(
        peerId,
        JSON.stringify(msg),
        false
      );
      return await MeshRouter.sendViaMesh(
        "CALL_SIGNAL",
        { payload },
        peerId
      );
    } catch (e) {
      console.warn("Call signal failed:", e);
      return false;
    }
  },
  broadcastRaw(packet, excludeDeviceId = null) {
    var _a;
    let sent = false;
    for (const pid in this.peers) {
      if (excludeDeviceId === pid + "_webrtc" || excludeDeviceId === pid + "_relay") continue;
      if (this.sendRaw(pid, packet)) sent = true;
    }
    if (((_a = this.ws) == null ? void 0 : _a.readyState) === 1 && typeof UI !== "undefined") {
      Object.values(UI.contacts || {}).filter((c) => (c == null ? void 0 : c.peerId) && c.verified).forEach((c) => {
        if (excludeDeviceId === c.peerId + "_webrtc" || excludeDeviceId === c.peerId + "_relay") return;
        try {
          this.ws.send(JSON.stringify({
            type: "RELAY_PACKET",
            target: c.peerId,
            src: App.myId,
            packet
          }));
          sent = true;
        } catch (_) {
        }
      });
    }
    return sent;
  },
  async handleRelayPacket(msg) {
    const packet = msg.packet;
    if (!packet || packet.src !== msg.src) return;
    const forMe = MeshRouter.receivePacket(packet, msg.src + "_relay");
    if (forMe && typeof BT !== "undefined") {
      await BT._processPacket(forMe, msg.src + "_relay");
    }
  },
  disconnectAll() {
    var _a;
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.connectTimer);
    this._stopHealth();
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
    }
    for (const pid in this.peers) {
      try {
        (_a = this.peers[pid].pc) == null ? void 0 : _a.close();
      } catch (_) {
      }
    }
    this.ws = null;
    this.peers = {};
    this.pendingPackets = {};
    this.pendingIce = {};
    this.callPendingIce = {};
    this.endCall(false);
  },
  // ─── Звонки (A/V) ───────────────────────────────────────────────
  async startCall(peerId, isVideo) {
    var _a;
    if (!this.enabled) {
      UI.showToast("\u0412\u043A\u043B\u044E\u0447\u0438 \u0438\u043D\u0442\u0435\u0440\u043D\u0435\u0442 \u0434\u043B\u044F \u0437\u0432\u043E\u043D\u043A\u0430");
      return;
    }
    this.currentCallPeer = peerId;
    UI.showScreen("screen-call");
    const st = document.getElementById("call-status");
    if (st) st.textContent = "\u0417\u0432\u043E\u043D\u043E\u043A...";
    (_a = document.getElementById("btn-accept-call")) == null ? void 0 : _a.classList.add("hidden");
    try {
      this.localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: isVideo });
      const locVid = document.getElementById("call-local-video");
      if (locVid) locVid.srcObject = this.localStream;
      this.callPc = new RTCPeerConnection(this._rtcConfig());
      this.localStream.getTracks().forEach((t) => this.callPc.addTrack(t, this.localStream));
      this.callPc.ontrack = (e) => {
        const remVid = document.getElementById("call-remote-video");
        if (remVid) remVid.srcObject = e.streams[0];
      };
      this.callPc.onicecandidate = (e) => {
        if (e.candidate) this.sendCallSignal(peerId, { type: "CALL_ICE", candidate: e.candidate });
      };
      const offer = await this.callPc.createOffer();
      await this.callPc.setLocalDescription(offer);
      await this.sendCallSignal(peerId, { type: "CALL_OFFER", offer, isVideo });
    } catch (e) {
      UI.showToast("\u274C \u041E\u0448\u0438\u0431\u043A\u0430 \u043A\u0430\u043C\u0435\u0440\u044B/\u043C\u0438\u043A\u0440\u043E\u0444\u043E\u043D\u0430");
      this.endCall(true);
    }
  },
  async acceptCall() {
    var _a;
    (_a = document.getElementById("btn-accept-call")) == null ? void 0 : _a.classList.add("hidden");
    const st = document.getElementById("call-status");
    if (st) st.textContent = "\u0421\u043E\u0435\u0434\u0438\u043D\u0435\u043D\u0438\u0435...";
    try {
      this.localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: this.pendingVideo });
      const locVid = document.getElementById("call-local-video");
      if (locVid) locVid.srcObject = this.localStream;
      this.localStream.getTracks().forEach((t) => this.callPc.addTrack(t, this.localStream));
      const answer = await this.callPc.createAnswer();
      await this.callPc.setLocalDescription(answer);
      await this.sendCallSignal(this.currentCallPeer, { type: "CALL_ANSWER", answer });
      await this.flushCallIce(this.currentCallPeer);
      if (st) st.textContent = "\u0412 \u0440\u0430\u0437\u0433\u043E\u0432\u043E\u0440\u0435";
    } catch (e) {
      UI.showToast("\u274C \u041E\u0448\u0438\u0431\u043A\u0430 \u0434\u043E\u0441\u0442\u0443\u043F\u0430 \u043A \u043C\u0435\u0434\u0438\u0430");
      this.endCall(true);
    }
  },
  endCall(notifyRemote = true) {
    if (notifyRemote && this.currentCallPeer) {
      this.sendCallSignal(this.currentCallPeer, { type: "CALL_END" });
    }
    if (this.localStream) {
      this.localStream.getTracks().forEach((t) => t.stop());
      this.localStream = null;
    }
    if (this.callPc) {
      this.callPc.close();
      this.callPc = null;
    }
    this.callPendingIce = {};
    this.currentCallPeer = null;
    const locVid = document.getElementById("call-local-video");
    const remVid = document.getElementById("call-remote-video");
    if (locVid) locVid.srcObject = null;
    if (remVid) remVid.srcObject = null;
    if (typeof UI !== "undefined") UI.showScreen("screen-chat");
  },
  async handleCallMsg(peerId, msg) {
    var _a;
    if (msg.type === "CALL_OFFER") {
      this.currentCallPeer = peerId;
      UI.showScreen("screen-call");
      const st = document.getElementById("call-status");
      if (st) st.textContent = "\u0412\u0445\u043E\u0434\u044F\u0449\u0438\u0439 \u0437\u0432\u043E\u043D\u043E\u043A...";
      (_a = document.getElementById("btn-accept-call")) == null ? void 0 : _a.classList.remove("hidden");
      this.callPc = new RTCPeerConnection(this._rtcConfig());
      this.callPc.ontrack = (e) => {
        const remVid = document.getElementById("call-remote-video");
        if (remVid) remVid.srcObject = e.streams[0];
      };
      this.callPc.onicecandidate = (e) => {
        if (e.candidate) this.sendCallSignal(peerId, { type: "CALL_ICE", candidate: e.candidate });
      };
      await this.callPc.setRemoteDescription(msg.offer);
      await this.flushCallIce(peerId);
      this.pendingVideo = msg.isVideo;
    }
    if (msg.type === "CALL_ANSWER" && this.callPc) {
      const st = document.getElementById("call-status");
      if (st) st.textContent = "\u0412 \u0440\u0430\u0437\u0433\u043E\u0432\u043E\u0440\u0435";
      await this.callPc.setRemoteDescription(msg.answer);
      await this.flushCallIce(peerId);
    }
    if (msg.type === "CALL_ICE" && this.callPc) {
      await this.addCallIce(peerId, msg.candidate);
    }
    if (msg.type === "CALL_END") {
      UI.showToast("\u{1F4F4} \u0417\u0432\u043E\u043D\u043E\u043A \u0437\u0430\u0432\u0435\u0440\u0448\u0435\u043D");
      this.endCall(false);
    }
  },
  async addCallIce(peerId, candidate) {
    if (!candidate || !this.callPc) return;
    if (!this.callPc.remoteDescription) {
      if (!this.callPendingIce[peerId]) this.callPendingIce[peerId] = [];
      this.callPendingIce[peerId].push(candidate);
      return;
    }
    try {
      await this.callPc.addIceCandidate(candidate);
    } catch (e) {
      console.warn("Call ICE candidate error:", e);
    }
  },
  async flushCallIce(peerId) {
    const queued = this.callPendingIce[peerId] || [];
    delete this.callPendingIce[peerId];
    for (const candidate of queued) {
      await this.addCallIce(peerId, candidate);
    }
  }
};
window.InternetManager = InternetManager;
