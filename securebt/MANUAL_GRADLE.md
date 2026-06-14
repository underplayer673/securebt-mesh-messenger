# 🔧 Ручная установка Gradle (100% рабочий способ)

## ❌ Проблема
Gradle не может скачать дистрибутив из-за блокировки интернета.

## ✅ Решение: Скачать Gradle вручную

### Шаг 1: Скачай Gradle
Открой в браузере одну из ссылок:

**Вариант 1 (рекомендуется):**
```
https://mirrors.cloud.tencent.com/gradle/gradle-7.6.4-all.zip
```

**Вариант 2 (если не работает):**
```
https://services.gradle.org/distributions/gradle-7.6.4-all.zip
```

**Вариант 3 (альтернативный):**
```
https://downloads.gradle-distributions.com/gradle-7.6.4-all.zip
```

### Шаг 2: Положи файл в папку
Скопируй скачанный `gradle-7.6.4-all.zip` в:
```
C:\Users\Public\gradle-dist\
```

### Шаг 3: Открой Android Studio
```bash
cd securebt
npx cap open android
```

### Шаг 4: Собери APK
```
Build → Build Bundle(s) / APK(s) → Build APK(s)
```

---

## 🚀 Альтернативный способ (если выше не сработало)

### Способ 1: Через командную строку
```bash
cd android
./gradlew assembleDebug --offline
```

### Способ 2: Использовать системный Gradle
1. Удали файл `android/gradle/wrapper/gradle-wrapper.properties`
2. В Android Studio: `File → Settings → Build Tools → Gradle`
3. Выбери `Use local gradle distribution`
4. Укажи путь к системному Gradle

### Способ 3: VPN
Включи VPN и попробуй снова с оригинальным URL.

---

## 💡 Готовый результат

APK будет здесь:
```
android/app/build/outputs/apk/debug/app-debug.apk
```

После установки на телефон - приложение готово к использованию! 📱
