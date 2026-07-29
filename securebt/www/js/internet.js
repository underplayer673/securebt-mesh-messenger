'use strict';

const InternetManager = {
    enabled: false,
    betaEnabled: false,
    ws: null,
    peers: {},
    pendingPackets: {},
    pendingIce: {},
    callPendingIce: {},
    DEFAULT_SIGNALING_SERVER: 'wss://socketsbay.com/wss/v2/1/demo/',
    SIGNALING_SERVER: 'wss://socketsbay.com/wss/v2/1/demo/',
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
            iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
        };
    },

    init() {
        window.addEventListener('offline', () => {
            if (this.enabled) {
                this._setStatus('Нет интернета', '#aa3333');
                UI.showToast('Включите интернет');
            }
        });
        window.addEventListener('online', () => {
            if (this.enabled) this.connectSignaling();
        });
        this.betaEnabled = localStorage.getItem('sbt_beta_features') === '1';
        const betaToggle = document.getElementById('toggle-beta-features');
        if (betaToggle) betaToggle.checked = this.betaEnabled;
        this._applyBetaUi();

        const saved = localStorage.getItem('sbt_internet');
        this.SIGNALING_SERVER = localStorage.getItem('sbt_signal_server') || this.DEFAULT_SIGNALING_SERVER;
        const serverInput = document.getElementById('internet-signal-server');
        if (serverInput) serverInput.value = this.SIGNALING_SERVER;
        if (this.betaEnabled && saved === '1') {
            const t = document.getElementById('toggle-internet');
            if (t) t.checked = true;
            this.setEnabled(true);
        } else if (!this.betaEnabled) {
            localStorage.setItem('sbt_internet', '0');
        }
    },

    _applyBetaUi() {
        const section = document.getElementById('settings-internet-section');
        section?.classList.toggle('hidden', !this.betaEnabled);
    },

    setBetaEnabled(val) {
        this.betaEnabled = !!val;
        localStorage.setItem('sbt_beta_features', this.betaEnabled ? '1' : '0');
        this._applyBetaUi();
        if (!this.betaEnabled) {
            const internetToggle = document.getElementById('toggle-internet');
            if (internetToggle) internetToggle.checked = false;
            this.setEnabled(false);
            return;
        }
        UI.showToast('⚠️ Бета: интернет-режиму нужен рабочий wss:// signaling-сервер');
    },

    _setStatus(text, color) {
        const status = document.getElementById('internet-status');
        if (status) {
            status.textContent = text;
            status.style.background = color;
        }
    },

    _toast(message, minGap = 6000) {
        const now = Date.now();
        if (now - this.lastToastAt < minGap) return;
        this.lastToastAt = now;
        UI.showToast(message);
    },

    setSignalServer(url) {
        const clean = String(url || '').trim();
        if (!/^wss:\/\/[^ ]+$/i.test(clean)) {
            UI.showToast('Нужен wss:// signaling сервер');
            return;
        }
        this.SIGNALING_SERVER = clean;
        localStorage.setItem('sbt_signal_server', clean);
        UI.showToast('Signaling сохранён');
        if (this.enabled) this.connectSignaling();
    },

    setEnabled(val) {
        if (val && !this.betaEnabled) {
            const toggle = document.getElementById('toggle-internet');
            if (toggle) toggle.checked = false;
            UI.showToast('Сначала включите «Бета-функции»');
            return;
        }
        this.enabled = !!val;
        localStorage.setItem('sbt_internet', this.enabled ? '1' : '0');
        const status = document.getElementById('internet-status');
        if (status) {
            status.textContent = this.enabled ? 'Подключение...' : 'Оффлайн';
            status.style.background = this.enabled ? '#aaaa00' : '#555';
        }
        if (this.enabled) {
            if (navigator.onLine === false) {
                this._setStatus('Нет интернета', '#aa3333');
                this._toast('Включите интернет', 1000);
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
            this._setStatus('Нет интернета', '#aa3333');
            this._toast('Включите интернет', 1000);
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
            if (typeof WebSocket === 'undefined') {
                throw new Error('WebSocket unavailable');
            }
            this._setStatus('Подключение к signaling...', '#aaaa00');
            this.ws = new WebSocket(this.SIGNALING_SERVER);
            this.connectTimer = setTimeout(() => {
                if (this.ws && this.ws.readyState !== 1) {
                    this._setStatus('Signaling не отвечает', '#aa3333');
                    try { this.ws.close(); } catch (_) {}
                }
            }, 12000);
            this.ws.onopen = () => {
                clearTimeout(this.connectTimer);
                this.reconnectAttempt = 0;
                this._setStatus('Онлайн (P2P best-effort)', '#00aa00');
                this.ws.send(JSON.stringify({ type: 'HELLO', id: App.myId }));
                this._startHealth();
                this.connectKnownPeers();
            };
            this.ws.onmessage = async (e) => {
                try {
                    const msg = JSON.parse(e.data);
                    if (!msg || msg.src === App.myId || msg.target !== App.myId) return;
                    if (['OFFER', 'ANSWER', 'CANDIDATE'].includes(msg.type) &&
                        !(await this._verifySignal(msg))) return;
                    if (msg.type === 'OFFER') await this.handleOffer(msg);
                    if (msg.type === 'ANSWER') await this.handleAnswer(msg);
                    if (msg.type === 'CANDIDATE') await this.handleCandidate(msg);
                    if (msg.type === 'RELAY_PACKET') await this.handleRelayPacket(msg);
                } catch(err) {
                    console.warn('Internet signaling message error:', err);
                }
            };
            this.ws.onerror = () => {
                this._setStatus('Ошибка signaling', '#aa3333');
                this._toast('Интернет-режим: проверь сеть или signaling сервер');
            };
            this.ws.onclose = () => {
                clearTimeout(this.connectTimer);
                this._stopHealth();
                if (this.enabled) this._scheduleReconnect();
            };
        } catch(e) {
            console.warn('WS error', e);
            this._setStatus('Недоступно', '#aa3333');
            this._scheduleReconnect();
        }
    },

    _scheduleReconnect() {
        if (!this.enabled || navigator.onLine === false) return;
        clearTimeout(this.reconnectTimer);
        if (this.reconnectAttempt >= this.maxReconnectAttempts) {
            this._setStatus('Signaling недоступен', '#aa3333');
            this._toast('Интернет-режим остановлен: нужен рабочий wss:// signaling сервер', 1000);
            return;
        }
        this.reconnectAttempt++;
        const delay = Math.min(60000, 2000 * Math.pow(2, this.reconnectAttempt - 1));
        this._setStatus(
            `Переподключение через ${Math.ceil(delay / 1000)}с (${this.reconnectAttempt}/${this.maxReconnectAttempts})`,
            '#aaaa00'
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
                this.ws.send(JSON.stringify({ type: 'PING', src: App.myId, ts: Date.now() }));
            } catch (_) {
                try { this.ws.close(); } catch (e) {}
            }
        }, 30000);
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
        pc.onicecandidate = async e => {
            if (e.candidate && this.ws?.readyState === 1) {
                this.ws.send(JSON.stringify(await this._signSignal({
                    type: 'CANDIDATE', target: peerId, src: App.myId,
                    candidate: e.candidate
                })));
            }
        };

        const channel = pc.createDataChannel('securebt');
        this.setupChannel(peerId, channel);

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        this.ws.send(JSON.stringify(await this._signSignal({
            type: 'OFFER', target: peerId, src: App.myId, offer
        })));
    },

    async handleOffer(msg) {
        const existing = this.peers[msg.src];
        if (existing?.pc) {
            if (App.myId < msg.src && existing.pc.signalingState !== 'closed') return;
            clearTimeout(existing.timer);
            try { existing.pc.close(); } catch (_) {}
        }
        const pc = new RTCPeerConnection(this._rtcConfig());
        this.peers[msg.src] = { pc, channel: null };

        this._watchPeer(msg.src, pc);
        pc.onicecandidate = async e => {
            if (e.candidate && this.ws?.readyState === 1) {
                this.ws.send(JSON.stringify(await this._signSignal({
                    type: 'CANDIDATE', target: msg.src, src: App.myId,
                    candidate: e.candidate
                })));
            }
        };
        pc.ondatachannel = e => this.setupChannel(msg.src, e.channel);

        await pc.setRemoteDescription(msg.offer);
        await this.flushIce(msg.src);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.ws.send(JSON.stringify(await this._signSignal({
            type: 'ANSWER', target: msg.src, src: App.myId, answer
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
        if (!candidate) return;
        const pc = this.peers[peerId]?.pc ||
            (this.currentCallPeer === peerId ? this.callPc : null);
        if (!pc || !pc.remoteDescription) {
            if (!this.pendingIce[peerId]) this.pendingIce[peerId] = [];
            this.pendingIce[peerId].push(candidate);
            return;
        }
        try {
            await pc.addIceCandidate(candidate);
        } catch (e) {
            console.warn('ICE candidate error:', e);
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
        if (!msg?.src || !msg?.keys?.ecdh || !msg?.keys?.ecdsa || !msg.sig) return false;
        if (Math.abs(Date.now() - Number(msg.ts || 0)) > 120000) return false;
        try {
            const derived = await CryptoEngine.peerIdFromKey(msg.keys.ecdh);
            if (derived !== msg.src || !UI.contacts?.[msg.src]?.verified) return false;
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
            console.warn('Signal verification failed:', e);
            return false;
        }
    },

    _watchPeer(peerId, pc) {
        const entry = this.peers[peerId];
        if (!entry) return;
        clearTimeout(entry.timer);
        entry.timer = setTimeout(() => {
            if (pc.connectionState === 'connected') return;
            try { pc.close(); } catch (_) {}
            if (this.peers[peerId]?.pc === pc) delete this.peers[peerId];
            if (this.enabled && this.ws?.readyState === 1 && App.myId < peerId) {
                setTimeout(() => this.initiateConnection(peerId).catch(() => {}), 1500);
            }
        }, 20000);
        pc.onconnectionstatechange = () => {
            if (pc.connectionState === 'connected') {
                clearTimeout(this.peers[peerId]?.timer);
            } else if (['failed', 'closed'].includes(pc.connectionState)) {
                clearTimeout(this.peers[peerId]?.timer);
                if (this.peers[peerId]?.pc === pc) delete this.peers[peerId];
            }
        };
    },

    setupChannel(peerId, channel) {
        if (!this.peers[peerId]) this.peers[peerId] = { pc: null, channel: null };
        this.peers[peerId].channel = channel;
        channel.onopen = async () => {
            this._setStatus('P2P онлайн', '#00aa00');
            UI.showToast('🌐 WebRTC: ' + peerId.slice(0,6));
            try {
                if (window.CryptoEngine) {
                    const keys = await CryptoEngine.exportPublicKey();
                    const announce = MeshRouter.createPacket('NODE_ANNOUNCE', {
                        nodeId: App.myId, name: App.displayName, avatar: App.avatar || null, keys
                    });
                    this.sendRaw(peerId, announce);
                }
            } catch(e) {}
            const pending = this.pendingPackets[peerId] || [];
            delete this.pendingPackets[peerId];
            pending.forEach(packet => {
                try { channel.send(JSON.stringify(packet)); } catch (_) {}
            });
            if (UI.contacts?.[peerId]?.verified) {
                MeshRouter.addNeighbor(peerId, peerId + '_webrtc');
            }
            if (UI.contacts?.[peerId]?.verified && typeof GroupChat !== 'undefined') {
                GroupChat.sendPendingInvitesTo(peerId).catch(() => {});
            }
            if (typeof BT !== 'undefined') BT._flushPendingDeletes().catch(() => {});
        };
        channel.onmessage = async (e) => {
            try {
                const packet = JSON.parse(e.data);
                if (packet.type?.startsWith('CALL_') && packet.type !== 'CALL_SIGNAL') {
                    console.warn('Rejected unauthenticated call signal');
                    return;
                }
                const forMe = MeshRouter.receivePacket(packet, peerId + '_webrtc');
                if (forMe && typeof BT !== 'undefined') BT._processPacket(forMe, peerId + '_webrtc');
            } catch(err) {}
        };
        channel.onclose = () => {
            if (this.peers[peerId]?.channel === channel) {
                delete this.peers[peerId];
                MeshRouter.removeNeighbor(peerId);
            }
            if (this.enabled && this.ws?.readyState === 1) {
                this._setStatus('Онлайн (P2P best-effort)', '#00aa00');
            }
        };
    },

    sendRaw(peerId, packet) {
        const p = this.peers[peerId];
        if (p && p.channel?.readyState === 'open') {
            p.channel.send(JSON.stringify(packet));
            return true;
        }

        if (this.ws?.readyState === 1) {
            try {
                this.ws.send(JSON.stringify({
                    type: 'RELAY_PACKET',
                    target: peerId,
                    src: App.myId,
                    packet
                }));
                return true;
            } catch (_) {}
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
        Object.values(UI.contacts || {})
            .filter(c => c?.peerId && c.verified && App.myId < c.peerId)
            .forEach(c => this.initiateConnection(c.peerId).catch(() => {}));
    },

    async sendCallSignal(peerId, msg) {
        if (!CryptoEngine.sharedSecrets?.[peerId]) return false;
        try {
            const payload = await CryptoEngine.encrypt(
                peerId, JSON.stringify(msg), false
            );
            return await MeshRouter.sendViaMesh(
                'CALL_SIGNAL', { payload }, peerId
            );
        } catch (e) {
            console.warn('Call signal failed:', e);
            return false;
        }
    },

    broadcastRaw(packet, excludeDeviceId = null) {
        let sent = false;
        for (const pid in this.peers) {
            if (excludeDeviceId === pid + '_webrtc' || excludeDeviceId === pid + '_relay') continue;
            if (this.sendRaw(pid, packet)) sent = true;
        }
        if (this.ws?.readyState === 1 && typeof UI !== 'undefined') {
            Object.values(UI.contacts || {})
                .filter(c => c?.peerId && c.verified)
                .forEach(c => {
                    if (excludeDeviceId === c.peerId + '_webrtc' ||
                        excludeDeviceId === c.peerId + '_relay') return;
                    try {
                        this.ws.send(JSON.stringify({
                            type: 'RELAY_PACKET',
                            target: c.peerId,
                            src: App.myId,
                            packet
                        }));
                        sent = true;
                    } catch (_) {}
                });
        }
        return sent;
    },

    async handleRelayPacket(msg) {
        const packet = msg.packet;
        if (!packet || packet.src !== msg.src) return;
        const forMe = MeshRouter.receivePacket(packet, msg.src + '_relay');
        if (forMe && typeof BT !== 'undefined') {
            await BT._processPacket(forMe, msg.src + '_relay');
        }
    },

    disconnectAll() {
        clearTimeout(this.reconnectTimer);
        clearTimeout(this.connectTimer);
        this._stopHealth();
        if (this.ws) {
            this.ws.onclose = null;
            this.ws.close();
        }
        for (const pid in this.peers) {
            try { this.peers[pid].pc?.close(); } catch (_) {}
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
        if (!this.enabled) {
            UI.showToast('Включи интернет для звонка');
            return;
        }
        this.currentCallPeer = peerId;
        UI.showScreen('screen-call');
        const st = document.getElementById('call-status');
        if (st) st.textContent = 'Звонок...';
        document.getElementById('btn-accept-call')?.classList.add('hidden');

        try {
            this.localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: isVideo });
            const locVid = document.getElementById('call-local-video');
            if (locVid) locVid.srcObject = this.localStream;

            this.callPc = new RTCPeerConnection(this._rtcConfig());
            this.localStream.getTracks().forEach(t => this.callPc.addTrack(t, this.localStream));

            this.callPc.ontrack = e => {
                const remVid = document.getElementById('call-remote-video');
                if (remVid) remVid.srcObject = e.streams[0];
            };
            this.callPc.onicecandidate = e => {
                if(e.candidate) this.sendCallSignal(peerId, { type: 'CALL_ICE', candidate: e.candidate });
            };

            const offer = await this.callPc.createOffer();
            await this.callPc.setLocalDescription(offer);
            await this.sendCallSignal(peerId, { type: 'CALL_OFFER', offer, isVideo });
        } catch(e) {
            UI.showToast('❌ Ошибка камеры/микрофона');
            this.endCall(true);
        }
    },

    async acceptCall() {
        document.getElementById('btn-accept-call')?.classList.add('hidden');
        const st = document.getElementById('call-status');
        if (st) st.textContent = 'Соединение...';
        
        try {
            this.localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: this.pendingVideo });
            const locVid = document.getElementById('call-local-video');
            if (locVid) locVid.srcObject = this.localStream;
            
            this.localStream.getTracks().forEach(t => this.callPc.addTrack(t, this.localStream));

            const answer = await this.callPc.createAnswer();
            await this.callPc.setLocalDescription(answer);
            await this.sendCallSignal(this.currentCallPeer, { type: 'CALL_ANSWER', answer });
            await this.flushCallIce(this.currentCallPeer);
            if (st) st.textContent = 'В разговоре';
        } catch(e) {
            UI.showToast('❌ Ошибка доступа к медиа');
            this.endCall(true);
        }
    },

    endCall(notifyRemote = true) {
        if (notifyRemote && this.currentCallPeer) {
            this.sendCallSignal(this.currentCallPeer, { type: 'CALL_END' });
        }
        if (this.localStream) {
            this.localStream.getTracks().forEach(t => t.stop());
            this.localStream = null;
        }
        if (this.callPc) {
            this.callPc.close();
            this.callPc = null;
        }
        this.callPendingIce = {};
        this.currentCallPeer = null;
        
        const locVid = document.getElementById('call-local-video');
        const remVid = document.getElementById('call-remote-video');
        if (locVid) locVid.srcObject = null;
        if (remVid) remVid.srcObject = null;
        
        if (typeof UI !== 'undefined') UI.showScreen('screen-chat');
    },

    async handleCallMsg(peerId, msg) {
        if (msg.type === 'CALL_OFFER') {
            this.currentCallPeer = peerId;
            UI.showScreen('screen-call');
            const st = document.getElementById('call-status');
            if (st) st.textContent = 'Входящий звонок...';
            document.getElementById('btn-accept-call')?.classList.remove('hidden');

            this.callPc = new RTCPeerConnection(this._rtcConfig());
            this.callPc.ontrack = e => {
                const remVid = document.getElementById('call-remote-video');
                if (remVid) remVid.srcObject = e.streams[0];
            };
            this.callPc.onicecandidate = e => {
                if(e.candidate) this.sendCallSignal(peerId, { type: 'CALL_ICE', candidate: e.candidate });
            };
            await this.callPc.setRemoteDescription(msg.offer);
            await this.flushCallIce(peerId);
            this.pendingVideo = msg.isVideo;
        }
        if (msg.type === 'CALL_ANSWER' && this.callPc) {
            const st = document.getElementById('call-status');
            if (st) st.textContent = 'В разговоре';
            await this.callPc.setRemoteDescription(msg.answer);
            await this.flushCallIce(peerId);
        }
        if (msg.type === 'CALL_ICE' && this.callPc) {
            await this.addCallIce(peerId, msg.candidate);
        }
        if (msg.type === 'CALL_END') {
            UI.showToast('📴 Звонок завершен');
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
            console.warn('Call ICE candidate error:', e);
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
