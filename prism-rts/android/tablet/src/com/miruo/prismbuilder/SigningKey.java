package com.miruo.prismbuilder;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.cert.X509Certificate;
import java.util.Date;
import javax.security.auth.x500.X500Principal;

final class SigningKey {
    private static final String LOCAL = "prism-rts-local";
    private final PrivateKey key;
    private final X509Certificate certificate;

    private SigningKey(KeyStore store, String alias, char[] password) throws Exception {
        key = (PrivateKey) store.getKey(alias, password);
        certificate = (X509Certificate) store.getCertificate(alias);
        if (key == null || certificate == null || !"RSA".equals(key.getAlgorithm())) {
            throw new IOException("签名文件中没有找到游戏的 RSA 密钥。");
        }
    }

    static synchronized SigningKey device() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (!store.containsAlias(LOCAL)) {
            KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA", "AndroidKeyStore");
            generator.initialize(new KeyGenParameterSpec.Builder(LOCAL,
                    KeyProperties.PURPOSE_SIGN | KeyProperties.PURPOSE_VERIFY)
                    .setKeySize(2048).setDigests(KeyProperties.DIGEST_SHA256)
                    .setSignaturePaddings(KeyProperties.SIGNATURE_PADDING_RSA_PKCS1)
                    .setCertificateSubject(new X500Principal("CN=Prism RTS Local"))
                    .setCertificateNotAfter(new Date(System.currentTimeMillis() + 10000L * 86400000L))
                    .build());
            generator.generateKeyPair();
        }
        return new SigningKey(store, LOCAL, null);
    }

    // Import only the matching developer key, for this session only.
    static SigningKey original(InputStream input, byte[] expectedCertificate) throws Exception {
        ByteArrayOutputStream data = new ByteArrayOutputStream();
        byte[] part = new byte[4096];
        for (int n; (n = input.read(part)) != -1;) {
            if (data.size() + n > 65536) throw new IOException("请选用之前保存的 prism-tablet.p12。");
            data.write(part, 0, n);
        }
        char[] password = "android".toCharArray();
        KeyStore store = KeyStore.getInstance("PKCS12");
        store.load(new ByteArrayInputStream(data.toByteArray()), password);
        SigningKey result = new SigningKey(store, "prism", password);
        if (!MessageDigest.isEqual(result.certificate.getEncoded(), expectedCertificate)) {
            throw new IOException("签名和当前开发版本不匹配。");
        }
        return result;
    }

    byte[] sign(byte[] apk) throws Exception {
        return ApkSigner.sign(apk, key, certificate);
    }

    byte[] encodedCertificate() throws Exception {
        return certificate.getEncoded();
    }
}
