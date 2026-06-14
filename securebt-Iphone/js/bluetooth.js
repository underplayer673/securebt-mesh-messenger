'use strict';

const IS_NATIVE = !!(
    window.Capacitor &&
    typeof window.Capacitor.isNativePlatform === 'function' &&
    window.Capacitor.isNativePlatform()
);
const IS_CHROME = !!(navigator.bluetooth);

console.log('Среда:', IS_NATIVE ? 'APK' : 'Browser', '| WebBT:', IS_CHROME);

const BT = {
    mode:         'ble',
    connections:  {},
    _pending:     {},
    _verifyQueue: null,
    _mediaBuffers:{},
    _mbTimers:    {},
    _scanFound:   0,
    _reconnectTimers: {},
    _reconnectAttempts: {},
    _manualDisconnects: {},
    MAX_MEDIA_BYTES: 10 * 1024 * 1024,
    MAX_MEDIA_CHUNKS: 4096,
    MAX_ACTIVE_MEDIA_TRANSFERS: 12,

    SERVICE_UUID: '0000fff0-0000-1000-8000-00805f9b34fb',
    CHAR_TX_UUID: '0000fff1-0000-1000-8000-00805f9b34fb',
    CHAR_RX_UUID: '0000fff2-0000-1000-8000-00805f9b34fb',

    // ─── Режим ───────────────────────────────────────────────────
    setMode(isBLE) {
        if (!isBLE) {
            UI.showToast('⚠️ Классический Bluetooth пока не реализован, использую BLE');
            isBLE = true;
        }
        this.mode = isBLE ? 'ble' : 'classic';
        const classic = document.getElementById('toggle-classic');
        if (classic) classic.checked = !isBLE;
        const lbl = document.getElementById('bt-mode-label');
        const rng = document.getElementById('bt-range-label');
        if (lbl) lbl.textContent = isBLE ? 'BLE' : 'Classic';
        if (rng) rng.textContent = isBLE ? '~100м' : '~10м';
    },

    setClassicMode(v) {
        if (v) {
            UI.showToast('⚠️ Этот плагин поддерживает только BLE');
            this.setMode(true);
            const classic = document.getElementById('toggle-classic');
            const ble = document.getElementById('toggle-ble');
            if (classic) classic.checked = false;
            if (ble) ble.checked = true;
            return;
        }
        this.setMode(true);
    },

    isSupported() { return IS_NATIVE || IS_CHROME; },

    _ble() {
        const wrapped = window.CapacitorBluetoothLe?.BleClient || window.BleClient;
        if (wrapped) return wrapped;

        const plugin = window.Capacitor?.Plugins?.BluetoothLe;
        if (!plugin) return null;

        if (!this._bleAdapter) {
            this._bleAdapter = {
                _scanListener: null,
                _notifyListeners: {},
                _disconnectListeners: {},

                async initialize(options) {
                    return plugin.initialize(options || {});
                },

                async requestLEScan(options, callback) {
                    if (this._scanListener?.remove) {
                        await this._scanListener.remove().catch(() => {});
                    }
                    this._scanListener = await plugin.addListener(
                        'onScanResult',
                        result => callback(result)
                    );
                    return plugin.requestLEScan(options || {});
                },

                async stopLEScan() {
                    if (this._scanListener?.remove) {
                        await this._scanListener.remove().catch(() => {});
                    }
                    this._scanListener = null;
                    return plugin.stopLEScan();
                },

                async connect(deviceId, onDisconnect) {
                    if (onDisconnect) {
                        const key = `disconnected|${deviceId}`;
                        if (this._disconnectListeners[key]?.remove) {
                            await this._disconnectListeners[key].remove().catch(() => {});
                        }
                        this._disconnectListeners[key] = await plugin.addListener(
                            key,
                            () => onDisconnect(deviceId)
                        );
                    }
                    return plugin.connect({ deviceId });
                },

                async startNotifications(deviceId, service, characteristic, callback) {
                    const key = `notification|${deviceId}|${service}|${characteristic}`;
                    if (this._notifyListeners[key]?.remove) {
                        await this._notifyListeners[key].remove().catch(() => {});
                    }
                    this._notifyListeners[key] = await plugin.addListener(
                        key,
                        event => callback(this._toDataView(event?.value))
                    );
                    return plugin.startNotifications({ deviceId, service, characteristic });
                },

                async writeWithoutResponse(deviceId, service, characteristic, value) {
                    return plugin.writeWithoutResponse({
                        deviceId,
                        service,
                        characteristic,
                        value: this._dataViewToHex(value)
                    });
                },

                async disconnect(deviceId) {
                    return plugin.disconnect({ deviceId });
                },

                _toDataView(value) {
                    if (value instanceof DataView) return value;
                    if (value instanceof Uint8Array) {
                        return new DataView(value.buffer, value.byteOffset, value.byteLength);
                    }
                    if (typeof value === 'string') {
                        const clean = value.replace(/[^0-9a-f]/gi, '');
                        const bytes = new Uint8Array(Math.floor(clean.length / 2));
                        for (let i = 0; i < bytes.length; i++) {
                            bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
                        }
                        return new DataView(bytes.buffer);
                    }
                    return new DataView(new ArrayBuffer(0));
                },

                _dataViewToHex(value) {
                    const bytes = value instanceof DataView
                        ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
                        : new Uint8Array(value);
                    return Array.from(bytes)
                        .map(b => b.toString(16).padStart(2, '0'))
                        .join('');
                }
            };
        }

        return this._bleAdapter;
    },

    // ─── Сканирование ────────────────────────────────────────────
    async startScan() {
        if (!this.isSupported()) {
            UI.showToast('❌ Bluetooth не поддерживается');
            return;
        }
        // Очищаем старый список
        const list = document.getElementById('devices-list');
        if (list) list.innerHTML = '';
        this._scanFound = 0;

        if (IS_NATIVE) await this._scanNative();
        else           await this._scanWeb();
    },

    async _backgroundScan() {
        return;
    },

    // ─── Нативное сканирование ───────────────────────────────────
    async _scanNative() {
        const status = document.getElementById('scan-status');
        const btn    = document.getElementById('btn-scan');
        if (btn) { btn.disabled = true; btn.textContent = '⏳ Поиск...'; }
        if (status) status.textContent = '🔍 Поиск...';

        try {
            const BleClient = this._ble();
            if (!BleClient) {
                UI.showToast('❌ BLE плагин не найден');
                if (btn) { btn.disabled = false; btn.textContent = '📡 Начать поиск'; }
                return;
            }
            await BleClient.initialize({ androidNeverForLocation: true });
            await BleClient.requestLEScan(
                { services: [this.SERVICE_UUID], allowDuplicates: false },
                r => this._renderNativeDevice(r)
            );
            if (status) status.textContent = '📡 Сканирование 15с...';

            setTimeout(async () => {
                return;
                try { await BleClient.stopLEScan(); } catch (_) {}
                if (status) {
                    status.textContent = '📡 Широкий BLE-поиск...';
                }
                try {
                    await BleClient.requestLEScan(
                        { allowDuplicates: false, scanMode: 2 },
                        r => this._renderNativeDevice(r)
                    );
                } catch (e) {
                    console.warn('Wide scan fallback error:', e);
                }
            }, 6500);

            setTimeout(async () => {
                try { await BleClient.stopLEScan(); } catch (_) {}
                if (status) {
                    status.textContent = this._scanFound
                        ? `Поиск завершён · найдено: ${this._scanFound}`
                        : 'Ничего не найдено. На втором телефоне нажми "Стать видимым".';
                }
                if (btn) { btn.disabled = false; btn.textContent = '📡 Начать поиск'; }
            }, 15000);

        } catch (e) {
            console.error('Scan error:', e);
            UI.showToast('❌ ' + e.message);
            if (btn) { btn.disabled = false; btn.textContent = '📡 Начать поиск'; }
        }
    },

    _renderNativeDevice(result) {
        const list = document.getElementById('devices-list');
        if (!list) return;
        const deviceId = result.device?.deviceId;
        if (!deviceId) return;
        if (document.getElementById('dev-' + deviceId)) return;
        this._scanFound++;
        const status = document.getElementById('scan-status');
        if (status) status.textContent = `📡 Найдено: ${this._scanFound}`;

        const rawName = result.device?.name || result.localName || 'Устройство';
        const rssi    = typeof result.rssi === 'number' ? result.rssi : 0;
        const signal  = rssi > -60 ? '🟢' : rssi > -80 ? '🟡' : '🔴';

        const el  = document.createElement('div');
        el.className = 'device-item';
        el.id     = 'dev-' + deviceId;

        const icon = document.createElement('div');
        icon.className   = 'device-icon';
        icon.textContent = '📱';

        const info = document.createElement('div');
        info.className = 'device-info';

        const dname = document.createElement('div');
        dname.className   = 'device-name';
        dname.textContent = rawName; // textContent безопасно

        const dsub = document.createElement('div');
        dsub.className   = 'device-sub';
        dsub.textContent = `BLE · ${signal} ${rssi} dBm`;

        info.appendChild(dname);
        info.appendChild(dsub);

        const btn = document.createElement('button');
        btn.className   = 'btn-connect';
        btn.textContent = 'Подключить';
        btn.addEventListener('click', () =>
            this._connectNative(deviceId, rawName)
        );

        el.appendChild(icon);
        el.appendChild(info);
        el.appendChild(btn);
        list.appendChild(el);

        this._pending[deviceId] = { deviceId, name: rawName };
    },

    // ─── Нативное подключение ────────────────────────────────────
    async _connectNative(deviceId, name, opts = {}) {
        if (!opts.silent) UI.showToast('⏳ Подключение к ' + name + '...');
        try {
            const BleClient = this._ble();
            if (!BleClient) throw new Error('BLE плагин не найден');
            if (!opts.reconnect) this._clearReconnect(deviceId);
            else if (this._reconnectTimers[deviceId]) {
                clearTimeout(this._reconnectTimers[deviceId]);
                delete this._reconnectTimers[deviceId];
            }
            delete this._manualDisconnects[deviceId];
            await BleClient.connect(deviceId, () =>
                this._onDisconnectNative(deviceId)
            );
            await BleClient.startNotifications(
                deviceId, this.SERVICE_UUID, this.CHAR_TX_UUID,
                value => this._onDataNative(deviceId, value)
            );
            this.connections[deviceId] = {
                deviceId, name,
                peerId:         null,
                verified:       false,
                buffer:         '',
                isNative:       true,
                keyExchangeSent: false,
                keyExchangeDone: false
            };
            UI.showToast(opts.reconnect
                ? '🔁 Связь восстановлена, обновляю ключи...'
                : '🔗 Подключено, обмен ключами...');
            await this._exchangeKeys(deviceId);
            return true;
        } catch (e) {
            console.error('Connect error:', e);
            if (!opts.silent) UI.showToast('❌ ' + e.message);
            delete this.connections[deviceId];
            if (opts.reconnect) this._scheduleReconnect(deviceId, { deviceId, name, isNative: true });
            return false;
        }
    },

    // ─── Advertising ─────────────────────────────────────────────
    async startAdvertising() {
        // Реальный GATT сервер запускается из Java MainActivity
        // Здесь только уведомление
        if (IS_NATIVE) {
            UI.showToast('📢 Видимость BLE включается...');
        } else {
            UI.showToast('📢 Advertising: только в APK');
        }
    },

    // ─── Web Bluetooth ───────────────────────────────────────────
    async _scanWeb() {
        const btn    = document.getElementById('btn-scan');
        const status = document.getElementById('scan-status');
        if (btn) { btn.disabled = true; btn.textContent = '⏳ Поиск...'; }

        try {
            const device = await navigator.bluetooth.requestDevice({
                filters:          [{ services: [this.SERVICE_UUID] }],
                optionalServices: [this.SERVICE_UUID]
            });
            this._pending[device.id] = device;
            this._renderWebDevice(device);
            if (status) status.textContent = 'Найдено: ' + (device.name || 'Устройство');
        } catch (e) {
            if (e.name === 'NotFoundError') {
                if (status) status.textContent = 'Поиск отменён';
            } else {
                console.warn('WebBT scan error:', e);
                if (status) status.textContent = 'SecureBT устройств не найдено';
            }
        } finally {
            if (btn) { btn.disabled = false; btn.textContent = '📡 Начать поиск'; }
        }
    },

    _renderWebDevice(device) {
        const list = document.getElementById('devices-list');
        if (!list || document.getElementById('dev-' + device.id)) return;

        const el  = document.createElement('div');
        el.className = 'device-item';
        el.id     = 'dev-' + device.id;

        const icon = document.createElement('div');
        icon.className   = 'device-icon';
        icon.textContent = '📱';

        const info = document.createElement('div');
        info.className = 'device-info';

        const dname = document.createElement('div');
        dname.className   = 'device-name';
        dname.textContent = device.name || 'Устройство';

        const dsub = document.createElement('div');
        dsub.className   = 'device-sub';
        dsub.textContent = 'Web BLE';

        info.appendChild(dname);
        info.appendChild(dsub);

        const btn = document.createElement('button');
        btn.className   = 'btn-connect';
        btn.textContent = 'Подключить';
        btn.addEventListener('click', () => this.connect(device.id));

        el.appendChild(icon);
        el.appendChild(info);
        el.appendChild(btn);
        list.appendChild(el);
    },

    // ─── Web BT подключение ──────────────────────────────────────
    async connect(deviceId, opts = {}) {
        const device = this._pending[deviceId];
        if (!device) { UI.showToast('❌ Устройство не найдено'); return; }

        if (!opts.silent) UI.showToast('⏳ Подключение...');
        try {
            if (!opts.reconnect) this._clearReconnect(deviceId);
            else if (this._reconnectTimers[deviceId]) {
                clearTimeout(this._reconnectTimers[deviceId]);
                delete this._reconnectTimers[deviceId];
            }
            delete this._manualDisconnects[deviceId];
            if (!device._secureBtDisconnectListener) {
                device._secureBtDisconnectListener = () => this._onDisconnect(device);
                device.addEventListener('gattserverdisconnected',
                    device._secureBtDisconnectListener);
            }

            const server = await device.gatt.connect();
            let charTx = null, charRx = null;

            try {
                const svc = await server.getPrimaryService(this.SERVICE_UUID);
                // Server TX notifies the client; server RX accepts client writes.
                charTx    = await svc.getCharacteristic(this.CHAR_RX_UUID);
                charRx    = await svc.getCharacteristic(this.CHAR_TX_UUID);
                await charRx.startNotifications();
                charRx.addEventListener('characteristicvaluechanged', ev =>
                    this._onData(device.id, ev.target.value)
                );
            } catch (_) {
                console.warn('SecureBT сервис не найден — демо режим');
            }

            this.connections[device.id] = {
                device, server, charTx, charRx,
                peerId:          null,
                name:            device.name || 'Устройство',
                verified:        false,
                buffer:          '',
                keyExchangeSent: false,
                keyExchangeDone: false
            };

            await this._exchangeKeys(device.id);
            return true;
        } catch (e) {
            console.error('Connect error:', e);
            if (!opts.silent) UI.showToast('❌ ' + e.message);
            if (opts.reconnect) this._scheduleReconnect(deviceId, { device, name: device.name || 'Устройство' });
            return false;
        }
    },

    // ─── Обмен ключами ───────────────────────────────────────────
    async _exchangeKeys(deviceId) {
        const conn = this.connections[deviceId];
        if (!conn || conn.keyExchangeDone) return;

        try {
            await this._sendKeyExchange(deviceId);

            // Демо: если нет реального BLE — симулируем ответ
            if (!conn.charTx && !conn.isNative) {
                setTimeout(() => this._demoExchange(deviceId), 700);
            }
        } catch (e) {
            console.error('Key exchange error:', e);
        }
    },

    async _sendKeyExchange(deviceId) {
        const conn = this.connections[deviceId];
        if (!conn) return false;
        const myKeys = await CryptoEngine.exportPublicKey();
        const packet = {
            id:     MeshRouter._safePacketId(),
            src:    App.myId,
            dst:    null,
            type:   'KEY_EXCHANGE',
            data:   { keys: myKeys, name: App.displayName || App.myId },
            hop:    0,
            maxHop: 1,
            ts:     Date.now()
        };
        const ok = await this._sendRaw(deviceId, packet);
        if (ok) conn.keyExchangeSent = true;
        return ok;
    },

    async _demoExchange(deviceId) {
        const conn = this.connections[deviceId];
        if (!conn || conn.keyExchangeDone) return;
        // Только в демо/браузерном режиме
        if (IS_NATIVE) return;

        const [kp, sp] = await Promise.all([
            crypto.subtle.generateKey(
                { name: 'ECDH', namedCurve: 'P-256' }, true,
                ['deriveKey', 'deriveBits']),
            crypto.subtle.generateKey(
                { name: 'ECDSA', namedCurve: 'P-256' }, true,
                ['sign', 'verify'])
        ]);
        const [e, s] = await Promise.all([
            crypto.subtle.exportKey('raw', kp.publicKey),
            crypto.subtle.exportKey('raw', sp.publicKey)
        ]);
        await this._handleKeyExchange(deviceId, {
            keys: {
                ecdh:  CryptoEngine.b64(e),
                ecdsa: CryptoEngine.b64(s)
            },
            name: conn.name || 'Demo'
        });
    },

    async _handleKeyExchange(deviceId, data, packetSrc = null) {
        const conn = this.connections[deviceId];
        if (!conn || conn.keyExchangeDone) return;

        try {
            if (!data?.keys?.ecdh || !data?.keys?.ecdsa) {
                throw new Error('Неверные ключи в пакете');
            }

            // БЕЗОПАСНОСТЬ: peerId = хэш публичного ключа пира
            const peerId = await CryptoEngine.peerIdFromKey(data.keys.ecdh);
            if (packetSrc && packetSrc !== peerId) {
                throw new Error('ID пира не совпадает с публичным ключом');
            }
            conn.peerId          = peerId;
            conn.name            = data.name || conn.name || 'Устройство';
            conn.keyExchangeDone = true;

            await CryptoEngine.importPeerKey(peerId, data.keys);
            await CryptoEngine.deriveSecret(peerId);

            // Регистрируем как соседа в mesh
            const deviceId2 = conn.deviceId || conn.device?.id || deviceId;
            MeshRouter.addNeighbor(peerId, deviceId2);

            if (!conn.keyExchangeSent) {
                await this._sendKeyExchange(deviceId);
            }

            const saved = UI.contacts[peerId];
            if (saved?.verified) {
                conn.verified = true;
                conn.name = saved.name || conn.name;
                UI.addContact(conn);
                await this._announceSelf();
                if (typeof GroupChat !== 'undefined') {
                    GroupChat.sendPendingInvitesTo(peerId).catch(() => {});
                }
                UI.showToast('✅ ' + conn.name + ' снова онлайн');
                return;
            }

            const code = await CryptoEngine.getVerifyCode(peerId);
            this._showVerify(conn, code);

        } catch (e) {
            console.error('Key exchange handle error:', e);
            conn.keyExchangeDone = false;
            UI.showToast('❌ Ошибка ключей: ' + e.message);
        }
    },

    _showVerify(conn, code) {
        const nameEl  = document.getElementById('verify-peer-name');
        const codeEl  = document.getElementById('verify-code');
        const modal   = document.getElementById('modal-verify');
        if (nameEl) nameEl.textContent = conn.name || 'Контакт';
        if (codeEl) codeEl.textContent = code;
        if (modal)  modal.classList.remove('hidden');
        this._verifyQueue = conn;
    },

    async _announceSelf() {
        await MeshRouter.broadcast('NODE_ANNOUNCE', {
            nodeId: App.myId,
            name:   App.displayName || App.myId,
            keys:   await CryptoEngine.exportPublicKey()
        });
    },

    async confirmVerify(ok) {
        const modal = document.getElementById('modal-verify');
        if (modal) modal.classList.add('hidden');
        const conn = this._verifyQueue;
        this._verifyQueue = null;
        if (!conn) return;

        if (ok) {
            conn.verified = true;
            // Объявляем себя в mesh
            try {
                await this._announceSelf();
            } catch (_) {}

            UI.addContact(conn);
            if (typeof GroupChat !== 'undefined') {
                GroupChat.sendPendingInvitesTo(conn.peerId).catch(() => {});
            }
            UI.showToast('✅ ' + conn.name + ' верифицирован!');
            UI.switchTab('chats');
        } else {
            UI.showToast('❌ MITM? Соединение разорвано');
            const dId = conn.deviceId || conn.device?.id;
            if (dId) {
                this.disconnect(dId);
                if (conn.peerId) {
                    CryptoEngine.clearPeer(conn.peerId);
                    MeshRouter.removeNeighbor(conn.peerId);
                }
                delete this.connections[dId];
            }
        }
    },

    // ─── Отправка сообщений ──────────────────────────────────────
    async sendMessage(targetPeerId, message, type = 'text') {
        if (!CryptoEngine.sharedSecrets[targetPeerId]) {
            UI.showToast('❌ Нет ключа для этого контакта');
            return false;
        }
        try {
            const payload = await CryptoEngine.encrypt(
                targetPeerId, message, false
            );
            await MeshRouter.sendViaMesh(
                'MSG', { payload, type }, targetPeerId
            );
            return true;
        } catch (e) {
            console.error('sendMessage error:', e);
            return false;
        }
    },

    async sendGroupMessage(groupId, message, type = 'text') {
        if (!CryptoEngine.groupKeys[groupId]) {
            UI.showToast('❌ Нет группового ключа');
            return false;
        }
        try {
            // message для группы всегда строка
            const msgStr = typeof message === 'string'
                ? message
                : CryptoEngine.b64(new Uint8Array(
                    message instanceof Blob
                        ? await message.arrayBuffer()
                        : message
                  ));
            const payload = await CryptoEngine.encrypt(
                groupId, msgStr, true
            );
            await MeshRouter.broadcast('GROUP_MSG', { groupId, payload, type });
            return true;
        } catch (e) {
            console.error('sendGroupMessage error:', e);
            return false;
        }
    },

    // ─── Медиа чанками ───────────────────────────────────────────
    async sendGroupMedia(groupId, blob, type, meta = {}) {
        if (!CryptoEngine.groupKeys[groupId]) {
            UI.showToast('❌ Нет группового ключа');
            return false;
        }
        if (!blob || blob.size > this.MAX_MEDIA_BYTES) {
            UI.showToast('❌ Медиа слишком большое (макс. 10MB)');
            return false;
        }

        const MAX_CHUNK  = 4000;
        const b64        = await this._blobToBase64(blob);
        const total      = Math.ceil(b64.length / MAX_CHUNK);
        if (total > this.MAX_MEDIA_CHUNKS) {
            UI.showToast('❌ Слишком много фрагментов медиа');
            return false;
        }
        const transferId = CryptoEngine.safeUUID();
        const info = {
            mime: blob.type || '',
            name: meta.name || null,
            size: meta.size || blob.size || null,
            duration: meta.duration || null
        };

        UI.showToast(`📤 Отправка в группу (0/${total})...`);

        for (let i = 0; i < total; i++) {
            const chunk   = b64.slice(i * MAX_CHUNK, (i + 1) * MAX_CHUNK);
            const payload = await CryptoEngine.encrypt(groupId, chunk, true);

            const ok = await MeshRouter.broadcast('GROUP_MEDIA_CHUNK', {
                groupId, transferId, index: i, total, type, payload, info
            });
            if (!ok) {
                throw new Error('Group media chunk send failed');
            }

            await new Promise(r => setTimeout(r, 120));
            if (i % 5 === 0 || i === total - 1) {
                UI.showToast(`📤 Отправка в группу (${i+1}/${total})...`);
            }
        }
        UI.showToast('✅ Медиа отправлено!');
        return true;
    },

    async sendMedia(targetPeerId, blob, type, meta = {}) {
        if (!CryptoEngine.sharedSecrets[targetPeerId]) {
            UI.showToast('❌ Нет ключа шифрования');
            return false;
        }
        if (!blob || blob.size > this.MAX_MEDIA_BYTES) {
            UI.showToast('❌ Медиа слишком большое (макс. 10MB)');
            return false;
        }

        const MAX_CHUNK  = 4000;
        const b64        = await this._blobToBase64(blob);
        const total      = Math.ceil(b64.length / MAX_CHUNK);
        if (total > this.MAX_MEDIA_CHUNKS) {
            UI.showToast('❌ Слишком много фрагментов медиа');
            return false;
        }
        const transferId = CryptoEngine.safeUUID();
        const info = {
            mime: blob.type || '',
            name: meta.name || null,
            size: meta.size || blob.size || null,
            duration: meta.duration || null
        };

        UI.showToast(`📤 Отправка (0/${total})...`);

        for (let i = 0; i < total; i++) {
            const chunk   = b64.slice(i * MAX_CHUNK, (i + 1) * MAX_CHUNK);
            const payload = await CryptoEngine.encrypt(targetPeerId, chunk, false);

            const ok = await MeshRouter.sendViaMesh('MEDIA_CHUNK', {
                transferId, index: i, total, type, payload, info
            }, targetPeerId);
            if (!ok) {
                throw new Error('Media chunk send failed');
            }

            await new Promise(r => setTimeout(r, 120));

            if (i % 5 === 0 || i === total - 1) {
                UI.showToast(`📤 Отправка (${i+1}/${total})...`);
            }
        }
        UI.showToast('✅ Медиа отправлено!');
        return true;
    },

    // ─── Низкоуровневая отправка ─────────────────────────────────
    async _sendRaw(deviceId, data) {
        const conn = this.connections[deviceId];
        if (!conn) return false;

        const json  = JSON.stringify(data);
        const bytes = new TextEncoder().encode(json);
        const CHUNK = 490; // BLE MTU с запасом

        if (conn.isServer && window.SecureBTNative?.sendToDevice) {
            try {
                window.SecureBTNative.sendToDevice(deviceId, json);
                return true;
            } catch (e) {
                console.error('Native GATT server send error:', e);
                return false;
            }
        }

        if (conn.isNative) {
            try {
                const BleClient = this._ble();
                if (!BleClient) throw new Error('BLE плагин не найден');
                for (let i = 0; i < bytes.length; i += CHUNK) {
                    const slice = bytes.slice(i, i + CHUNK);
                    const buf   = slice.buffer.slice(
                        slice.byteOffset,
                        slice.byteOffset + slice.byteLength
                    );
                    await BleClient.writeWithoutResponse(
                        deviceId, this.SERVICE_UUID,
                        this.CHAR_RX_UUID, new DataView(buf)
                    );
                    await new Promise(r => setTimeout(r, 20));
                }
                return true;
            } catch (e) {
                console.error('BLE write error:', e);
                return false;
            }
        } else if (conn.charTx) {
            try {
                for (let i = 0; i < bytes.length; i += CHUNK) {
                    await conn.charTx.writeValueWithoutResponse(
                        bytes.slice(i, i + CHUNK)
                    );
                    await new Promise(r => setTimeout(r, 20));
                }
                return true;
            } catch (e) {
                console.error('WebBT write error:', e);
                return false;
            }
        } else {
            // Демо режим
            console.log(`📤 [DEMO→${deviceId.slice(-4)}]`,
                data.type, json.slice(0, 60));
            return true;
        }
    },

    // ─── JSON парсер с защитой ───────────────────────────────────
    _tryParseBuffer(conn) {
        if (!conn.buffer) return null;

        // Защита от OOM
        if (conn.buffer.length > 5 * 1024 * 1024) {
            console.error('Буфер переполнен, сброс');
            conn.buffer = '';
            return null;
        }

        let depth = 0, inStr = false, esc = false, start = -1;

        for (let i = 0; i < conn.buffer.length; i++) {
            const ch = conn.buffer[i];
            if (esc)              { esc = false; continue; }
            if (ch === '\\' && inStr) { esc = true; continue; }
            if (ch === '"')       { inStr = !inStr; continue; }
            if (inStr)            continue;
            if (ch === '{') {
                if (depth === 0) start = i;
                depth++;
            }
            if (ch === '}' && start >= 0) {
                depth--;
                if (depth === 0) {
                    const s = conn.buffer.slice(start, i + 1);
                    conn.buffer = conn.buffer.slice(i + 1).trimStart();
                    try { return JSON.parse(s); }
                    catch (_) { conn.buffer = ''; return null; }
                }
            }
        }

        // Мусор в начале буфера
        if (start === -1 && conn.buffer.length > 200) {
            conn.buffer = '';
        }
        return null;
    },

    async _onData(deviceId, value) {
        const conn = this.connections[deviceId];
        if (!conn) return;
        conn.buffer = (conn.buffer || '') +
            new TextDecoder().decode(value);
        await this._drainBuffer(deviceId, conn);
    },

    async _onDataNative(deviceId, value) {
        const conn = this.connections[deviceId];
        if (!conn) return;
        const raw = value instanceof DataView
            ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
            : (value.buffer ? new Uint8Array(value.buffer) : value);
        conn.buffer = (conn.buffer || '') + new TextDecoder().decode(raw);
        await this._drainBuffer(deviceId, conn);
    },

    async _drainBuffer(deviceId, conn) {
        let packet;
        while ((packet = this._tryParseBuffer(conn)) !== null) {
            // KEY_EXCHANGE обрабатываем напрямую (до MeshRouter)
            if (packet.type === 'KEY_EXCHANGE') {
                await this._handleKeyExchange(deviceId, packet.data, packet.src);
                continue;
            }
            // Остальное через MeshRouter
            const forMe = MeshRouter.receivePacket(packet, deviceId);
            if (forMe) {
                await this._processPacket(forMe, deviceId);
            }
        }
    },

    // ─── Обработка пакетов ───────────────────────────────────────
    async _processPacket(packet, fromDeviceId) {
        if (!packet?.type) return;

        switch (packet.type) {

            case 'KEY_EXCHANGE':
                await this._handleKeyExchange(fromDeviceId, packet.data, packet.src);
                break;

            case 'NODE_ANNOUNCE': {
                const { nodeId, keys } = packet.data || {};
                if (!nodeId || nodeId === App.myId) break;
                if (CryptoEngine.publicKeys[nodeId]) break;
                try {
                    // Верифицируем: nodeId должен совпадать с хэшем ключа
                    const derived = await CryptoEngine.peerIdFromKey(keys.ecdh);
                    if (derived !== nodeId) {
                        console.warn('NODE_ANNOUNCE: ID ≠ hash(key)! Отклонено');
                        break;
                    }
                    await CryptoEngine.importPeerKey(nodeId, keys);
                    await CryptoEngine.deriveSecret(nodeId);
                } catch (e) {
                    console.error('NODE_ANNOUNCE error:', e);
                }
                break;
            }

            case 'HEARTBEAT':
                MeshRouter.handleHeartbeat(packet);
                break;

            case 'MSG': {
                const peerId = packet.src;
                if (!peerId || !CryptoEngine.sharedSecrets[peerId]) break;
                if (!UI.contacts[peerId]?.verified) {
                    console.warn('MSG от неверифицированного пира отклонён:', peerId);
                    break;
                }
                try {
                    const { payload, type } = packet.data;
                    if (type === 'text') {
                        const text = await CryptoEngine.decryptText(
                            peerId, payload, false
                        );
                        ChatUI.receiveMessage(peerId, text, 'text');
                    } else {
                        const buf = await CryptoEngine.decrypt(
                            peerId, payload, false
                        );
                        ChatUI.receiveMessage(peerId, { buf, type }, type);
                    }
                } catch (e) {
                    console.error('MSG decrypt error:', e);
                    if (e.message.includes('MITM') ||
                        e.message.includes('Replay')) {
                        UI.showToast('⚠️ ' + e.message);
                    }
                }
                break;
            }

            case 'GROUP_MSG': {
                const { groupId, payload, type } = packet.data || {};
                const sender = packet.src;
                if (!groupId || !sender) break;
                if (!CryptoEngine.groupKeys[groupId]) break;
                if (sender !== App.myId && !UI.contacts[sender]?.verified) {
                    console.warn('GROUP_MSG от неверифицированного пира:', sender);
                    break;
                }

                // Проверяем членство
                const grp = UI.groups[groupId];
                if (grp?.members && !grp.members.includes(sender)) {
                    console.warn('GROUP_MSG от не-участника:', sender);
                    break;
                }

                try {
                    if (type === 'text') {
                        const text = await CryptoEngine.decryptText(
                            groupId, payload, true, sender
                        );
                        GroupChat.receiveMessage(groupId, sender, text, 'text');
                    } else {
                        const buf = await CryptoEngine.decrypt(
                            groupId, payload, true, sender
                        );
                        GroupChat.receiveMessage(
                            groupId, sender, { buf, type }, type
                        );
                    }
                } catch (e) {
                    console.error('GROUP_MSG decrypt error:', e);
                }
                break;
            }

            case 'GROUP_INVITE': {
                const { groupId, groupName, encryptedKey,
                        members, adminId } = packet.data || {};
                const sender = packet.src;

                if (!groupId || !sender) break;
                if (!CryptoEngine.sharedSecrets[sender]) {
                    console.warn('GROUP_INVITE от неизвестного:', sender);
                    break;
                }
                if (!UI.contacts[sender]?.verified) {
                    console.warn('GROUP_INVITE от неверифицированного:', sender);
                    break;
                }
                if (!members?.includes(sender)) {
                    console.warn('GROUP_INVITE: отправитель не в списке');
                    break;
                }

                try {
                    const keyB64 = await CryptoEngine.decryptGroupKeyFromPeer(
                        sender, encryptedKey
                    );
                    await CryptoEngine.importGroupKey(groupId, keyB64);
                    GroupChat.addGroup({
                        groupId, name: groupName,
                        members, myRole: 'member', adminId
                    });
                    UI.showToast(`👥 Приглашение: ${groupName}`);
                } catch (e) {
                    console.error('GROUP_INVITE error:', e);
                }
                break;
            }

            case 'MEDIA_CHUNK': {
                const { transferId, index, total,
                        type, payload, info } = packet.data || {};
                const peerId = packet.src;

                if (!transferId || !peerId) break;
                if (!CryptoEngine.sharedSecrets[peerId]) break;
                if (!UI.contacts[peerId]?.verified) break;
                if (typeof index !== 'number' || typeof total !== 'number') break;
                if (!Number.isInteger(index) || !Number.isInteger(total)) break;
                if (index < 0 || total <= 0 || index >= total) break;
                if (total > this.MAX_MEDIA_CHUNKS) {
                    console.warn('MEDIA_CHUNK отклонён: слишком много частей');
                    break;
                }

                if (!this._mediaBuffers[transferId]) {
                    if (Object.keys(this._mediaBuffers).length >= this.MAX_ACTIVE_MEDIA_TRANSFERS) {
                        console.warn('MEDIA_CHUNK rejected: too many active transfers');
                        break;
                    }
                    this._mediaBuffers[transferId] = {
                        chunks: new Array(total).fill(null),
                        received: 0, total, type, peerId,
                        info: info || {}
                    };
                    // Таймаут 5 минут
                    this._mbTimers[transferId] = setTimeout(() => {
                        delete this._mediaBuffers[transferId];
                        delete this._mbTimers[transferId];
                    }, 300000);
                }

                const xfer = this._mediaBuffers[transferId];
                if (xfer.peerId !== peerId || xfer.total !== total) break;
                // Защита от дублей
                if (xfer.chunks[index] !== null) break;

                try {
                    const chunk = await CryptoEngine.decryptText(
                        peerId, payload, false
                    );
                    xfer.chunks[index] = chunk;
                    xfer.received++;

                    if (xfer.received === xfer.total) {
                        clearTimeout(this._mbTimers[transferId]);
                        delete this._mbTimers[transferId];
                        delete this._mediaBuffers[transferId];

                        const fullB64  = xfer.chunks.join('');
                        if (fullB64.length > Math.ceil(this.MAX_MEDIA_BYTES * 4 / 3) + 64) {
                            throw new Error('Медиа превышает лимит');
                        }
                        const binary   = atob(fullB64);
                        const bytes    = new Uint8Array(binary.length);
                        for (let i = 0; i < binary.length; i++) {
                            bytes[i] = binary.charCodeAt(i);
                        }
                        const blob    = new Blob(
                            [bytes],
                            { type: xfer.info?.mime || '' }
                        );
                        const blobUrl = ChatUI._createBlobUrl(blob);
                        ChatUI.receiveMessage(
                            peerId,
                            {
                                blobUrl,
                                type: xfer.type,
                                duration: xfer.info?.duration || null,
                                fileName: xfer.info?.name || null,
                                fileSize: xfer.info?.size || bytes.length
                            },
                            xfer.type
                        );
                    }
                } catch (e) {
                    console.error('MEDIA_CHUNK error:', e);
                }
                break;
            }

            case 'GROUP_MEDIA_CHUNK': {
                const { groupId, transferId, index, total,
                        type, payload, info } = packet.data || {};
                const sender = packet.src;

                if (!groupId || !transferId || !sender) break;
                if (!CryptoEngine.groupKeys[groupId]) break;
                if (sender !== App.myId && !UI.contacts[sender]?.verified) break;
                const grp = UI.groups[groupId];
                if (grp?.members && !grp.members.includes(sender)) break;
                if (typeof index !== 'number' || typeof total !== 'number') break;
                if (!Number.isInteger(index) || !Number.isInteger(total)) break;
                if (index < 0 || total <= 0 || index >= total) break;
                if (total > this.MAX_MEDIA_CHUNKS) break;

                const bufferId = groupId + ':' + sender + ':' + transferId;
                if (!this._mediaBuffers[bufferId]) {
                    if (Object.keys(this._mediaBuffers).length >= this.MAX_ACTIVE_MEDIA_TRANSFERS) {
                        console.warn('GROUP_MEDIA_CHUNK rejected: too many active transfers');
                        break;
                    }
                    this._mediaBuffers[bufferId] = {
                        chunks: new Array(total).fill(null),
                        received: 0, total, type, peerId: sender,
                        groupId, info: info || {}
                    };
                    this._mbTimers[bufferId] = setTimeout(() => {
                        delete this._mediaBuffers[bufferId];
                        delete this._mbTimers[bufferId];
                    }, 300000);
                }

                const xfer = this._mediaBuffers[bufferId];
                if (xfer.peerId !== sender || xfer.total !== total) break;
                if (xfer.chunks[index] !== null) break;

                try {
                    const chunk = await CryptoEngine.decryptText(
                        groupId, payload, true, sender
                    );
                    xfer.chunks[index] = chunk;
                    xfer.received++;

                    if (xfer.received === xfer.total) {
                        clearTimeout(this._mbTimers[bufferId]);
                        delete this._mbTimers[bufferId];
                        delete this._mediaBuffers[bufferId];

                        const fullB64 = xfer.chunks.join('');
                        if (fullB64.length > Math.ceil(this.MAX_MEDIA_BYTES * 4 / 3) + 64) {
                            throw new Error('Медиа превышает лимит');
                        }
                        const binary = atob(fullB64);
                        const bytes  = new Uint8Array(binary.length);
                        for (let i = 0; i < binary.length; i++) {
                            bytes[i] = binary.charCodeAt(i);
                        }
                        const blob = new Blob(
                            [bytes],
                            { type: xfer.info?.mime || '' }
                        );
                        const blobUrl = ChatUI._createBlobUrl(blob);
                        GroupChat.receiveMessage(
                            groupId,
                            sender,
                            {
                                blobUrl,
                                type: xfer.type,
                                duration: xfer.info?.duration || null,
                                fileName: xfer.info?.name || null,
                                fileSize: xfer.info?.size || bytes.length
                            },
                            xfer.type
                        );
                    }
                } catch (e) {
                    console.error('GROUP_MEDIA_CHUNK error:', e);
                }
                break;
            }

            case 'TYPING':
                if (packet.src) ChatUI.showTyping(packet.src);
                break;

            case 'CALL_SIGNAL': {
                const peerId = packet.src;
                const { payload } = packet.data || {};
                if (!peerId || !payload || !CryptoEngine.sharedSecrets[peerId]) break;
                if (!UI.contacts[peerId]?.verified) break;
                try {
                    const text = await CryptoEngine.decryptText(peerId, payload, false);
                    const msg = JSON.parse(text);
                    if (typeof InternetManager !== 'undefined') {
                        await InternetManager.handleCallMsg(peerId, msg);
                    }
                } catch (e) {
                    console.error('CALL_SIGNAL error:', e);
                }
                break;
            }

            default:
                console.log('Неизвестный пакет:', packet.type);
        }
    },

    // ─── Отключения ──────────────────────────────────────────────
    _onDisconnect(device) {
        this._handleDisconnect(
            this.connections[device.id], device.id,
            device.name || 'Устройство'
        );
    },

    _onDisconnectNative(deviceId) {
        this._handleDisconnect(
            this.connections[deviceId], deviceId, 'Устройство'
        );
    },

    _handleDisconnect(conn, deviceId, displayName) {
        if (!conn) return;
        const manual = !!(conn.manualDisconnect || this._manualDisconnects[deviceId]);
        const pfs = document.getElementById('toggle-pfs')?.checked;
        if (manual && pfs && conn.peerId) CryptoEngine.clearPeer(conn.peerId);
        if (conn.peerId) MeshRouter.removeNeighbor(conn.peerId);
        UI.onDisconnect(conn);
        delete this.connections[deviceId];
        UI.showToast('📴 ' + (conn.name || displayName) +
            (manual ? ' отключился' : ' вне связи, пробую восстановить'));
        if (!manual) this._scheduleReconnect(deviceId, conn);
        delete this._manualDisconnects[deviceId];
    },

    disconnect(deviceId) {
        const conn = this.connections[deviceId];
        if (!conn) return;
        conn.manualDisconnect = true;
        this._manualDisconnects[deviceId] = true;
        this._clearReconnect(deviceId);
        try {
            if (conn.isNative) {
                this._ble()?.disconnect(deviceId).catch(() => {});
            } else {
                conn.device?.gatt?.disconnect();
            }
        } catch (_) {}
    },

    _clearReconnect(deviceId) {
        if (this._reconnectTimers[deviceId]) {
            clearTimeout(this._reconnectTimers[deviceId]);
            delete this._reconnectTimers[deviceId];
        }
        delete this._reconnectAttempts[deviceId];
    },

    _scheduleReconnect(deviceId, oldConn) {
        if (!deviceId || this._manualDisconnects[deviceId]) return;
        if (this.connections[deviceId] || this._reconnectTimers[deviceId]) return;
        const attempt = (this._reconnectAttempts[deviceId] || 0) + 1;
        this._reconnectAttempts[deviceId] = attempt;
        const delay = Math.min(30000, 1000 * Math.pow(1.7, attempt - 1));

        this._reconnectTimers[deviceId] = setTimeout(async () => {
            delete this._reconnectTimers[deviceId];
            if (this._manualDisconnects[deviceId] || this.connections[deviceId]) return;
            const name = oldConn?.name || this._pending[deviceId]?.name || 'Устройство';
            const ok = oldConn?.isNative
                ? await this._connectNative(deviceId, name, {
                    reconnect: true,
                    silent: attempt > 1
                })
                : await this.connect(deviceId, {
                    reconnect: true,
                    silent: attempt > 1
                });
            if (!ok && attempt >= 8) {
                UI.showToast('⚫ ' + name + ' оффлайн');
            } else if (ok) {
                this._clearReconnect(deviceId);
            }
        }, delay);
    },

    _blobToBase64(blob) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload  = () => resolve(reader.result.split(',')[1]);
            reader.onerror = reject;
            reader.readAsDataURL(blob);
        });
    },

    // Для совместимости с NativeEvents
    _handleIncomingPacket(packet) {
        if (packet) this._processPacket(packet, null);
    }
};

// ─── Обработчик событий от Java GATT сервера ─────────────────────
window.NativeEvents = {
    onBluetoothReady() {
        console.log('✅ BT готов');
        if (typeof UI !== 'undefined') UI.showToast('✅ Bluetooth активен');
    },
    onBluetoothDisabled() {
        if (typeof UI !== 'undefined') UI.showToast('❌ Включи Bluetooth!');
    },
    onPermissionDenied(data) {
        if (typeof UI !== 'undefined')
            UI.showToast('❌ Нет разрешений BT');
        console.error('Permission denied:', data);
    },
    onAdvertisingStarted() {
        console.log('📢 Advertising активен');
        if (typeof UI !== 'undefined')
            UI.showToast('📢 Устройство видимо для других!');
    },
    onAdvertisingFailed(data) {
        if (typeof UI !== 'undefined')
            UI.showToast('⚠️ Advertising ошибка: ' + data.error);
    },
    onDeviceConnected(data) {
        if (!data?.deviceId) return;
        console.log('📱 Подключилось:', data.deviceId);
        if (!BT.connections[data.deviceId]) {
            BT.connections[data.deviceId] = {
                deviceId:        data.deviceId,
                name:            data.name || 'Устройство',
                peerId:          null,
                verified:        false,
                buffer:          '',
                isNative:        true,
                isServer:        true,
                keyExchangeSent: false,
                keyExchangeDone: false
            };
        }
        if (typeof UI !== 'undefined')
            UI.showToast('📱 Подключилось: ' + (data.name || data.deviceId));
    },
    onDeviceDisconnected(data) {
        if (!data?.deviceId) return;
        BT._onDisconnectNative(data.deviceId);
    },
    onDataReceived(data) {
        // Данные от клиента через GATT сервер
        if (!data?.deviceId || !data?.data) return;
        const conn = BT.connections[data.deviceId];
        if (!conn) return;
        // Добавляем в буфер и обрабатываем
        conn.buffer = (conn.buffer || '') + JSON.stringify(data.data);
        BT._drainBuffer(data.deviceId, conn).catch(e =>
            console.error('NativeEvents.onDataReceived error:', e)
        );
    }
};
