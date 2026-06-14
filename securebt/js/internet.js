'use strict';

const InternetManager = {
    enabled: false,
    ws: null,
    peers: {},
    pendingPackets: {},
    pendingIce: {},
    SIGNALING_SERVER: 'wss://socketsbay.com/wss/v2/1/demo/',
    callPc: null,
    localStream: null,
    currentCallPeer: null,
    pendingVideo: false,

    _rtcConfig() {
        return {
            iceServers: this.enabled
                ? [{ urls: 'stun:stun.l.google.com:19302' }]
                : []
        };
    },

    init() {
        const saved = localStorage.getItem('sbt_internet');
        if (saved === '1') {
            const t = document.getElementById('toggle-internet');
            if (t) t.checked = true;
            this.setEnabled(true);
        }
    },

    setEnabled(val) {
        this.enabled = !!val;
        localStorage.setItem('sbt_internet', this.enabled ? '1' : '0');
        const status = document.getElementById('internet-status');
        if (status) {
            status.textContent = this.enabled ? 'Подключение...' : 'Оффлайн';
            status.style.background = this.enabled ? '#aaaa00' : '#555';
        }
        if (this.enabled) {
            this.connectSignaling();
        } else {
            this.disconnectAll();
        }
    },

    connectSignaling() {
        if (this.ws) {
            this.ws.onclose = null;
            this.ws.close();
        }
        try {
            if (typeof WebSocket === 'undefined') {
                throw new Error('WebSocket unavailable');
            }
            this.ws = new WebSocket(this.SIGNALING_SERVER);
            this.ws.onopen = () => {
                const status = document.getElementById('internet-status');
                if (status) {
                    status.textContent = 'Онлайн (STUN/P2P)';
                    status.style.background = '#00aa00';
                }
                this.ws.send(JSON.stringify({ type: 'HELLO', id: App.myId }));
            };
            this.ws.onmessage = async (e) => {
                try {
                    const msg = JSON.parse(e.data);
                    if (!msg || msg.src === App.myId || msg.target !== App.myId) return;
                    if (!await this._verifySignal(msg)) return;
                    if (msg.type === 'OFFER') await this.handleOffer(msg);
                    if (msg.type === 'ANSWER') await this.handleAnswer(msg);
                    if (msg.type === 'CANDIDATE') await this.handleCandidate(msg);
                } catch(err) {
                    console.warn('Internet signaling message error:', err);
                }
            };
            this.ws.onerror = () => {
                const status = document.getElementById('internet-status');
                if (status) {
                    status.textContent = 'Ошибка сети';
                    status.style.background = '#aa3333';
                }
            };
            this.ws.onclose = () => {
                const status = document.getElementById('internet-status');
                if (status && this.enabled) {
                    status.textContent = 'Переподключение...';
                    status.style.background = '#aaaa00';
                }
                if (this.enabled) setTimeout(() => this.connectSignaling(), 5000);
            };
        } catch(e) {
            console.warn('WS error', e);
            const status = document.getElementById('internet-status');
            if (status) {
                status.textContent = 'Недоступно';
                status.style.background = '#aa3333';
            }
        }
    },

    async initiateConnection(peerId) {
        if (!this.enabled || !this.ws || this.ws.readyState !== 1) return;
        if (this.peers[peerId]) return;

        const pc = new RTCPeerConnection(this._rtcConfig());
        this.peers[peerId] = { pc, channel: null };

        pc.onicecandidate = async e => {
            if (e.candidate) this.ws.send(JSON.stringify(await this._signSignal({ type: 'CANDIDATE', target: peerId, src: App.myId, candidate: e.candidate })));
        };

        const channel = pc.createDataChannel('securebt');
        this.setupChannel(peerId, channel);

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        this.ws.send(JSON.stringify(await this._signSignal({ type: 'OFFER', target: peerId, src: App.myId, offer })));
    },

    async handleOffer(msg) {
        const pc = new RTCPeerConnection(this._rtcConfig());
        this.peers[msg.src] = { pc, channel: null };

        pc.onicecandidate = async e => {
            if (e.candidate) this.ws.send(JSON.stringify(await this._signSignal({ type: 'CANDIDATE', target: msg.src, src: App.myId, candidate: e.candidate })));
        };
        pc.ondatachannel = e => this.setupChannel(msg.src, e.channel);

        await pc.setRemoteDescription(msg.offer);
        await this.flushIce(msg.src);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.ws.send(JSON.stringify(await this._signSignal({ type: 'ANSWER', target: msg.src, src: App.myId, answer })));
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
        const signed = JSON.parse(JSON.stringify({ ...msg, keys, ts: Date.now() }));
        signed.sig = await CryptoEngine.signObject(signed);
        return signed;
    },

    async _verifySignal(msg) {
        if (!msg?.src || !msg?.keys || !msg?.sig) return false;
        const derived = await CryptoEngine.peerIdFromKey(msg.keys.ecdh);
        if (derived !== msg.src) return false;
        const unsigned = { ...msg };
        delete unsigned.sig;
        const ok = await CryptoEngine.verifyObject(unsigned, msg.sig, msg.keys.ecdsa);
        if (!ok) return false;
        if (!CryptoEngine.publicKeys[msg.src]) {
            await CryptoEngine.importPeerKey(msg.src, msg.keys);
            await CryptoEngine.deriveSecret(msg.src);
        }
        return true;
    },

    setupChannel(peerId, channel) {
        this.peers[peerId].channel = channel;
        channel.onopen = async () => {
            UI.showToast('🌐 WebRTC: ' + peerId.slice(0,6));
            try {
                if (window.CryptoEngine) {
                    const keys = await CryptoEngine.exportPublicKey();
                    const announce = MeshRouter.createPacket('NODE_ANNOUNCE', {
                        nodeId: App.myId, name: App.displayName, keys
                    });
                    this.sendRaw(peerId, announce);
                }
            } catch(e) {}
            const pending = this.pendingPackets[peerId] || [];
            delete this.pendingPackets[peerId];
            pending.forEach(packet => {
                try { channel.send(JSON.stringify(packet)); } catch (_) {}
            });
            MeshRouter.addNeighbor(peerId, peerId + '_webrtc');
        };
        channel.onmessage = async (e) => {
            try {
                const packet = JSON.parse(e.data);
                if (packet.type === 'CALL_SIGNAL') {
                    if (typeof BT !== 'undefined') await BT._processPacket(packet, peerId + '_webrtc');
                    return;
                }
                if (packet.type?.startsWith('CALL_')) {
                    console.warn('Rejected unsigned WebRTC call signal');
                    return;
                }
                const forMe = MeshRouter.receivePacket(packet, peerId + '_webrtc');
                if (forMe && typeof BT !== 'undefined') BT._processPacket(forMe, peerId + '_webrtc');
            } catch(err) {}
        };
        channel.onclose = () => {
            delete this.peers[peerId];
            MeshRouter.removeNeighbor(peerId);
        };
    },

    sendRaw(peerId, packet) {
        const p = this.peers[peerId];
        if (p && p.channel?.readyState === 'open') {
            p.channel.send(JSON.stringify(packet));
            return true;
        }

        if (!this.enabled || !this.ws || this.ws.readyState !== 1) {
            return false;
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

    async sendCallSignal(peerId, msg) {
        const p = this.peers[peerId];
        if (p && p.channel?.readyState === 'open' &&
            typeof CryptoEngine !== 'undefined' &&
            CryptoEngine.sharedSecrets?.[peerId]) {
            const payload = await CryptoEngine.encrypt(
                peerId, JSON.stringify(msg), false
            );
            const packet = MeshRouter.createPacket(
                'CALL_SIGNAL', { payload }, peerId
            );
            p.channel.send(JSON.stringify(packet));
            return true;
        }

        if (typeof MeshRouter !== 'undefined' &&
            typeof CryptoEngine !== 'undefined' &&
            CryptoEngine.sharedSecrets?.[peerId]) {
            try {
                const payload = await CryptoEngine.encrypt(
                    peerId, JSON.stringify(msg), false
                );
                const ok = await MeshRouter.sendViaMesh(
                    'CALL_SIGNAL', { payload }, peerId
                );
                if (ok) return true;
            } catch (e) {
                console.warn('BT call signal failed:', e);
            }
        }

        if (this.enabled) return this.sendRaw(peerId, msg);
        return false;
    },

    broadcastRaw(packet) {
        let sent = false;
        for (const pid in this.peers) {
            if (this.sendRaw(pid, packet)) sent = true;
        }
        return sent;
    },

    disconnectAll() {
        if (this.ws) this.ws.close();
        for (const pid in this.peers) {
            this.peers[pid].pc.close();
        }
        this.peers = {};
        this.pendingPackets = {};
        this.pendingIce = {};
        this.endCall(false);
    },

    // ─── Звонки (A/V) ───────────────────────────────────────────────
    async startCall(peerId, isVideo) {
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
            await this.flushIce(peerId);
            this.pendingVideo = msg.isVideo;
        }
        if (msg.type === 'CALL_ANSWER' && this.callPc) {
            const st = document.getElementById('call-status');
            if (st) st.textContent = 'В разговоре';
            await this.callPc.setRemoteDescription(msg.answer);
            await this.flushIce(peerId);
        }
        if (msg.type === 'CALL_ICE' && this.callPc) {
            await this.addIce(peerId, msg.candidate);
        }
        if (msg.type === 'CALL_END') {
            UI.showToast('📴 Звонок завершен');
            this.endCall(false);
        }
    }
};

window.InternetManager = InternetManager;
