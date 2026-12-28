package com.filedragy.app;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.widget.Toast;

import androidx.activity.EdgeToEdge;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.BridgeActivity;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.Map;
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

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);

        // Dark Neumorphism status & navigation bars (#1e222b with light system icons)
        int bgColor = Color.parseColor("#1e222b");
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
    }

    @Override
    public void onDestroy() {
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
    }
}
