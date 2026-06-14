"use strict";
const IS_NATIVE = !!(window.Capacitor && typeof window.Capacitor.isNativePlatform === "function" && window.Capacitor.isNativePlatform());
const IS_CHROME = !!navigator.bluetooth;
console.log("\u0421\u0440\u0435\u0434\u0430:", IS_NATIVE ? "APK" : "Browser", "| WebBT:", IS_CHROME);
function setupSecureBTNativeBridge() {
  var _a, _b;
  const plugin = (_b = (_a = window.Capacitor) == null ? void 0 : _a.Plugins) == null ? void 0 : _b.SecureBTNative;
  if (!IS_NATIVE || !plugin || window.SecureBTNative) return;
  window.SecureBTNative = {
    startBleServer: () => plugin.startBleServer(),
    sendToDevice: (deviceAddress, data) => plugin.sendToDevice({ deviceAddress, data }).then((r) => (r == null ? void 0 : r.value) !== false),
    getRadioState: () => plugin.getRadioState().then((r) => JSON.stringify({
      bluetooth: !!(r == null ? void 0 : r.bluetooth),
      location: (r == null ? void 0 : r.location) !== false
    })),
    moveToBackground: () => plugin.moveToBackground(),
    closeApp: () => plugin.closeApp()
  };
  [
    "onBluetoothReady",
    "onBluetoothDisabled",
    "onPermissionDenied",
    "onAdvertisingStarted",
    "onAdvertisingFailed",
    "onDeviceConnected",
    "onDeviceDisconnected",
    "onDataReceived"
  ].forEach((eventName) => {
    plugin.addListener(eventName, (data) => {
      var _a2;
      const handler = (_a2 = window.NativeEvents) == null ? void 0 : _a2[eventName];
      if (typeof handler === "function") handler(data || {});
    }).catch(() => {
    });
  });
}
setupSecureBTNativeBridge();
if (IS_NATIVE && !window.SecureBTNative) {
  window.addEventListener("DOMContentLoaded", setupSecureBTNativeBridge);
  setTimeout(setupSecureBTNativeBridge, 500);
  setTimeout(setupSecureBTNativeBridge, 1500);
}
const BT = {
  mode: "ble",
  connections: {},
  _pending: {},
  _verifyQueue: null,
  _mediaBuffers: {},
  _mbTimers: {},
  _scanFound: 0,
  _reconnectTimers: {},
  _reconnectAttempts: {},
  _manualDisconnects: {},
  _rawQueues: {},
  _rawActive: {},
  _disconnectGraceTimers: {},
  _activeTransfers: 0,
  MAX_MEDIA_BYTES: 10 * 1024 * 1024,
  MAX_MEDIA_CHUNKS: 4096,
  SERVICE_UUID: "0000fff0-0000-1000-8000-00805f9b34fb",
  CHAR_TX_UUID: "0000fff1-0000-1000-8000-00805f9b34fb",
  CHAR_RX_UUID: "0000fff2-0000-1000-8000-00805f9b34fb",
  // ─── Режим ───────────────────────────────────────────────────
  setMode(isBLE) {
    var _a;
    if (!isBLE && !IS_NATIVE) {
      UI.showToast("\u26A0\uFE0F Classic Bluetooth \u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D \u0442\u043E\u043B\u044C\u043A\u043E \u0432 APK");
      isBLE = true;
    }
    this.mode = isBLE ? "ble" : "classic";
    const classic = document.getElementById("toggle-classic");
    const ble = document.getElementById("toggle-ble");
    if (classic) classic.checked = !isBLE;
    if (ble) ble.checked = isBLE;
    const lbl = document.getElementById("bt-mode-label");
    const rng = document.getElementById("bt-range-label");
    if (lbl) lbl.textContent = isBLE ? "BLE" : "Classic";
    if (rng) rng.textContent = isBLE ? "~100\u043C" : "~10-30\u043C";
    if (!isBLE && ((_a = window.SecureBTNative) == null ? void 0 : _a.startClassicServer)) {
      window.SecureBTNative.startClassicServer();
    }
  },
  setClassicMode(v) {
    this.setMode(!v);
  },
  isSupported() {
    return IS_NATIVE || IS_CHROME;
  },
  _ble() {
    var _a, _b, _c;
    const wrapped = ((_a = window.CapacitorBluetoothLe) == null ? void 0 : _a.BleClient) || window.BleClient;
    if (wrapped) return wrapped;
    const plugin = (_c = (_b = window.Capacitor) == null ? void 0 : _b.Plugins) == null ? void 0 : _c.BluetoothLe;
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
          var _a2;
          if ((_a2 = this._scanListener) == null ? void 0 : _a2.remove) {
            await this._scanListener.remove().catch(() => {
            });
          }
          this._scanListener = await plugin.addListener(
            "onScanResult",
            (result) => callback(result)
          );
          return plugin.requestLEScan(options || {});
        },
        async stopLEScan() {
          var _a2;
          if ((_a2 = this._scanListener) == null ? void 0 : _a2.remove) {
            await this._scanListener.remove().catch(() => {
            });
          }
          this._scanListener = null;
          return plugin.stopLEScan();
        },
        async connect(deviceId, onDisconnect) {
          var _a2;
          if (onDisconnect) {
            const key = "disconnected|".concat(deviceId);
            if ((_a2 = this._disconnectListeners[key]) == null ? void 0 : _a2.remove) {
              await this._disconnectListeners[key].remove().catch(() => {
              });
            }
            this._disconnectListeners[key] = await plugin.addListener(
              key,
              () => onDisconnect(deviceId)
            );
          }
          return plugin.connect({ deviceId });
        },
        async startNotifications(deviceId, service, characteristic, callback) {
          var _a2;
          const key = "notification|".concat(deviceId, "|").concat(service, "|").concat(characteristic);
          if ((_a2 = this._notifyListeners[key]) == null ? void 0 : _a2.remove) {
            await this._notifyListeners[key].remove().catch(() => {
            });
          }
          this._notifyListeners[key] = await plugin.addListener(
            key,
            (event) => callback(this._toDataView(event == null ? void 0 : event.value))
          );
          return plugin.startNotifications({ deviceId, service, characteristic });
        },
        async getServices(deviceId) {
          const result = await plugin.getServices({ deviceId });
          return (result == null ? void 0 : result.services) || [];
        },
        async discoverServices(deviceId) {
          if (typeof plugin.discoverServices === "function") {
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
          return plugin.requestConnectionPriority({
            deviceId,
            connectionPriority
          });
        },
        async getMtu(deviceId) {
          const result = await plugin.getMtu({ deviceId });
          return result == null ? void 0 : result.value;
        },
        async disconnect(deviceId) {
          return plugin.disconnect({ deviceId });
        },
        _toDataView(value) {
          if (value instanceof DataView) return value;
          if (value instanceof Uint8Array) {
            return new DataView(value.buffer, value.byteOffset, value.byteLength);
          }
          if (typeof value === "string") {
            const clean = value.replace(/[^0-9a-f]/gi, "");
            const bytes = new Uint8Array(Math.floor(clean.length / 2));
            for (let i = 0; i < bytes.length; i++) {
              bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
            }
            return new DataView(bytes.buffer);
          }
          return new DataView(new ArrayBuffer(0));
        },
        _dataViewToHex(value) {
          const bytes = value instanceof DataView ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : new Uint8Array(value);
          return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
        }
      };
    }
    return this._bleAdapter;
  },
  // ─── Сканирование ────────────────────────────────────────────
  async startScan() {
    if (!this.isSupported()) {
      UI.showToast("\u274C Bluetooth \u043D\u0435 \u043F\u043E\u0434\u0434\u0435\u0440\u0436\u0438\u0432\u0430\u0435\u0442\u0441\u044F");
      return;
    }
    if (!await this._checkRadioState(this.mode !== "classic")) return;
    const list = document.getElementById("devices-list");
    if (list) list.innerHTML = "";
    this._scanFound = 0;
    if (IS_NATIVE && this.mode === "classic") await this._scanClassicNative();
    else if (IS_NATIVE) await this._scanNative();
    else await this._scanWeb();
  },
  async _backgroundScan() {
    return;
  },
  async _checkRadioState(requireLocation = true) {
    var _a;
    if (!IS_NATIVE || !((_a = window.SecureBTNative) == null ? void 0 : _a.getRadioState)) return true;
    try {
      const rawState = window.SecureBTNative.getRadioState();
      const state = JSON.parse(
        rawState && typeof rawState.then === "function" ? await rawState : rawState
      );
      if (!state.bluetooth && requireLocation && !state.location) {
        UI.showToast("\u0412\u043A\u043B\u044E\u0447\u0438\u0442\u0435 \u0433\u0435\u043E\u043B\u043E\u043A\u0430\u0446\u0438\u044E \u0438 Bluetooth");
        return false;
      }
      if (!state.bluetooth) {
        UI.showToast("\u0412\u043A\u043B\u044E\u0447\u0438\u0442\u0435 Bluetooth");
        return false;
      }
      if (requireLocation && !state.location) {
        UI.showToast("\u0412\u043A\u043B\u044E\u0447\u0438\u0442\u0435 \u0433\u0435\u043E\u043B\u043E\u043A\u0430\u0446\u0438\u044E");
        return false;
      }
    } catch (e) {
      console.warn("Radio state check failed:", e);
    }
    return true;
  },
  // ─── Classic Bluetooth: APK + заранее спаренные устройства ───
  async _scanClassicNative() {
    var _a, _b, _c;
    const status = document.getElementById("scan-status");
    const btn = document.getElementById("btn-scan");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "\u23F3 \u041F\u043E\u0438\u0441\u043A...";
    }
    if (status) status.textContent = "Classic: \u043F\u0440\u043E\u0432\u0435\u0440\u044F\u044E \u0441\u043F\u0430\u0440\u0435\u043D\u043D\u044B\u0435 \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0430...";
    try {
      if (!((_a = window.SecureBTNative) == null ? void 0 : _a.listClassicDevices)) {
        throw new Error("Classic bridge \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D");
      }
      (_c = (_b = window.SecureBTNative).startClassicServer) == null ? void 0 : _c.call(_b);
      const devices = JSON.parse(window.SecureBTNative.listClassicDevices() || "[]");
      devices.forEach((d) => this._renderClassicDevice(d));
      if (status) {
        status.textContent = devices.length ? "Classic: \u043D\u0430\u0439\u0434\u0435\u043D\u043E \u0441\u043F\u0430\u0440\u0435\u043D\u043D\u044B\u0445 ".concat(devices.length) : "Classic: \u0441\u043D\u0430\u0447\u0430\u043B\u0430 \u0441\u043F\u0430\u0440\u044C \u0442\u0435\u043B\u0435\u0444\u043E\u043D\u044B \u0432 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430\u0445 Android Bluetooth";
      }
    } catch (e) {
      console.error("Classic scan error:", e);
      if (status) status.textContent = "Classic Bluetooth \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D";
      UI.showToast("\u274C " + e.message);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "\u{1F4E1} \u041D\u0430\u0447\u0430\u0442\u044C \u043F\u043E\u0438\u0441\u043A";
      }
    }
  },
  _renderClassicDevice(device) {
    const list = document.getElementById("devices-list");
    if (!list || !(device == null ? void 0 : device.deviceId)) return;
    if (document.getElementById("dev-" + device.deviceId)) return;
    this._scanFound++;
    const el = document.createElement("div");
    el.className = "device-item";
    el.id = "dev-" + device.deviceId;
    const icon = document.createElement("div");
    icon.className = "device-icon";
    icon.textContent = "\u{1F537}";
    const info = document.createElement("div");
    info.className = "device-info";
    const dname = document.createElement("div");
    dname.className = "device-name";
    dname.textContent = device.name || "Classic \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E";
    const dsub = document.createElement("div");
    dsub.className = "device-sub";
    dsub.textContent = "Classic Bluetooth \xB7 RFCOMM \xB7 " + (device.address || "");
    info.appendChild(dname);
    info.appendChild(dsub);
    const btn = document.createElement("button");
    btn.className = "btn-connect";
    btn.textContent = "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C";
    btn.addEventListener(
      "click",
      () => this._connectClassic(device.deviceId, device.name || "Classic")
    );
    el.appendChild(icon);
    el.appendChild(info);
    el.appendChild(btn);
    list.appendChild(el);
    this._pending[device.deviceId] = { ...device, isClassic: true };
  },
  async _connectClassic(deviceId, name, opts = {}) {
    var _a, _b, _c;
    if (!IS_NATIVE || !((_a = window.SecureBTNative) == null ? void 0 : _a.connectClassic)) {
      UI.showToast("\u274C Classic Bluetooth \u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D \u0442\u043E\u043B\u044C\u043A\u043E \u0432 APK");
      return false;
    }
    if (!opts.silent) UI.showToast("\u23F3 Classic \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435 \u043A " + name + "...");
    try {
      if (!opts.reconnect) this._clearReconnect(deviceId);
      delete this._manualDisconnects[deviceId];
      this._clearDisconnectGrace(deviceId);
      this.connections[deviceId] = {
        deviceId,
        name,
        peerId: null,
        verified: false,
        buffer: "",
        isNative: true,
        isClassic: true,
        keyExchangeSent: false,
        keyExchangeDone: false
      };
      (_c = (_b = window.SecureBTNative).startClassicServer) == null ? void 0 : _c.call(_b);
      window.SecureBTNative.connectClassic(deviceId);
      return true;
    } catch (e) {
      console.error("Classic connect error:", e);
      if (!opts.silent) UI.showToast("\u274C " + e.message);
      delete this.connections[deviceId];
      return false;
    }
  },
  // ─── Нативное сканирование ───────────────────────────────────
  async _scanNative() {
    const status = document.getElementById("scan-status");
    const btn = document.getElementById("btn-scan");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "\u23F3 \u041F\u043E\u0438\u0441\u043A...";
    }
    if (status) status.textContent = "\u{1F50D} \u041F\u043E\u0438\u0441\u043A...";
    try {
      const BleClient = this._ble();
      if (!BleClient) {
        UI.showToast("\u274C BLE \u043F\u043B\u0430\u0433\u0438\u043D \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D");
        if (btn) {
          btn.disabled = false;
          btn.textContent = "\u{1F4E1} \u041D\u0430\u0447\u0430\u0442\u044C \u043F\u043E\u0438\u0441\u043A";
        }
        return;
      }
      await BleClient.initialize({ androidNeverForLocation: false });
      await BleClient.requestLEScan(
        { services: [this.SERVICE_UUID], allowDuplicates: false },
        (r) => this._renderNativeDevice(r)
      );
      if (status) status.textContent = "\u{1F4E1} \u0421\u043A\u0430\u043D\u0438\u0440\u043E\u0432\u0430\u043D\u0438\u0435 15\u0441...";
      setTimeout(async () => {
        try {
          await BleClient.stopLEScan();
        } catch (_) {
        }
        if (status) {
          status.textContent = "\u{1F4E1} \u0428\u0438\u0440\u043E\u043A\u0438\u0439 BLE-\u043F\u043E\u0438\u0441\u043A...";
        }
        try {
          await BleClient.requestLEScan(
            { allowDuplicates: false, scanMode: 2 },
            (r) => this._renderNativeDevice(r)
          );
        } catch (e) {
          console.warn("Wide scan fallback error:", e);
        }
      }, 6500);
      setTimeout(async () => {
        try {
          await BleClient.stopLEScan();
        } catch (_) {
        }
        if (status) {
          status.textContent = this._scanFound ? "\u041F\u043E\u0438\u0441\u043A \u0437\u0430\u0432\u0435\u0440\u0448\u0451\u043D \xB7 \u043D\u0430\u0439\u0434\u0435\u043D\u043E: ".concat(this._scanFound) : '\u041D\u0438\u0447\u0435\u0433\u043E \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D\u043E. \u041D\u0430 \u0432\u0442\u043E\u0440\u043E\u043C \u0442\u0435\u043B\u0435\u0444\u043E\u043D\u0435 \u043D\u0430\u0436\u043C\u0438 "\u0421\u0442\u0430\u0442\u044C \u0432\u0438\u0434\u0438\u043C\u044B\u043C".';
        }
        if (btn) {
          btn.disabled = false;
          btn.textContent = "\u{1F4E1} \u041D\u0430\u0447\u0430\u0442\u044C \u043F\u043E\u0438\u0441\u043A";
        }
      }, 15e3);
    } catch (e) {
      console.error("Scan error:", e);
      UI.showToast("\u274C " + e.message);
      if (btn) {
        btn.disabled = false;
        btn.textContent = "\u{1F4E1} \u041D\u0430\u0447\u0430\u0442\u044C \u043F\u043E\u0438\u0441\u043A";
      }
    }
  },
  _scanDeviceName(result, deviceId) {
    var _a, _b, _c, _d;
    const candidates = [
      result == null ? void 0 : result.localName,
      result == null ? void 0 : result.name,
      (_a = result == null ? void 0 : result.device) == null ? void 0 : _a.name,
      (_b = result == null ? void 0 : result.advertisement) == null ? void 0 : _b.localName,
      (_c = result == null ? void 0 : result.advertising) == null ? void 0 : _c.localName,
      (_d = result == null ? void 0 : result.scanRecord) == null ? void 0 : _d.localName
    ].map((v) => String(v || "").trim()).filter(Boolean);
    const name = candidates.find(
      (v) => !/^(unknown|device|устройство)$/i.test(v)
    );
    return name || "SecureBT ".concat(String(deviceId || "").slice(-5));
  },
  _renderNativeDevice(result) {
    var _a;
    const list = document.getElementById("devices-list");
    if (!list) return;
    const deviceId = (_a = result.device) == null ? void 0 : _a.deviceId;
    if (!deviceId) return;
    const existing = document.getElementById("dev-" + deviceId);
    if (existing) {
      const rawName2 = this._scanDeviceName(result, deviceId);
      const nameEl = existing.querySelector(".device-name");
      if (nameEl && rawName2 && !/^SecureBT\s/i.test(rawName2)) {
        nameEl.textContent = rawName2;
      }
      return;
    }
    this._scanFound++;
    const status = document.getElementById("scan-status");
    if (status) status.textContent = "\u{1F4E1} \u041D\u0430\u0439\u0434\u0435\u043D\u043E: ".concat(this._scanFound);
    const rawName = this._scanDeviceName(result, deviceId);
    const rssi = typeof result.rssi === "number" ? result.rssi : 0;
    const signal = rssi > -60 ? "\u{1F7E2}" : rssi > -80 ? "\u{1F7E1}" : "\u{1F534}";
    const el = document.createElement("div");
    el.className = "device-item";
    el.id = "dev-" + deviceId;
    const icon = document.createElement("div");
    icon.className = "device-icon";
    icon.textContent = "\u{1F4F1}";
    const info = document.createElement("div");
    info.className = "device-info";
    const dname = document.createElement("div");
    dname.className = "device-name";
    dname.textContent = rawName;
    const dsub = document.createElement("div");
    dsub.className = "device-sub";
    dsub.textContent = "BLE \xB7 ".concat(signal, " ").concat(rssi, " dBm");
    info.appendChild(dname);
    info.appendChild(dsub);
    const btn = document.createElement("button");
    btn.className = "btn-connect";
    btn.textContent = "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C";
    btn.addEventListener(
      "click",
      () => this._connectNative(deviceId, rawName)
    );
    el.appendChild(icon);
    el.appendChild(info);
    el.appendChild(btn);
    list.appendChild(el);
    this._pending[deviceId] = { deviceId, name: rawName };
  },
  // ─── Нативное подключение ────────────────────────────────────
  async _connectNative(deviceId, name, opts = {}) {
    if (!opts.silent) UI.showToast("\u23F3 \u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435 \u043A " + name + "...");
    try {
      const BleClient = this._ble();
      if (!BleClient) throw new Error("BLE \u043F\u043B\u0430\u0433\u0438\u043D \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D");
      if (!opts.reconnect) this._clearReconnect(deviceId);
      else if (this._reconnectTimers[deviceId]) {
        clearTimeout(this._reconnectTimers[deviceId]);
        delete this._reconnectTimers[deviceId];
      }
      delete this._manualDisconnects[deviceId];
      this._clearDisconnectGrace(deviceId);
      await BleClient.connect(
        deviceId,
        () => this._onDisconnectNative(deviceId)
      );
      await this._tuneBleConnection(BleClient, deviceId);
      await this._waitForGattProfile(BleClient, deviceId);
      await this._startSecureNotifications(
        BleClient,
        deviceId,
        (value) => this._onDataNative(deviceId, value)
      );
      this.connections[deviceId] = {
        deviceId,
        name,
        peerId: null,
        verified: false,
        buffer: "",
        isNative: true,
        keyExchangeSent: false,
        keyExchangeDone: false
      };
      UI.showToast(opts.reconnect ? "\u{1F501} \u0421\u0432\u044F\u0437\u044C \u0432\u043E\u0441\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u0430, \u043E\u0431\u043D\u043E\u0432\u043B\u044F\u044E \u043A\u043B\u044E\u0447\u0438..." : "\u{1F517} \u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u043E, \u043E\u0431\u043C\u0435\u043D \u043A\u043B\u044E\u0447\u0430\u043C\u0438...");
      await this._exchangeKeys(deviceId);
      return true;
    } catch (e) {
      console.error("Connect error:", e);
      if (!opts.silent) UI.showToast("\u274C " + e.message);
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
      console.warn("BLE priority request failed:", e);
    }
    try {
      if (BleClient.getMtu) {
        const mtu = await BleClient.getMtu(deviceId);
        console.log("BLE MTU:", mtu);
      }
    } catch (e) {
      console.warn("BLE MTU read failed:", e);
    }
  },
  _uuidEq(a, b) {
    return String(a || "").toLowerCase() === String(b || "").toLowerCase();
  },
  _hasSecureBtGattProfile(services) {
    const svc = (services || []).find((s) => this._uuidEq(s.uuid, this.SERVICE_UUID));
    if (!svc) return false;
    const chars = svc.characteristics || [];
    return chars.some((c) => this._uuidEq(c.uuid, this.CHAR_TX_UUID)) && chars.some((c) => this._uuidEq(c.uuid, this.CHAR_RX_UUID));
  },
  async _waitForGattProfile(BleClient, deviceId) {
    let lastError = null;
    for (let attempt = 0; attempt < 7; attempt++) {
      try {
        if (attempt > 0 && BleClient.discoverServices) {
          await BleClient.discoverServices(deviceId).catch(() => {
          });
        }
        if (BleClient.getServices) {
          const services = await BleClient.getServices(deviceId);
          if (this._hasSecureBtGattProfile(services)) return true;
        } else if (attempt > 1) {
          return true;
        }
      } catch (e) {
        lastError = e;
        console.warn("GATT profile wait failed:", e);
      }
      await new Promise((r) => setTimeout(r, 250 + attempt * 250));
    }
    throw new Error("SecureBT BLE characteristic not found" + ((lastError == null ? void 0 : lastError.message) ? ": " + lastError.message : ""));
  },
  async _startSecureNotifications(BleClient, deviceId, callback) {
    let lastError = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await BleClient.startNotifications(
          deviceId,
          this.SERVICE_UUID,
          this.CHAR_TX_UUID,
          callback
        );
        return true;
      } catch (e) {
        lastError = e;
        console.warn("startNotifications retry:", e);
        if (BleClient.discoverServices) {
          await BleClient.discoverServices(deviceId).catch(() => {
          });
        }
        await new Promise((r) => setTimeout(r, 300 + attempt * 350));
      }
    }
    throw new Error("SecureBT BLE notifications failed" + ((lastError == null ? void 0 : lastError.message) ? ": " + lastError.message : ""));
  },
  async startAdvertising() {
    var _a, _b, _c;
    if (IS_NATIVE && ((_a = window.SecureBTNative) == null ? void 0 : _a.startBleServer)) {
      try {
        window.SecureBTNative.startBleServer();
        (_c = (_b = window.SecureBTNative) == null ? void 0 : _b.startClassicServer) == null ? void 0 : _c.call(_b);
        UI.showToast("BLE visibility enabled");
      } catch (e) {
        console.warn("BLE visibility restart failed:", e);
        UI.showToast("BLE visibility failed");
      }
      return;
    }
    if (IS_NATIVE) {
      UI.showToast("\u{1F4E2} \u0412\u0438\u0434\u0438\u043C\u043E\u0441\u0442\u044C BLE \u0432\u043A\u043B\u044E\u0447\u0430\u0435\u0442\u0441\u044F...");
    } else {
      UI.showToast("\u{1F4E2} Advertising: \u0442\u043E\u043B\u044C\u043A\u043E \u0432 APK");
    }
  },
  // ─── Web Bluetooth ───────────────────────────────────────────
  async _scanWeb() {
    const btn = document.getElementById("btn-scan");
    const status = document.getElementById("scan-status");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "\u23F3 \u041F\u043E\u0438\u0441\u043A...";
    }
    try {
      const device = await navigator.bluetooth.requestDevice({
        filters: [{ services: [this.SERVICE_UUID] }],
        optionalServices: [this.SERVICE_UUID]
      });
      this._pending[device.id] = device;
      this._renderWebDevice(device);
      if (status) status.textContent = "\u041D\u0430\u0439\u0434\u0435\u043D\u043E: " + (device.name || "\u0423\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E");
    } catch (e) {
      if (e.name === "NotFoundError") {
        if (status) status.textContent = "\u041F\u043E\u0438\u0441\u043A \u043E\u0442\u043C\u0435\u043D\u0451\u043D";
      } else {
        console.warn("WebBT scan error:", e);
        if (status) status.textContent = "SecureBT \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432 \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D\u043E";
      }
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "\u{1F4E1} \u041D\u0430\u0447\u0430\u0442\u044C \u043F\u043E\u0438\u0441\u043A";
      }
    }
  },
  _renderWebDevice(device) {
    const list = document.getElementById("devices-list");
    if (!list || document.getElementById("dev-" + device.id)) return;
    const el = document.createElement("div");
    el.className = "device-item";
    el.id = "dev-" + device.id;
    const icon = document.createElement("div");
    icon.className = "device-icon";
    icon.textContent = "\u{1F4F1}";
    const info = document.createElement("div");
    info.className = "device-info";
    const dname = document.createElement("div");
    dname.className = "device-name";
    dname.textContent = device.name || "\u0423\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E";
    const dsub = document.createElement("div");
    dsub.className = "device-sub";
    dsub.textContent = "Web BLE";
    info.appendChild(dname);
    info.appendChild(dsub);
    const btn = document.createElement("button");
    btn.className = "btn-connect";
    btn.textContent = "\u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u044C";
    btn.addEventListener("click", () => this.connect(device.id));
    el.appendChild(icon);
    el.appendChild(info);
    el.appendChild(btn);
    list.appendChild(el);
  },
  // ─── Web BT подключение ──────────────────────────────────────
  async connect(deviceId, opts = {}) {
    const device = this._pending[deviceId];
    if (!device) {
      UI.showToast("\u274C \u0423\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D\u043E");
      return;
    }
    if (!opts.silent) UI.showToast("\u23F3 \u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0435\u043D\u0438\u0435...");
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
        device.addEventListener(
          "gattserverdisconnected",
          device._secureBtDisconnectListener
        );
      }
      const server = await device.gatt.connect();
      let charTx = null, charRx = null;
      try {
        const svc = await server.getPrimaryService(this.SERVICE_UUID);
        charTx = await svc.getCharacteristic(this.CHAR_RX_UUID);
        charRx = await svc.getCharacteristic(this.CHAR_TX_UUID);
        await charRx.startNotifications();
        charRx.addEventListener(
          "characteristicvaluechanged",
          (ev) => this._onData(device.id, ev.target.value)
        );
      } catch (_) {
        console.warn("SecureBT \u0441\u0435\u0440\u0432\u0438\u0441 \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D \u2014 \u0434\u0435\u043C\u043E \u0440\u0435\u0436\u0438\u043C");
      }
      this.connections[device.id] = {
        device,
        server,
        charTx,
        charRx,
        peerId: null,
        name: device.name || "\u0423\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E",
        verified: false,
        buffer: "",
        keyExchangeSent: false,
        keyExchangeDone: false
      };
      await this._exchangeKeys(device.id);
      return true;
    } catch (e) {
      console.error("Connect error:", e);
      if (!opts.silent) UI.showToast("\u274C " + e.message);
      if (opts.reconnect) this._scheduleReconnect(deviceId, { device, name: device.name || "\u0423\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E" });
      return false;
    }
  },
  // ─── Обмен ключами ───────────────────────────────────────────
  async _exchangeKeys(deviceId) {
    const conn = this.connections[deviceId];
    if (!conn || conn.keyExchangeDone) return;
    try {
      await this._sendKeyExchange(deviceId);
      if (!conn.charTx && !conn.isNative) {
        setTimeout(() => this._demoExchange(deviceId), 700);
      }
    } catch (e) {
      console.error("Key exchange error:", e);
    }
  },
  async _sendKeyExchange(deviceId) {
    const conn = this.connections[deviceId];
    if (!conn) return false;
    const myKeys = await CryptoEngine.exportPublicKey();
    const packet = {
      id: MeshRouter._safePacketId(),
      src: App.myId,
      dst: null,
      type: "KEY_EXCHANGE",
      data: { keys: myKeys, name: App.displayName || App.myId, avatar: App.avatar || null },
      hop: 0,
      maxHop: 1,
      ts: Date.now()
    };
    const ok = await this._sendRaw(deviceId, packet);
    if (ok) conn.keyExchangeSent = true;
    return ok;
  },
  async _demoExchange(deviceId) {
    const conn = this.connections[deviceId];
    if (!conn || conn.keyExchangeDone) return;
    if (IS_NATIVE) return;
    const [kp, sp] = await Promise.all([
      crypto.subtle.generateKey(
        { name: "ECDH", namedCurve: "P-256" },
        true,
        ["deriveKey", "deriveBits"]
      ),
      crypto.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        true,
        ["sign", "verify"]
      )
    ]);
    const [e, s] = await Promise.all([
      crypto.subtle.exportKey("raw", kp.publicKey),
      crypto.subtle.exportKey("raw", sp.publicKey)
    ]);
    await this._handleKeyExchange(deviceId, {
      keys: {
        ecdh: CryptoEngine.b64(e),
        ecdsa: CryptoEngine.b64(s)
      },
      name: conn.name || "Demo"
    });
  },
  async _handleKeyExchange(deviceId, data, packetSrc = null) {
    var _a, _b, _c;
    const conn = this.connections[deviceId];
    if (!conn || conn.keyExchangeDone) return;
    try {
      if (!((_a = data == null ? void 0 : data.keys) == null ? void 0 : _a.ecdh) || !((_b = data == null ? void 0 : data.keys) == null ? void 0 : _b.ecdsa)) {
        throw new Error("\u041D\u0435\u0432\u0435\u0440\u043D\u044B\u0435 \u043A\u043B\u044E\u0447\u0438 \u0432 \u043F\u0430\u043A\u0435\u0442\u0435");
      }
      const peerId = await CryptoEngine.peerIdFromKey(data.keys.ecdh);
      if (packetSrc && packetSrc !== peerId) {
        throw new Error("ID \u043F\u0438\u0440\u0430 \u043D\u0435 \u0441\u043E\u0432\u043F\u0430\u0434\u0430\u0435\u0442 \u0441 \u043F\u0443\u0431\u043B\u0438\u0447\u043D\u044B\u043C \u043A\u043B\u044E\u0447\u043E\u043C");
      }
      conn.peerId = peerId;
      conn.name = data.name || conn.name || "\u0423\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E";
      conn.avatar = data.avatar || conn.avatar || null;
      conn.keyExchangeDone = true;
      await CryptoEngine.importPeerKey(peerId, data.keys);
      await CryptoEngine.deriveSecret(peerId);
      const deviceId2 = conn.deviceId || ((_c = conn.device) == null ? void 0 : _c.id) || deviceId;
      MeshRouter.addNeighbor(peerId, deviceId2);
      if (!conn.keyExchangeSent) {
        await this._sendKeyExchange(deviceId);
      }
      this._scheduleKeyExchangeAck(deviceId, peerId);
      const saved = UI.contacts[peerId];
      if (saved == null ? void 0 : saved.verified) {
        conn.verified = true;
        conn.name = saved.name || conn.name;
        conn.avatar = conn.avatar || saved.avatar || null;
        UI.addContact(conn);
        await this._announceSelf();
        if (typeof GroupChat !== "undefined") {
          GroupChat.sendPendingInvitesTo(peerId).catch(() => {
          });
        }
        UI.showToast("\u2705 " + conn.name + " \u0441\u043D\u043E\u0432\u0430 \u043E\u043D\u043B\u0430\u0439\u043D");
        return;
      }
      const code = await CryptoEngine.getVerifyCode(peerId);
      this._showVerify(conn, code);
    } catch (e) {
      console.error("Key exchange handle error:", e);
      conn.keyExchangeDone = false;
      UI.showToast("\u274C \u041E\u0448\u0438\u0431\u043A\u0430 \u043A\u043B\u044E\u0447\u0435\u0439: " + e.message);
    }
  },
  _scheduleKeyExchangeAck(deviceId, peerId) {
    const conn = this.connections[deviceId];
    if (!conn || conn.keyExchangeAckScheduled) return;
    conn.keyExchangeAckScheduled = true;
    [250, 900, 1800].forEach((delay) => {
      setTimeout(() => {
        const latest = this.connections[deviceId];
        if (!latest || latest.peerId !== peerId) return;
        this._sendKeyExchange(deviceId).catch(
          (e) => console.warn("KEY_EXCHANGE ack retry failed:", e)
        );
      }, delay);
    });
  },
  _showVerify(conn, code) {
    const nameEl = document.getElementById("verify-peer-name");
    const codeEl = document.getElementById("verify-code");
    const modal = document.getElementById("modal-verify");
    if (nameEl) nameEl.textContent = conn.name || "\u041A\u043E\u043D\u0442\u0430\u043A\u0442";
    if (codeEl) codeEl.textContent = code;
    if (modal) modal.classList.remove("hidden");
    this._verifyQueue = conn;
  },
  async _announceSelf() {
    await MeshRouter.broadcast("NODE_ANNOUNCE", {
      nodeId: App.myId,
      name: App.displayName || App.myId,
      avatar: App.avatar || null,
      keys: await CryptoEngine.exportPublicKey()
    });
  },
  async confirmVerify(ok) {
    var _a;
    const modal = document.getElementById("modal-verify");
    if (modal) modal.classList.add("hidden");
    const conn = this._verifyQueue;
    this._verifyQueue = null;
    if (!conn) return;
    if (ok) {
      conn.verified = true;
      try {
        await this._announceSelf();
      } catch (_) {
      }
      UI.addContact(conn);
      if (typeof GroupChat !== "undefined") {
        GroupChat.sendPendingInvitesTo(conn.peerId).catch(() => {
        });
      }
      UI.showToast("\u2705 " + conn.name + " \u0432\u0435\u0440\u0438\u0444\u0438\u0446\u0438\u0440\u043E\u0432\u0430\u043D!");
      UI.switchTab("chats");
    } else {
      UI.showToast("\u274C MITM? \u0421\u043E\u0435\u0434\u0438\u043D\u0435\u043D\u0438\u0435 \u0440\u0430\u0437\u043E\u0440\u0432\u0430\u043D\u043E");
      const dId = conn.deviceId || ((_a = conn.device) == null ? void 0 : _a.id);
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
  async sendMessage(targetPeerId, message, type = "text") {
    if (!CryptoEngine.sharedSecrets[targetPeerId]) {
      UI.showToast("\u274C \u041D\u0435\u0442 \u043A\u043B\u044E\u0447\u0430 \u0434\u043B\u044F \u044D\u0442\u043E\u0433\u043E \u043A\u043E\u043D\u0442\u0430\u043A\u0442\u0430");
      return false;
    }
    try {
      const payload = await CryptoEngine.encrypt(
        targetPeerId,
        message,
        false
      );
      await MeshRouter.sendViaMesh(
        "MSG",
        { payload, type },
        targetPeerId
      );
      return true;
    } catch (e) {
      console.error("sendMessage error:", e);
      return false;
    }
  },
  async sendGroupMessage(groupId, message, type = "text") {
    if (!CryptoEngine.groupKeys[groupId]) {
      UI.showToast("\u274C \u041D\u0435\u0442 \u0433\u0440\u0443\u043F\u043F\u043E\u0432\u043E\u0433\u043E \u043A\u043B\u044E\u0447\u0430");
      return false;
    }
    try {
      const msgStr = typeof message === "string" ? message : CryptoEngine.b64(
        message instanceof Blob ? await this._blobToBytes(message) : new Uint8Array(message)
      );
      const payload = await CryptoEngine.encrypt(
        groupId,
        msgStr,
        true
      );
      await MeshRouter.broadcast("GROUP_MSG", { groupId, payload, type });
      return true;
    } catch (e) {
      console.error("sendGroupMessage error:", e);
      return false;
    }
  },
  // ─── Медиа чанками ───────────────────────────────────────────
  async sendGroupMedia(groupId, blob, type, meta = {}) {
    if (!CryptoEngine.groupKeys[groupId]) {
      UI.showToast("\u274C \u041D\u0435\u0442 \u0433\u0440\u0443\u043F\u043F\u043E\u0432\u043E\u0433\u043E \u043A\u043B\u044E\u0447\u0430");
      return false;
    }
    if (!blob || blob.size > this.MAX_MEDIA_BYTES) {
      UI.showToast("\u274C \u041C\u0435\u0434\u0438\u0430 \u0441\u043B\u0438\u0448\u043A\u043E\u043C \u0431\u043E\u043B\u044C\u0448\u043E\u0435 (\u043C\u0430\u043A\u0441. 10MB)");
      return false;
    }
    const MAX_CHUNK = 1e3;
    const b64 = await this._blobToBase64(blob);
    const total = Math.ceil(b64.length / MAX_CHUNK);
    if (total > this.MAX_MEDIA_CHUNKS) {
      UI.showToast("\u274C \u0421\u043B\u0438\u0448\u043A\u043E\u043C \u043C\u043D\u043E\u0433\u043E \u0444\u0440\u0430\u0433\u043C\u0435\u043D\u0442\u043E\u0432 \u043C\u0435\u0434\u0438\u0430");
      return false;
    }
    const transferId = CryptoEngine.safeUUID();
    const info = {
      mime: blob.type || "",
      name: meta.name || null,
      size: meta.size || blob.size || null,
      duration: meta.duration || null
    };
    UI.showToast("\u{1F4E4} \u041E\u0442\u043F\u0440\u0430\u0432\u043A\u0430 \u0432 \u0433\u0440\u0443\u043F\u043F\u0443 (0/".concat(total, ")..."));
    this._activeTransfers++;
    try {
      for (let i = 0; i < total; i++) {
        const chunk = b64.slice(i * MAX_CHUNK, (i + 1) * MAX_CHUNK);
        const payload = await CryptoEngine.encrypt(groupId, chunk, true);
        await this._sendMediaChunkWithRetry(
          () => MeshRouter.broadcast("GROUP_MEDIA_CHUNK", {
            groupId,
            transferId,
            index: i,
            total,
            type,
            payload,
            info
          })
        );
        await new Promise((r) => setTimeout(r, 240));
        if (i % 5 === 0 || i === total - 1) {
          UI.showToast("\u{1F4E4} \u041E\u0442\u043F\u0440\u0430\u0432\u043A\u0430 \u0432 \u0433\u0440\u0443\u043F\u043F\u0443 (".concat(i + 1, "/").concat(total, ")..."));
        }
      }
    } finally {
      this._activeTransfers = Math.max(0, this._activeTransfers - 1);
    }
    UI.showToast("\u2705 \u041C\u0435\u0434\u0438\u0430 \u043E\u0442\u043F\u0440\u0430\u0432\u043B\u0435\u043D\u043E!");
    return true;
  },
  async sendMedia(targetPeerId, blob, type, meta = {}) {
    if (!CryptoEngine.sharedSecrets[targetPeerId]) {
      UI.showToast("\u274C \u041D\u0435\u0442 \u043A\u043B\u044E\u0447\u0430 \u0448\u0438\u0444\u0440\u043E\u0432\u0430\u043D\u0438\u044F");
      return false;
    }
    if (!blob || blob.size > this.MAX_MEDIA_BYTES) {
      UI.showToast("\u274C \u041C\u0435\u0434\u0438\u0430 \u0441\u043B\u0438\u0448\u043A\u043E\u043C \u0431\u043E\u043B\u044C\u0448\u043E\u0435 (\u043C\u0430\u043A\u0441. 10MB)");
      return false;
    }
    const MAX_CHUNK = 1e3;
    const b64 = await this._blobToBase64(blob);
    const total = Math.ceil(b64.length / MAX_CHUNK);
    if (total > this.MAX_MEDIA_CHUNKS) {
      UI.showToast("\u274C \u0421\u043B\u0438\u0448\u043A\u043E\u043C \u043C\u043D\u043E\u0433\u043E \u0444\u0440\u0430\u0433\u043C\u0435\u043D\u0442\u043E\u0432 \u043C\u0435\u0434\u0438\u0430");
      return false;
    }
    const transferId = CryptoEngine.safeUUID();
    const info = {
      mime: blob.type || "",
      name: meta.name || null,
      size: meta.size || blob.size || null,
      duration: meta.duration || null
    };
    UI.showToast("\u{1F4E4} \u041E\u0442\u043F\u0440\u0430\u0432\u043A\u0430 (0/".concat(total, ")..."));
    this._activeTransfers++;
    try {
      for (let i = 0; i < total; i++) {
        const chunk = b64.slice(i * MAX_CHUNK, (i + 1) * MAX_CHUNK);
        const payload = await CryptoEngine.encrypt(targetPeerId, chunk, false);
        await this._sendMediaChunkWithRetry(
          () => MeshRouter.sendViaMesh("MEDIA_CHUNK", {
            transferId,
            index: i,
            total,
            type,
            payload,
            info
          }, targetPeerId)
        );
        await new Promise((r) => setTimeout(r, 240));
        if (i % 5 === 0 || i === total - 1) {
          UI.showToast("\u{1F4E4} \u041E\u0442\u043F\u0440\u0430\u0432\u043A\u0430 (".concat(i + 1, "/").concat(total, ")..."));
        }
      }
    } finally {
      this._activeTransfers = Math.max(0, this._activeTransfers - 1);
    }
    UI.showToast("\u2705 \u041C\u0435\u0434\u0438\u0430 \u043E\u0442\u043F\u0440\u0430\u0432\u043B\u0435\u043D\u043E!");
    return true;
  },
  // ─── Низкоуровневая отправка ─────────────────────────────────
  async _sendMediaChunkWithRetry(sendFn) {
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        const ok = await sendFn();
        if (ok) return true;
      } catch (e) {
        console.warn("media chunk attempt failed:", e);
      }
      await new Promise((r) => setTimeout(r, 300 + attempt * 350));
    }
    throw new Error("Media chunk send failed: \u043D\u0435\u0442 \u0441\u0442\u0430\u0431\u0438\u043B\u044C\u043D\u043E\u0439 \u0441\u0432\u044F\u0437\u0438");
  },
  async _sendRaw(deviceId, data) {
    if (!deviceId) return false;
    if (!this._rawQueues[deviceId]) this._rawQueues[deviceId] = [];
    return new Promise((resolve) => {
      this._rawQueues[deviceId].push({ data, resolve });
      this._pumpRawQueue(deviceId);
    });
  },
  async _pumpRawQueue(deviceId) {
    var _a, _b;
    if (this._rawActive[deviceId]) return;
    this._rawActive[deviceId] = true;
    try {
      while ((_a = this._rawQueues[deviceId]) == null ? void 0 : _a.length) {
        const job = this._rawQueues[deviceId].shift();
        let ok = false;
        try {
          ok = await this._sendRawNow(deviceId, job.data);
        } catch (e) {
          console.error("raw send queue error:", e);
        }
        job.resolve(!!ok);
        await new Promise((r) => setTimeout(r, 5));
      }
    } finally {
      this._rawActive[deviceId] = false;
      if (!((_b = this._rawQueues[deviceId]) == null ? void 0 : _b.length)) delete this._rawQueues[deviceId];
    }
  },
  async _sendRawNow(deviceId, data) {
    var _a, _b;
    const conn = this.connections[deviceId];
    if (!conn) return false;
    const json = JSON.stringify(data);
    const bytes = new TextEncoder().encode(json);
    const isMediaPacket = (data == null ? void 0 : data.type) === "MEDIA_CHUNK" || (data == null ? void 0 : data.type) === "GROUP_MEDIA_CHUNK";
    const CHUNK = isMediaPacket ? 180 : 240;
    const BLE_DELAY = isMediaPacket ? 45 : 25;
    if (conn.isServer && ((_a = window.SecureBTNative) == null ? void 0 : _a.sendToDevice)) {
      try {
        const result = window.SecureBTNative.sendToDevice(deviceId, json);
        return (result && typeof result.then === "function" ? await result : result) !== false;
      } catch (e) {
        console.error("Native GATT server send error:", e);
        return false;
      }
    }
    if (conn.isClassic && ((_b = window.SecureBTNative) == null ? void 0 : _b.sendClassic)) {
      try {
        window.SecureBTNative.sendClassic(deviceId, json);
        return true;
      } catch (e) {
        console.error("Classic BT send error:", e);
        return false;
      }
    }
    if (conn.isNative) {
      try {
        const BleClient = this._ble();
        if (!BleClient) throw new Error("BLE plugin not found");
        for (let i = 0; i < bytes.length; i += CHUNK) {
          const slice = bytes.slice(i, i + CHUNK);
          const buf = slice.buffer.slice(
            slice.byteOffset,
            slice.byteOffset + slice.byteLength
          );
          const view = new DataView(buf);
          if (isMediaPacket && typeof BleClient.write === "function") {
            await BleClient.write(
              deviceId,
              this.SERVICE_UUID,
              this.CHAR_RX_UUID,
              view
            );
          } else {
            await BleClient.writeWithoutResponse(
              deviceId,
              this.SERVICE_UUID,
              this.CHAR_RX_UUID,
              view
            );
          }
          await new Promise((r) => setTimeout(r, BLE_DELAY));
        }
        return true;
      } catch (e) {
        console.error("BLE write error:", e);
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
          await new Promise((r) => setTimeout(r, BLE_DELAY));
        }
        return true;
      } catch (e) {
        console.error("WebBT write error:", e);
        return false;
      }
    } else {
      console.log(
        "[DEMO->".concat(deviceId.slice(-4), "]"),
        data.type,
        json.slice(0, 60)
      );
      return true;
    }
  },
  // ─── JSON парсер с защитой ───────────────────────────────────
  _tryParseBuffer(conn) {
    if (!conn.buffer) return null;
    if (conn.buffer.length > 5 * 1024 * 1024) {
      console.error("\u0411\u0443\u0444\u0435\u0440 \u043F\u0435\u0440\u0435\u043F\u043E\u043B\u043D\u0435\u043D, \u0441\u0431\u0440\u043E\u0441");
      conn.buffer = "";
      return null;
    }
    let depth = 0, inStr = false, esc = false, start = -1;
    for (let i = 0; i < conn.buffer.length; i++) {
      const ch = conn.buffer[i];
      if (esc) {
        esc = false;
        continue;
      }
      if (ch === "\\" && inStr) {
        esc = true;
        continue;
      }
      if (ch === '"') {
        inStr = !inStr;
        continue;
      }
      if (inStr) continue;
      if (ch === "{") {
        if (depth === 0) start = i;
        depth++;
      }
      if (ch === "}" && start >= 0) {
        depth--;
        if (depth === 0) {
          const s = conn.buffer.slice(start, i + 1);
          conn.buffer = conn.buffer.slice(i + 1).trimStart();
          try {
            return JSON.parse(s);
          } catch (_) {
            conn.buffer = "";
            return null;
          }
        }
      }
    }
    if (start === -1 && conn.buffer.length > 200) {
      conn.buffer = "";
    }
    return null;
  },
  async _onData(deviceId, value) {
    const conn = this.connections[deviceId];
    if (!conn) return;
    conn.buffer = (conn.buffer || "") + new TextDecoder().decode(value);
    await this._drainBuffer(deviceId, conn);
  },
  async _onDataNative(deviceId, value) {
    const conn = this.connections[deviceId];
    if (!conn) return;
    const raw = value instanceof DataView ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : value.buffer ? new Uint8Array(value.buffer) : value;
    conn.buffer = (conn.buffer || "") + new TextDecoder().decode(raw);
    await this._drainBuffer(deviceId, conn);
  },
  async _drainBuffer(deviceId, conn) {
    let packet;
    while ((packet = this._tryParseBuffer(conn)) !== null) {
      if (packet.type === "KEY_EXCHANGE") {
        await this._handleKeyExchange(deviceId, packet.data, packet.src);
        continue;
      }
      const forMe = MeshRouter.receivePacket(packet, deviceId);
      if (forMe) {
        await this._processPacket(forMe, deviceId);
      }
    }
  },
  _confirmAuthenticatedRoute(packet, fromDeviceId) {
    if (!(packet == null ? void 0 : packet.src) || !fromDeviceId || packet.src === App.myId) return;
    MeshRouter.addRoute(packet.src, fromDeviceId, (packet.hop || 0) + 1);
  },
  // ─── Обработка пакетов ───────────────────────────────────────
  async _processPacket(packet, fromDeviceId) {
    var _a, _b, _c, _d, _e, _f, _g, _h, _i, _j, _k, _l, _m, _n, _o, _p;
    if (!(packet == null ? void 0 : packet.type)) return;
    switch (packet.type) {
      case "KEY_EXCHANGE":
        await this._handleKeyExchange(fromDeviceId, packet.data, packet.src);
        break;
      case "NODE_ANNOUNCE": {
        const { nodeId, keys, name, avatar } = packet.data || {};
        if (!nodeId || nodeId === App.myId) break;
        try {
          const derived = await CryptoEngine.peerIdFromKey(keys.ecdh);
          if (derived !== nodeId) {
            console.warn("NODE_ANNOUNCE: ID \u2260 hash(key)! \u041E\u0442\u043A\u043B\u043E\u043D\u0435\u043D\u043E");
            break;
          }
          if (!CryptoEngine.publicKeys[nodeId]) {
            await CryptoEngine.importPeerKey(nodeId, keys);
            await CryptoEngine.deriveSecret(nodeId);
          }
          if ((_a = UI.contacts[nodeId]) == null ? void 0 : _a.verified) {
            this._confirmAuthenticatedRoute(packet, fromDeviceId);
          }
          if (UI.contacts[nodeId]) {
            UI.addContact({
              ...UI.contacts[nodeId],
              name: name || UI.contacts[nodeId].name,
              avatar: avatar || UI.contacts[nodeId].avatar,
              verified: UI.contacts[nodeId].verified,
              online: true
            });
          }
        } catch (e) {
          console.error("NODE_ANNOUNCE error:", e);
        }
        break;
      }
      case "HEARTBEAT":
        MeshRouter.handleHeartbeat(packet);
        break;
      case "MSG": {
        const peerId = packet.src;
        if (!peerId || !CryptoEngine.sharedSecrets[peerId]) break;
        if (!((_b = UI.contacts[peerId]) == null ? void 0 : _b.verified)) {
          console.warn("MSG \u043E\u0442 \u043D\u0435\u0432\u0435\u0440\u0438\u0444\u0438\u0446\u0438\u0440\u043E\u0432\u0430\u043D\u043D\u043E\u0433\u043E \u043F\u0438\u0440\u0430 \u043E\u0442\u043A\u043B\u043E\u043D\u0451\u043D:", peerId);
          break;
        }
        try {
          const { payload, type } = packet.data;
          if (type === "text") {
            const text = await CryptoEngine.decryptText(
              peerId,
              payload,
              false
            );
            this._confirmAuthenticatedRoute(packet, fromDeviceId);
            ChatUI.receiveMessage(peerId, text, "text");
          } else {
            const buf = await CryptoEngine.decrypt(
              peerId,
              payload,
              false
            );
            this._confirmAuthenticatedRoute(packet, fromDeviceId);
            ChatUI.receiveMessage(peerId, { buf, type }, type);
          }
        } catch (e) {
          console.error("MSG decrypt error:", e);
          if (e.message.includes("MITM") || e.message.includes("Replay")) {
            UI.showToast("\u26A0\uFE0F " + e.message);
          }
        }
        break;
      }
      case "GROUP_MSG": {
        const { groupId, payload, type } = packet.data || {};
        const sender = packet.src;
        if (!groupId || !sender) break;
        if (!CryptoEngine.groupKeys[groupId]) break;
        if (sender !== App.myId && !((_c = UI.contacts[sender]) == null ? void 0 : _c.verified)) {
          console.warn("GROUP_MSG \u043E\u0442 \u043D\u0435\u0432\u0435\u0440\u0438\u0444\u0438\u0446\u0438\u0440\u043E\u0432\u0430\u043D\u043D\u043E\u0433\u043E \u043F\u0438\u0440\u0430:", sender);
          break;
        }
        const grp = UI.groups[groupId];
        if ((grp == null ? void 0 : grp.members) && !grp.members.includes(sender)) {
          console.warn("GROUP_MSG \u043E\u0442 \u043D\u0435-\u0443\u0447\u0430\u0441\u0442\u043D\u0438\u043A\u0430:", sender);
          break;
        }
        try {
          if (type === "text") {
            const text = await CryptoEngine.decryptText(
              groupId,
              payload,
              true,
              sender
            );
            this._confirmAuthenticatedRoute(packet, fromDeviceId);
            GroupChat.receiveMessage(groupId, sender, text, "text");
          } else {
            const buf = await CryptoEngine.decrypt(
              groupId,
              payload,
              true,
              sender
            );
            this._confirmAuthenticatedRoute(packet, fromDeviceId);
            GroupChat.receiveMessage(
              groupId,
              sender,
              { buf, type },
              type
            );
          }
        } catch (e) {
          console.error("GROUP_MSG decrypt error:", e);
        }
        break;
      }
      case "GROUP_INVITE": {
        const {
          groupId,
          groupName,
          encryptedKey,
          members,
          adminId
        } = packet.data || {};
        const sender = packet.src;
        if (!groupId || !sender) break;
        if (!CryptoEngine.sharedSecrets[sender]) {
          console.warn("GROUP_INVITE \u043E\u0442 \u043D\u0435\u0438\u0437\u0432\u0435\u0441\u0442\u043D\u043E\u0433\u043E:", sender);
          break;
        }
        if (!((_d = UI.contacts[sender]) == null ? void 0 : _d.verified)) {
          console.warn("GROUP_INVITE \u043E\u0442 \u043D\u0435\u0432\u0435\u0440\u0438\u0444\u0438\u0446\u0438\u0440\u043E\u0432\u0430\u043D\u043D\u043E\u0433\u043E:", sender);
          break;
        }
        if (!(members == null ? void 0 : members.includes(sender))) {
          console.warn("GROUP_INVITE: \u043E\u0442\u043F\u0440\u0430\u0432\u0438\u0442\u0435\u043B\u044C \u043D\u0435 \u0432 \u0441\u043F\u0438\u0441\u043A\u0435");
          break;
        }
        try {
          const keyB64 = await CryptoEngine.decryptGroupKeyFromPeer(
            sender,
            encryptedKey
          );
          this._confirmAuthenticatedRoute(packet, fromDeviceId);
          await CryptoEngine.importGroupKey(groupId, keyB64);
          GroupChat.addGroup({
            groupId,
            name: groupName,
            members,
            myRole: "member",
            adminId
          });
          UI.showToast("\u{1F465} \u041F\u0440\u0438\u0433\u043B\u0430\u0448\u0435\u043D\u0438\u0435: ".concat(groupName));
        } catch (e) {
          console.error("GROUP_INVITE error:", e);
        }
        break;
      }
      case "MEDIA_CHUNK": {
        const {
          transferId,
          index,
          total,
          type,
          payload,
          info
        } = packet.data || {};
        const peerId = packet.src;
        if (!transferId || !peerId) break;
        if (!CryptoEngine.sharedSecrets[peerId]) break;
        if (!((_e = UI.contacts[peerId]) == null ? void 0 : _e.verified)) break;
        if (typeof index !== "number" || typeof total !== "number") break;
        if (!Number.isInteger(index) || !Number.isInteger(total)) break;
        if (index < 0 || total <= 0 || index >= total) break;
        if (total > this.MAX_MEDIA_CHUNKS) {
          console.warn("MEDIA_CHUNK \u043E\u0442\u043A\u043B\u043E\u043D\u0451\u043D: \u0441\u043B\u0438\u0448\u043A\u043E\u043C \u043C\u043D\u043E\u0433\u043E \u0447\u0430\u0441\u0442\u0435\u0439");
          break;
        }
        if (!this._mediaBuffers[transferId]) {
          this._mediaBuffers[transferId] = {
            chunks: new Array(total).fill(null),
            received: 0,
            total,
            type,
            peerId,
            info: info || {}
          };
          this._mbTimers[transferId] = setTimeout(() => {
            delete this._mediaBuffers[transferId];
            delete this._mbTimers[transferId];
          }, 3e5);
        }
        const xfer = this._mediaBuffers[transferId];
        if (xfer.peerId !== peerId || xfer.total !== total) break;
        if (xfer.chunks[index] !== null) break;
        try {
          const chunk = await CryptoEngine.decryptText(
            peerId,
            payload,
            false
          );
          this._confirmAuthenticatedRoute(packet, fromDeviceId);
          xfer.chunks[index] = chunk;
          xfer.received++;
          if (xfer.received === xfer.total) {
            clearTimeout(this._mbTimers[transferId]);
            delete this._mbTimers[transferId];
            delete this._mediaBuffers[transferId];
            const fullB64 = xfer.chunks.join("");
            if (fullB64.length > Math.ceil(this.MAX_MEDIA_BYTES * 4 / 3) + 64) {
              throw new Error("\u041C\u0435\u0434\u0438\u0430 \u043F\u0440\u0435\u0432\u044B\u0448\u0430\u0435\u0442 \u043B\u0438\u043C\u0438\u0442");
            }
            const binary = atob(fullB64);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) {
              bytes[i] = binary.charCodeAt(i);
            }
            const blob = new Blob(
              [bytes],
              { type: ((_f = xfer.info) == null ? void 0 : _f.mime) || "" }
            );
            const blobUrl = ChatUI._createBlobUrl(blob);
            ChatUI.receiveMessage(
              peerId,
              {
                blob,
                blobUrl,
                type: xfer.type,
                mime: ((_g = xfer.info) == null ? void 0 : _g.mime) || blob.type || "",
                duration: ((_h = xfer.info) == null ? void 0 : _h.duration) || null,
                fileName: ((_i = xfer.info) == null ? void 0 : _i.name) || null,
                fileSize: ((_j = xfer.info) == null ? void 0 : _j.size) || bytes.length
              },
              xfer.type
            );
          }
        } catch (e) {
          console.error("MEDIA_CHUNK error:", e);
        }
        break;
      }
      case "GROUP_MEDIA_CHUNK": {
        const {
          groupId,
          transferId,
          index,
          total,
          type,
          payload,
          info
        } = packet.data || {};
        const sender = packet.src;
        if (!groupId || !transferId || !sender) break;
        if (!CryptoEngine.groupKeys[groupId]) break;
        if (sender !== App.myId && !((_k = UI.contacts[sender]) == null ? void 0 : _k.verified)) break;
        const grp = UI.groups[groupId];
        if ((grp == null ? void 0 : grp.members) && !grp.members.includes(sender)) break;
        if (typeof index !== "number" || typeof total !== "number") break;
        if (!Number.isInteger(index) || !Number.isInteger(total)) break;
        if (index < 0 || total <= 0 || index >= total) break;
        if (total > this.MAX_MEDIA_CHUNKS) break;
        const bufferId = groupId + ":" + sender + ":" + transferId;
        if (!this._mediaBuffers[bufferId]) {
          this._mediaBuffers[bufferId] = {
            chunks: new Array(total).fill(null),
            received: 0,
            total,
            type,
            peerId: sender,
            groupId,
            info: info || {}
          };
          this._mbTimers[bufferId] = setTimeout(() => {
            delete this._mediaBuffers[bufferId];
            delete this._mbTimers[bufferId];
          }, 3e5);
        }
        const xfer = this._mediaBuffers[bufferId];
        if (xfer.peerId !== sender || xfer.total !== total) break;
        if (xfer.chunks[index] !== null) break;
        try {
          const chunk = await CryptoEngine.decryptText(
            groupId,
            payload,
            true,
            sender
          );
          this._confirmAuthenticatedRoute(packet, fromDeviceId);
          xfer.chunks[index] = chunk;
          xfer.received++;
          if (xfer.received === xfer.total) {
            clearTimeout(this._mbTimers[bufferId]);
            delete this._mbTimers[bufferId];
            delete this._mediaBuffers[bufferId];
            const fullB64 = xfer.chunks.join("");
            if (fullB64.length > Math.ceil(this.MAX_MEDIA_BYTES * 4 / 3) + 64) {
              throw new Error("\u041C\u0435\u0434\u0438\u0430 \u043F\u0440\u0435\u0432\u044B\u0448\u0430\u0435\u0442 \u043B\u0438\u043C\u0438\u0442");
            }
            const binary = atob(fullB64);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) {
              bytes[i] = binary.charCodeAt(i);
            }
            const blob = new Blob(
              [bytes],
              { type: ((_l = xfer.info) == null ? void 0 : _l.mime) || "" }
            );
            const blobUrl = ChatUI._createBlobUrl(blob);
            GroupChat.receiveMessage(
              groupId,
              sender,
              {
                blob,
                blobUrl,
                type: xfer.type,
                mime: ((_m = xfer.info) == null ? void 0 : _m.mime) || blob.type || "",
                duration: ((_n = xfer.info) == null ? void 0 : _n.duration) || null,
                fileName: ((_o = xfer.info) == null ? void 0 : _o.name) || null,
                fileSize: ((_p = xfer.info) == null ? void 0 : _p.size) || bytes.length
              },
              xfer.type
            );
          }
        } catch (e) {
          console.error("GROUP_MEDIA_CHUNK error:", e);
        }
        break;
      }
      case "TYPING":
        if (packet.src) ChatUI.showTyping(packet.src);
        break;
      case "CALL_SIGNAL": {
        const peerId = packet.src;
        const { payload } = packet.data || {};
        if (!peerId || !payload || !CryptoEngine.sharedSecrets[peerId]) break;
        try {
          const text = await CryptoEngine.decryptText(peerId, payload, false);
          const msg = JSON.parse(text);
          this._confirmAuthenticatedRoute(packet, fromDeviceId);
          if (typeof InternetManager !== "undefined") {
            await InternetManager.handleCallMsg(peerId, msg);
          }
        } catch (e) {
          console.error("CALL_SIGNAL error:", e);
        }
        break;
      }
      default:
        console.log("\u041D\u0435\u0438\u0437\u0432\u0435\u0441\u0442\u043D\u044B\u0439 \u043F\u0430\u043A\u0435\u0442:", packet.type);
    }
  },
  // ─── Отключения ──────────────────────────────────────────────
  _onDisconnect(device) {
    this._handleDisconnect(
      this.connections[device.id],
      device.id,
      device.name || "\u0423\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E"
    );
  },
  _onDisconnectNative(deviceId) {
    this._handleDisconnect(
      this.connections[deviceId],
      deviceId,
      "\u0423\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E"
    );
  },
  _handleDisconnect(conn, deviceId, displayName) {
    var _a;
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
    const pfs = (_a = document.getElementById("toggle-pfs")) == null ? void 0 : _a.checked;
    if (manual && pfs && conn.peerId) CryptoEngine.clearPeer(conn.peerId);
    if (conn.peerId) MeshRouter.removeNeighbor(conn.peerId);
    UI.onDisconnect(conn);
    delete this.connections[deviceId];
    UI.showToast("\u{1F4F4} " + (conn.name || displayName) + (manual ? " \u043E\u0442\u043A\u043B\u044E\u0447\u0438\u043B\u0441\u044F" : " \u0432\u043D\u0435 \u0441\u0432\u044F\u0437\u0438, \u043F\u0440\u043E\u0431\u0443\u044E \u0432\u043E\u0441\u0441\u0442\u0430\u043D\u043E\u0432\u0438\u0442\u044C"));
    if (!manual) this._scheduleReconnect(deviceId, conn);
    delete this._manualDisconnects[deviceId];
  },
  disconnect(deviceId) {
    var _a, _b, _c, _d;
    const conn = this.connections[deviceId];
    if (!conn) return;
    conn.manualDisconnect = true;
    this._manualDisconnects[deviceId] = true;
    this._clearReconnect(deviceId);
    try {
      if (conn.isNative) {
        if (conn.isClassic && ((_a = window.SecureBTNative) == null ? void 0 : _a.disconnectClassic)) {
          window.SecureBTNative.disconnectClassic(deviceId);
        } else {
          (_b = this._ble()) == null ? void 0 : _b.disconnect(deviceId).catch(() => {
          });
        }
      } else {
        (_d = (_c = conn.device) == null ? void 0 : _c.gatt) == null ? void 0 : _d.disconnect();
      }
    } catch (_) {
    }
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
    const delay = Math.min(3e4, 1e3 * Math.pow(1.7, attempt - 1));
    this._reconnectTimers[deviceId] = setTimeout(async () => {
      var _a;
      delete this._reconnectTimers[deviceId];
      if (this._manualDisconnects[deviceId] || this.connections[deviceId]) return;
      const name = (oldConn == null ? void 0 : oldConn.name) || ((_a = this._pending[deviceId]) == null ? void 0 : _a.name) || "\u0423\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E";
      const ok = (oldConn == null ? void 0 : oldConn.isClassic) ? await this._connectClassic(deviceId, name, {
        reconnect: true,
        silent: attempt > 1
      }) : (oldConn == null ? void 0 : oldConn.isNative) ? await this._connectNative(deviceId, name, {
        reconnect: true,
        silent: attempt > 1
      }) : await this.connect(deviceId, {
        reconnect: true,
        silent: attempt > 1
      });
      if (!ok && attempt >= 8) {
        UI.showToast("\u26AB " + name + " \u043E\u0444\u0444\u043B\u0430\u0439\u043D");
      } else if (ok) {
        this._clearReconnect(deviceId);
      }
    }, delay);
  },
  _blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(",")[1]);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  },
  _blobToBytes(blob) {
    if (blob && typeof blob.arrayBuffer === "function") {
      return blob.arrayBuffer().then((buf) => new Uint8Array(buf));
    }
    return new Promise((resolve, reject) => {
      try {
        const reader = new FileReader();
        reader.onload = () => resolve(new Uint8Array(reader.result));
        reader.onerror = () => reject(reader.error || new Error("Blob read failed"));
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
window.NativeEvents = {
  onBluetoothReady() {
    console.log("\u2705 BT \u0433\u043E\u0442\u043E\u0432");
    if (typeof UI !== "undefined") UI.showToast("\u2705 Bluetooth \u0430\u043A\u0442\u0438\u0432\u0435\u043D");
  },
  onBluetoothDisabled() {
    if (typeof BT !== "undefined") BT._checkRadioState();
    else if (typeof UI !== "undefined") UI.showToast("\u0412\u043A\u043B\u044E\u0447\u0438\u0442\u0435 Bluetooth");
  },
  onPermissionDenied(data) {
    if (typeof UI !== "undefined")
      UI.showToast("\u274C \u041D\u0435\u0442 \u0440\u0430\u0437\u0440\u0435\u0448\u0435\u043D\u0438\u0439 BT");
    console.error("Permission denied:", data);
  },
  onAdvertisingStarted() {
    console.log("\u{1F4E2} Advertising \u0430\u043A\u0442\u0438\u0432\u0435\u043D");
    if (typeof UI !== "undefined")
      UI.showToast("\u{1F4E2} \u0423\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E \u0432\u0438\u0434\u0438\u043C\u043E \u0434\u043B\u044F \u0434\u0440\u0443\u0433\u0438\u0445!");
  },
  onAdvertisingFailed(data) {
    if (typeof UI !== "undefined")
      UI.showToast("\u26A0\uFE0F Advertising \u043E\u0448\u0438\u0431\u043A\u0430: " + data.error);
  },
  onDeviceConnected(data) {
    if (!(data == null ? void 0 : data.deviceId)) return;
    console.log("\u{1F4F1} \u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u043B\u043E\u0441\u044C:", data.deviceId);
    const existing = BT.connections[data.deviceId] || {};
    BT.connections[data.deviceId] = {
      ...existing,
      deviceId: data.deviceId,
      name: data.name || existing.name || "\u0423\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E",
      peerId: existing.peerId || null,
      verified: !!existing.verified,
      buffer: existing.buffer || "",
      isNative: true,
      isClassic: !!data.classic,
      isServer: !data.classic,
      keyExchangeSent: !!existing.keyExchangeSent,
      keyExchangeDone: !!existing.keyExchangeDone
    };
    BT._clearDisconnectGrace(data.deviceId);
    BT._exchangeKeys(data.deviceId).catch(
      (e) => console.error("Native key exchange error:", e)
    );
    if (typeof UI !== "undefined")
      UI.showToast("\u{1F4F1} \u041F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u043B\u043E\u0441\u044C: " + (data.name || data.deviceId));
  },
  onClassicReady() {
    if (typeof UI !== "undefined") UI.showToast("\u{1F537} Classic Bluetooth \u0430\u043A\u0442\u0438\u0432\u0435\u043D");
  },
  onClassicError(data) {
    if (typeof UI !== "undefined")
      UI.showToast("\u26A0\uFE0F Classic: " + ((data == null ? void 0 : data.error) || "\u043E\u0448\u0438\u0431\u043A\u0430"));
    console.warn("Classic error:", data);
  },
  onDeviceDisconnected(data) {
    if (!(data == null ? void 0 : data.deviceId)) return;
    BT._onDisconnectNative(data.deviceId);
  },
  onDataReceived(data) {
    if (!(data == null ? void 0 : data.deviceId) || !(data == null ? void 0 : data.data)) return;
    const conn = BT.connections[data.deviceId];
    if (!conn) return;
    conn.buffer = (conn.buffer || "") + JSON.stringify(data.data);
    BT._drainBuffer(data.deviceId, conn).catch(
      (e) => console.error("NativeEvents.onDataReceived error:", e)
    );
  }
};
