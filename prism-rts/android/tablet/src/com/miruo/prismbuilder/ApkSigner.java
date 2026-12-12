package com.miruo.prismbuilder;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.SignatureException;
import java.security.cert.X509Certificate;

// Single RSA signer for the builder's aligned, comment-free APK.
// https://source.android.com/docs/security/features/apksigning/v2
final class ApkSigner {
    private static final int CHUNK = 1 << 20;
    private static final int RSA_SHA256 = 0x0103;
    private static final int V2_ID = 0x7109871a;

    private ApkSigner() {}

    static byte[] sign(byte[] unsignedApk, PrivateKey privateKey, X509Certificate cert) throws Exception {
        ByteBuffer zip = ByteBuffer.wrap(unsignedApk).order(ByteOrder.LITTLE_ENDIAN);
        int end = unsignedApk.length - 22;
        if (end < 0 || zip.getInt(end) != 0x06054b50 || zip.getShort(end + 20) != 0
                || zip.getInt(end + 4) != 0 || zip.getShort(end + 8) != zip.getShort(end + 10)) {
            throw new IllegalArgumentException("安装包 ZIP 目录尾部无效");
        }
        int directory = zip.getInt(end + 16);
        if (directory <= 0 || directory > end - 46 || zip.getInt(end + 12) != end - directory
                || zip.getInt(directory) != 0x02014b50) {
            throw new IllegalArgumentException("安装包 ZIP 目录位置无效");
        }

        byte[] data = fields(fields(record(digest(unsignedApk, directory, end))),
                fields(cert.getEncoded()), new byte[0]);
        Signature rsa = Signature.getInstance("SHA256withRSA");
        rsa.initSign(privateKey);
        rsa.update(data);
        byte[] signature = rsa.sign();
        Signature check = Signature.getInstance("SHA256withRSA");
        check.initVerify(cert.getPublicKey());
        check.update(data);
        if (!check.verify(signature)) throw new SignatureException("签名与证书不匹配");

        byte[] signer = fields(data, fields(record(signature)), cert.getPublicKey().getEncoded());
        byte[] v2 = fields(fields(signer));
        long pairSize = 4L + v2.length;
        long blockSize = 8 + pairSize + 8 + 16; // Excludes the leading size field.
        int added = Math.toIntExact(8 + blockSize);
        ByteBuffer out = buffer(Math.addExact(unsignedApk.length, added));
        out.put(unsignedApk, 0, directory);
        out.putLong(blockSize).putLong(pairSize).putInt(V2_ID).put(v2);
        out.putLong(blockSize).put("APK Sig Block 42".getBytes(StandardCharsets.US_ASCII));
        out.put(unsignedApk, directory, unsignedApk.length - directory);
        // The original EOCD points to the signature block for hashing. Only patch its output copy.
        out.putInt(end + added + 16, directory + added);
        return out.array();
    }

    private static byte[] digest(byte[] apk, int directory, int end) throws Exception {
        MessageDigest root = MessageDigest.getInstance("SHA-256");
        MessageDigest chunk = MessageDigest.getInstance("SHA-256");
        int count = chunks(directory) + chunks(end - directory) + chunks(apk.length - end);
        root.update((byte) 0x5a);
        root.update(buffer(4).putInt(count).array());
        int start = 0;
        // Chunk boundaries restart at the central directory and at EOCD.
        for (int limit : new int[] { directory, end, apk.length }) {
            while (start < limit) {
                int size = Math.min(CHUNK, limit - start);
                chunk.update((byte) 0xa5);
                chunk.update(buffer(4).putInt(size).array());
                chunk.update(apk, start, size);
                root.update(chunk.digest());
                start += size;
            }
        }
        return root.digest();
    }

    private static int chunks(int size) {
        return (size - 1) / CHUNK + 1;
    }

    private static ByteBuffer buffer(int size) {
        return ByteBuffer.allocate(size).order(ByteOrder.LITTLE_ENDIAN);
    }

    private static byte[] record(byte[] bytes) {
        return buffer(8 + bytes.length).putInt(RSA_SHA256).putInt(bytes.length).put(bytes).array();
    }

    // Each field in a v2 signer is prefixed with its own little-endian uint32 length.
    private static byte[] fields(byte[]... values) {
        int size = 0;
        for (byte[] value : values) size += 4 + value.length;
        ByteBuffer output = buffer(size);
        for (byte[] value : values) output.putInt(value.length).put(value);
        return output.array();
    }
}
