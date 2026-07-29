package com.securebt.messenger;

import android.Manifest;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattServer;
import android.bluetooth.BluetoothGattServerCallback;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothServerSocket;
import android.bluetooth.BluetoothSocket;
import android.bluetooth.le.AdvertiseCallback;
import android.bluetooth.le.AdvertiseData;
import android.bluetooth.le.AdvertiseSettings;
import android.bluetooth.le.BluetoothLeAdvertiser;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelUuid;
import android.provider.MediaStore;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Log;
import android.util.Base64;
import android.webkit.MimeTypeMap;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.JavascriptInterface;

import androidx.annotation.NonNull;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.BridgeActivity;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Set;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

public class MainActivity extends BridgeActivity {

    private static final String TAG = "SecureBT";
    private static final int PERMISSION_CODE = 1001;
    private static final String NOTIFICATION_CHANNEL = "securebt_messages";
    private static final String KEYSTORE_ALIAS = "SecureBTIdentityKey";
    private static final int DEFAULT_ATT_MTU = 23;
    private static final int MAX_GATT_VALUE_BYTES = 512;
    private static final int MAX_PENDING_JS_EVENTS = 512;
    private static final int MAX_JS_EVENT_ATTEMPTS = 80;
    private static final long JS_EVENT_RETRY_MS = 250L;

    // UUID сервиса - должны совпадать с JS кодом
    private static final UUID SERVICE_UUID =
        UUID.fromString("0000fff0-0000-1000-8000-00805f9b34fb");
    private static final UUID CHAR_TX_UUID =
        UUID.fromString("0000fff1-0000-1000-8000-00805f9b34fb");
    private static final UUID CHAR_RX_UUID =
        UUID.fromString("0000fff2-0000-1000-8000-00805f9b34fb");
    private static final UUID DESCRIPTOR_UUID =
        UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");
    private static final String CLASSIC_SERVICE_NAME = "SecureBT Classic";

    private BluetoothManager bluetoothManager;
    private BluetoothAdapter bluetoothAdapter;
    private BluetoothLeAdvertiser advertiser;
    private BluetoothGattServer gattServer;
    private BluetoothGattCharacteristic txCharacteristic;
    private BluetoothGattCharacteristic rxCharacteristic;
    private final Object sendLock = new Object();
    private final Object notifyLock = new Object();
    private final Object bleLifecycleLock = new Object();
    private final Object jsEventLock = new Object();
    private String pendingNotifyAddress = null;
    private int pendingNotifyStatus = BluetoothGatt.GATT_SUCCESS;
    private final Map<String, Long> lastWriteAt = new HashMap<>();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ThreadPoolExecutor gattSendExecutor = new ThreadPoolExecutor(
        1,
        1,
        0L,
        TimeUnit.MILLISECONDS,
        new ArrayBlockingQueue<>(64)
    );
    private volatile boolean gattServiceReady = false;
    private volatile boolean gattServerStarting = false;
    private volatile boolean advertisingRequested = false;
    private volatile boolean advertisingStarting = false;
    private volatile boolean advertisingActive = false;
    private volatile boolean bluetoothWasEnabled = false;
    private volatile boolean activityDestroyed = false;
    private boolean bluetoothReceiverRegistered = false;
    private BluetoothGattService pendingGattService;
    private volatile boolean classicRunning = false;
    private BluetoothServerSocket classicServerSocket;
    private Thread classicAcceptThread;
    private final Object classicLock = new Object();
    private final Map<String, BluetoothSocket> classicSockets = new HashMap<>();
    private final Map<String, StringBuilder> classicBuffers = new HashMap<>();

    // Подключённые устройства
    private final Map<String, BluetoothDevice> connectedDevices = new ConcurrentHashMap<>();
    // Буферы входящих данных (для сборки чанков)
    private final Map<String, StringBuilder> deviceBuffers = new ConcurrentHashMap<>();
    private final Map<String, Integer> negotiatedMtus = new ConcurrentHashMap<>();
    private final ArrayDeque<PendingJsEvent> pendingJsEvents = new ArrayDeque<>();
    private boolean jsEventPumpActive = false;

    private static final class PendingJsEvent {
        final String event;
        final String jsonData;
        int attempts;

        PendingJsEvent(String event, String jsonData) {
            this.event = event;
            this.jsonData = jsonData;
        }
    }

    private final BroadcastReceiver bluetoothStateReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (!BluetoothAdapter.ACTION_STATE_CHANGED.equals(intent.getAction())) return;
            int state = intent.getIntExtra(
                BluetoothAdapter.EXTRA_STATE,
                BluetoothAdapter.ERROR
            );
            if (state == BluetoothAdapter.STATE_OFF ||
                state == BluetoothAdapter.STATE_TURNING_OFF) {
                handleBluetoothUnavailable(true);
            } else if (state == BluetoothAdapter.STATE_ON) {
                ensureBluetoothReady();
            }
        }
    };

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // Настройка WebView для Web Crypto API
        setupWebView();
        setupNotifications();
        registerBluetoothStateReceiver();

        // Запрашиваем разрешения
        requestPermissions();
    }

    @Override
    public void onResume() {
        super.onResume();
        if (!hasBluetoothRuntimePermissions()) return;
        mainHandler.post(() -> {
            if (ensureBluetoothReady()) {
                mainHandler.postDelayed(
                    MainActivity.this::notifyConnectedDevicesSnapshot,
                    350L
                );
            }
        });
    }

    private void registerBluetoothStateReceiver() {
        if (bluetoothReceiverRegistered) return;
        try {
            IntentFilter filter = new IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED);
            ContextCompat.registerReceiver(
                this,
                bluetoothStateReceiver,
                filter,
                ContextCompat.RECEIVER_NOT_EXPORTED
            );
            bluetoothReceiverRegistered = true;
        } catch (Exception e) {
            Log.e(TAG, "Bluetooth receiver registration failed", e);
        }
    }

    private void setupWebView() {
        try {
            WebView webView = getBridge().getWebView();
            WebSettings settings = webView.getSettings();
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);
            settings.setDatabaseEnabled(true);
            settings.setAllowFileAccessFromFileURLs(false);
            settings.setAllowUniversalAccessFromFileURLs(false);
            webView.addJavascriptInterface(new SecureBTBridge(), "SecureBTNative");
            WebView.setWebContentsDebuggingEnabled(false);
        } catch (Exception e) {
            Log.e(TAG, "WebView setup error", e);
        }
    }

    private void requestPermissions() {
        List<String> needed = new ArrayList<>();

        // Bluetooth разрешения
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            // Android 12+
            if (!hasPermission(Manifest.permission.BLUETOOTH_SCAN))
                needed.add(Manifest.permission.BLUETOOTH_SCAN);
            if (!hasPermission(Manifest.permission.BLUETOOTH_CONNECT))
                needed.add(Manifest.permission.BLUETOOTH_CONNECT);
            if (!hasPermission(Manifest.permission.BLUETOOTH_ADVERTISE))
                needed.add(Manifest.permission.BLUETOOTH_ADVERTISE);
        } else {
            // Android 11 и ниже
            if (!hasPermission(Manifest.permission.BLUETOOTH))
                needed.add(Manifest.permission.BLUETOOTH);
            if (!hasPermission(Manifest.permission.BLUETOOTH_ADMIN))
                needed.add(Manifest.permission.BLUETOOTH_ADMIN);
        }

        // Локация (нужна для BLE сканирования на Android < 12)
        if (!hasPermission(Manifest.permission.ACCESS_FINE_LOCATION))
            needed.add(Manifest.permission.ACCESS_FINE_LOCATION);

        // Медиа разрешения
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            // Android 13+
            if (!hasPermission(Manifest.permission.READ_MEDIA_IMAGES))
                needed.add(Manifest.permission.READ_MEDIA_IMAGES);
            if (!hasPermission(Manifest.permission.READ_MEDIA_VIDEO))
                needed.add(Manifest.permission.READ_MEDIA_VIDEO);
            if (!hasPermission(Manifest.permission.READ_MEDIA_AUDIO))
                needed.add(Manifest.permission.READ_MEDIA_AUDIO);
        } else {
            if (!hasPermission(Manifest.permission.READ_EXTERNAL_STORAGE))
                needed.add(Manifest.permission.READ_EXTERNAL_STORAGE);
        }

        if (!hasPermission(Manifest.permission.CAMERA))
            needed.add(Manifest.permission.CAMERA);
        if (!hasPermission(Manifest.permission.RECORD_AUDIO))
            needed.add(Manifest.permission.RECORD_AUDIO);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            !hasPermission(Manifest.permission.POST_NOTIFICATIONS))
            needed.add(Manifest.permission.POST_NOTIFICATIONS);

        if (!needed.isEmpty()) {
            ActivityCompat.requestPermissions(
                this,
                needed.toArray(new String[0]),
                PERMISSION_CODE
            );
        } else {
            // Все разрешения уже есть - инициализируем BLE
            initBluetooth();
        }
    }

    private boolean hasPermission(String permission) {
        return ContextCompat.checkSelfPermission(this, permission)
            == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasBluetoothRuntimePermissions() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true;
        return hasPermission(Manifest.permission.BLUETOOTH_SCAN) &&
            hasPermission(Manifest.permission.BLUETOOTH_CONNECT) &&
            hasPermission(Manifest.permission.BLUETOOTH_ADVERTISE);
    }

    private boolean isBluetoothEnabled() {
        try {
            BluetoothManager manager = (BluetoothManager) getSystemService(Context.BLUETOOTH_SERVICE);
            BluetoothAdapter adapter = manager == null ? null : manager.getAdapter();
            return adapter != null && adapter.isEnabled();
        } catch (Exception e) {
            return false;
        }
    }

    private boolean isLocationEnabled() {
        try {
            LocationManager manager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
            if (manager == null) return false;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) return manager.isLocationEnabled();
            return manager.isProviderEnabled(LocationManager.GPS_PROVIDER) ||
                manager.isProviderEnabled(LocationManager.NETWORK_PROVIDER);
        } catch (Exception e) {
            return false;
        }
    }

    private String getRadioStateJson() {
        return "{\"bluetooth\":" + isBluetoothEnabled() +
            ",\"location\":" + isLocationEnabled() + "}";
    }

    private void setupNotifications() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationChannel channel = new NotificationChannel(
            NOTIFICATION_CHANNEL,
            "SecureBT messages",
            NotificationManager.IMPORTANCE_HIGH
        );
        NotificationManager manager =
            (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager != null) manager.createNotificationChannel(channel);
    }

    private void showLocalNotification(String title, String body) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            !hasPermission(Manifest.permission.POST_NOTIFICATIONS)) {
            return;
        }
        Intent intent = new Intent(this, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pendingIntent = PendingIntent.getActivity(
            this,
            0,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT |
                (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0)
        );
        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, NOTIFICATION_CHANNEL)
            .setSmallIcon(getApplicationInfo().icon)
            .setContentTitle(title == null ? "SecureBT" : title)
            .setContentText(body == null ? "Новое сообщение" : body)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .setPriority(NotificationCompat.PRIORITY_HIGH);

        NotificationManager manager =
            (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager != null) {
            manager.notify((int) System.currentTimeMillis(), builder.build());
        }
    }

    private void saveFileToDownloads(String fileName, String mime, String base64, boolean openAfter) {
        try {
            String safeName = sanitizeFileName(fileName);
            String safeMime = normalizeMime(safeName, mime);
            byte[] data = Base64.decode(base64 == null ? "" : base64, Base64.DEFAULT);
            Uri uri;

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentResolver resolver = getContentResolver();
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
                values.put(MediaStore.MediaColumns.MIME_TYPE, safeMime);
                values.put(MediaStore.MediaColumns.RELATIVE_PATH,
                    Environment.DIRECTORY_DOWNLOADS + "/SecureBT");
                values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) throw new Exception("MediaStore insert failed");
                try (OutputStream out = resolver.openOutputStream(uri)) {
                    if (out == null) throw new Exception("Open output stream failed");
                    out.write(data);
                }
                values.clear();
                values.put(MediaStore.MediaColumns.IS_PENDING, 0);
                resolver.update(uri, values, null, null);
            } else {
                File dir = new File(
                    Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                    "SecureBT"
                );
                if (!dir.exists() && !dir.mkdirs()) throw new Exception("mkdir failed");
                File outFile = new File(dir, safeName);
                try (OutputStream out = new FileOutputStream(outFile)) {
                    out.write(data);
                }
                uri = androidx.core.content.FileProvider.getUriForFile(
                    this,
                    getPackageName() + ".fileprovider",
                    outFile
                );
            }

            if (openAfter) openSavedFile(uri, safeMime);
        } catch (Exception e) {
            Log.e(TAG, "saveFileToDownloads error", e);
            notifyJS("onNativeSaveError", "{\"error\":\"" + jsonEscape(e.getMessage()) + "\"}");
        }
    }

    private void openSavedFile(Uri uri, String mime) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, mime);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(Intent.createChooser(intent, "Открыть файл"));
        } catch (Exception e) {
            Log.e(TAG, "openSavedFile error", e);
        }
    }

    private void openExternalUrl(String url) {
        try {
            Uri uri = Uri.parse(url);
            String scheme = uri.getScheme();
            if (!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme)) return;
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            startActivity(intent);
        } catch (Exception e) {
            Log.e(TAG, "openExternalUrl error", e);
        }
    }

    private String sanitizeFileName(String name) {
        String n = name == null ? "file" : name.trim();
        n = n.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_");
        if (n.isEmpty()) n = "file";
        if (n.length() > 120) n = n.substring(0, 120);
        return n;
    }

    private String normalizeMime(String fileName, String mime) {
        if (mime != null && mime.contains("/")) return mime;
        String ext = MimeTypeMap.getFileExtensionFromUrl(fileName);
        String guessed = ext == null ? null :
            MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase());
        return guessed == null ? "application/octet-stream" : guessed;
    }

    @Override
    public void onRequestPermissionsResult(
        int requestCode,
        @NonNull String[] permissions,
        @NonNull int[] grantResults
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == PERMISSION_CODE) {
            // Проверяем что критичные BT разрешения получены
            boolean btOk = true;
            for (int i = 0; i < permissions.length; i++) {
                String p = permissions[i];
                if ((p.equals(Manifest.permission.BLUETOOTH_CONNECT) ||
                     p.equals(Manifest.permission.BLUETOOTH_SCAN) ||
                     p.equals(Manifest.permission.BLUETOOTH_ADVERTISE)) &&
                    grantResults[i] != PackageManager.PERMISSION_GRANTED) {
                    btOk = false;
                }
            }
            if (btOk) {
                initBluetooth();
            } else {
                Log.w(TAG, "Bluetooth разрешения не получены");
                // Уведомляем JS об ошибке
                notifyJS("onPermissionDenied",
                    "{\"error\": \"Bluetooth permissions denied\"}");
            }
        }
    }

    // ─── Инициализация Bluetooth ────────────────────────────────
    private void initBluetooth() {
        ensureBluetoothReady();
    }

    @SuppressWarnings("unused")
    private void initBluetoothLegacy() {
        bluetoothManager = (BluetoothManager)
            getSystemService(Context.BLUETOOTH_SERVICE);
        if (bluetoothManager == null) {
            Log.e(TAG, "BluetoothManager недоступен");
            return;
        }

        bluetoothAdapter = bluetoothManager.getAdapter();
        if (bluetoothAdapter == null || !bluetoothAdapter.isEnabled()) {
            Log.w(TAG, "Bluetooth не включён");
            notifyJS("onBluetoothDisabled", "{}");
            return;
        }

        // Запускаем GATT сервер
        startGattServer();
        // Запускаем advertising
        startAdvertising();

        Log.i(TAG, "Bluetooth инициализирован");
        notifyJS("onBluetoothReady", "{}");
    }

    private boolean ensureBluetoothReady() {
        if (activityDestroyed || !hasBluetoothRuntimePermissions()) return false;

        boolean announceReady;
        synchronized (bleLifecycleLock) {
            if (bluetoothManager == null) {
                bluetoothManager = (BluetoothManager)
                    getSystemService(Context.BLUETOOTH_SERVICE);
            }
            if (bluetoothManager == null) {
                Log.e(TAG, "BluetoothManager unavailable");
                return false;
            }

            bluetoothAdapter = bluetoothManager.getAdapter();
            boolean enabled;
            try {
                enabled = bluetoothAdapter != null && bluetoothAdapter.isEnabled();
            } catch (SecurityException e) {
                Log.w(TAG, "Bluetooth state permission missing", e);
                return false;
            }
            if (!enabled) {
                handleBluetoothUnavailable(false);
                return false;
            }

            announceReady = !bluetoothWasEnabled;
            bluetoothWasEnabled = true;
            startGattServer();
            startAdvertising();
        }

        if (announceReady) {
            Log.i(TAG, "Bluetooth initialized");
            notifyJS("onBluetoothReady", "{}");
        }
        return true;
    }

    private void handleBluetoothUnavailable(boolean notifyDisabled) {
        List<String> disconnected;
        synchronized (bleLifecycleLock) {
            boolean hadState = bluetoothWasEnabled || gattServer != null ||
                advertisingActive || advertisingStarting;
            bluetoothWasEnabled = false;
            stopAdvertisingLocked();
            closeGattServerLocked();
            disconnected = new ArrayList<>(connectedDevices.keySet());
            connectedDevices.clear();
            deviceBuffers.clear();
            negotiatedMtus.clear();
            gattSendExecutor.getQueue().clear();
            if (!hadState && !notifyDisabled) return;
        }

        for (String deviceId : disconnected) {
            notifyJS("onDeviceDisconnected",
                "{\"deviceId\":\"" + jsonEscape(deviceId) + "\"}");
        }
        stopClassicServer();
        if (notifyDisabled) notifyJS("onBluetoothDisabled", "{}");
    }

    private void closeGattServerLocked() {
        gattServiceReady = false;
        gattServerStarting = false;
        advertisingRequested = false;
        pendingGattService = null;
        if (gattServer != null) {
            try { gattServer.close(); }
            catch (Exception ignored) {}
        }
        gattServer = null;
        txCharacteristic = null;
        rxCharacteristic = null;
    }

    // ─── GATT Сервер ────────────────────────────────────────────
    private void startGattServer() {
        if (bluetoothManager == null) return;
        if (gattServer != null && (gattServiceReady || gattServerStarting)) {
            return;
        }

        closeGattServerLocked();
        gattServerStarting = true;

        gattServer = bluetoothManager.openGattServer(
            this, gattServerCallback
        );
        if (gattServer == null) {
            gattServerStarting = false;
            Log.e(TAG, "Не удалось открыть GATT сервер");
            return;
        }

        // Создаём сервис
        BluetoothGattService service = new BluetoothGattService(
            SERVICE_UUID,
            BluetoothGattService.SERVICE_TYPE_PRIMARY
        );

        // TX характеристика (клиент читает, сервер пишет)
        txCharacteristic = new BluetoothGattCharacteristic(
            CHAR_TX_UUID,
            BluetoothGattCharacteristic.PROPERTY_READ |
            BluetoothGattCharacteristic.PROPERTY_INDICATE,
            BluetoothGattCharacteristic.PERMISSION_READ
        );
        // Добавляем дескриптор для notifications
        BluetoothGattDescriptor txDescriptor = new BluetoothGattDescriptor(
            DESCRIPTOR_UUID,
            BluetoothGattDescriptor.PERMISSION_READ |
            BluetoothGattDescriptor.PERMISSION_WRITE
        );
        txDescriptor.setValue(BluetoothGattDescriptor.ENABLE_INDICATION_VALUE);
        txCharacteristic.addDescriptor(txDescriptor);

        // RX характеристика (клиент пишет, сервер читает)
        rxCharacteristic = new BluetoothGattCharacteristic(
            CHAR_RX_UUID,
            BluetoothGattCharacteristic.PROPERTY_WRITE |
            BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE,
            BluetoothGattCharacteristic.PERMISSION_WRITE
        );

        service.addCharacteristic(txCharacteristic);
        service.addCharacteristic(rxCharacteristic);
        pendingGattService = service;
        boolean added = gattServer.addService(service);
        if (!added) {
            gattServerStarting = false;
            pendingGattService = null;
            Log.e(TAG, "GATT service add failed");
            closeGattServerLocked();
            return;
        }

        Log.i(TAG, "GATT сервер запущен");
    }

    private final BluetoothGattServerCallback gattServerCallback =
        new BluetoothGattServerCallback() {

        @Override
        public void onConnectionStateChange(
            BluetoothDevice device, int status, int newState
        ) {
            String addr = device.getAddress();
            if (newState == BluetoothGatt.STATE_CONNECTED) {
                Log.i(TAG, "Устройство подключилось: " + addr);
                connectedDevices.put(addr, device);
                deviceBuffers.put(addr, new StringBuilder());
                negotiatedMtus.put(addr, DEFAULT_ATT_MTU);
                notifyJS("onDeviceConnected",
                    "{\"deviceId\":\"" + addr + "\"," +
                    "\"name\":\"" + safeDeviceName(device) + "\"}");
            } else if (newState == BluetoothGatt.STATE_DISCONNECTED) {
                Log.i(TAG, "Устройство отключилось: " + addr);
                connectedDevices.remove(addr);
                deviceBuffers.remove(addr);
                negotiatedMtus.remove(addr);
                notifyJS("onDeviceDisconnected",
                    "{\"deviceId\":\"" + addr + "\"}");
            }
        }

        @Override
        public void onServiceAdded(int status, BluetoothGattService service) {
            if (service != null && service == pendingGattService &&
                service.getUuid().equals(SERVICE_UUID) &&
                status == BluetoothGatt.GATT_SUCCESS) {
                gattServerStarting = false;
                gattServiceReady = true;
                pendingGattService = null;
                Log.i(TAG, "GATT SecureBT service ready");
                if (advertisingRequested) {
                    mainHandler.post(() -> startAdvertising());
                }
            } else {
                if (service == pendingGattService) {
                    gattServerStarting = false;
                    pendingGattService = null;
                }
                Log.w(TAG, "GATT service add status: " + status);
            }
        }

        @Override
        public void onCharacteristicWriteRequest(
            BluetoothDevice device,
            int requestId,
            BluetoothGattCharacteristic characteristic,
            boolean preparedWrite,
            boolean responseNeeded,
            int offset,
            byte[] value
        ) {
            if (characteristic.getUuid().equals(CHAR_RX_UUID)) {
                String addr = device.getAddress();
                String chunk = new String(value, StandardCharsets.UTF_8);

                // Буферизуем данные
                StringBuilder buffer = deviceBuffers.get(addr);
                if (buffer == null) {
                    buffer = new StringBuilder();
                    deviceBuffers.put(addr, buffer);
                }

                // Защита от переполнения буфера
                if (buffer.length() > 5 * 1024 * 1024) {
                    buffer.setLength(0);
                    Log.w(TAG, "Буфер переполнен, сброс");
                }

                buffer.append(chunk);

                // Пробуем извлечь все полные JSON пакеты из буфера
                String json;
                while ((json = tryExtractJson(buffer)) != null) {
                    final String finalJson = json;
                    final String finalAddr = addr;
                    runOnUiThread(() -> {
                        notifyJS("onDataReceived",
                            "{\"deviceId\":\"" + finalAddr + "\"," +
                            "\"data\":" + finalJson + "}");
                    });
                }
            }

            if (responseNeeded) {
                gattServer.sendResponse(device, requestId,
                    BluetoothGatt.GATT_SUCCESS, 0, null);
            }
        }

        @Override
        public void onDescriptorWriteRequest(
            BluetoothDevice device,
            int requestId,
            BluetoothGattDescriptor descriptor,
            boolean preparedWrite,
            boolean responseNeeded,
            int offset,
            byte[] value
        ) {
            int responseStatus = BluetoothGatt.GATT_SUCCESS;
            if (descriptor != null &&
                descriptor.getUuid().equals(DESCRIPTOR_UUID) &&
                value != null) {
                if (Arrays.equals(value, BluetoothGattDescriptor.ENABLE_INDICATION_VALUE) ||
                    Arrays.equals(value, BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE)) {
                    descriptor.setValue(value);
                } else {
                    // Reject cached NOTIFY subscription. Client refreshes services
                    // and retries with reliable INDICATE.
                    responseStatus = BluetoothGatt.GATT_REQUEST_NOT_SUPPORTED;
                }
            }
            if (responseNeeded) {
                gattServer.sendResponse(device, requestId,
                    responseStatus, 0, null);
            }
        }

        @Override
        public void onNotificationSent(BluetoothDevice device, int status) {
            synchronized (notifyLock) {
                String address = device == null ? null : device.getAddress();
                if (pendingNotifyAddress == null ||
                    !pendingNotifyAddress.equals(address)) return;
                pendingNotifyAddress = null;
                pendingNotifyStatus = status;
                notifyLock.notifyAll();
            }
        }

        @Override
        public void onMtuChanged(BluetoothDevice device, int mtu) {
            if (device == null || mtu < DEFAULT_ATT_MTU) return;
            negotiatedMtus.put(device.getAddress(), mtu);
            Log.i(TAG, "GATT MTU " + device.getAddress() + ": " + mtu);
        }
    };

    // Извлекаем полный JSON из буфера
    private String tryExtractJson(StringBuilder buffer) {
        int depth = 0;
        boolean inString = false;
        boolean escape = false;
        int start = -1;

        for (int i = 0; i < buffer.length(); i++) {
            char ch = buffer.charAt(i);

            if (escape) { escape = false; continue; }
            if (ch == '\\' && inString) { escape = true; continue; }
            if (ch == '"') { inString = !inString; continue; }
            if (inString) continue;

            if (ch == '{') {
                if (depth == 0) start = i;
                depth++;
            }
            if (ch == '}') {
                depth--;
                if (depth == 0 && start >= 0) {
                    String json = buffer.substring(start, i + 1);
                    buffer.delete(0, i + 1);
                    return json;
                }
            }
        }
        return null;
    }

    // ─── BLE Advertising ────────────────────────────────────────
    private void startAdvertising() {
        if (activityDestroyed || bluetoothAdapter == null ||
            advertisingActive || advertisingStarting) return;
        if (!gattServiceReady) {
            advertisingRequested = true;
            Log.i(TAG, "BLE advertising deferred until GATT service is ready");
            return;
        }

        advertiser = bluetoothAdapter.getBluetoothLeAdvertiser();
        if (advertiser == null) {
            Log.w(TAG, "BLE Advertising не поддерживается");
            return;
        }

        AdvertiseSettings settings = new AdvertiseSettings.Builder()
            .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY)
            .setConnectable(true)
            .setTimeout(0) // Бесконечно
            .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_HIGH)
            .build();

        AdvertiseData data = new AdvertiseData.Builder()
            .setIncludeDeviceName(false)
            .setIncludeTxPowerLevel(false)
            .addServiceUuid(new ParcelUuid(SERVICE_UUID))
            .build();

        AdvertiseData scanResponse = new AdvertiseData.Builder()
            .setIncludeDeviceName(true)
            .build();

        advertisingRequested = false;
        advertisingStarting = true;
        try {
            advertiser.startAdvertising(settings, data, scanResponse,
                advertiseCallback);
        } catch (Exception e) {
            advertisingStarting = false;
            advertisingActive = false;
            Log.e(TAG, "BLE advertising start failed", e);
        }
        Log.i(TAG, "BLE Advertising запущен");
    }

    private void stopAdvertisingLocked() {
        if (advertiser != null && (advertisingActive || advertisingStarting)) {
            try { advertiser.stopAdvertising(advertiseCallback); }
            catch (Exception ignored) {}
        }
        advertisingActive = false;
        advertisingStarting = false;
        advertisingRequested = false;
        advertiser = null;
    }

    private boolean restartBleServer() {
        return ensureBluetoothReady();
    }

    @SuppressWarnings("unused")
    private boolean restartBleServerLegacy() {
        try {
            if (bluetoothManager == null) {
                bluetoothManager = (BluetoothManager)
                    getSystemService(Context.BLUETOOTH_SERVICE);
            }
            if (bluetoothAdapter == null && bluetoothManager != null) {
                bluetoothAdapter = bluetoothManager.getAdapter();
            }
            if (bluetoothAdapter == null || !bluetoothAdapter.isEnabled()) {
                notifyJS("onBluetoothDisabled", "{}");
                return false;
            }
            if (advertiser != null) {
                try { advertiser.stopAdvertising(advertiseCallback); }
                catch (Exception ignored) {}
            }
            startGattServer();
            startAdvertising();
            notifyJS("onBluetoothReady", "{}");
            return true;
        } catch (Exception e) {
            Log.e(TAG, "restartBleServer error", e);
            return false;
        }
    }

    private final AdvertiseCallback advertiseCallback = new AdvertiseCallback() {
        @Override
        public void onStartSuccess(AdvertiseSettings settingsInEffect) {
            advertisingStarting = false;
            advertisingActive = true;
            Log.i(TAG, "Advertising начат успешно");
            notifyJS("onAdvertisingStarted", "{}");
        }

        @Override
        public void onStartFailure(int errorCode) {
            advertisingStarting = false;
            if (errorCode == AdvertiseCallback.ADVERTISE_FAILED_ALREADY_STARTED) {
                advertisingActive = true;
                Log.i(TAG, "BLE advertising already active");
                notifyJS("onAdvertisingStarted", "{}");
                return;
            }
            advertisingActive = false;
            Log.e(TAG, "Ошибка advertising: " + errorCode);
            notifyJS("onAdvertisingFailed",
                "{\"error\": " + errorCode + "}");
        }
    };

    // ─── Отправка данных клиентам ────────────────────────────────
    public boolean sendToDevice(String deviceAddress, String data) {
        BluetoothDevice device = connectedDevices.get(deviceAddress);
        if (device == null || gattServer == null ||
            txCharacteristic == null) {
            Log.w(TAG, "sendToDevice: no connection for " + deviceAddress);
            return false;
        }

        synchronized (sendLock) {
            byte[] bytes = data.getBytes(StandardCharsets.UTF_8);
            int mtu = negotiatedMtus.getOrDefault(
                deviceAddress,
                DEFAULT_ATT_MTU
            );
            int chunkSize = Math.max(
                DEFAULT_ATT_MTU - 3,
                Math.min(MAX_GATT_VALUE_BYTES, mtu - 3)
            );

            for (int i = 0; i < bytes.length; i += chunkSize) {
                int end = Math.min(i + chunkSize, bytes.length);
                byte[] chunk = Arrays.copyOfRange(bytes, i, end);
                if (!notifyDeviceChunk(device, chunk)) {
                    Log.w(TAG, "sendToDevice: chunk failed for " + deviceAddress);
                    return false;
                }
            }
        }
        return true;
    }

    private boolean enqueueSendToDevice(String deviceAddress, String data) {
        if (activityDestroyed || deviceAddress == null || data == null ||
            !connectedDevices.containsKey(deviceAddress)) return false;
        try {
            gattSendExecutor.execute(() -> {
                try {
                    if (!sendToDevice(deviceAddress, data)) {
                        Log.w(TAG, "Queued GATT send failed for " + deviceAddress);
                    }
                } catch (Exception e) {
                    Log.e(TAG, "Queued GATT send error for " + deviceAddress, e);
                }
            });
            return true;
        } catch (RejectedExecutionException e) {
            Log.w(TAG, "GATT send queue full for " + deviceAddress);
            return false;
        }
    }

    @SuppressWarnings("deprecation")
    private boolean notifyDeviceChunk(BluetoothDevice device, byte[] chunk) {
        String addr = device.getAddress();
        synchronized (notifyLock) {
            pendingNotifyAddress = addr;
            pendingNotifyStatus = BluetoothGatt.GATT_FAILURE;
            boolean started;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                int result = gattServer.notifyCharacteristicChanged(
                    device,
                    txCharacteristic,
                    true,
                    chunk
                );
                started = result == 0;
            } else {
                txCharacteristic.setValue(chunk);
                started = gattServer.notifyCharacteristicChanged(
                    device,
                    txCharacteristic,
                    true
                );
            }
            if (!started) {
                pendingNotifyAddress = null;
                notifyLock.notifyAll();
                return false;
            }

            long deadline = System.currentTimeMillis() + 3000;
            while (pendingNotifyAddress != null &&
                   pendingNotifyAddress.equals(addr)) {
                long waitMs = deadline - System.currentTimeMillis();
                if (waitMs <= 0) {
                    pendingNotifyAddress = null;
                    return false;
                }
                try {
                    notifyLock.wait(waitMs);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    pendingNotifyAddress = null;
                    return false;
                }
            }
            return pendingNotifyStatus == BluetoothGatt.GATT_SUCCESS;
        }
    }

    // ─── Classic Bluetooth RFCOMM ───────────────────────────────
    private String classicId(String address) {
        return "classic:" + address;
    }

    private String stripClassicId(String deviceId) {
        if (deviceId == null) return "";
        return deviceId.startsWith("classic:")
            ? deviceId.substring("classic:".length())
            : deviceId;
    }

    private void startClassicServer() {
        if (bluetoothAdapter == null || !bluetoothAdapter.isEnabled()) {
            notifyJS("onBluetoothDisabled", "{}");
            return;
        }
        synchronized (classicLock) {
            if (classicRunning) return;
            classicRunning = true;
        }

        classicAcceptThread = new Thread(() -> {
            try {
                classicServerSocket = bluetoothAdapter
                    .listenUsingInsecureRfcommWithServiceRecord(
                        CLASSIC_SERVICE_NAME, SERVICE_UUID
                    );
                notifyJS("onClassicReady", "{}");
                while (classicRunning) {
                    BluetoothSocket socket = classicServerSocket.accept();
                    if (socket != null) registerClassicSocket(socket);
                }
            } catch (IOException e) {
                if (classicRunning) {
                    Log.e(TAG, "Classic server error", e);
                    notifyJS("onClassicError",
                        "{\"error\":\"" + jsonEscape(e.getMessage()) + "\"}");
                }
            }
        }, "SecureBT-Classic-Accept");
        classicAcceptThread.start();
    }

    private String listClassicDevicesJson() {
        if (bluetoothAdapter == null) return "[]";
        StringBuilder out = new StringBuilder("[");
        try {
            Set<BluetoothDevice> devices = bluetoothAdapter.getBondedDevices();
            boolean first = true;
            for (BluetoothDevice device : devices) {
                if (!first) out.append(',');
                first = false;
                out.append("{\"deviceId\":\"")
                    .append(jsonEscape(classicId(device.getAddress())))
                    .append("\",\"address\":\"")
                    .append(jsonEscape(device.getAddress()))
                    .append("\",\"name\":\"")
                    .append(jsonEscape(safeDeviceName(device)))
                    .append("\"}");
            }
        } catch (Exception e) {
            Log.e(TAG, "Classic list error", e);
        }
        out.append(']');
        return out.toString();
    }

    private void connectClassic(String deviceId) {
        final String address = stripClassicId(deviceId);
        if (address.isEmpty() || bluetoothAdapter == null) return;
        new Thread(() -> {
            try {
                bluetoothAdapter.cancelDiscovery();
                BluetoothDevice device = bluetoothAdapter.getRemoteDevice(address);
                BluetoothSocket socket = device
                    .createInsecureRfcommSocketToServiceRecord(SERVICE_UUID);
                socket.connect();
                registerClassicSocket(socket);
            } catch (Exception e) {
                Log.e(TAG, "Classic connect error", e);
                notifyJS("onClassicError",
                    "{\"error\":\"" + jsonEscape(e.getMessage()) + "\"}");
            }
        }, "SecureBT-Classic-Connect").start();
    }

    private void registerClassicSocket(BluetoothSocket socket) {
        BluetoothDevice device = socket.getRemoteDevice();
        String address = device.getAddress();
        String id = classicId(address);
        synchronized (classicLock) {
            closeClassicSocketLocked(address);
            classicSockets.put(address, socket);
            classicBuffers.put(address, new StringBuilder());
        }
        notifyJS("onDeviceConnected",
            "{\"deviceId\":\"" + jsonEscape(id) + "\"," +
            "\"name\":\"" + jsonEscape(safeDeviceName(device)) + "\"," +
            "\"classic\":true}");
        new Thread(() -> readClassicLoop(address, socket),
            "SecureBT-Classic-Read-" + address).start();
    }

    private void readClassicLoop(String address, BluetoothSocket socket) {
        byte[] buf = new byte[4096];
        try {
            InputStream in = socket.getInputStream();
            while (classicRunning && socket.isConnected()) {
                int n = in.read(buf);
                if (n < 0) break;
                String chunk = new String(buf, 0, n, StandardCharsets.UTF_8);
                StringBuilder buffer;
                synchronized (classicLock) {
                    buffer = classicBuffers.get(address);
                    if (buffer == null) break;
                    buffer.append(chunk);
                    if (buffer.length() > 5 * 1024 * 1024) {
                        buffer.setLength(0);
                        Log.w(TAG, "Classic buffer overflow, reset");
                    }
                }
                String json;
                while ((json = tryExtractJson(buffer)) != null) {
                    notifyJS("onDataReceived",
                        "{\"deviceId\":\"" + jsonEscape(classicId(address)) + "\"," +
                        "\"data\":" + json + "}");
                }
            }
        } catch (IOException e) {
            Log.w(TAG, "Classic read closed: " + address);
        } finally {
            disconnectClassic(address);
        }
    }

    private void sendClassic(String deviceId, String data) {
        String address = stripClassicId(deviceId);
        BluetoothSocket socket;
        synchronized (classicLock) {
            socket = classicSockets.get(address);
        }
        if (socket == null || data == null) return;

        new Thread(() -> {
            try {
                OutputStream out = socket.getOutputStream();
                byte[] bytes = data.getBytes(StandardCharsets.UTF_8);
                int chunk = 4096;
                for (int i = 0; i < bytes.length; i += chunk) {
                    int end = Math.min(i + chunk, bytes.length);
                    out.write(bytes, i, end - i);
                    out.flush();
                    try { Thread.sleep(8); } catch (InterruptedException ignored) {}
                }
            } catch (IOException e) {
                Log.e(TAG, "Classic send error", e);
                disconnectClassic(address);
            }
        }, "SecureBT-Classic-Send").start();
    }

    private void disconnectClassic(String deviceId) {
        String address = stripClassicId(deviceId);
        synchronized (classicLock) {
            closeClassicSocketLocked(address);
            classicBuffers.remove(address);
        }
        notifyJS("onDeviceDisconnected",
            "{\"deviceId\":\"" + jsonEscape(classicId(address)) + "\"}");
    }

    private void closeClassicSocketLocked(String address) {
        BluetoothSocket old = classicSockets.remove(address);
        if (old != null) {
            try { old.close(); } catch (IOException ignored) {}
        }
    }

    private void stopClassicServer() {
        synchronized (classicLock) {
            classicRunning = false;
            for (String address : new ArrayList<>(classicSockets.keySet())) {
                closeClassicSocketLocked(address);
            }
            classicBuffers.clear();
        }
        try {
            if (classicServerSocket != null) classicServerSocket.close();
        } catch (IOException ignored) {}
        classicServerSocket = null;
    }

    // ─── Локальное шифрование приватной identity через Android Keystore ───
    private SecretKey getLocalSecretKey() throws Exception {
        KeyStore keyStore = KeyStore.getInstance("AndroidKeyStore");
        keyStore.load(null);
        if (keyStore.containsAlias(KEYSTORE_ALIAS)) {
            return (SecretKey) keyStore.getKey(KEYSTORE_ALIAS, null);
        }

        KeyGenerator keyGenerator = KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES,
            "AndroidKeyStore"
        );
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
            KEYSTORE_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true)
            .build();
        keyGenerator.init(spec);
        return keyGenerator.generateKey();
    }

    private String encryptLocalString(String plain) {
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, getLocalSecretKey());
            byte[] iv = cipher.getIV();
            byte[] ct = cipher.doFinal(
                (plain == null ? "" : plain).getBytes(StandardCharsets.UTF_8)
            );
            return Base64.encodeToString(iv, Base64.NO_WRAP) + ":" +
                Base64.encodeToString(ct, Base64.NO_WRAP);
        } catch (Exception e) {
            Log.e(TAG, "encryptLocalString error", e);
            return "";
        }
    }

    private String decryptLocalString(String blob) {
        try {
            if (blob == null) return "";
            String[] parts = blob.split(":", 2);
            if (parts.length != 2) return "";
            byte[] iv = Base64.decode(parts[0], Base64.NO_WRAP);
            byte[] ct = Base64.decode(parts[1], Base64.NO_WRAP);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(
                Cipher.DECRYPT_MODE,
                getLocalSecretKey(),
                new GCMParameterSpec(128, iv)
            );
            return new String(cipher.doFinal(ct), StandardCharsets.UTF_8);
        } catch (Exception e) {
            Log.e(TAG, "decryptLocalString error", e);
            return "";
        }
    }

    public class SecureBTBridge {
        @JavascriptInterface
        public boolean sendToDevice(String deviceAddress, String data) {
            if (deviceAddress == null || data == null) return false;
            return MainActivity.this.enqueueSendToDevice(deviceAddress, data);
        }

        @JavascriptInterface
        public void showNotification(String title, String body) {
            runOnUiThread(() -> showLocalNotification(title, body));
        }

        @JavascriptInterface
        public void saveFile(String fileName, String mime, String base64, boolean openAfter) {
            new Thread(() -> saveFileToDownloads(fileName, mime, base64, openAfter)).start();
        }

        @JavascriptInterface
        public void openUrl(String url) {
            runOnUiThread(() -> openExternalUrl(url));
        }

        @JavascriptInterface
        public String getRadioState() {
            return getRadioStateJson();
        }

        @JavascriptInterface
        public String encryptLocal(String plain) {
            return encryptLocalString(plain);
        }

        @JavascriptInterface
        public String decryptLocal(String blob) {
            return decryptLocalString(blob);
        }

        @JavascriptInterface
        public void startClassicServer() {
            MainActivity.this.startClassicServer();
        }

        @JavascriptInterface
        public boolean startBleServer() {
            return MainActivity.this.restartBleServer();
        }

        @JavascriptInterface
        public String listClassicDevices() {
            return listClassicDevicesJson();
        }

        @JavascriptInterface
        public void connectClassic(String deviceId) {
            MainActivity.this.connectClassic(deviceId);
        }

        @JavascriptInterface
        public void sendClassic(String deviceId, String data) {
            MainActivity.this.sendClassic(deviceId, data);
        }

        @JavascriptInterface
        public void disconnectClassic(String deviceId) {
            MainActivity.this.disconnectClassic(deviceId);
        }

        @JavascriptInterface
        public void moveToBackground() {
            moveTaskToBack(true);
        }

        @JavascriptInterface
        public void closeApp() {
            finishAndRemoveTask();
        }
    }

    // ─── Коммуникация с JavaScript ──────────────────────────────
    private void notifyJS(String event, String jsonData) {
        if (activityDestroyed || event == null) return;
        synchronized (jsEventLock) {
            if (pendingJsEvents.size() >= MAX_PENDING_JS_EVENTS) {
                Log.w(TAG, "Native JS event queue full, dropping " + event);
                return;
            }
            pendingJsEvents.addLast(new PendingJsEvent(
                event,
                jsonData == null ? "{}" : jsonData
            ));
            if (jsEventPumpActive) return;
            jsEventPumpActive = true;
        }
        mainHandler.post(this::pumpPendingJsEvents);
    }

    private void pumpPendingJsEvents() {
        if (activityDestroyed) return;
        final PendingJsEvent pending;
        synchronized (jsEventLock) {
            pending = pendingJsEvents.peekFirst();
            if (pending == null) {
                jsEventPumpActive = false;
                return;
            }
        }

        String eventName = jsonEscape(pending.event);
        String script = "(function(){try{" +
            "var h=window.NativeEvents;" +
            "var f=h&&h[\"" + eventName + "\"];" +
            "if(typeof f==='function'){f.call(h," + pending.jsonData + ");return true;}" +
            "}catch(e){}return false;})()";
        try {
            getBridge().getWebView().evaluateJavascript(script, result -> {
                boolean delivered = "true".equals(result);
                long delay = delivered ? 0L : JS_EVENT_RETRY_MS;
                synchronized (jsEventLock) {
                    if (pendingJsEvents.peekFirst() != pending) return;
                    if (delivered) {
                        pendingJsEvents.removeFirst();
                    } else if (++pending.attempts >= MAX_JS_EVENT_ATTEMPTS) {
                        pendingJsEvents.removeFirst();
                        Log.w(TAG, "Native JS event expired: " + pending.event);
                    }
                }
                mainHandler.postDelayed(this::pumpPendingJsEvents, delay);
            });
        } catch (Exception e) {
            synchronized (jsEventLock) {
                if (++pending.attempts >= MAX_JS_EVENT_ATTEMPTS &&
                    pendingJsEvents.peekFirst() == pending) {
                    pendingJsEvents.removeFirst();
                }
            }
            mainHandler.postDelayed(this::pumpPendingJsEvents, JS_EVENT_RETRY_MS);
        }
    }

    @SuppressWarnings("unused")
    private void notifyJSLegacy(String event, String jsonData) {
        String script = "if(window.NativeEvents && " +
            "typeof window.NativeEvents." + event + "==='function'){" +
            "window.NativeEvents." + event + "(" + jsonData + ");}";
        runOnUiThread(() -> {
            try {
                getBridge().getWebView().evaluateJavascript(script, null);
            } catch (Exception e) {
                Log.e(TAG, "Ошибка вызова JS:", e);
            }
        });
    }

    private void notifyConnectedDevicesSnapshot() {
        if (activityDestroyed) return;
        for (Map.Entry<String, BluetoothDevice> entry : connectedDevices.entrySet()) {
            BluetoothDevice device = entry.getValue();
            notifyJS("onDeviceConnected",
                "{\"deviceId\":\"" + jsonEscape(entry.getKey()) + "\"," +
                "\"name\":\"" + safeDeviceName(device) + "\"," +
                "\"snapshot\":true}");
        }

        List<BluetoothSocket> sockets;
        synchronized (classicLock) {
            sockets = new ArrayList<>(classicSockets.values());
        }
        for (BluetoothSocket socket : sockets) {
            if (socket == null || !socket.isConnected()) continue;
            BluetoothDevice device = socket.getRemoteDevice();
            String id = classicId(device.getAddress());
            notifyJS("onDeviceConnected",
                "{\"deviceId\":\"" + jsonEscape(id) + "\"," +
                "\"name\":\"" + safeDeviceName(device) + "\"," +
                "\"classic\":true,\"snapshot\":true}");
        }
    }

    private String safeDeviceName(BluetoothDevice device) {
        try {
            String name = device.getName();
            if (name == null) return "Unknown";
            // Экранируем для JSON
            return name.replace("\\", "\\\\")
                       .replace("\"", "\\\"")
                       .replace("\n", "")
                       .replace("\r", "");
        } catch (Exception e) {
            return "Unknown";
        }
    }

    // ─── Lifecycle ───────────────────────────────────────────────
    private String jsonEscape(String value) {
        if (value == null) return "";
        return value.replace("\\", "\\\\")
                    .replace("\"", "\\\"")
                    .replace("\n", "")
                    .replace("\r", "");
    }

    @Override
    public void onDestroy() {
        activityDestroyed = true;
        if (bluetoothReceiverRegistered) {
            try { unregisterReceiver(bluetoothStateReceiver); }
            catch (Exception ignored) {}
            bluetoothReceiverRegistered = false;
        }
        mainHandler.removeCallbacksAndMessages(null);
        gattSendExecutor.shutdownNow();
        synchronized (jsEventLock) {
            pendingJsEvents.clear();
            jsEventPumpActive = false;
        }
        synchronized (bleLifecycleLock) {
            stopAdvertisingLocked();
            closeGattServerLocked();
            connectedDevices.clear();
            deviceBuffers.clear();
            negotiatedMtus.clear();
        }
        // Останавливаем advertising
        if (advertiser != null) {
            try {
                advertiser.stopAdvertising(advertiseCallback);
            }
            catch (Exception e) { /* игнорируем */ }
        }
        // Закрываем GATT сервер
        if (gattServer != null) {
            try { gattServer.close(); }
            catch (Exception e) { /* игнорируем */ }
        }
        stopClassicServer();
        Log.i(TAG, "SecureBT остановлен");
        super.onDestroy();
    }
}
