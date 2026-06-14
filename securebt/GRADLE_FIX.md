# 🔧 Решение проблемы с Gradle

## ❌ Проблема
```
Could not install Gradle distribution from 'https://services.gradle.org/distributions/gradle-8.0.2-all.zip'
Reason: java.net.ConnectException: Connection refused
```

## ✅ Решения (попробуй по порядку)

### Решение 1: Уже применено ✅
Я изменил URL на более старую версию Gradle (7.6.4), которая стабильнее.

### Решение 2: Очистить кэш Gradle
```bash
# В терминале:
gradle --stop
rm -rf ~/.gradle/caches/
```

### Решение 3: Использовать VPN
Если есть блокировки, включи VPN и попробуй снова.

### Решение 4: Скачать Gradle вручную
1. Скачай `https://services.gradle.org/distributions/gradle-7.6.4-all.zip`
2. Положи в `C:\Users\Имя\.gradle\wrapper\dists\gradle-7.6.4-all\`
3. Распакуй архив

### Решение 5: Изменить настройки Android Studio
```
File → Settings → Build, Execution, Deployment → Build Tools → Gradle
Gradle distribution: Use local gradle distribution
Gradle home: укажи путь к gradle
```

### Решение 6: Прокси для Gradle
Создай файл `gradle.properties` в `android/`:
```properties
systemProp.http.proxyHost=127.0.0.1
systemProp.http.proxyPort=8080
systemProp.https.proxyHost=127.0.0.1
systemProp.https.proxyPort=8080
```

## 🚀 После исправления

1. Открой Android Studio:
```bash
npx cap open android
```

2. Дождись синхронизации Gradle
3. Собери APK: `Build → Build APK(s)`

## 💡 Если ничего не помогло

Попробуй собрать через командную строку:
```bash
cd android
./gradlew assembleDebug
```

APK будет в: `android/app/build/outputs/apk/debug/`
