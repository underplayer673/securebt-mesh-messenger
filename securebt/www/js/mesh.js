'use strict';
const MeshRouter = {
    nodeId:       '',
    enabled:      true,
    maxHops:      5,
    routingTable: {},
    // Map<packetId, timestamp> — правильная очистка по времени
    seenMessages: new Map(),
    // Map<nodeId, deviceId> — правильная связь узлов и устройств
    neighbors:    new Map(),
    meshNodes:    {},
    _heartbeatTimer: null,
    _cleanupTimer:   null,
    RATE_LIMIT_MS:   150,
    _lastSent:       {},

    init(nodeId) {
        this.nodeId       = nodeId;
        this.routingTable = {};
        this.meshNodes    = {};
        this.seenMessages = new Map();
        this.neighbors    = new Map();
        this._lastSent    = {};

        this.routingTable[nodeId] = { hops: 0, via: null };
        this.meshNodes[nodeId]    = { hops: 0, lastSeen: Date.now() };

        // Запускаем таймеры только если BT уже существует
        // Используем setTimeout чтобы дать BT загрузиться
        setTimeout(() => {
            this.startHeartbeat();
            this._startCleanup();
        }, 1000);
    },

    // ─── Соседи ──────────────────────────────────────────────────
    addNeighbor(nodeId, deviceId) {
        if (!nodeId || !deviceId) return;
        this.neighbors.set(nodeId, deviceId);
        this.routingTable[nodeId] = { hops: 1, via: deviceId };
        this.meshNodes[nodeId] = {
            hops: 1,
            lastSeen: Date.now(),
            deviceId
        };
        this._updateUI();
        // Синхронизация оффлайн-групп
        setTimeout(async () => {
            if (typeof window.CryptoEngine !== 'undefined' && typeof window.UI !== 'undefined' && typeof window.App !== 'undefined') {
                for (const gId in window.UI.groups) {
                    const g = window.UI.groups[gId];
                    if (g.members && g.members.includes(nodeId) && g.adminId === window.App.myId) {
                        try {
                            const encryptedKey = await window.CryptoEngine.encryptGroupKeyForPeer(nodeId, gId);
                            this.sendViaMesh('GROUP_INVITE', {
                                groupId: gId, groupName: g.name, encryptedKey, members: g.members, adminId: g.adminId
                            }, nodeId);
                        } catch(e) {}
                    }
                }
            }
        }, 3500);
    },

    removeNeighbor(nodeId) {
        if (!nodeId) return;
        const deviceId = this.neighbors.get(nodeId);
        this.neighbors.delete(nodeId);

        // Удаляем маршруты через этого соседа
        Object.keys(this.routingTable).forEach(target => {
            if (this.routingTable[target]?.via === deviceId) {
                delete this.routingTable[target];
                delete this.meshNodes[target];
            }
        });
        this._updateUI();
    },

    // ─── Маршруты ────────────────────────────────────────────────
    addRoute(targetNodeId, viaDeviceId, hops) {
        if (!targetNodeId || targetNodeId === this.nodeId) return false;
        if (hops > this.maxHops) return false;

        const existing = this.routingTable[targetNodeId];
        if (!existing || hops < existing.hops) {
            this.routingTable[targetNodeId] = { hops, via: viaDeviceId };
            if (!this.meshNodes[targetNodeId] ||
                hops < this.meshNodes[targetNodeId].hops) {
                this.meshNodes[targetNodeId] = {
                    hops,
                    lastSeen: Date.now(),
                    deviceId: viaDeviceId
                };
            }
            this._updateUI();
            return true;
        }
        return false;
    },

    _resolveDeviceId(targetNodeId) {
        // Прямой сосед?
        if (this.neighbors.has(targetNodeId)) {
            return this.neighbors.get(targetNodeId);
        }
        // По таблице маршрутов
        const route = this.routingTable[targetNodeId];
        if (route?.via) return route.via;
        return null;
    },

    // ─── Создание пакета ─────────────────────────────────────────
    createPacket(type, data, targetNodeId = null) {
        return {
            id:     this._safePacketId(),
            src:    this.nodeId,
            dst:    targetNodeId,
            type,
            data,
            hop:    0,
            maxHop: this.maxHops,
            ts:     Date.now()
        };
    },

    // ─── Отправка ────────────────────────────────────────────────
    async sendViaMesh(type, data, targetNodeId = null) {
        if (!this.enabled) return false;

        // Rate limiting. Media already has its own pacing; dropping chunks here
        // makes a whole photo/video impossible to reassemble.
        if (type !== 'MEDIA_CHUNK' && type !== 'GROUP_MEDIA_CHUNK' &&
            type !== 'MEDIA_ACK') {
            const rk = type + (targetNodeId || 'bc');
            const now = Date.now();
            if (this._lastSent[rk] &&
                now - this._lastSent[rk] < this.RATE_LIMIT_MS) {
                return false;
            }
            this._lastSent[rk] = now;
        }

        const packet = this.createPacket(type, data, targetNodeId);
        this.seenMessages.set(packet.id, Date.now());

        if (targetNodeId) {
            const deviceId = this._resolveDeviceId(targetNodeId);
            if (deviceId) {
                if((deviceId.endsWith('_webrtc') || deviceId.endsWith('_relay')) && typeof InternetManager!=='undefined')return InternetManager.sendRaw(deviceId.replace('_webrtc','').replace('_relay',''),packet); else if(typeof BT!=='undefined')return await BT._sendRaw(deviceId, packet);
            }
            // Нет маршрута — flood
            return await this._flood(packet, null);
        }
        return await this._flood(packet, null);
    },

    async broadcast(type, data, excludeDeviceId = null) {
        if (!this.enabled) return false;
        const packet = this.createPacket(type, data, null);
        this.seenMessages.set(packet.id, Date.now());
        return await this._flood(packet, excludeDeviceId);
    },

    async _flood(packet, excludeDeviceId) {
        let sentAny = false;
        if (typeof BT !== 'undefined') {
            const sent = new Set();
            const promises = [];

            this.neighbors.forEach((deviceId) => {
                if (deviceId !== excludeDeviceId && !sent.has(deviceId) &&
                    !deviceId.endsWith('_webrtc') && !deviceId.endsWith('_relay')) {
                    sent.add(deviceId);
                    promises.push(
                        BT._sendRaw(deviceId, packet).catch(e => {
                            console.warn('flood send error:', e);
                            return false;
                        })
                    );
                }
            });

            // Android 8 WebView может не иметь Promise.allSettled.
            // Каждая задача уже ловит ошибку и возвращает false.
            const results = await Promise.all(promises);
            sentAny = results.some(value => value === true);
        }
        if (typeof InternetManager !== 'undefined' && InternetManager.enabled) {
            if (InternetManager.broadcastRaw(packet, excludeDeviceId)) sentAny = true;
        }
        return sentAny;
    },

    // ─── Получение пакета ────────────────────────────────────────
    receivePacket(packet, fromDeviceId) {
        if (!this.enabled || !packet?.id || !packet?.type) return null;

        // Дедупликация
        if (this.seenMessages.has(packet.id)) return null;
        this.seenMessages.set(packet.id, Date.now());

        // TTL
        if (typeof packet.hop === 'number' &&
            typeof packet.maxHop === 'number' &&
            packet.hop >= packet.maxHop) return null;

        const isForMe = !packet.dst || packet.dst === this.nodeId;

        // Форвардим если нужно
        if (packet.dst !== this.nodeId) {
            const forwarded = {
                ...packet,
                hop: (packet.hop || 0) + 1
            };
            this._forward(forwarded, fromDeviceId);
        }

        return isForMe ? packet : null;
    },

    // Алиас для совместимости
    handleIncoming(packet, fromDeviceId) {
        return this.receivePacket(packet, fromDeviceId);
    },

    _forward(packet, fromDeviceId) {
        if (packet.dst) {
            const deviceId = this._resolveDeviceId(packet.dst);
            if (deviceId && deviceId !== fromDeviceId) {
                if ((deviceId.endsWith('_webrtc') || deviceId.endsWith('_relay')) && typeof InternetManager !== 'undefined') {
                    InternetManager.sendRaw(deviceId.replace('_webrtc','').replace('_relay',''), packet);
                } else if (typeof BT !== 'undefined') {
                    BT._sendRaw(deviceId, packet).catch(() => {});
                }
            } else {
                this._flood(packet, fromDeviceId).catch(() => {});
            }
        } else {
            this._flood(packet, fromDeviceId).catch(() => {});
        }
    },

    // ─── Heartbeat ───────────────────────────────────────────────
    startHeartbeat() {
        if (this._heartbeatTimer) clearInterval(this._heartbeatTimer);
        this._heartbeatTimer = setInterval(async () => {
            if (this.neighbors.size > 0 && typeof BT !== 'undefined') {
                await this.broadcast('HEARTBEAT', {
                    nodeId: this.nodeId,
                    routes: Object.keys(this.routingTable).length
                }).catch(() => {});
            }
        }, 25000);
    },

    handleHeartbeat(packet) {
        if (!packet?.src) return;
        if (this.meshNodes[packet.src]) {
            this.meshNodes[packet.src].lastSeen = Date.now();
            this._updateUI();
        }
    },

    // ─── Очистка ─────────────────────────────────────────────────
    _startCleanup() {
        if (this._cleanupTimer) clearInterval(this._cleanupTimer);
        this._cleanupTimer = setInterval(() => {
            this._cleanNodes();
            this._cleanMessages();
            this._cleanRateLimit();
        }, 30000);
    },

    _cleanNodes() {
        const now     = Date.now();
        const TIMEOUT = 90000;
        Object.keys(this.meshNodes).forEach(nodeId => {
            if (nodeId === this.nodeId) return;
            if (now - (this.meshNodes[nodeId]?.lastSeen || 0) > TIMEOUT) {
                // Не удаляем прямых соседей
                if (!this.neighbors.has(nodeId)) {
                    delete this.meshNodes[nodeId];
                    delete this.routingTable[nodeId];
                }
            }
        });
        this._updateUI();
    },

    _cleanMessages() {
        const now    = Date.now();
        const TTL    = 300000; // 5 минут
        const MAX    = 2000;

        this.seenMessages.forEach((ts, id) => {
            if (now - ts > TTL) this.seenMessages.delete(id);
        });

        // Если всё ещё много — удаляем самые старые
        if (this.seenMessages.size > MAX) {
            const sorted = [...this.seenMessages.entries()]
                .sort((a, b) => a[1] - b[1]);
            const toDelete = this.seenMessages.size - MAX;
            sorted.slice(0, toDelete).forEach(([id]) => {
                this.seenMessages.delete(id);
            });
        }
    },

    _cleanRateLimit() {
        const now = Date.now();
        Object.keys(this._lastSent).forEach(k => {
            if (now - this._lastSent[k] > 60000) {
                delete this._lastSent[k];
            }
        });
    },

    // ─── Настройки ───────────────────────────────────────────────
    setEnabled(enabled) {
        this.enabled = !!enabled;
        if (!enabled) {
            if (this._heartbeatTimer) {
                clearInterval(this._heartbeatTimer);
                this._heartbeatTimer = null;
            }
            if (this._cleanupTimer) {
                clearInterval(this._cleanupTimer);
                this._cleanupTimer = null;
            }
        } else {
            this.startHeartbeat();
            this._startCleanup();
        }
    },

    setMaxHops(hops) {
        this.maxHops = parseInt(hops) || 5;
        Object.keys(this.routingTable).forEach(nodeId => {
            if ((this.routingTable[nodeId]?.hops || 0) > this.maxHops) {
                if (!this.neighbors.has(nodeId)) {
                    delete this.routingTable[nodeId];
                    delete this.meshNodes[nodeId];
                }
            }
        });
        this._updateUI();
    },

    // ─── UI ──────────────────────────────────────────────────────
    _updateUI() {
        const count = Object.keys(this.meshNodes).length;
        const bar       = document.getElementById('mesh-status-bar');
        const nodesEl   = document.getElementById('mesh-nodes-count');
        const hopsEl    = document.getElementById('mesh-hops');
        const settEl    = document.getElementById('settings-mesh-nodes');

        if (count > 1 && bar) bar.classList.remove('hidden');
        if (nodesEl) nodesEl.textContent = `🌐 Mesh: ${count} узлов`;
        if (hopsEl) {
            const maxH = Object.values(this.meshNodes)
                .reduce((m, n) => Math.max(m, n.hops || 0), 0);
            hopsEl.textContent = `макс. ${maxH} хопов`;
        }
        if (settEl) settEl.textContent = count;

        // Вызываем UI.renderMeshVisual только если UI загружен
        if (typeof UI !== 'undefined' && UI.renderMeshVisual) {
            UI.renderMeshVisual(this.meshNodes);
        }
    },

    // ─── Утилиты ─────────────────────────────────────────────────
    _safePacketId() {
        const b = crypto.getRandomValues(new Uint8Array(12));
        return Array.from(b).map(x => x.toString(16).padStart(2,'0')).join('');
    },

    getStats() {
        return {
            nodeId:    this.nodeId,
            neighbors: this.neighbors.size,
            routes:    Object.keys(this.routingTable).length,
            seen:      this.seenMessages.size,
            maxHops:   this.maxHops,
            enabled:   this.enabled
        };
    }
};
