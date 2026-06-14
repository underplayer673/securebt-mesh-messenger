# 🔐 SecureBT Mesh Messenger - Полная версия

## 📋 Что добавлено

```
✅ Mesh сеть (A→B→C без прямого соединения)
✅ Групповые чаты
✅ История сообщений (IndexedDB)
✅ Голосовые сообщения
✅ Фото / Видео
✅ Кружочки (видео-кружки как в Telegram)
✅ APK через Capacitor
```

---

## 🗂️ Структура проекта

```
securebt/
├── package.json
├── capacitor.config.json
├── index.html
├── manifest.json
├── css/
│   └── style.css
└── js/
    ├── crypto.js        ← шифрование
    ├── bluetooth.js     ← BLE + mesh
    ├── mesh.js          ← маршрутизация mesh
    ├── storage.js       ← IndexedDB история
    ├── media.js         ← фото/видео/голос/кружки
    ├── ui.js            ← интерфейс
    ├── ui-chat.js       ← экран чата
    ├── ui-media.js      ← медиа в UI
    └── app.js           ← главный контроллер
```

---

# 🖥️ КАК СОБРАТЬ APK НА ПК

## 📋 Что нужно установить

```
1. Node.js LTS → nodejs.org
2. Android Studio → developer.android.com/studio
3. Java JDK 17 → adoptium.net
```

## ⚡ Пошаговые команды

```bash
# ── Шаг 1: Установка зависимостей ──────────────────
cd securebt
npm install

# ── Шаг 2: Синхронизация с Android ───────────────────
npx cap sync

# ── Шаг 3: Открыть Android Studio ───────────────────
npx cap open android
```

## 🔧 В Android Studio

```
1. Дождись загрузки проекта
2. Build → Build Bundle(s) / APK(s) → Build APK(s)
3. Подожди 2-5 минут...
4. Готовый файл: android/app/build/outputs/apk/debug/app-debug.apk
```

## 🔐 Добавить разрешения в AndroidManifest.xml

```
Файл: android/app/src/main/AndroidManifest.xml
Добавить перед </manifest>:

<uses-permission android:name="android.permission.BLUETOOTH"/>
<uses-permission android:name="android.permission.BLUETOOTH_ADMIN"/>
<uses-permission android:name="android.permission.BLUETOOTH_SCAN"/>
<uses-permission android:name="android.permission.BLUETOOTH_CONNECT"/>
<uses-permission android:name="android.permission.BLUETOOTH_ADVERTISE"/>
<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION"/>
<uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION"/>
<uses-permission android:name="android.permission.RECORD_AUDIO"/>
<uses-permission android:name="android.permission.CAMERA"/>
<uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE"/>
<uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE"/>
<uses-permission android:name="android.permission.FOREGROUND_SERVICE"/>
```

---

## 📱 Установка на телефон

```
1. Скинь app-debug.apk на телефон
2. Настройки → Безопасность → "Разрешить установку из неизвестных источников"
3. Открой файл → Установить
```

---

# 🌐 КАК ЗАПУСТИТЬ БЕЗ APK

## Вариант 1: Локальный сервер (30 секунд)

```bash
cd securebt
npx serve .
# Откроется: http://localhost:3000
# На телефоне в той же wifi: http://IP_ПК:3000
```

## Вариант 2: GitHub Pages (HTTPS = BT работает)

```
1. github.com → New repository "securebt"
2. Загрузи все файлы
3. Settings → Pages → Deploy from main → /root
4. Ссылка: https://ТВОЙ_НИК.github.io/securebt
5. Открывай в Chrome Android → Меню → "Добавить на главный экран"
```

## Вариант 3: ngrok (HTTPS туннель за 1 минуту)

```bash
# Установи ngrok.com
npx serve . &
ngrok http 3000
# Получишь: https://xxxx.ngrok.io
# Это работает как HTTPS → Bluetooth включается
```

---

# 📊 Что работает

| Функция | Статус |
|---------|--------|
| BLE + Classic режимы | ✅ |
| Mesh маршрутизация | ✅ |
| Группы | ✅ |
| История (IndexedDB) | ✅ |
| Голосовые сообщения | ✅ |
| Фото (со сжатием) | ✅ |
| Видео | ✅ |
| Кружочки | ✅ |
| Файлы | ✅ |
| AES-256-GCM шифрование | ✅ |
| ECDH P-256 обмен | ✅ |
| Верификация (MITM защита) | ✅ |
| Блюр при сворачивании | ✅ |
| APK через Capacitor | ✅ |

---

## 🚀 Быстрый старт

```bash
# 1. Установить зависимости
npm install

# 2. Запустить локально для теста
npx serve .

# 3. Собрать APK
npx cap sync
npx cap open android
# В Android Studio: Build → Build APK(s)
```

**Вот и всё! 30 минут и APK готов** 🚀
