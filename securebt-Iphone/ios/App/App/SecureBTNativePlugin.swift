import Capacitor
import CoreBluetooth
import Foundation
import UIKit

@objc(SecureBTNativePlugin)
public class SecureBTNativePlugin: CAPPlugin, CAPBridgedPlugin, CBPeripheralManagerDelegate {
    public let identifier = "SecureBTNativePlugin"
    public let jsName = "SecureBTNative"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "startBleServer", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "sendToDevice", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getRadioState", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "moveToBackground", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "closeApp", returnType: CAPPluginReturnPromise)
    ]

    private let serviceUUID = CBUUID(string: "0000FFF0-0000-1000-8000-00805F9B34FB")
    private let txUUID = CBUUID(string: "0000FFF1-0000-1000-8000-00805F9B34FB")
    private let rxUUID = CBUUID(string: "0000FFF2-0000-1000-8000-00805F9B34FB")
    private let bleQueue = DispatchQueue(label: "securebt.ios.ble")
    private var peripheral: CBPeripheralManager?
    private var txCharacteristic: CBMutableCharacteristic?
    private var centrals: [UUID: CBCentral] = [:]
    private var buffers: [UUID: String] = [:]
    private var shouldAdvertise = false

    public override func load() {
        peripheral = CBPeripheralManager(delegate: self, queue: bleQueue)
    }

    @objc func startBleServer(_ call: CAPPluginCall) {
        shouldAdvertise = true
        bleQueue.async { [weak self] in
            guard let self = self else { return }
            if self.peripheral == nil {
                self.peripheral = CBPeripheralManager(delegate: self, queue: self.bleQueue)
            }
            if self.peripheral?.state == .poweredOn {
                self.rebuildGattServer()
            }
            call.resolve(["started": self.peripheral?.state == .poweredOn])
        }
    }

    @objc func sendToDevice(_ call: CAPPluginCall) {
        let deviceId = call.getString("deviceAddress") ?? call.getString("deviceId") ?? ""
        let data = call.getString("data") ?? ""
        bleQueue.async { [weak self] in
            guard let self = self else {
                call.resolve(["value": false])
                return
            }
            let ok = self.sendString(data, to: deviceId)
            call.resolve(["value": ok])
        }
    }

    @objc func getRadioState(_ call: CAPPluginCall) {
        let powered = peripheral?.state == .poweredOn
        call.resolve(["bluetooth": powered, "location": true])
    }

    @objc func moveToBackground(_ call: CAPPluginCall) {
        call.resolve()
    }

    @objc func closeApp(_ call: CAPPluginCall) {
        call.resolve()
    }

    public func peripheralManagerDidUpdateState(_ peripheral: CBPeripheralManager) {
        switch peripheral.state {
        case .poweredOn:
            notifyListeners("onBluetoothReady", data: [:])
            if shouldAdvertise {
                rebuildGattServer()
            }
        case .poweredOff, .unauthorized, .unsupported:
            notifyListeners("onBluetoothDisabled", data: [:])
        default:
            break
        }
    }

    public func peripheralManager(_ peripheral: CBPeripheralManager, didAdd service: CBService, error: Error?) {
        if let error = error {
            notifyListeners("onAdvertisingFailed", data: ["error": error.localizedDescription])
            return
        }
        startAdvertising()
    }

    public func peripheralManagerDidStartAdvertising(_ peripheral: CBPeripheralManager, error: Error?) {
        if let error = error {
            notifyListeners("onAdvertisingFailed", data: ["error": error.localizedDescription])
        } else {
            notifyListeners("onAdvertisingStarted", data: [:])
        }
    }

    public func peripheralManager(_ peripheral: CBPeripheralManager, central: CBCentral, didSubscribeTo characteristic: CBCharacteristic) {
        guard characteristic.uuid == txUUID else { return }
        centrals[central.identifier] = central
        buffers[central.identifier] = buffers[central.identifier] ?? ""
        notifyListeners("onDeviceConnected", data: [
            "deviceId": central.identifier.uuidString,
            "name": "iPhone",
            "ios": true
        ])
    }

    public func peripheralManager(_ peripheral: CBPeripheralManager, central: CBCentral, didUnsubscribeFrom characteristic: CBCharacteristic) {
        centrals.removeValue(forKey: central.identifier)
        buffers.removeValue(forKey: central.identifier)
        notifyListeners("onDeviceDisconnected", data: [
            "deviceId": central.identifier.uuidString
        ])
    }

    public func peripheralManager(_ peripheral: CBPeripheralManager, didReceiveRead request: CBATTRequest) {
        if request.characteristic.uuid == txUUID {
            request.value = Data()
            peripheral.respond(to: request, withResult: .success)
        } else {
            peripheral.respond(to: request, withResult: .attributeNotFound)
        }
    }

    public func peripheralManager(_ peripheral: CBPeripheralManager, didReceiveWrite requests: [CBATTRequest]) {
        for request in requests {
            guard request.characteristic.uuid == rxUUID, let value = request.value else {
                peripheral.respond(to: request, withResult: .attributeNotFound)
                continue
            }
            let id = request.central.identifier
            centrals[id] = request.central
            buffers[id] = (buffers[id] ?? "") + (String(data: value, encoding: .utf8) ?? "")
            drainBuffer(for: id)
            if request.characteristic.properties.contains(.write) {
                peripheral.respond(to: request, withResult: .success)
            }
        }
    }

    private func rebuildGattServer() {
        guard let peripheral = peripheral, peripheral.state == .poweredOn else { return }
        peripheral.stopAdvertising()
        peripheral.removeAllServices()

        let tx = CBMutableCharacteristic(
            type: txUUID,
            properties: [.notify, .read],
            value: nil,
            permissions: [.readable]
        )
        let rx = CBMutableCharacteristic(
            type: rxUUID,
            properties: [.write, .writeWithoutResponse],
            value: nil,
            permissions: [.writeable]
        )
        let service = CBMutableService(type: serviceUUID, primary: true)
        service.characteristics = [tx, rx]
        txCharacteristic = tx
        peripheral.add(service)
    }

    private func startAdvertising() {
        guard let peripheral = peripheral, peripheral.state == .poweredOn else { return }
        peripheral.stopAdvertising()
        peripheral.startAdvertising([
            CBAdvertisementDataServiceUUIDsKey: [serviceUUID],
            CBAdvertisementDataLocalNameKey: "SecureBT"
        ])
    }

    private func sendString(_ string: String, to deviceId: String) -> Bool {
        guard let peripheral = peripheral, let tx = txCharacteristic else { return false }
        let targets: [CBCentral] = {
            if let uuid = UUID(uuidString: deviceId), let central = centrals[uuid] {
                return [central]
            }
            return Array(centrals.values)
        }()
        if targets.isEmpty { return false }

        let bytes = Array(string.utf8)
        var ok = true
        var offset = 0
        while offset < bytes.count {
            let end = min(offset + 180, bytes.count)
            let chunk = Data(bytes[offset..<end])
            ok = peripheral.updateValue(chunk, for: tx, onSubscribedCentrals: targets) && ok
            offset = end
            Thread.sleep(forTimeInterval: 0.018)
        }
        return ok
    }

    private func drainBuffer(for id: UUID) {
        guard var buffer = buffers[id] else { return }
        while let json = extractJson(from: &buffer) {
            if let data = json.data(using: .utf8),
               let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                notifyListeners("onDataReceived", data: [
                    "deviceId": id.uuidString,
                    "data": object
                ])
            }
        }
        if buffer.count > 5 * 1024 * 1024 {
            buffer = ""
        }
        buffers[id] = buffer
    }

    private func extractJson(from buffer: inout String) -> String? {
        var depth = 0
        var inString = false
        var escaped = false
        var start: String.Index?
        var index = buffer.startIndex

        while index < buffer.endIndex {
            let ch = buffer[index]
            if escaped {
                escaped = false
            } else if ch == "\\" && inString {
                escaped = true
            } else if ch == "\"" {
                inString.toggle()
            } else if !inString && ch == "{" {
                if depth == 0 { start = index }
                depth += 1
            } else if !inString && ch == "}", let s = start {
                depth -= 1
                if depth == 0 {
                    let end = buffer.index(after: index)
                    let json = String(buffer[s..<end])
                    buffer = String(buffer[end...]).trimmingCharacters(in: .whitespacesAndNewlines)
                    return json
                }
            }
            index = buffer.index(after: index)
        }
        return nil
    }
}
