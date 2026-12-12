package com.miruo.prismbuilder;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.cert.X509Certificate;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;

/** JVM integration test. The caller supplies a disposable signing key. */
public final class TabletBuildTest {
    private static final int VERSION = 234567890;

    private static Map<String, byte[]> entries(byte[] zip) throws IOException {
        Map<String, byte[]> files = new LinkedHashMap<>();
        try (ZipInputStream in = new ZipInputStream(new ByteArrayInputStream(zip))) {
            byte[] buffer = new byte[8192];
            for (ZipEntry entry; (entry = in.getNextEntry()) != null;) {
                if (entry.isDirectory()) continue;
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                for (int n; (n = in.read(buffer)) != -1;) bytes.write(buffer, 0, n);
                if (files.put(entry.getName(), bytes.toByteArray()) != null)
                    throw new AssertionError("Duplicate entry " + entry.getName());
            }
        }
        return files;
    }

    private static byte[] zip(Map<String, byte[]> files) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (ZipOutputStream out = new ZipOutputStream(bytes)) {
            for (Map.Entry<String, byte[]> file : files.entrySet()) {
                out.putNextEntry(new ZipEntry(file.getKey()));
                out.write(file.getValue());
                out.closeEntry();
            }
        }
        return bytes.toByteArray();
    }

    private static byte[] build(byte[] shell, byte[] source) throws Exception {
        return GameArchive.build(new ByteArrayInputStream(shell), new ByteArrayInputStream(source), VERSION);
    }

    private static void reject(byte[] shell, byte[] source, String scenario) throws Exception {
        try {
            build(shell, source);
            throw new AssertionError("Unexpectedly accepted " + scenario);
        } catch (IOException expected) {
            System.out.println("Rejected " + scenario);
        }
    }

    private static void verify(byte[] apk, Map<String, byte[]> expected) throws IOException {
        Map<String, byte[]> actual = entries(apk);
        if (!actual.keySet().equals(expected.keySet())) throw new AssertionError(actual.keySet());
        for (String name : expected.keySet()) {
            boolean changed = !Arrays.equals(actual.get(name), expected.get(name));
            if (changed != name.equals("AndroidManifest.xml")) throw new AssertionError(name);
        }
    }

    public static void main(String[] args) throws Exception {
        byte[] shell = Files.readAllBytes(Paths.get(args[1]));
        byte[] flat = Files.readAllBytes(Paths.get(args[2]));
        Map<String, byte[]> game = entries(flat), expected = entries(shell);
        game.forEach((name, bytes) -> expected.put("assets/" + name, bytes));
        verify(build(shell, flat), expected);

        Map<String, byte[]> repo = new LinkedHashMap<>();
        repo.put("miruoRTS3-main/classes.dex", new byte[]{1});
        repo.put("miruoRTS3-main/prism-rts/android/AndroidManifest.xml", new byte[]{2});
        repo.put("miruoRTS3-main/prism-rts/.verification/probe.js", new byte[]{3});
        game.forEach((name, bytes) -> repo.put("miruoRTS3-main/prism-rts/dist/" + name, bytes));
        byte[] unsigned = build(shell, zip(repo));
        verify(unsigned, expected);

        game.forEach((name, bytes) -> repo.put("other/prism-rts/dist/" + name, bytes));
        reject(shell, zip(repo), "ambiguous game roots");
        reject(shell, Arrays.copyOf(flat, flat.length / 2), "truncated ZIP");
        Map<String, byte[]> invalid = new LinkedHashMap<>(game);
        invalid.put("app.js", new byte[2 * 1024 * 1024 + 1]);
        reject(shell, zip(invalid), "oversized app.js");
        invalid.put("app.js", game.get("app.js"));
        invalid.remove("index.html");
        reject(shell, zip(invalid), "missing index.html");

        char[] password = "android".toCharArray();
        KeyStore keys = KeyStore.getInstance("PKCS12");
        try (InputStream in = Files.newInputStream(Paths.get(args[0]))) { keys.load(in, password); }
        byte[] signed = ApkSigner.sign(unsigned, (PrivateKey) keys.getKey("prism", password),
                (X509Certificate) keys.getCertificate("prism"));
        verify(signed, expected);
        Files.write(Paths.get(args[3]), signed);
        System.out.println("Verified both layouts and " + game.size() + " game assets");
    }
}
