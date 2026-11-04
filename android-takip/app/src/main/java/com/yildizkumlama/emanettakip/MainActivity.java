package com.yildizkumlama.emanettakip;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import androidx.core.content.FileProvider;
import androidx.documentfile.provider.DocumentFile;
import androidx.webkit.WebViewAssetLoader;

import org.json.JSONArray;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Emanet Takip – bağımsız uygulama. Sayfalar APK'nın içinden açılır (internet gerekmez),
 * veriler telefonun hafızasında saklanır, yedekler kullanıcının seçtiği klasöre yazılır.
 */
public class MainActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final String START = "https://" + HOST + "/assets/takip/index.html";
    private static final int REQ_FOLDER = 11, REQ_FILE = 12;

    private WebView web;
    private ValueCallback<Uri[]> fileCb;
    private Uri cameraUri;
    private SharedPreferences prefs;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences("ayar", MODE_PRIVATE);
        getWindow().setStatusBarColor(Color.WHITE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) getWindow().setNavigationBarColor(Color.WHITE);

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#F3F4F6"));
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setSupportMultipleWindows(false);
        s.setTextZoom(100);

        final WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .setDomain(HOST)
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return loader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if (HOST.equals(u.getHost())) return false;
                openExternal(u);
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                return chooseFile(cb, p);
            }
        });
        web.addJavascriptInterface(new Bridge(), "AndroidApp");

        if (savedInstanceState != null) web.restoreState(savedInstanceState);
        else web.loadUrl(START);
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onPause() {
        super.onPause();
        // uygulamadan çıkarken bekleyen yedeği hemen al
        web.evaluateJavascript("typeof Yedek !== 'undefined' && Yedek.run()", null);
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    private void openExternal(Uri u) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, u));
        } catch (ActivityNotFoundException e) {
            toast("Açılacak uygulama bulunamadı");
        }
    }

    private void toast(final String m) {
        runOnUiThread(() -> Toast.makeText(this, m, Toast.LENGTH_LONG).show());
    }

    // ---------- dosya / kamera seçimi ----------
    private boolean chooseFile(ValueCallback<Uri[]> cb, WebChromeClient.FileChooserParams p) {
        if (fileCb != null) fileCb.onReceiveValue(null);
        fileCb = cb;
        cameraUri = null;
        try {
            if (p.isCaptureEnabled()) {
                File dir = new File(getCacheDir(), "kamera");
                dir.mkdirs();
                File img = new File(dir, "irsaliye-" + System.currentTimeMillis() + ".jpg");
                cameraUri = FileProvider.getUriForFile(this, getPackageName() + ".dosya", img);
                Intent i = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                i.putExtra(MediaStore.EXTRA_OUTPUT, cameraUri);
                i.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                i.setClipData(ClipData.newRawUri("", cameraUri));
                startActivityForResult(i, REQ_FILE);
                return true;
            }
            List<String> types = new ArrayList<>();
            boolean any = false;
            for (String t : p.getAcceptTypes()) {
                for (String x : t.split(",")) {
                    x = x.trim();
                    if (x.isEmpty()) continue;
                    if (x.startsWith(".") || x.contains("json")) any = true;
                    else types.add(x);
                }
            }
            Intent i = new Intent(Intent.ACTION_GET_CONTENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            if (any || types.isEmpty()) i.setType("*/*");
            else if (types.size() == 1) i.setType(types.get(0));
            else {
                i.setType("*/*");
                i.putExtra(Intent.EXTRA_MIME_TYPES, types.toArray(new String[0]));
            }
            startActivityForResult(Intent.createChooser(i, "Dosya seçin"), REQ_FILE);
            return true;
        } catch (Exception e) {
            fileCb = null;
            toast("Dosya seçilemedi: " + e.getMessage());
            return false;
        }
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req == REQ_FILE) {
            Uri[] out = null;
            if (res == RESULT_OK) {
                if (cameraUri != null) out = new Uri[]{cameraUri};
                else if (data != null && data.getClipData() != null) {
                    ClipData c = data.getClipData();
                    out = new Uri[c.getItemCount()];
                    for (int k = 0; k < c.getItemCount(); k++) out[k] = c.getItemAt(k).getUri();
                } else if (data != null && data.getData() != null) out = new Uri[]{data.getData()};
            }
            if (fileCb != null) fileCb.onReceiveValue(out);
            fileCb = null;
        } else if (req == REQ_FOLDER) {
            String name = "";
            if (res == RESULT_OK && data != null && data.getData() != null) {
                Uri tree = data.getData();
                try {
                    getContentResolver().takePersistableUriPermission(tree,
                            Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                    // eski klasörün iznini bırak
                    String old = prefs.getString("klasor", null);
                    if (old != null && !old.equals(tree.toString())) {
                        try {
                            getContentResolver().releasePersistableUriPermission(Uri.parse(old),
                                    Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                        } catch (Exception ignored) { }
                    }
                    prefs.edit().putString("klasor", tree.toString()).apply();
                    DocumentFile d = DocumentFile.fromTreeUri(this, tree);
                    name = d != null && d.getName() != null ? d.getName() : "Klasör";
                } catch (Exception e) {
                    toast("Klasör izni alınamadı: " + e.getMessage());
                }
            }
            web.evaluateJavascript("window.__klasorSecildi && __klasorSecildi(" + JSONObjectQuote(name) + ")", null);
        }
    }

    private static String JSONObjectQuote(String s) {
        return new JSONArray().put(s).toString().replaceAll("^\\[|\\]$", "");
    }

    // ---------- yedek klasörü (Storage Access Framework) ----------
    private DocumentFile root() {
        String u = prefs.getString("klasor", null);
        if (u == null) return null;
        Uri uri = Uri.parse(u);
        boolean ok = false;
        for (UriPermission p : getContentResolver().getPersistedUriPermissions()) {
            if (p.getUri().equals(uri) && p.isWritePermission()) { ok = true; break; }
        }
        if (!ok) return null;
        DocumentFile d = DocumentFile.fromTreeUri(this, uri);
        return d != null && d.exists() && d.isDirectory() ? d : null;
    }

    private static String mimeOf(String name) {
        String n = name.toLowerCase();
        if (n.endsWith(".json")) return "application/json";
        if (n.endsWith(".jpg") || n.endsWith(".jpeg")) return "image/jpeg";
        if (n.endsWith(".png")) return "image/png";
        if (n.endsWith(".pdf")) return "application/pdf";
        if (n.endsWith(".xlsx")) return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
        return "application/octet-stream";
    }

    private DocumentFile resolve(String path, boolean create) {
        DocumentFile d = root();
        if (d == null) return null;
        String[] parts = path.split("/");
        for (int i = 0; i < parts.length - 1; i++) {
            DocumentFile n = d.findFile(parts[i]);
            if (n == null || !n.isDirectory()) {
                if (!create) return null;
                n = d.createDirectory(parts[i]);
                if (n == null) return null;
            }
            d = n;
        }
        String name = parts[parts.length - 1];
        DocumentFile f = d.findFile(name);
        if (f == null && create) f = d.createFile(mimeOf(name), name);
        return f;
    }

    private boolean write(String path, byte[] data) {
        try {
            DocumentFile f = resolve(path, true);
            if (f == null) return false;
            OutputStream os;
            try { os = getContentResolver().openOutputStream(f.getUri(), "wt"); }
            catch (Exception e) { os = getContentResolver().openOutputStream(f.getUri(), "w"); }
            if (os == null) return false;
            try { os.write(data); } finally { os.close(); }
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private byte[] read(String path) {
        try {
            DocumentFile f = resolve(path, false);
            if (f == null || !f.isFile()) return null;
            try (InputStream in = getContentResolver().openInputStream(f.getUri())) {
                if (in == null) return null;
                ByteArrayOutputStream bo = new ByteArrayOutputStream();
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
                return bo.toByteArray();
            }
        } catch (Exception e) {
            return null;
        }
    }

    private Uri tempFile(String name, String b64) throws Exception {
        File dir = new File(getCacheDir(), "paylas");
        dir.mkdirs();
        File f = new File(dir, name.replaceAll("[\\\\/:*?\"<>|]", "_"));
        try (FileOutputStream os = new FileOutputStream(f)) { os.write(Base64.decode(b64, Base64.DEFAULT)); }
        return FileProvider.getUriForFile(this, getPackageName() + ".dosya", f);
    }

    /** Sayfanın (JavaScript) çağırdığı yöntemler: window.AndroidApp.* */
    public class Bridge {
        @JavascriptInterface
        public void pickFolder() {
            runOnUiThread(() -> {
                try {
                    Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                    i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                            | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
                    startActivityForResult(i, REQ_FOLDER);
                } catch (Exception e) {
                    toast("Klasör seçici açılamadı");
                    web.evaluateJavascript("window.__klasorSecildi && __klasorSecildi('')", null);
                }
            });
        }

        @JavascriptInterface
        public String folderName() {
            DocumentFile d = root();
            return d == null ? "" : (d.getName() == null ? "Klasör" : d.getName());
        }

        @JavascriptInterface
        public boolean writeText(String path, String text) {
            return write(path, text.getBytes(StandardCharsets.UTF_8));
        }

        @JavascriptInterface
        public boolean writeBase64(String path, String b64) {
            try { return write(path, Base64.decode(b64, Base64.DEFAULT)); } catch (Exception e) { return false; }
        }

        @JavascriptInterface
        public boolean exists(String path) {
            DocumentFile f = resolve(path, false);
            return f != null && f.exists();
        }

        @JavascriptInterface
        public String readText(String path) {
            byte[] b = read(path);
            return b == null ? null : new String(b, StandardCharsets.UTF_8);
        }

        @JavascriptInterface
        public String readBase64(String path) {
            byte[] b = read(path);
            return b == null ? null : Base64.encodeToString(b, Base64.NO_WRAP);
        }

        @JavascriptInterface
        public String list(String dir) {
            JSONArray a = new JSONArray();
            DocumentFile d = root();
            if (d == null) return "[]";
            DocumentFile sub = d.findFile(dir);
            if (sub == null || !sub.isDirectory()) return "[]";
            for (DocumentFile f : sub.listFiles()) if (f.getName() != null) a.put(f.getName());
            return a.toString();
        }

        @JavascriptInterface
        public void prune(String dir, String prefix, int keep) {
            try {
                DocumentFile d = root();
                if (d == null) return;
                DocumentFile sub = d.findFile(dir);
                if (sub == null || !sub.isDirectory()) return;
                List<DocumentFile> files = new ArrayList<>();
                for (DocumentFile f : sub.listFiles()) {
                    if (f.isFile() && f.getName() != null && f.getName().startsWith(prefix)) files.add(f);
                }
                if (files.size() <= keep) return;
                Collections.sort(files, (x, y) -> y.getName().compareTo(x.getName()));
                for (int i = keep; i < files.size(); i++) files.get(i).delete();
            } catch (Exception ignored) { }
        }

        @JavascriptInterface
        public void share(String name, String b64, String mime) {
            try {
                Uri u = tempFile(name, b64);
                Intent i = new Intent(Intent.ACTION_SEND);
                i.setType(mime);
                i.putExtra(Intent.EXTRA_STREAM, u);
                i.putExtra(Intent.EXTRA_SUBJECT, name);
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                Intent c = Intent.createChooser(i, name);
                runOnUiThread(() -> startActivity(c));
            } catch (Exception e) {
                toast("Paylaşılamadı: " + e.getMessage());
            }
        }

        @JavascriptInterface
        public void openFile(String name, String b64, String mime) {
            try {
                Uri u = tempFile(name, b64);
                Intent i = new Intent(Intent.ACTION_VIEW);
                i.setDataAndType(u, mime);
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                runOnUiThread(() -> {
                    try { startActivity(i); } catch (ActivityNotFoundException e) { toast("Bu dosyayı açacak uygulama yok"); }
                });
            } catch (Exception e) {
                toast("Açılamadı: " + e.getMessage());
            }
        }

        @JavascriptInterface
        public void openUrl(String url) {
            runOnUiThread(() -> openExternal(Uri.parse(url)));
        }

        @JavascriptInterface
        public void print(final String title) {
            runOnUiThread(() -> {
                PrintManager pm = (PrintManager) getSystemService(PRINT_SERVICE);
                String name = (title == null || title.isEmpty()) ? "Emanet Ekstresi" : title;
                PrintAttributes attrs = new PrintAttributes.Builder()
                        .setMediaSize(PrintAttributes.MediaSize.ISO_A4).build();
                pm.print(name, web.createPrintDocumentAdapter(name), attrs);
            });
        }
    }
}
