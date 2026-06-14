# SecureBT Mesh Messenger

Открытый исходный код Bluetooth/BLE mesh-мессенджера на Capacitor.

## Что есть

- Web/PWA-интерфейс.
- Android-проект в `securebt/`.
- iOS-проект в `securebt-Iphone/`.
- BLE-слой, mesh-маршрутизация, локальная история, медиа-сообщения.
- Legacy JS bundle для старых WebView/Chrome.

## Быстрый запуск Web

```bash
cd securebt
npm install
npm start
```

## Android

```bash
cd securebt
npm install
npm run sync
npm run android
```

Дальше собрать APK/AAB в Android Studio.

## iOS

```bash
cd securebt-Iphone
npm install
npm run sync
npm run ios
```

Дальше открыть проект в Xcode и собрать под свой Apple Developer Team.

## Важно про секреты

В репозиторий не входят:

- release signing key;
- пароли подписи;
- `android/local.properties`;
- готовые APK/AAB/IPA;
- `node_modules`;
- локальные архивы и debug-логи.

Для публикации своего APK создайте новый signing key сами. Никогда не коммитьте `.jks`, `.keystore`, `.p12`, `.pem` и файлы с паролями.

## Безопасность

Это исследовательский/экспериментальный мессенджер. Перед реальным использованием проверьте криптографию, модель угроз, MITM-защиту, хранение ключей, BLE permissions и поведение на целевых устройствах.

