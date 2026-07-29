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
    _mediaAckWaiters: {},
    _receivedMediaAcks: new Map(),
    _mediaCompleteWaiters: {},
    _completedMediaTransfers: new Map(),
    _scanFound:   0,
    _reconnectTimers: {},
    _reconnectAttempts: {},
    _manualDisconnects: {},
    _rawQueues: {},
    _rawActive: {},
    _disconnectGraceTimers: {},
    _activeTransfers: 0,
    _backgroundScanning: false,
    MAX_MEDIA_BYTES: 10 * 1024 * 1024,
    MAX_MEDIA_CHUNKS: 4096,

    SERVICE_UUID: '0000fff0-0000-1000-8000-00805f9b34fb',
    CHAR_TX_UUID: '0000fff1-0000-1000-8000-00805f9b34fb',
    CHAR_RX_UUID: '0000fff2-0000-1000-8000-00805f9b34fb',

    // ─── Режим ───────────────────────────────────────────────────
    setMode(isBLE) {
        if (!isBLE && !IS_NATIVE) {
            UI.showToast('⚠️ Classic Bluetooth доступен только в APK');
            isBLE = true;
        }
        this.mode = isBLE ? 'ble' : 'classic';
        const classic = document.getElementById('toggle-classic');
        const ble = document.getElementById('toggle-ble');
        if (classic) classic.checked = !isBLE;
        if (ble) ble.checked = isBLE;
        const lbl = document.getElementById('bt-mode-label');
        const rng = document.getElementById('bt-range-label');
        if (lbl) lbl.textContent = isBLE ? 'BLE' : 'Classic';
        if (rng) rng.textContent = isBLE ? '~100м' : '~10-30м';
        if (!isBLE && window.SecureBTNative?.startClassicServer) {
            window.SecureBTNative.startClassicServer();
        }
    },

    setClassicMode(v) {
        this.setMode(!v);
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

                async getServices(deviceId) {
                    const result = await plugin.getServices({ deviceId });
                    return result?.services || [];
                },

                async discoverServices(deviceId) {
                    if (typeof plugin.discoverServices === 'function') {
                        return plugin.discoverServices({ deviceId });
                    }
                },

                async writeWithoutResponse(deviceId, service, characteristic, value) {
                    return plugin.writeWithoutResponse({
                        deviceId,
                        service,
                        characteristic,
                        value: this._dataViewToHex(value)
                    });
                },

                async write(deviceId, service, characteristic, value) {
                    return plugin.write({
                        deviceId,
                        service,
                        characteristic,
                        value: this._dataViewToHex(value)
                    });
                },

                async requestConnectionPriority(deviceId, connectionPriority) {
                    return plugin.requestConnectionPriority({ deviceId, connectionPriority });
                },

                async getMtu(deviceId) {
                    const result = await plugin.getMtu({ deviceId });
                    return result?.value;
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
        const needsLocation = this.mode !== 'classic' && this._androidMajor() < 12;
        if (!(await this._checkRadioState(needsLocation))) return;
        const list = document.getElementById('devices-list');
        if (list) list.innerHTML = '';
        this._scanFound = 0;

        if (IS_NATIVE && this.mode === 'classic') await this._scanClassicNative();
        else if (IS_NATIVE) await this._scanNative();
        else                await this._scanWeb();
    },

    async _backgroundScan() {
        if (!IS_NATIVE || this.mode !== 'ble' || this._backgroundScanning) return false;
        if (!(await this._checkRadioState(this._androidMajor() < 12, true))) return false;
        const candidates = Object.values(UI.contacts || {})
            .filter(c => c?.verified && c.deviceId && !this.connections[c.deviceId]);
        if (!candidates.length) return false;
        const wanted = new Map(candidates.map(c => [c.deviceId, c]));
        const BleClient = this._ble();
        if (!BleClient) return false;
        this._backgroundScanning = true;
        let matched = false;
        try {
            await BleClient.initialize({ androidNeverForLocation: this._androidMajor() >= 12 });
            await BleClient.requestLEScan(
                { services: [this.SERVICE_UUID], allowDuplicates: false },
                async result => {
                    const deviceId = result?.device?.deviceId;
                    const contact = wanted.get(deviceId);
                    if (!contact || matched || this.connections[deviceId]) return;
                    matched = true;
                    this._pending[deviceId] = {
                        deviceId,
                        name: contact.name || this._scanDeviceName(result, deviceId)
                    };
                    try { await BleClient.stopLEScan(); } catch (_) {}
                    await this._connectNative(deviceId, contact.name, {
                        reconnect: true,
                        silent: true
                    });
                }
            );
            setTimeout(async () => {
                try { await BleClient.stopLEScan(); } catch (_) {}
                this._backgroundScanning = false;
            }, 6000);
            return true;
        } catch (e) {
            this._backgroundScanning = false;
            console.warn('Background reconnect scan failed:', e);
            return false;
        }
    },

    _androidMajor() {
        const match = navigator.userAgent.match(/Android\s+(\d+)/i);
        return match ? Number(match[1]) : 99;
    },

    async _checkRadioState(requireLocation = true, silent = false) {
        if (!IS_NATIVE || !window.SecureBTNative?.getRadioState) return true;
        try {
            const state = JSON.parse(window.SecureBTNative.getRadioState());
            if (!state.bluetooth && requireLocation && !state.location) {
                if (!silent) UI.showToast('Включите геолокацию и Bluetooth');
                return false;
            }
            if (!state.bluetooth) {
                if (!silent) UI.showToast('Включите Bluetooth');
                return false;
            }
            if (requireLocation && !state.location) {
                if (!silent) UI.showToast('Включите геолокацию');
                return false;
            }
        } catch (e) {
            console.warn('Radio state check failed:', e);
        }
        return true;
    },

    // ─── Classic Bluetooth: APK + заранее спаренные устройства ───
    async _scanClassicNative() {
        const status = document.getElementById('scan-status');
        const btn    = document.getElementById('btn-scan');
        if (btn) { btn.disabled = true; btn.textContent = '⏳ Поиск...'; }
        if (status) status.textContent = 'Classic: проверяю спаренные устройства...';

        try {
            if (!window.SecureBTNative?.listClassicDevices) {
                throw new Error('Classic bridge недоступен');
            }
            window.SecureBTNative.startClassicServer?.();
            const devices = JSON.parse(window.SecureBTNative.listClassicDevices() || '[]');
            devices.forEach(d => this._renderClassicDevice(d));
            if (status) {
                status.textContent = devices.length
                    ? `Classic: найдено спаренных ${devices.length}`
                    : 'Classic: сначала спарь телефоны в настройках Android Bluetooth';
            }
        } catch (e) {
            console.error('Classic scan error:', e);
            if (status) status.textContent = 'Classic Bluetooth недоступен';
            UI.showToast('❌ ' + e.message);
        } finally {
            if (btn) { btn.disabled = false; btn.textContent = '📡 Начать поиск'; }
        }
    },

    _renderClassicDevice(device) {
        const list = document.getElementById('devices-list');
        if (!list || !device?.deviceId) return;
        if (document.getElementById('dev-' + device.deviceId)) return;
        this._scanFound++;

        const el  = document.createElement('div');
        el.className = 'device-item';
        el.id     = 'dev-' + device.deviceId;

        const icon = document.createElement('div');
        icon.className   = 'device-icon';
        icon.textContent = '🔷';

        const info = document.createElement('div');
        info.className = 'device-info';

        const dname = document.createElement('div');
        dname.className   = 'device-name';
        dname.textContent = device.name || 'Classic устройство';

        const dsub = document.createElement('div');
        dsub.className   = 'device-sub';
        dsub.textContent = 'Classic Bluetooth · RFCOMM · ' + (device.address || '');

        info.appendChild(dname);
        info.appendChild(dsub);

        const btn = document.createElement('button');
        btn.className   = 'btn-connect';
        btn.textContent = 'Подключить';
        btn.addEventListener('click', () =>
            this._connectClassic(device.deviceId, device.name || 'Classic')
        );

        el.appendChild(icon);
        el.appendChild(info);
        el.appendChild(btn);
        list.appendChild(el);
        this._pending[device.deviceId] = { ...device, isClassic: true };
    },

    async _connectClassic(deviceId, name, opts = {}) {
        if (!IS_NATIVE || !window.SecureBTNative?.connectClassic) {
            UI.showToast('❌ Classic Bluetooth доступен только в APK');
            return false;
        }
        if (!opts.silent) UI.showToast('⏳ Classic подключение к ' + name + '...');
        try {
            if (!opts.reconnect) this._clearReconnect(deviceId);
            delete this._manualDisconnects[deviceId];
            this._clearDisconnectGrace(deviceId);
            this.connections[deviceId] = {
                deviceId, name,
                peerId:          null,
                verified:        false,
                buffer:          '',
                isNative:        true,
                isClassic:       true,
                keyExchangeSent: false,
                keyExchangeDone: false
            };
            window.SecureBTNative.startClassicServer?.();
            window.SecureBTNative.connectClassic(deviceId);
            return true;
        } catch (e) {
            console.error('Classic connect error:', e);
            if (!opts.silent) UI.showToast('❌ ' + e.message);
            delete this.connections[deviceId];
            return false;
        }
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
            await BleClient.initialize({ androidNeverForLocation: this._androidMajor() >= 12 });
            await BleClient.requestLEScan(
                { services: [this.SERVICE_UUID], allowDuplicates: false },
                r => this._renderNativeDevice(r)
            );
            if (status) status.textContent = '📡 Сканирование 15с...';

            setTimeout(async () => {
                try { await BleClient.stopLEScan(); } catch (_) {}
                if (status) {
                    status.textContent = '📡 Широкий BLE-поиск...';
                }
                try {
                    await BleClient.requestLEScan(
                        { services: [this.SERVICE_UUID], allowDuplicates: false, scanMode: 2 },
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

    _scanDeviceName(result, deviceId) {
        const candidates = [
            result?.localName,
            result?.name,
            result?.device?.name,
            result?.advertisement?.localName,
            result?.advertising?.localName,
            result?.scanRecord?.localName
        ].map(v => String(v || '').trim()).filter(Boolean);
        const name = candidates.find(v =>
            !/^(unknown|device|устройство)$/i.test(v)
        );
        return name || `SecureBT ${String(deviceId || '').slice(-5)}`;
    },

    _renderNativeDevice(result) {
        const list = document.getElementById('devices-list');
        if (!list) return;
        const deviceId = result.device?.deviceId;
        if (!deviceId) return;
        const existing = document.getElementById('dev-' + deviceId);
        if (existing) {
            const rawName = this._scanDeviceName(result, deviceId);
            const nameEl = existing.querySelector('.device-name');
            if (nameEl && rawName && !/^SecureBT\s/i.test(rawName)) {
                nameEl.textContent = rawName;
            }
            return;
        }
        this._scanFound++;
        const status = document.getElementById('scan-status');
        if (status) status.textContent = `📡 Найдено: ${this._scanFound}`;

        const rawName = this._scanDeviceName(result, deviceId);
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
            this._clearDisconnectGrace(deviceId);
            await BleClient.connect(deviceId, () =>
                this._onDisconnectNative(deviceId)
            );
            if (typeof BleClient.requestConnectionPriority === 'function') {
                await BleClient.requestConnectionPriority(deviceId, 1).catch(() => {});
            }
            await this._tuneBleConnection(BleClient, deviceId);
            await this._waitForGattProfile(BleClient, deviceId);
            await this._startSecureNotifications(BleClient, deviceId,
                value => this._onDataNative(deviceId, value));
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
    async _tuneBleConnection(BleClient, deviceId) {
        try {
            if (BleClient.requestConnectionPriority) {
                await BleClient.requestConnectionPriority(deviceId, 1);
            }
        } catch (e) {
            console.warn('BLE priority request failed:', e);
        }
        try {
            if (BleClient.getMtu) {
                const mtu = await BleClient.getMtu(deviceId);
                console.log('BLE MTU:', mtu);
            }
        } catch (e) {
            console.warn('BLE MTU read failed:', e);
        }
    },

    _uuidEq(a, b) {
        return String(a || '').toLowerCase() === String(b || '').toLowerCase();
    },

    _hasSecureBtGattProfile(services) {
        const svc = (services || []).find(s => this._uuidEq(s.uuid, this.SERVICE_UUID));
        if (!svc) return false;
        const chars = svc.characteristics || [];
        return chars.some(c => this._uuidEq(c.uuid, this.CHAR_TX_UUID)) &&
               chars.some(c => this._uuidEq(c.uuid, this.CHAR_RX_UUID));
    },

    async _waitForGattProfile(BleClient, deviceId) {
        let lastError = null;
        for (let attempt = 0; attempt < 7; attempt++) {
            try {
                // Plugin also refreshes Android GATT cache here. Required after
                // changing TX from NOTIFY to reliable INDICATE.
                if (BleClient.discoverServices) {
                    await BleClient.discoverServices(deviceId).catch(() => {});
                }
                if (BleClient.getServices) {
                    const services = await BleClient.getServices(deviceId);
                    if (this._hasSecureBtGattProfile(services)) return true;
                } else if (attempt > 1) {
                    return true;
                }
            } catch (e) {
                lastError = e;
                console.warn('GATT profile wait failed:', e);
            }
            await new Promise(r => setTimeout(r, 250 + attempt * 250));
        }
        throw new Error('SecureBT BLE characteristic not found' +
            (lastError?.message ? ': ' + lastError.message : ''));
    },

    async _startSecureNotifications(BleClient, deviceId, callback) {
        let lastError = null;
        for (let attempt = 0; attempt < 5; attempt++) {
            try {
                await BleClient.startNotifications(
                    deviceId, this.SERVICE_UUID, this.CHAR_TX_UUID, callback
                );
                return true;
            } catch (e) {
                lastError = e;
                console.warn('startNotifications retry:', e);
                if (BleClient.discoverServices) {
                    await BleClient.discoverServices(deviceId).catch(() => {});
                }
                await new Promise(r => setTimeout(r, 300 + attempt * 350));
            }
        }
        throw new Error('SecureBT BLE notifications failed' +
            (lastError?.message ? ': ' + lastError.message : ''));
    },

    async startAdvertising() {
        if (IS_NATIVE && window.SecureBTNative?.startBleServer) {
            try {
                window.SecureBTNative.startBleServer();
                window.SecureBTNative?.startClassicServer?.();
                UI.showToast('BLE visibility enabled');
            } catch (e) {
                console.warn('BLE visibility restart failed:', e);
                UI.showToast('BLE visibility failed');
            }
            return;
        }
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
            this._clearDisconnectGrace(deviceId);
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
            data:   { keys: myKeys, name: App.displayName || App.myId, avatar: App.avatar || null },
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
            conn.keys            = data.keys;
            conn.avatar          = data.avatar || conn.avatar || null;
            conn.keyExchangeDone = true;

            await CryptoEngine.importPeerKey(peerId, data.keys);
            await CryptoEngine.deriveSecret(peerId);

            // Регистрируем как соседа в mesh
            const deviceId2 = conn.deviceId || conn.device?.id || deviceId;
            MeshRouter.addNeighbor(peerId, deviceId2);

            if (!conn.keyExchangeSent) {
                await this._sendKeyExchange(deviceId);
            }
            this._scheduleKeyExchangeAck(deviceId, peerId);

            const saved = UI.contacts[peerId];
            if (saved?.verified) {
                conn.verified = true;
                conn.name = saved.name || conn.name;
                conn.avatar = conn.avatar || saved.avatar || null;
                UI.addContact(conn);
                await this._announceSelf().catch(e =>
                    console.warn('Reconnect announce failed:', e)
                );
                if (typeof GroupChat !== 'undefined') {
                    GroupChat.sendPendingInvitesTo(peerId).catch(() => {});
                }
                this._flushPendingDeletes().catch(() => {});
                UI.showToast('✅ ' + conn.name + ' снова онлайн');
                return;
            }

            const code = await CryptoEngine.getVerifyCode(peerId);
            this._showVerify(conn, code);

        } catch (e) {
            console.error('Key exchange handle error:', e);
            conn.keyExchangeDone = false;
            conn.keyExchangeAckScheduled = false;
            UI.showToast('❌ Ошибка ключей: ' + e.message);
        }
    },

    _scheduleKeyExchangeAck(deviceId, peerId) {
        const conn = this.connections[deviceId];
        if (!conn || conn.keyExchangeAckScheduled) return;
        conn.keyExchangeAckScheduled = true;

        // Some Android BLE stacks drop the first server->client packet right
        // after connect. Re-send our public keys a few times so both phones
        // show the verification code during one connection.
        [250, 900, 1800].forEach(delay => {
            setTimeout(() => {
                const latest = this.connections[deviceId];
                if (!latest || latest.peerId !== peerId) return;
                this._sendKeyExchange(deviceId).catch(e =>
                    console.warn('KEY_EXCHANGE ack retry failed:', e)
                );
            }, delay);
        });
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
            avatar: App.avatar || null,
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
            this._flushPendingDeletes().catch(() => {});
            if (typeof GroupChat !== 'undefined') {
                GroupChat.sendPendingInvitesTo(conn.peerId).catch(() => {});
            }
            UI.showToast('✅ ' + conn.name + ' верифицирован!');
            UI.switchTab('chats');
        } else {
            UI.showToast('Коды не совпали. Соединение разорвано — подключитесь снова и сравните код.');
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
    async sendMessage(targetPeerId, message, type = 'text', messageId = null) {
        if (!CryptoEngine.sharedSecrets[targetPeerId]) {
            UI.showToast('❌ Нет ключа для этого контакта');
            return false;
        }
        try {
            const payload = await CryptoEngine.encrypt(
                targetPeerId, message, false
            );
            return await MeshRouter.sendViaMesh(
                'MSG', { payload, type, messageId }, targetPeerId
            );
        } catch (e) {
            console.error('sendMessage error:', e);
            return false;
        }
    },

    async sendGroupMessage(groupId, message, type = 'text', messageId = null) {
        if (!CryptoEngine.groupKeys[groupId]) {
            UI.showToast('❌ Нет группового ключа');
            return false;
        }
        try {
            // message для группы всегда строка
            const msgStr = typeof message === 'string'
                ? message
                : CryptoEngine.b64(
                    message instanceof Blob
                        ? await this._blobToBytes(message)
                        : new Uint8Array(message)
                  );
            const payload = await CryptoEngine.encrypt(
                groupId, msgStr, true
            );
            return await MeshRouter.broadcast(
                'GROUP_MSG', { groupId, payload, type, messageId }
            );
        } catch (e) {
            console.error('sendGroupMessage error:', e);
            return false;
        }
    },

    async deleteMessage(chatId, msg, isGroup = false, skipQueue = false) {
        if (!chatId || !msg?.messageId) return false;
        try {
            const body = JSON.stringify({ messageId: msg.messageId });
            let ok = false;
            if (isGroup) {
                if (!CryptoEngine.groupKeys[chatId]) return false;
                const payload = await CryptoEngine.encrypt(chatId, body, true);
                ok = await MeshRouter.broadcast('GROUP_DELETE', {
                    groupId: chatId,
                    payload
                });
            } else {
                if (!CryptoEngine.sharedSecrets[chatId]) return false;
                const payload = await CryptoEngine.encrypt(chatId, body, false);
                ok = await MeshRouter.sendViaMesh(
                    'DELETE_MSG', { payload }, chatId
                );
            }
            if (!ok && !skipQueue) this._queueDelete(chatId, msg.messageId, isGroup);
            return ok || !skipQueue;
        } catch (e) {
            console.warn('Delete message send failed:', e);
            if (!skipQueue) {
                this._queueDelete(chatId, msg.messageId, isGroup);
                return true;
            }
            return false;
        }
    },

    _queueDelete(chatId, messageId, isGroup) {
        try {
            const key = 'sbt_pending_deletes';
            const list = JSON.parse(localStorage.getItem(key) || '[]');
            if (!list.some(x => x.chatId === chatId && x.messageId === messageId)) {
                list.push({ chatId, messageId, isGroup: !!isGroup });
            }
            localStorage.setItem(key, JSON.stringify(list.slice(-100)));
        } catch (_) {}
    },

    async _flushPendingDeletes() {
        const key = 'sbt_pending_deletes';
        let list = [];
        try { list = JSON.parse(localStorage.getItem(key) || '[]'); }
        catch (_) {}
        if (!Array.isArray(list) || !list.length) return;
        const keep = [];
        for (const item of list) {
            const ok = await this.deleteMessage(
                item.chatId,
                { messageId: item.messageId },
                !!item.isGroup,
                true
            );
            if (!ok) keep.push(item);
        }
        try { localStorage.setItem(key, JSON.stringify(keep)); } catch (_) {}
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

        const MAX_CHUNK  = type === 'voice' ? 6000 : 8000;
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
            duration: meta.duration || null,
            messageId: meta.messageId || null
        };

        UI.showToast(`📤 Отправка в группу (0/${total})...`);

        this._activeTransfers++;
        try {
            for (let i = 0; i < total; i++) {
                const chunk   = b64.slice(i * MAX_CHUNK, (i + 1) * MAX_CHUNK);
                const payload = await CryptoEngine.encrypt(groupId, chunk, true);

                await this._sendMediaChunkWithRetry(() =>
                    MeshRouter.broadcast('GROUP_MEDIA_CHUNK', {
                        groupId, transferId, index: i, total, type, payload, info
                    })
                );

                await new Promise(r => setTimeout(r, 8));
                if (i % 5 === 0 || i === total - 1) {
                    UI.showToast(`📤 Отправка в группу (${i+1}/${total})...`);
                }
            }
        } finally {
            this._activeTransfers = Math.max(0, this._activeTransfers - 1);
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

        const routeDeviceId = MeshRouter._resolveDeviceId(targetPeerId);
        const serverPath = !!this.connections[routeDeviceId]?.isServer;
        // GATT peripheral -> central is slower and needs smaller recoverable frames.
        const MAX_CHUNK  = serverPath ? 1800 : (type === 'voice' ? 6000 : 8000);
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
            duration: meta.duration || null,
            messageId: meta.messageId || null
        };

        UI.showToast(`📤 Отправка (0/${total})...`);

        this._activeTransfers++;
        let lastChunkData = null;
        try {
            for (let i = 0; i < total; i++) {
                const chunk   = b64.slice(i * MAX_CHUNK, (i + 1) * MAX_CHUNK);
                const payload = await CryptoEngine.encrypt(targetPeerId, chunk, false);

                lastChunkData = {
                    transferId, index: i, total, type, payload, info
                };
                await this._sendDirectMediaChunkWithAck(targetPeerId, lastChunkData);

                await new Promise(r => setTimeout(r, 8));

                if (i % 5 === 0 || i === total - 1) {
                    UI.showToast(`📤 Отправка (${i+1}/${total})...`);
                }
            }

            let completed = false;
            const completeTimeout = serverPath ? 45000 : 20000;
            for (let attempt = 0; attempt < 3 && !completed; attempt++) {
                completed = await this._waitForMediaComplete(
                    targetPeerId, transferId, completeTimeout
                );
                if (!completed && lastChunkData) {
                    await this._sendDirectMediaChunkWithAck(
                        targetPeerId, lastChunkData
                    );
                }
            }
            if (!completed) {
                throw new Error('Получатель не смог собрать медиа');
            }
        } finally {
            this._activeTransfers = Math.max(0, this._activeTransfers - 1);
        }
        UI.showToast('✅ Медиа отправлено!');
        return true;
    },

    // ─── Низкоуровневая отправка ─────────────────────────────────
    async _sendMediaChunkWithRetry(sendFn) {
        for (let attempt = 0; attempt < 6; attempt++) {
            try {
                const ok = await sendFn();
                if (ok) return true;
            } catch (e) {
                console.warn('media chunk attempt failed:', e);
            }
            await new Promise(r => setTimeout(r, 300 + attempt * 350));
        }
        throw new Error('Media chunk send failed: нет стабильной связи');
    },

    _mediaAckKey(peerId, transferId, index) {
        return `${peerId}:${transferId}:${index}`;
    },

    _resolveMediaAck(peerId, transferId, index) {
        const key = this._mediaAckKey(peerId, transferId, index);
        const waiter = this._mediaAckWaiters[key];
        if (!waiter) return false;
        clearTimeout(waiter.timer);
        delete this._mediaAckWaiters[key];
        waiter.resolve(true);
        return true;
    },

    async _sendDirectMediaChunkWithAck(peerId, data) {
        const key = this._mediaAckKey(peerId, data.transferId, data.index);
        const routeDeviceId = MeshRouter._resolveDeviceId(peerId);
        const ackTimeout = this.connections[routeDeviceId]?.isServer ? 30000 : 12000;
        for (let attempt = 0; attempt < 4; attempt++) {
            const ackPromise = new Promise(resolve => {
                const old = this._mediaAckWaiters[key];
                if (old) {
                    clearTimeout(old.timer);
                    old.resolve(false);
                }
                const timer = setTimeout(() => {
                    if (this._mediaAckWaiters[key]?.timer === timer) {
                        delete this._mediaAckWaiters[key];
                    }
                    resolve(false);
                }, ackTimeout);
                this._mediaAckWaiters[key] = { resolve, timer };
            });

            let sent = false;
            try {
                sent = await MeshRouter.sendViaMesh('MEDIA_CHUNK', data, peerId);
            } catch (e) {
                console.warn('media send failed:', e);
            }
            if (!sent) {
                const waiter = this._mediaAckWaiters[key];
                if (waiter) {
                    clearTimeout(waiter.timer);
                    delete this._mediaAckWaiters[key];
                    waiter.resolve(false);
                }
            }
            if (await ackPromise) return true;
            await new Promise(r => setTimeout(r, 250 + attempt * 350));
        }
        throw new Error('Медиа не подтверждено получателем');
    },

    async _sendMediaAck(peerId, transferId, index) {
        if (!peerId || !transferId || !Number.isInteger(index)) return false;
        try {
            return await MeshRouter.sendViaMesh(
                'MEDIA_ACK', { transferId, index }, peerId
            );
        } catch (_) {
            return false;
        }
    },

    _rememberCompletedMedia(peerId, transferId) {
        const key = `${peerId}:${transferId}`;
        this._completedMediaTransfers.set(key, Date.now());
        if (this._completedMediaTransfers.size > 600) {
            const cutoff = Date.now() - 600000;
            for (const [itemKey, ts] of this._completedMediaTransfers) {
                if (ts < cutoff || this._completedMediaTransfers.size > 500) {
                    this._completedMediaTransfers.delete(itemKey);
                }
            }
        }
    },

    _resolveMediaComplete(peerId, transferId) {
        const key = `${peerId}:${transferId}`;
        this._rememberCompletedMedia(peerId, transferId);
        const waiter = this._mediaCompleteWaiters[key];
        if (!waiter) return false;
        clearTimeout(waiter.timer);
        delete this._mediaCompleteWaiters[key];
        waiter.resolve(true);
        return true;
    },

    _waitForMediaComplete(peerId, transferId, timeoutMs) {
        const key = `${peerId}:${transferId}`;
        if (this._completedMediaTransfers.has(key)) {
            return Promise.resolve(true);
        }
        return new Promise(resolve => {
            const old = this._mediaCompleteWaiters[key];
            if (old) {
                clearTimeout(old.timer);
                old.resolve(false);
            }
            const timer = setTimeout(() => {
                if (this._mediaCompleteWaiters[key]?.timer === timer) {
                    delete this._mediaCompleteWaiters[key];
                }
                resolve(false);
            }, timeoutMs);
            this._mediaCompleteWaiters[key] = { resolve, timer };
        });
    },

    async _sendMediaComplete(peerId, transferId) {
        try {
            return await MeshRouter.sendViaMesh(
                'MEDIA_COMPLETE', { transferId }, peerId
            );
        } catch (_) {
            return false;
        }
    },

    async _finalizeDirectMediaTransfer(transferId, xfer) {
        if (!xfer || xfer.finalizing || xfer.received !== xfer.total) return false;
        xfer.finalizing = true;
        try {
            const fullB64 = xfer.chunks.join('');
            if (fullB64.length > Math.ceil(this.MAX_MEDIA_BYTES * 4 / 3) + 64) {
                throw new Error('Медиа превышает лимит');
            }
            const binary = atob(fullB64);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) {
                bytes[i] = binary.charCodeAt(i);
            }
            const blob = new Blob([bytes], { type: xfer.info?.mime || '' });
            const blobUrl = ChatUI._createBlobUrl(blob);
            await ChatUI.receiveMessage(
                xfer.peerId,
                {
                    blob,
                    blobUrl,
                    type: xfer.type,
                    mime: xfer.info?.mime || blob.type || '',
                    duration: xfer.info?.duration || null,
                    fileName: xfer.info?.name || null,
                    fileSize: xfer.info?.size || bytes.length,
                    messageId: xfer.info?.messageId || null
                },
                xfer.type
            );
            clearTimeout(this._mbTimers[transferId]);
            delete this._mbTimers[transferId];
            delete this._mediaBuffers[transferId];
            this._rememberCompletedMedia(xfer.peerId, transferId);
            await this._sendMediaComplete(xfer.peerId, transferId);
            return true;
        } catch (e) {
            xfer.finalizing = false;
            console.error('MEDIA finalize error:', e);
            return false;
        }
    },

    _rememberReceivedMedia(peerId, transferId, index) {
        const key = this._mediaAckKey(peerId, transferId, index);
        this._receivedMediaAcks.set(key, Date.now());
        if (this._receivedMediaAcks.size > 1200) {
            const cutoff = Date.now() - 600000;
            for (const [itemKey, ts] of this._receivedMediaAcks) {
                if (ts < cutoff || this._receivedMediaAcks.size > 1000) {
                    this._receivedMediaAcks.delete(itemKey);
                }
            }
        }
    },

    async _sendRaw(deviceId, data) {
        if (!deviceId) return false;
        if (!this._rawQueues[deviceId]) this._rawQueues[deviceId] = [];
        return new Promise(resolve => {
            this._rawQueues[deviceId].push({ data, resolve });
            this._pumpRawQueue(deviceId);
        });
    },

    async _pumpRawQueue(deviceId) {
        if (this._rawActive[deviceId]) return;
        this._rawActive[deviceId] = true;
        try {
            while (this._rawQueues[deviceId]?.length) {
                const job = this._rawQueues[deviceId].shift();
                let ok = false;
                try {
                    ok = await this._sendRawNow(deviceId, job.data);
                } catch (e) {
                    console.error('raw send queue error:', e);
                }
                job.resolve(!!ok);
                await new Promise(r => setTimeout(r, 5));
            }
        } finally {
            this._rawActive[deviceId] = false;
            if (!this._rawQueues[deviceId]?.length) delete this._rawQueues[deviceId];
        }
    },

    async _sendRawNow(deviceId, data) {
        const conn = this.connections[deviceId];
        if (!conn) return false;

        // ASCII JSON avoids splitting a UTF-8 character between BLE packets.
        const json  = JSON.stringify(data).replace(/[\u007f-\uffff]/g, ch =>
            '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0')
        );
        const bytes = new TextEncoder().encode(json);
        const isMediaPacket =
            data?.type === 'MEDIA_CHUNK' ||
            data?.type === 'GROUP_MEDIA_CHUNK';
        // Capacitor BLE negotiates MTU 512 on Android; 480 leaves room for ATT.
        const CHUNK = isMediaPacket ? 480 : 240;
        const BLE_DELAY = isMediaPacket ? 2 : 12;

        if (conn.isServer && window.SecureBTNative?.sendToDevice) {
            try {
                // Record Separator lets receiver discard a damaged notification
                // sequence and resync on retry of the same media chunk.
                const framed = '\x1e' + json + '\x1e';
                return window.SecureBTNative.sendToDevice(deviceId, framed) !== false;
            } catch (e) {
                console.error('Native GATT server send error:', e);
                return false;
            }
        }

        if (conn.isClassic && window.SecureBTNative?.sendClassic) {
            try {
                window.SecureBTNative.sendClassic(deviceId, json);
                return true;
            } catch (e) {
                console.error('Classic BT send error:', e);
                return false;
            }
        }

        if (conn.isNative) {
            try {
                const BleClient = this._ble();
                if (!BleClient) throw new Error('BLE plugin not found');
                for (let i = 0; i < bytes.length; i += CHUNK) {
                    const slice = bytes.slice(i, i + CHUNK);
                    const buf   = slice.buffer.slice(
                        slice.byteOffset,
                        slice.byteOffset + slice.byteLength
                    );
                    const view = new DataView(buf);
                    if (isMediaPacket && typeof BleClient.write === 'function') {
                        await BleClient.write(
                            deviceId, this.SERVICE_UUID,
                            this.CHAR_RX_UUID, view
                        );
                    } else {
                        await BleClient.writeWithoutResponse(
                            deviceId, this.SERVICE_UUID,
                            this.CHAR_RX_UUID, view
                        );
                    }
                    await new Promise(r => setTimeout(r, BLE_DELAY));
                }
                return true;
            } catch (e) {
                console.error('BLE write error:', e);
                return false;
            }
        } else if (conn.charTx) {
            try {
                for (let i = 0; i < bytes.length; i += CHUNK) {
                    const slice = bytes.slice(i, i + CHUNK);
                    if (isMediaPacket && conn.charTx.writeValue) {
                        await conn.charTx.writeValue(slice);
                    } else {
                        await conn.charTx.writeValueWithoutResponse(slice);
                    }
                    await new Promise(r => setTimeout(r, BLE_DELAY));
                }
                return true;
            } catch (e) {
                console.error('WebBT write error:', e);
                return false;
            }
        } else {
            console.log(`[DEMO->${deviceId.slice(-4)}]`,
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

        // Native GATT server frames notification streams with ASCII RS.
        // If a notification was lost, next retry starts a fresh recoverable frame.
        const FRAME = '\x1e';
        while (conn.buffer.includes(FRAME)) {
            const first = conn.buffer.indexOf(FRAME);
            if (first > 0) conn.buffer = conn.buffer.slice(first);
            const end = conn.buffer.indexOf(FRAME, 1);
            if (end < 0) return null;
            const framedJson = conn.buffer.slice(1, end);
            conn.buffer = conn.buffer.slice(end);
            if (!framedJson) {
                continue;
            }
            try { return JSON.parse(framedJson); }
            catch (_) {
                // Damaged frame. Keep ending marker: it may start a valid retry.
                continue;
            }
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
                    conn.buffer = conn.buffer.slice(i + 1).replace(/^\s+/, '');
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

    _confirmAuthenticatedRoute(packet, fromDeviceId) {
        if (!packet?.src || !fromDeviceId || packet.src === App.myId) return;
        MeshRouter.addRoute(packet.src, fromDeviceId, (packet.hop || 0) + 1);
    },

    // ─── Обработка пакетов ───────────────────────────────────────
    async _processPacket(packet, fromDeviceId) {
        if (!packet?.type) return;

        switch (packet.type) {

            case 'KEY_EXCHANGE':
                await this._handleKeyExchange(fromDeviceId, packet.data, packet.src);
                break;

            case 'NODE_ANNOUNCE': {
                const { nodeId, keys, name, avatar } = packet.data || {};
                if (!nodeId || nodeId === App.myId) break;
                try {
                    // Верифицируем: nodeId должен совпадать с хэшем ключа
                    const derived = await CryptoEngine.peerIdFromKey(keys.ecdh);
                    if (derived !== nodeId) {
                        console.warn('NODE_ANNOUNCE: ID ≠ hash(key)! Отклонено');
                        break;
                    }
                    if (!CryptoEngine.publicKeys[nodeId]) {
                        await CryptoEngine.importPeerKey(nodeId, keys);
                        await CryptoEngine.deriveSecret(nodeId);
                    }
                    if (UI.contacts[nodeId]?.verified) {
                        this._confirmAuthenticatedRoute(packet, fromDeviceId);
                    }
                    if (UI.contacts[nodeId]) {
                        UI.addContact({
                            ...UI.contacts[nodeId],
                            name: name || UI.contacts[nodeId].name,
                            avatar: Object.prototype.hasOwnProperty.call(packet.data || {}, 'avatar')
                                ? avatar
                                : UI.contacts[nodeId].avatar,
                            verified: UI.contacts[nodeId].verified,
                            online: true
                        });
                    }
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
                    const { payload, type, messageId } = packet.data;
                    if (type === 'text') {
                        const text = await CryptoEngine.decryptText(
                            peerId, payload, false
                        );
                        this._confirmAuthenticatedRoute(packet, fromDeviceId);
                        ChatUI.receiveMessage(peerId, text, 'text', { messageId });
                    } else {
                        const buf = await CryptoEngine.decrypt(
                            peerId, payload, false
                        );
                        this._confirmAuthenticatedRoute(packet, fromDeviceId);
                        ChatUI.receiveMessage(peerId, { buf, type, messageId }, type);
                    }
                } catch (e) {
                    console.error('MSG decrypt error:', e);
                    if (e.message.includes('Replay')) {
                        console.warn('Duplicate encrypted packet ignored:', peerId);
                    } else {
                        UI.showToast('⚠️ Не удалось проверить сообщение. Переподключитесь к контакту.');
                    }
                }
                break;
            }

            case 'GROUP_MSG': {
                const { groupId, payload, type, messageId } = packet.data || {};
                const sender = packet.src;
                if (!groupId || !sender) break;
                if (!CryptoEngine.groupKeys[groupId]) break;
                // Проверяем членство
                const grp = UI.groups[groupId];
                if (grp?.members && !grp.members.includes(sender)) {
                    console.warn('GROUP_MSG от не-участника:', sender);
                    break;
                }
                if (!CryptoEngine.publicKeys[sender]?.ecdsa) {
                    console.warn('GROUP_MSG: нет ключа подписи участника:', sender);
                    break;
                }

                try {
                    if (type === 'text') {
                        const text = await CryptoEngine.decryptText(
                            groupId, payload, true, sender
                        );
                        this._confirmAuthenticatedRoute(packet, fromDeviceId);
                        GroupChat.receiveMessage(
                            groupId, sender, text, 'text', { messageId }
                        );
                    } else {
                        const buf = await CryptoEngine.decrypt(
                            groupId, payload, true, sender
                        );
                        this._confirmAuthenticatedRoute(packet, fromDeviceId);
                        GroupChat.receiveMessage(
                            groupId, sender, { buf, type, messageId }, type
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
                    this._confirmAuthenticatedRoute(packet, fromDeviceId);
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

            case 'MEDIA_ACK': {
                const peerId = packet.src;
                const { transferId, index } = packet.data || {};
                if (!peerId || !UI.contacts[peerId]?.verified ||
                    !transferId || !Number.isInteger(index)) break;
                this._confirmAuthenticatedRoute(packet, fromDeviceId);
                this._resolveMediaAck(peerId, transferId, index);
                break;
            }

            case 'MEDIA_COMPLETE': {
                const peerId = packet.src;
                const { transferId } = packet.data || {};
                if (!peerId || !UI.contacts[peerId]?.verified || !transferId) break;
                this._confirmAuthenticatedRoute(packet, fromDeviceId);
                this._resolveMediaComplete(peerId, transferId);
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

                const receiptKey = this._mediaAckKey(peerId, transferId, index);
                if (this._receivedMediaAcks.has(receiptKey)) {
                    await this._sendMediaAck(peerId, transferId, index);
                    if (this._completedMediaTransfers.has(`${peerId}:${transferId}`)) {
                        await this._sendMediaComplete(peerId, transferId);
                    } else {
                        const pending = this._mediaBuffers[transferId];
                        if (pending?.received === pending?.total) {
                            await this._finalizeDirectMediaTransfer(transferId, pending);
                        }
                    }
                    break;
                }

                if (!this._mediaBuffers[transferId]) {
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
                if (xfer.chunks[index] !== null) {
                    await this._sendMediaAck(peerId, transferId, index);
                    if (xfer.received === xfer.total) {
                        await this._finalizeDirectMediaTransfer(transferId, xfer);
                    }
                    break;
                }

                try {
                    const chunk = await CryptoEngine.decryptText(
                        peerId, payload, false
                    );
                    this._confirmAuthenticatedRoute(packet, fromDeviceId);
                    xfer.chunks[index] = chunk;
                    xfer.received++;
                    this._rememberReceivedMedia(peerId, transferId, index);
                    await this._sendMediaAck(peerId, transferId, index);

                    if (xfer.received === xfer.total) {
                        await this._finalizeDirectMediaTransfer(transferId, xfer);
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
                const grp = UI.groups[groupId];
                if (grp?.members && !grp.members.includes(sender)) break;
                if (!CryptoEngine.publicKeys[sender]?.ecdsa) break;
                if (typeof index !== 'number' || typeof total !== 'number') break;
                if (!Number.isInteger(index) || !Number.isInteger(total)) break;
                if (index < 0 || total <= 0 || index >= total) break;
                if (total > this.MAX_MEDIA_CHUNKS) break;

                const bufferId = groupId + ':' + sender + ':' + transferId;
                if (!this._mediaBuffers[bufferId]) {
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
                    this._confirmAuthenticatedRoute(packet, fromDeviceId);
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
                                blob,
                                blobUrl,
                                type: xfer.type,
                                mime: xfer.info?.mime || blob.type || '',
                                duration: xfer.info?.duration || null,
                                fileName: xfer.info?.name || null,
                                fileSize: xfer.info?.size || bytes.length,
                                messageId: xfer.info?.messageId || null
                            },
                            xfer.type
                        );
                    }
                } catch (e) {
                    console.error('GROUP_MEDIA_CHUNK error:', e);
                }
                break;
            }

            case 'DELETE_MSG': {
                const peerId = packet.src;
                const { payload } = packet.data || {};
                if (!peerId || !payload || !UI.contacts[peerId]?.verified ||
                    !CryptoEngine.sharedSecrets[peerId]) break;
                try {
                    const data = JSON.parse(await CryptoEngine.decryptText(
                        peerId, payload, false
                    ));
                    if (data?.messageId) {
                        this._confirmAuthenticatedRoute(packet, fromDeviceId);
                        await ChatUI.applyRemoteDelete(peerId, data.messageId, peerId);
                    }
                } catch (e) {
                    console.warn('DELETE_MSG rejected:', e);
                }
                break;
            }

            case 'GROUP_DELETE': {
                const sender = packet.src;
                const { groupId, payload } = packet.data || {};
                const group = UI.groups[groupId];
                if (!sender || !groupId || !payload || !group ||
                    !group.members?.includes(sender) ||
                    !CryptoEngine.groupKeys[groupId] ||
                    !CryptoEngine.publicKeys[sender]?.ecdsa) break;
                try {
                    const data = JSON.parse(await CryptoEngine.decryptText(
                        groupId, payload, true, sender
                    ));
                    if (data?.messageId) {
                        this._confirmAuthenticatedRoute(packet, fromDeviceId);
                        await ChatUI.applyRemoteDelete(groupId, data.messageId, sender);
                    }
                } catch (e) {
                    console.warn('GROUP_DELETE rejected:', e);
                }
                break;
            }

            case 'TYPING':
                if (packet.src) ChatUI.showTyping(packet.src);
                break;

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
        if (!manual && !conn._disconnectConfirmed) {
            if (this._disconnectGraceTimers[deviceId]) {
                clearTimeout(this._disconnectGraceTimers[deviceId]);
            }
            this._disconnectGraceTimers[deviceId] = setTimeout(() => {
                delete this._disconnectGraceTimers[deviceId];
                const latest = this.connections[deviceId] || conn;
                latest._disconnectConfirmed = true;
                this._handleDisconnect(latest, deviceId, displayName);
            }, this._activeTransfers > 0 ? 4500 : 1800);
            return;
        }
        delete this.connections[deviceId];
        const alternate = conn.peerId && Object.values(this.connections).find(other =>
            other !== conn && other.peerId === conn.peerId && other.keyExchangeDone
        );
        const pfs = document.getElementById('toggle-pfs')?.checked;
        if (!alternate) {
            if (manual && pfs && conn.peerId) CryptoEngine.clearPeer(conn.peerId);
            if (conn.peerId) MeshRouter.removeNeighbor(conn.peerId);
            UI.onDisconnect(conn);
        } else if (conn.peerId) {
            MeshRouter.addNeighbor(conn.peerId, alternate.deviceId || alternate.id);
        }
        UI.showToast('📴 ' + (conn.name || displayName) +
            (manual ? ' отключился' : ' вне связи, пробую восстановить'));
        if (!manual && !conn.isServer) this._scheduleReconnect(deviceId, conn);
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
                if (conn.isClassic && window.SecureBTNative?.disconnectClassic) {
                    window.SecureBTNative.disconnectClassic(deviceId);
                } else {
                    this._ble()?.disconnect(deviceId).catch(() => {});
                }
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

    _clearDisconnectGrace(deviceId) {
        if (this._disconnectGraceTimers[deviceId]) {
            clearTimeout(this._disconnectGraceTimers[deviceId]);
            delete this._disconnectGraceTimers[deviceId];
        }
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
            const ok = oldConn?.isClassic
                ? await this._connectClassic(deviceId, name, {
                    reconnect: true,
                    silent: attempt > 1
                })
                : oldConn?.isNative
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

    _blobToBytes(blob) {
        if (blob && typeof blob.arrayBuffer === 'function') {
            return blob.arrayBuffer().then(buf => new Uint8Array(buf));
        }
        return new Promise((resolve, reject) => {
            try {
                const reader = new FileReader();
                reader.onload = () => resolve(new Uint8Array(reader.result));
                reader.onerror = () => reject(reader.error || new Error('Blob read failed'));
                reader.readAsArrayBuffer(blob);
            } catch (e) {
                reject(e);
            }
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
        if (typeof BT !== 'undefined') BT._backgroundScan().catch(() => {});
    },
    onBluetoothDisabled() {
        if (typeof BT !== 'undefined') BT._checkRadioState();
        else if (typeof UI !== 'undefined') UI.showToast('Включите Bluetooth');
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
        const existing = BT.connections[data.deviceId] || {};
        const freshTransport = !data.snapshot;
        BT.connections[data.deviceId] = {
            ...existing,
            deviceId:        data.deviceId,
            name:            data.name || existing.name || 'Устройство',
            peerId:          freshTransport ? null : (existing.peerId || null),
            verified:        freshTransport ? false : !!existing.verified,
            buffer:          freshTransport ? '' : (existing.buffer || ''),
            isNative:        true,
            isClassic:       !!data.classic,
            isServer:        !data.classic,
            keyExchangeSent: freshTransport ? false : !!existing.keyExchangeSent,
            keyExchangeDone: freshTransport ? false : !!existing.keyExchangeDone,
            keyExchangeAckScheduled: freshTransport
                ? false
                : !!existing.keyExchangeAckScheduled
        };
        BT._clearDisconnectGrace(data.deviceId);
        BT._exchangeKeys(data.deviceId).catch(e =>
            console.error('Native key exchange error:', e)
        );
        if (!data.snapshot && typeof UI !== 'undefined')
            UI.showToast('📱 Подключилось: ' + (data.name || data.deviceId));
    },
    onClassicReady() {
        if (typeof UI !== 'undefined') UI.showToast('🔷 Classic Bluetooth активен');
    },
    onClassicError(data) {
        if (typeof UI !== 'undefined')
            UI.showToast('⚠️ Classic: ' + (data?.error || 'ошибка'));
        console.warn('Classic error:', data);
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
