package com.filedragy.app;

import android.Manifest;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothClass;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.widget.Toast;

import androidx.activity.EdgeToEdge;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.ContextCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.BridgeActivity;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

public class MainActivity extends BridgeActivity {

    private static final class ActiveSave {
        final String fileName;
        final OutputStream outputStream;
        final Uri mediaUri;
        final File legacyFile;

        ActiveSave(String fileName, OutputStream outputStream, Uri mediaUri, File legacyFile) {
            this.fileName = fileName;
            this.outputStream = outputStream;
            this.mediaUri = mediaUri;
            this.legacyFile = legacyFile;
        }
    }

    private final Map<String, ActiveSave> activeSaves = new ConcurrentHashMap<>();
    private LocalTurnRelay localTurnRelay;
    private ActivityResultLauncher<String[]> btPermissionLauncher;
    private ActivityResultLauncher<Intent> btShareFilePickerLauncher;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);

        btPermissionLauncher = registerForActivityResult(
                new ActivityResultContracts.RequestMultiplePermissions(),
                result -> emitBondedBluetoothDevices()
        );

        btShareFilePickerLauncher = registerForActivityResult(
                new ActivityResultContracts.StartActivityForResult(),
                result -> {
                    if (result.getResultCode() != RESULT_OK || result.getData() == null) return;
                    Uri fileUri = result.getData().getData();
                    if (fileUri == null) return;
                    try {
                        String mime = getContentResolver().getType(fileUri);
                        if (mime == null || mime.isEmpty()) mime = "*/*";
                        Intent shareIntent = new Intent(Intent.ACTION_SEND);
                        shareIntent.setType(mime);
                        shareIntent.putExtra(Intent.EXTRA_STREAM, fileUri);
                        shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        Intent chooser = Intent.createChooser(shareIntent, "Share via Bluetooth");
                        startActivity(chooser);
                    } catch (Exception e) {
                        Toast.makeText(this, "Could not open Bluetooth share sheet.", Toast.LENGTH_SHORT).show();
                    }
                }
        );

        // Obsidian Black Neumorphism status & navigation bars (#16181d with light system icons)
        int bgColor = Color.parseColor("#16181d");
        getWindow().setStatusBarColor(bgColor);
        getWindow().setNavigationBarColor(bgColor);
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        if (controller != null) {
            controller.setAppearanceLightStatusBars(false);
            controller.setAppearanceLightNavigationBars(false);
        }

        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().setBackgroundColor(bgColor);
            getBridge().getWebView().getSettings().setMediaPlaybackRequiresUserGesture(false);
            getBridge().getWebView().addJavascriptInterface(new AndroidFileBridge(), "AndroidFileDragy");
        }

        // Start embedded zero-storage local TURN relay (TCP+UDP) for instant Hotspot/Wi-Fi P2P
        try {
            localTurnRelay = new LocalTurnRelay();
            localTurnRelay.start();
        } catch (Exception ignored) {
            localTurnRelay = null;
        }
    }

    @Override
    public void onDestroy() {
        if (localTurnRelay != null) {
            localTurnRelay.stop();
            localTurnRelay = null;
        }
        for (String id : activeSaves.keySet()) {
            abortSaveInternal(id);
        }
        super.onDestroy();
    }

    private String sanitizeFileName(String raw) {
        if (raw == null || raw.trim().isEmpty()) {
            return "filedragy_" + System.currentTimeMillis() + ".bin";
        }
        String cleaned = raw.replaceAll("[\\\\/:*?\"<>|]", "_").trim();
        return cleaned.isEmpty() ? "filedragy_download.bin" : cleaned;
    }

    private void abortSaveInternal(String id) {
        ActiveSave save = activeSaves.remove(id);
        if (save == null) return;
        try {
            save.outputStream.close();
        } catch (Exception ignored) {
        }
        if (save.mediaUri != null) {
            try {
                getContentResolver().delete(save.mediaUri, null, null);
            } catch (Exception ignored) {
            }
        }
        if (save.legacyFile != null && save.legacyFile.exists()) {
            //noinspection ResultOfMethodCallIgnored
            save.legacyFile.delete();
        }
    }

    private BluetoothAdapter getBluetoothAdapter() {
        BluetoothManager bm = (BluetoothManager) getSystemService(Context.BLUETOOTH_SERVICE);
        if (bm != null) {
            return bm.getAdapter();
        }
        return null;
    }

    private boolean hasBluetoothConnectPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true;
        return ContextCompat.checkSelfPermission(this, Manifest.permission.BLUETOOTH_CONNECT)
                == PackageManager.PERMISSION_GRANTED;
    }

    private void emitBondedBluetoothDevices() {
        JSONArray list = new JSONArray();
        try {
            BluetoothAdapter adapter = getBluetoothAdapter();
            if (adapter != null && adapter.isEnabled() && hasBluetoothConnectPermission()) {
                Set<BluetoothDevice> bonded = adapter.getBondedDevices();
                if (bonded != null) {
                    for (BluetoothDevice dev : bonded) {
                        JSONObject item = new JSONObject();
                        String name = null;
                        try {
                            name = dev.getName();
                        } catch (SecurityException ignored) {
                        }
                        if (name == null || name.trim().isEmpty()) {
                            name = "Bluetooth Device";
                        }
                        String kind = "device";
                        try {
                            BluetoothClass bc = dev.getBluetoothClass();
                            if (bc != null) {
                                int major = bc.getMajorDeviceClass();
                                if (major == BluetoothClass.Device.Major.COMPUTER) {
                                    kind = "desktop";
                                } else if (major == BluetoothClass.Device.Major.PHONE) {
                                    kind = "mobile";
                                }
                            }
                        } catch (SecurityException ignored) {
                        }
                        item.put("name", name);
                        item.put("address", dev.getAddress());
                        item.put("kind", kind);
                        list.put(item);
                    }
                }
            }
        } catch (Exception ignored) {
        }

        final String json = list.toString();
        runOnUiThread(() -> {
            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().evaluateJavascript(
                        "window.__onAndroidBluetoothDevices && window.__onAndroidBluetoothDevices(" + JSONObject.quote(json) + ")",
                        null
                );
            }
        });
    }

    private final class AndroidFileBridge {

        @JavascriptInterface
        public boolean startSave(String id, String rawFileName, String mimeType) {
            if (id == null || id.isEmpty()) return false;
            abortSaveInternal(id);

            String fileName = sanitizeFileName(rawFileName);
            String safeMime = (mimeType == null || mimeType.trim().isEmpty())
                    ? "application/octet-stream"
                    : mimeType.trim();

            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME, fileName);
                    values.put(MediaStore.Downloads.MIME_TYPE, safeMime);
                    values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/FileDragy");
                    values.put(MediaStore.Downloads.IS_PENDING, 1);

                    ContentResolver resolver = getContentResolver();
                    Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) return false;

                    OutputStream os = resolver.openOutputStream(uri, "w");
                    if (os == null) {
                        resolver.delete(uri, null, null);
                        return false;
                    }
                    activeSaves.put(id, new ActiveSave(fileName, os, uri, null));
                    return true;
                } else {
                    File dir = new File(
                            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                            "FileDragy"
                    );
                    if (!dir.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        dir.mkdirs();
                    }
                    File target = new File(dir, fileName);
                    OutputStream os = new FileOutputStream(target);
                    activeSaves.put(id, new ActiveSave(fileName, os, null, target));
                    return true;
                }
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean appendChunk(String id, String base64Chunk) {
            ActiveSave save = activeSaves.get(id);
            if (save == null || base64Chunk == null) return false;
            try {
                byte[] bytes = Base64.decode(base64Chunk, Base64.DEFAULT);
                save.outputStream.write(bytes);
                return true;
            } catch (Exception e) {
                abortSaveInternal(id);
                return false;
            }
        }

        @JavascriptInterface
        public boolean finishSave(String id) {
            ActiveSave save = activeSaves.remove(id);
            if (save == null) return false;
            try {
                save.outputStream.flush();
                save.outputStream.close();

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && save.mediaUri != null) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.IS_PENDING, 0);
                    getContentResolver().update(save.mediaUri, values, null, null);
                }

                runOnUiThread(() -> Toast.makeText(
                        MainActivity.this,
                        "Saved to Downloads/FileDragy: " + save.fileName,
                        Toast.LENGTH_SHORT
                ).show());
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public void abortSave(String id) {
            abortSaveInternal(id);
        }

        @JavascriptInterface
        public String getLocalTurnConfig() {
            return localTurnRelay != null ? localTurnRelay.getIceServerConfigJson() : "";
        }

        @JavascriptInterface
        public String getLocalSelfTurnConfig() {
            return localTurnRelay != null ? localTurnRelay.getLocalSelfTurnConfigJson() : "";
        }

        @JavascriptInterface
        public void saveDeviceName(String name) {
            if (name == null) return;
            String cleaned = name.trim();
            if (cleaned.length() > 32) cleaned = cleaned.substring(0, 32);
            if (cleaned.isEmpty()) return;
            getSharedPreferences("filedragy_prefs", Context.MODE_PRIVATE)
                    .edit()
                    .putString("device_name", cleaned)
                    .apply();
        }

        @JavascriptInterface
        public String getSavedDeviceName() {
            return getSharedPreferences("filedragy_prefs", Context.MODE_PRIVATE)
                    .getString("device_name", "");
        }

        @JavascriptInterface
        public String getBluetoothStatus() {
            JSONObject obj = new JSONObject();
            try {
                BluetoothAdapter adapter = getBluetoothAdapter();
                obj.put("supported", adapter != null);
                obj.put("enabled", adapter != null && adapter.isEnabled());
                obj.put("permissionGranted", hasBluetoothConnectPermission());
            } catch (Exception ignored) {
            }
            return obj.toString();
        }

        @JavascriptInterface
        public void scanBluetoothDevices() {
            runOnUiThread(() -> {
                BluetoothAdapter adapter = getBluetoothAdapter();
                if (adapter == null) {
                    emitBondedBluetoothDevices();
                    return;
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !hasBluetoothConnectPermission()) {
                    btPermissionLauncher.launch(new String[]{
                            Manifest.permission.BLUETOOTH_CONNECT,
                            Manifest.permission.BLUETOOTH_SCAN
                    });
                    return;
                }
                emitBondedBluetoothDevices();
            });
        }

        @JavascriptInterface
        public void openBluetoothSettings() {
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(Settings.ACTION_BLUETOOTH_SETTINGS));
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "Unable to open Bluetooth settings.", Toast.LENGTH_SHORT).show();
                }
            });
        }

        @JavascriptInterface
        public void shareFileViaBluetooth() {
            runOnUiThread(() -> {
                try {
                    Intent picker = new Intent(Intent.ACTION_GET_CONTENT);
                    picker.setType("*/*");
                    picker.addCategory(Intent.CATEGORY_OPENABLE);
                    btShareFilePickerLauncher.launch(Intent.createChooser(picker, "Pick file to share via Bluetooth"));
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "Unable to open file picker.", Toast.LENGTH_SHORT).show();
                }
            });
        }
    }
}
