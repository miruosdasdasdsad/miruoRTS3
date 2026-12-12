package com.miruo.prismbuilder;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import java.util.zip.CRC32;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;

final class GameArchive {
    private static final int MIB = 1024 * 1024;
    private static final String TABLE = "resources.arsc";
    private static final String MANIFEST = "AndroidManifest.xml";
    private static final Pattern WEB = Pattern.compile(
            "(?:(?:[^./][^/]*/)?prism-rts/dist/|dist/)?[a-zA-Z0-9_-]+\\.(?:js|css|html)");
    private static final String[] REQUIRED = {
            "index.html", "app.js", "style.css", "lab.html", "lab.js", "lab.css", "lab-storage.js",
            "map-editor.js", "map-config.js", "render.js", "engine.js", "balance.js", "production.js",
            "fog.js", "interaction.js", "core-drag.js", "command-wheel.js", "navigation.js", "terrain.js", "telemetry.js"
    };

    static byte[] build(InputStream shell, InputStream gameZip, int versionCode) throws IOException {
        Map<String, byte[]> entries = readZip(shell, true);
        for (String name : new String[] {MANIFEST, TABLE, "classes.dex"}) {
            if (!entries.containsKey(name)) throw new IOException("内置模板缺少 " + name);
        }
        setVersion(entries.get(MANIFEST), versionCode);

        Map<String, byte[]> game = readZip(gameZip, false);
        String root = null;
        for (String path : game.keySet()) {
            if (!path.equals("index.html") && !path.endsWith("/index.html")) continue;
            if (root != null) throw new IOException("找到多个游戏目录，请只压缩一份 dist。");
            root = path.substring(0, path.lastIndexOf('/') + 1);
        }
        if (root == null) throw new IOException("未找到 index.html，请选择项目 ZIP 或压缩后的 dist。");
        for (String name : REQUIRED) {
            byte[] file = game.get(root + name);
            if (file == null || file.length == 0) throw new IOException("游戏目录缺少有效的 " + name);
        }
        for (Map.Entry<String, byte[]> file : game.entrySet()) {
            String path = file.getKey();
            if (path.startsWith(root) && path.lastIndexOf('/') + 1 == root.length()) {
                entries.put("assets/" + path.substring(root.length()), file.getValue());
            }
        }
        return pack(entries);
    }

    // ZipInputStream alone also accepts a ZIP with its entire central directory missing.
    private static int entryCount(byte[] bytes) throws IOException {
        ByteBuffer zip = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN);
        int end = bytes.length - 22;
        for (int p = end; p >= Math.max(0, end - 65535); p--) {
            if (zip.getInt(p) != 0x06054b50 || p + zip.getChar(p + 20) != end) continue;
            int count = zip.getChar(p + 10), offset = zip.getInt(p + 16);
            if (count > 2048) throw new IOException("ZIP 条目超过 2048 个，请只压缩 dist。");
            if (zip.getInt(p + 4) != 0 || count != zip.getChar(p + 8)
                    || offset < 0 || offset > p || zip.getInt(p + 12) != p - offset) break;
            for (int i = 0; i < count; i++) {
                if (offset > p - 46 || zip.getInt(offset) != 0x02014b50) break;
                offset += 46 + zip.getChar(offset + 28) + zip.getChar(offset + 30) + zip.getChar(offset + 32);
                if (i + 1 == count && offset == p) return count;
            }
            break;
        }
        throw new IOException("ZIP 为空、已损坏或下载不完整。");
    }

    private static Map<String, byte[]> readZip(InputStream source, boolean shell) throws IOException {
        byte[] buffer = new byte[16384];
        ByteArrayOutputStream raw = new ByteArrayOutputStream();
        for (int n; (n = source.read(buffer)) != -1; ) {
            if (raw.size() + n > 16 * MIB) throw new IOException("ZIP 超过 16 MB，请只压缩 dist。");
            raw.write(buffer, 0, n);
        }
        byte[] bytes = raw.toByteArray();
        int count = entryCount(bytes), expanded = 0, total = 0;
        Map<String, byte[]> files = new LinkedHashMap<>();
        Set<String> seen = new HashSet<>();
        try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(bytes))) {
            for (ZipEntry entry; (entry = zip.getNextEntry()) != null; ) {
                String path = entry.getName();
                if (--count < 0 || path.length() > 1024 || path.startsWith("/") || path.contains("\\")
                        || path.contains(":") || path.indexOf(0) >= 0 || path.contains("//")
                        || ("/" + path + "/").contains("/../") || ("/" + path + "/").contains("/./")) {
                    throw new IOException("ZIP 文件路径无效。");
                }
                if (!seen.add(path)) throw new IOException("ZIP 中有重复的文件路径。");
                boolean keep = shell ? path.equals(MANIFEST) || path.equals("classes.dex") || path.equals(TABLE)
                        || path.startsWith("res/") && !entry.isDirectory() : WEB.matcher(path).matches();
                ByteArrayOutputStream data = keep ? new ByteArrayOutputStream() : null;
                // Drain ignored entries too, so hidden expansion cannot bypass the budget.
                for (int n; (n = zip.read(buffer)) != -1; ) {
                    expanded += n;
                    if (expanded > 32 * MIB) throw new IOException("解压内容超过 32 MB，请只压缩 dist。");
                    if (!keep) continue;
                    total += n;
                    if (data.size() + n > 2 * MIB || total > 8 * MIB) {
                        throw new IOException("游戏文件单个上限 2 MB，合计上限 8 MB。");
                    }
                    data.write(buffer, 0, n);
                }
                if (keep) files.put(path, data.toByteArray());
            }
        } catch (java.util.zip.ZipException | java.io.EOFException | IllegalArgumentException error) {
            throw new IOException("无法解压，请选择完整、未加密的 ZIP。", error);
        }
        if (count != 0) throw new IOException("ZIP 文件数量不匹配，请重新压缩。");
        return files;
    }

    private static void setVersion(byte[] xml, int version) throws IOException {
        if (version < 1 || version > 2100000000) throw new IOException("版本号无效。");
        // The trusted AAPT2 template uses one TYPE_INT_DEC value with no raw string.
        ByteBuffer fields = ByteBuffer.wrap(xml).order(ByteOrder.LITTLE_ENDIAN);
        int found = -1;
        for (int p = 8; p <= xml.length - 4; p += 4) {
            if (fields.getInt(p) == 123456789 && fields.getInt(p - 4) == 0x10000008 && fields.getInt(p - 8) == -1) {
                if (found >= 0) throw new IOException("内置模板版本号不唯一。");
                found = p;
            }
        }
        if (found < 0) throw new IOException("内置模板缺少版本号。");
        fields.putInt(found, version);
        // Replace the same-width suffix without changing the binary XML string pool offsets.
        String digits = String.format(Locale.ROOT, "%09d", version);
        if (digits.length() == 9) {
            byte[] marker = "123456789".getBytes(StandardCharsets.UTF_16LE);
            for (int p = 0; p <= xml.length - marker.length; p += 2) {
                if (xml[p] == '1' && Arrays.equals(marker, Arrays.copyOfRange(xml, p, p + marker.length))) {
                    System.arraycopy(digits.getBytes(StandardCharsets.UTF_16LE), 0, xml, p, marker.length);
                    break;
                }
            }
        }
    }

    private static byte[] pack(Map<String, byte[]> entries) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(bytes)) {
            // First entry: 30-byte local header + 14-byte ASCII name, aligned without padding.
            byte[] table = entries.remove(TABLE);
            CRC32 crc = new CRC32();
            crc.update(table);
            ZipEntry first = new ZipEntry(TABLE);
            first.setMethod(ZipEntry.STORED);
            first.setSize(table.length);
            first.setCompressedSize(table.length);
            first.setCrc(crc.getValue());
            zip.putNextEntry(first);
            if ((bytes.size() & 3) != 0) throw new IOException("资源表未能按 4 字节对齐。");
            zip.write(table);
            zip.closeEntry();
            for (Map.Entry<String, byte[]> file : entries.entrySet()) {
                zip.putNextEntry(new ZipEntry(file.getKey()));
                zip.write(file.getValue());
                zip.closeEntry();
            }
        }
        return bytes.toByteArray();
    }
}
