package com.miruo.prismbuilder;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.widget.Toast;
import java.io.*;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;

public final class MainActivity extends Activity {
    private static final int SOURCE = 1, KEY = 2, SAVE = 3, EXPORT_SOURCE = 4, ALLOW = 5;
    private static final String BASE = "com.miruo.prismrts";
    private static final ExecutorService WORKER = Executors.newSingleThreadExecutor();
    private BuilderView ui;
    private Uri source;
    private String sourceName = "内置版本";
    private SigningKey original;
    private File apk;
    private boolean busy, ready, error;
    private String message = "已就绪，生成后可导出或安装。";

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        apk = new File(getCacheDir(), ApkProvider.APK.getLastPathSegment());
        show();
    }

    @Override public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        show();
    }

    private void show() {
        ui = new BuilderView(this);
        setContentView(ui);
        ui.select.setOnClickListener(v -> pick(SOURCE));
        ui.reset.setOnClickListener(v -> {
            source = null;
            sourceName = "内置版本";
            reset();
        });
        ui.exportSource.setOnClickListener(v -> saveAs(EXPORT_SOURCE));
        ui.signing.setOnClickListener(v -> {
            if (original == null) pick(KEY);
            else { original = null; reset(); }
        });
        ui.build.setOnClickListener(v -> build());
        ui.save.setOnClickListener(v -> saveAs(SAVE));
        ui.install.setOnClickListener(v -> install());
        refresh();
    }

    private void reset() {
        ready = error = false;
        message = "已就绪，生成后可导出或安装。";
        refresh();
    }

    private void refresh() {
        ui.source.setText(sourceName);
        boolean local = original == null;
        ui.key.setText(local ? "平板专用密钥 · 自动沿用" : "已导入开发密钥 · 本次有效");
        ui.signing.setText(local ? "沿用旧签名" : "切回平板签名");
        ui.output.setText(local ? "碎片战争·本地" : "碎片战争");
        ui.description.setText(local ? "独立安装，可与旧版共存。保留打包器及其数据，后续可直接覆盖更新。"
                : "用于覆盖之前的同签名开发版。关闭打包器后，需重新选择原签名文件。");
        ui.status.setText(message);
        ui.status.setTextColor(error ? BuilderView.WARN : BuilderView.MINT);
        ui.build.setText(ready ? "重新生成 APK" : "生成 APK");
        BuilderView.enabled(ui.select, !busy);
        BuilderView.enabled(ui.reset, source != null && !busy);
        BuilderView.enabled(ui.exportSource, !busy);
        BuilderView.enabled(ui.signing, !busy);
        BuilderView.enabled(ui.build, !busy);
        BuilderView.enabled(ui.save, ready && !busy);
        BuilderView.enabled(ui.install, ready && !busy);
    }

    private interface Task { Runnable run() throws Exception; }

    private void perform(String progress, Task task) {
        busy = true;
        error = false;
        message = progress;
        refresh();
        WORKER.execute(() -> {
            try {
                Runnable completed = task.run();
                runOnUiThread(() -> {
                    if (isDestroyed()) return;
                    busy = false;
                    completed.run();
                    refresh();
                });
            } catch (Exception e) {
                runOnUiThread(() -> {
                    if (isDestroyed()) return;
                    busy = false;
                    error = true;
                    message = e instanceof IOException && e.getMessage() != null
                            ? e.getMessage() : "操作失败，请检查文件及可用空间，再试一次。";
                    refresh();
                });
            }
        });
    }

    private InputStream open(Uri uri) throws IOException {
        InputStream input = getContentResolver().openInputStream(uri);
        if (input == null) throw new IOException("无法读取该文件，请重新选择。");
        return input;
    }

    private void build() {
        ready = false;
        boolean local = original == null;
        perform("正在校验源码、打包并签名…", () -> {
            int previous = getPreferences(MODE_PRIVATE).getInt("version", 0);
            int code = Math.max(previous + 1, (int) (System.currentTimeMillis() / 1000L - 1735689600L));
            byte[] unsigned;
            try (InputStream template = getAssets().open(local ? "local.zip" : "standard.zip");
                 InputStream game = source == null ? getAssets().open("game.zip") : open(source)) {
                unsigned = GameArchive.build(template, game, code);
            }
            SigningKey signer = local ? SigningKey.device() : original;
            byte[] signed = signer.sign(unsigned);
            File temp = new File(getCacheDir(), "pending.apk");
            try {
                Files.write(temp.toPath(), signed);
                PackageInfo info = getPackageManager().getPackageArchiveInfo(temp.getPath(), PackageManager.GET_SIGNATURES);
                String expected = local ? BASE + ".local" : BASE;
                if (info == null || !expected.equals(info.packageName) || info.versionCode != code
                        || info.signatures == null || info.signatures.length != 1
                        || !MessageDigest.isEqual(info.signatures[0].toByteArray(), signer.encodedCertificate())) {
                    throw new IOException("Android 未通过安装包校验，请重新生成。");
                }
                Files.move(temp.toPath(), apk.toPath(), StandardCopyOption.REPLACE_EXISTING);
                getPreferences(MODE_PRIVATE).edit().putInt("version", code).apply();
            } finally { temp.delete(); }
            String result = String.format(Locale.ROOT, "已生成并验签 · %.1f KB\n版本号 %d", signed.length / 1024.0, code);
            return () -> { ready = true; message = result; };
        });
    }

    private void selectKey(Uri uri) {
        perform("正在核对开发签名…", () -> {
            SigningKey imported;
            try (InputStream stream = open(uri)) {
                PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), PackageManager.GET_SIGNATURES);
                imported = SigningKey.original(stream, info.signatures[0].toByteArray());
            } catch (Exception e) {
                throw new IOException("请选择与打包器同签名的 prism-tablet.p12 开发密钥。", e);
            }
            return () -> { original = imported; reset(); };
        });
    }

    private void selectSource(Uri uri) {
        perform("正在读取源码信息…", () -> {
            String name = "外部源码 ZIP";
            try (Cursor cursor = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME},
                    null, null, null)) {
                if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) name = cursor.getString(0);
            }
            String selected = name;
            return () -> { source = uri; sourceName = selected; reset(); };
        });
    }

    private void export(Uri uri, boolean game) {
        perform("正在写入文件…", () -> {
            try (InputStream in = game ? getAssets().open("game.zip") : new FileInputStream(apk);
                 OutputStream out = getContentResolver().openOutputStream(uri, "wt")) {
                if (out == null) throw new IOException("无法写入，请重新选择保存位置。");
                byte[] part = new byte[16384];
                for (int n; (n = in.read(part)) != -1;) out.write(part, 0, n);
            }
            return () -> message = game ? "已导出内置游戏源码 ZIP。" : "APK 已保存，可从文件管理器打开安装。";
        });
    }

    private void pick(int request) {
        Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
        if (request == KEY) Toast.makeText(this, "请选择之前的 prism-tablet.p12", Toast.LENGTH_LONG).show();
        launch(picker, request);
    }

    private void saveAs(int request) {
        boolean game = request == EXPORT_SOURCE;
        Intent picker = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType(game ? "application/zip" : ApkProvider.MIME)
                .putExtra(Intent.EXTRA_TITLE, game ? "PrismRTS-source.zip" : original == null ? "PrismRTS-local.apk" : "PrismRTS.apk");
        launch(picker, request);
    }

    private void install() {
        if (!ready || !apk.isFile()) { reset(); return; }
        if (!getPackageManager().canRequestPackageInstalls()) {
            launch(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())), ALLOW);
            return;
        }
        Intent intent = new Intent(Intent.ACTION_VIEW).setDataAndType(ApkProvider.APK, ApkProvider.MIME)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        launch(intent, -1);
    }

    private void launch(Intent intent, int request) {
        try {
            if (request < 0) startActivity(intent);
            else startActivityForResult(intent, request);
        } catch (android.content.ActivityNotFoundException | SecurityException e) {
            Toast.makeText(this, request < 0 || request == ALLOW
                    ? "无法调起安装界面，请导出 APK 后从文件管理器安装。" : "无法打开系统文件选择器。", Toast.LENGTH_LONG).show();
        }
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == ALLOW) {
            if (getPackageManager().canRequestPackageInstalls()) install();
            return;
        }
        Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
        if (uri == null || !"content".equals(uri.getScheme())) return;
        if (request == SOURCE) selectSource(uri);
        else if (request == KEY) selectKey(uri);
        else if (request == SAVE || request == EXPORT_SOURCE) export(uri, request == EXPORT_SOURCE);
    }
}
