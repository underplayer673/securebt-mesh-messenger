# Security Policy

SecureBT - экспериментальный проект. Не считайте его production-ready без независимого аудита.

## Не публикуйте

- `android/release-signing/`
- `*.jks`
- `*.keystore`
- `*.p12`
- `*.pem`
- `android/local.properties`
- `.env`
- готовые APK/AAB/IPA с приватной подписью

## Перед использованием

- Проверьте обмен ключами и защиту от MITM.
- Проверьте хранение локальной истории и ключей.
- Проверьте Bluetooth permissions на Android/iOS.
- Соберите приложение своим signing key.

