package team.agentspc;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.util.Arrays;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

public final class DeviceCredentials {
    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "agents-pc-team.device-credentials.v1";
    private static final int IV_BYTES = 12;
    private static final int TAG_BITS = 128;

    private DeviceCredentials() {}

    private static AtomicFile credentialFile(Context context, String originKey) {
        return new AtomicFile(new File(context.getNoBackupFilesDir(), "paired-device-" + originKey));
    }

    private static SecretKey key(boolean create) throws GeneralSecurityException, IOException {
        KeyStore store = KeyStore.getInstance(KEYSTORE);
        store.load(null);
        SecretKey key = (SecretKey) store.getKey(KEY_ALIAS, null);
        if (key != null || !create) return key;

        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build());
        return generator.generateKey();
    }

    public static synchronized String read(Context context, String originKey) {
        try {
            AtomicFile file = credentialFile(context, originKey);
            byte[] stored = file.readFully();
            if (stored.length < IV_BYTES + TAG_BITS / Byte.SIZE) return null;
            SecretKey key = key(false);
            if (key == null) return null;
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, stored, 0, IV_BYTES));
            cipher.updateAAD(originKey.getBytes(StandardCharsets.US_ASCII));
            return new String(cipher.doFinal(stored, IV_BYTES, stored.length - IV_BYTES), StandardCharsets.UTF_8);
        } catch (GeneralSecurityException | IOException | RuntimeException failure) {
            return null;
        }
    }

    public static synchronized boolean save(Context context, String originKey, String credentials) {
        AtomicFile file = credentialFile(context, originKey);
        FileOutputStream output = null;
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key(true));
            cipher.updateAAD(originKey.getBytes(StandardCharsets.US_ASCII));
            byte[] iv = cipher.getIV();
            if (iv.length != IV_BYTES) return false;
            byte[] ciphertext = cipher.doFinal(credentials.getBytes(StandardCharsets.UTF_8));
            byte[] stored = Arrays.copyOf(iv, IV_BYTES + ciphertext.length);
            System.arraycopy(ciphertext, 0, stored, IV_BYTES, ciphertext.length);
            output = file.startWrite();
            output.write(stored);
            file.finishWrite(output);
            return true;
        } catch (GeneralSecurityException | IOException | RuntimeException failure) {
            if (output != null) file.failWrite(output);
            return false;
        }
    }

    public static synchronized boolean forget(Context context, String originKey) {
        AtomicFile file = credentialFile(context, originKey);
        file.delete();
        try {
            file.openRead().close();
            return false;
        } catch (IOException failure) {
            return !file.getBaseFile().exists();
        }
    }
}
