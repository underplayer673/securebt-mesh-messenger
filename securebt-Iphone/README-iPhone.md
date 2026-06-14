# SecureBT для iPhone

Это iOS-ветка SecureBT. Она подготовлена для iPhone 13 и новее, iOS 15+ / iOS 18.

## Что уже сделано

- Добавлен Capacitor iOS-проект: `ios/App/App.xcodeproj`.
- Добавлен Bluetooth LE central через `@capacitor-community/bluetooth-le`.
- Добавлен свой Swift-плагин `SecureBTNativePlugin`:
  - iPhone может быть видимым как BLE peripheral;
  - Android/iPhone может подключаться к iPhone по сервису `0000fff0-0000-1000-8000-00805f9b34fb`;
  - используются те же характеристики, что на Android: `fff1` notify/read и `fff2` write/writeWithoutResponse;
  - входящие BLE-пакеты передаются в текущий JS-мессенджер через `NativeEvents`.
- Добавлены разрешения iOS:
  - Bluetooth;
  - Camera;
  - Microphone;
  - Photo Library;
  - background modes `bluetooth-central` и `bluetooth-peripheral`.

## Важно

На Windows нельзя собрать и подписать `.ipa`. Для установки на iPhone нужен Mac с Xcode.

Classic Bluetooth на iOS недоступен для обычных приложений. iPhone-версия работает через BLE. Android-версия должна быть `1.13+`, потому что там уже исправлен GATT/characteristic retry.

## Установка на iPhone через Xcode

1. На Mac установи Xcode из App Store.
2. Скопируй папку `securebt-Iphone` на Mac.
3. В терминале Mac открой папку:

```bash
cd securebt-Iphone
npm install
npm run sync
npx cap open ios
```

4. В Xcode открой target `App`.
5. В `Signing & Capabilities` выбери свой Apple ID / Team.
6. Если Xcode ругается на Bundle Identifier, поменяй его на уникальный, например:

```text
com.yourname.securebt
```

7. Подключи iPhone кабелем, разблокируй его и нажми Trust/Доверять.
8. Вверху Xcode выбери свой iPhone как устройство.
9. Нажми Run.
10. На iPhone при первом запуске разреши Bluetooth, микрофон и камеру.

Если Apple ID бесплатный, приложение обычно надо переустанавливать примерно раз в 7 дней. Для TestFlight/App Store нужен платный Apple Developer Program.

## Проверка связи

1. На Android поставь SecureBT `1.13+`.
2. На iPhone и Android включи Bluetooth.
3. На iPhone нажми `Стать видимым`.
4. На Android нажми поиск и подключись к `SecureBT`.
5. Для обратного направления: на Android нажми `Стать видимым`, на iPhone запусти поиск.

Ожидаемо:

- iPhone ↔ Android: BLE-сообщения должны проходить.
- Android ↔ Android: работает как раньше через Android-ветку.
- iPhone ↔ iPhone: должно работать через BLE, но iOS может сильнее ограничивать фон и дальность.

## Сборка для TestFlight/App Store

1. В Xcode выбери `Any iOS Device`.
2. `Product -> Archive`.
3. После архивации нажми `Distribute App`.
4. Выбери App Store Connect / TestFlight.
5. Загрузи билд.

Для публикации нужны аккаунт Apple Developer и заполненные данные в App Store Connect.
