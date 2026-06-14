"use strict";
const MeshRouter = {
  nodeId: "",
  enabled: true,
  maxHops: 5,
  routingTable: {},
  // Map<packetId, timestamp> — правильная очистка по времени
  seenMessages: /* @__PURE__ */ new Map(),
  // Map<nodeId, deviceId> — правильная связь узлов и устройств
  neighbors: /* @__PURE__ */ new Map(),
  meshNodes: {},
  _heartbeatTimer: null,
  _cleanupTimer: null,
  RATE_LIMIT_MS: 150,
  _lastSent: {},
  init(nodeId) {
    this.nodeId = nodeId;
    this.routingTable = {};
    this.meshNodes = {};
    this.seenMessages = /* @__PURE__ */ new Map();
    this.neighbors = /* @__PURE__ */ new Map();
    this._lastSent = {};
    this.routingTable[nodeId] = { hops: 0, via: null };
    this.meshNodes[nodeId] = { hops: 0, lastSeen: Date.now() };
    setTimeout(() => {
      this.startHeartbeat();
      this._startCleanup();
    }, 1e3);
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
    setTimeout(async () => {
      if (typeof window.CryptoEngine !== "undefined" && typeof window.UI !== "undefined" && typeof window.App !== "undefined") {
        for (const gId in window.UI.groups) {
          const g = window.UI.groups[gId];
          if (g.members && g.members.includes(nodeId) && g.adminId === window.App.myId) {
            try {
              const encryptedKey = await window.CryptoEngine.encryptGroupKeyForPeer(nodeId, gId);
              this.sendViaMesh("GROUP_INVITE", {
                groupId: gId,
                groupName: g.name,
                encryptedKey,
                members: g.members,
                adminId: g.adminId
              }, nodeId);
            } catch (e) {
            }
          }
        }
      }
    }, 3500);
  },
  removeNeighbor(nodeId) {
    if (!nodeId) return;
    const deviceId = this.neighbors.get(nodeId);
    this.neighbors.delete(nodeId);
    Object.keys(this.routingTable).forEach((target) => {
      var _a;
      if (((_a = this.routingTable[target]) == null ? void 0 : _a.via) === deviceId) {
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
      if (!this.meshNodes[targetNodeId] || hops < this.meshNodes[targetNodeId].hops) {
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
    if (this.neighbors.has(targetNodeId)) {
      return this.neighbors.get(targetNodeId);
    }
    const route = this.routingTable[targetNodeId];
    if (route == null ? void 0 : route.via) return route.via;
    return null;
  },
  // ─── Создание пакета ─────────────────────────────────────────
  createPacket(type, data, targetNodeId = null) {
    return {
      id: this._safePacketId(),
      src: this.nodeId,
      dst: targetNodeId,
      type,
      data,
      hop: 0,
      maxHop: this.maxHops,
      ts: Date.now()
    };
  },
  // ─── Отправка ────────────────────────────────────────────────
  async sendViaMesh(type, data, targetNodeId = null) {
    if (!this.enabled) return false;
    if (type !== "MEDIA_CHUNK" && type !== "GROUP_MEDIA_CHUNK" && type !== "CALL_SIGNAL") {
      const rk = type + (targetNodeId || "bc");
      const now = Date.now();
      if (this._lastSent[rk] && now - this._lastSent[rk] < this.RATE_LIMIT_MS) {
        return false;
      }
      this._lastSent[rk] = now;
    }
    const packet = this.createPacket(type, data, targetNodeId);
    this.seenMessages.set(packet.id, Date.now());
    if (targetNodeId) {
      const deviceId = this._resolveDeviceId(targetNodeId);
      if (deviceId) {
        if ((deviceId.endsWith("_webrtc") || deviceId.endsWith("_relay")) && typeof InternetManager !== "undefined") return InternetManager.sendRaw(deviceId.replace("_webrtc", "").replace("_relay", ""), packet);
        else if (typeof BT !== "undefined") return await BT._sendRaw(deviceId, packet);
      }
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
    if (typeof BT !== "undefined") {
      const sent = /* @__PURE__ */ new Set();
      const promises = [];
      this.neighbors.forEach((deviceId) => {
        if (deviceId !== excludeDeviceId && !sent.has(deviceId)) {
          sent.add(deviceId);
          promises.push(
            BT._sendRaw(deviceId, packet).catch((e) => {
              console.warn("flood send error:", e);
              return false;
            })
          );
        }
      });
      const results = await Promise.allSettled(promises);
      sentAny = results.some((r) => r.status === "fulfilled" && r.value === true);
    }
    if (typeof InternetManager !== "undefined" && InternetManager.enabled) {
      if (InternetManager.broadcastRaw(packet)) sentAny = true;
    }
    return sentAny;
  },
  // ─── Получение пакета ────────────────────────────────────────
  receivePacket(packet, fromDeviceId) {
    if (!this.enabled || !(packet == null ? void 0 : packet.id) || !(packet == null ? void 0 : packet.type)) return null;
    if (this.seenMessages.has(packet.id)) return null;
    this.seenMessages.set(packet.id, Date.now());
    if (typeof packet.hop === "number" && typeof packet.maxHop === "number" && packet.hop >= packet.maxHop) return null;
    const isForMe = !packet.dst || packet.dst === this.nodeId;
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
    if (typeof BT === "undefined") return;
    if (packet.dst) {
      const deviceId = this._resolveDeviceId(packet.dst);
      if (deviceId && deviceId !== fromDeviceId) {
        if ((deviceId.endsWith("_webrtc") || deviceId.endsWith("_relay")) && typeof InternetManager !== "undefined") {
          InternetManager.sendRaw(deviceId.replace("_webrtc", "").replace("_relay", ""), packet);
        } else {
          BT._sendRaw(deviceId, packet).catch(() => {
          });
        }
      }
    } else {
      const sent = /* @__PURE__ */ new Set([fromDeviceId]);
      this.neighbors.forEach((deviceId) => {
        if (!sent.has(deviceId)) {
          sent.add(deviceId);
          BT._sendRaw(deviceId, packet).catch(() => {
          });
        }
      });
    }
  },
  // ─── Heartbeat ───────────────────────────────────────────────
  startHeartbeat() {
    if (this._heartbeatTimer) clearInterval(this._heartbeatTimer);
    this._heartbeatTimer = setInterval(async () => {
      if (this.neighbors.size > 0 && typeof BT !== "undefined") {
        await this.broadcast("HEARTBEAT", {
          nodeId: this.nodeId,
          routes: Object.keys(this.routingTable).length
        }).catch(() => {
        });
      }
    }, 25e3);
  },
  handleHeartbeat(packet) {
    if (!(packet == null ? void 0 : packet.src)) return;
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
    }, 3e4);
  },
  _cleanNodes() {
    const now = Date.now();
    const TIMEOUT = 9e4;
    Object.keys(this.meshNodes).forEach((nodeId) => {
      var _a;
      if (nodeId === this.nodeId) return;
      if (now - (((_a = this.meshNodes[nodeId]) == null ? void 0 : _a.lastSeen) || 0) > TIMEOUT) {
        if (!this.neighbors.has(nodeId)) {
          delete this.meshNodes[nodeId];
          delete this.routingTable[nodeId];
        }
      }
    });
    this._updateUI();
  },
  _cleanMessages() {
    const now = Date.now();
    const TTL = 3e5;
    const MAX = 2e3;
    this.seenMessages.forEach((ts, id) => {
      if (now - ts > TTL) this.seenMessages.delete(id);
    });
    if (this.seenMessages.size > MAX) {
      const sorted = [...this.seenMessages.entries()].sort((a, b) => a[1] - b[1]);
      const toDelete = this.seenMessages.size - MAX;
      sorted.slice(0, toDelete).forEach(([id]) => {
        this.seenMessages.delete(id);
      });
    }
  },
  _cleanRateLimit() {
    const now = Date.now();
    Object.keys(this._lastSent).forEach((k) => {
      if (now - this._lastSent[k] > 6e4) {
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
    Object.keys(this.routingTable).forEach((nodeId) => {
      var _a;
      if ((((_a = this.routingTable[nodeId]) == null ? void 0 : _a.hops) || 0) > this.maxHops) {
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
    const bar = document.getElementById("mesh-status-bar");
    const nodesEl = document.getElementById("mesh-nodes-count");
    const hopsEl = document.getElementById("mesh-hops");
    const settEl = document.getElementById("settings-mesh-nodes");
    if (count > 1 && bar) bar.classList.remove("hidden");
    if (nodesEl) nodesEl.textContent = "\u{1F310} Mesh: ".concat(count, " \u0443\u0437\u043B\u043E\u0432");
    if (hopsEl) {
      const maxH = Object.values(this.meshNodes).reduce((m, n) => Math.max(m, n.hops || 0), 0);
      hopsEl.textContent = "\u043C\u0430\u043A\u0441. ".concat(maxH, " \u0445\u043E\u043F\u043E\u0432");
    }
    if (settEl) settEl.textContent = count;
    if (typeof UI !== "undefined" && UI.renderMeshVisual) {
      UI.renderMeshVisual(this.meshNodes);
    }
  },
  // ─── Утилиты ─────────────────────────────────────────────────
  _safePacketId() {
    const b = crypto.getRandomValues(new Uint8Array(12));
    return Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join("");
  },
  getStats() {
    return {
      nodeId: this.nodeId,
      neighbors: this.neighbors.size,
      routes: Object.keys(this.routingTable).length,
      seen: this.seenMessages.size,
      maxHops: this.maxHops,
      enabled: this.enabled
    };
  }
};
