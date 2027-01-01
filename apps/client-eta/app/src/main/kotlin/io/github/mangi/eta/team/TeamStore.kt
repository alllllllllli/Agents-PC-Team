package io.github.mangi.eta.team

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONObject

internal data class TeamPendingRequest(val id: String, val message: String, val mode: String) {
    fun payload() = JSONObject()
        .put("request_id", id)
        .put("message", message)
        .put("collaboration_mode", mode)

    companion object {
        fun create(message: String, mode: String) = TeamPendingRequest(UUID.randomUUID().toString(), message, mode)
    }

    override fun toString(): String = "TeamPendingRequest(id=$id, mode=$mode)"
}

internal data class TeamLocalState(val connection: TeamConnection, val pending: TeamPendingRequest? = null)

/** The connection and pending request survive process exit together, outside Android's backup set. */
internal class TeamStore(context: Context) {
    private val file = AtomicFile(File(context.noBackupFilesDir, "agents-pc-team-v1.enc"))
    private val backupFile = File(file.baseFile.path + ".bak")

    fun read(): TeamLocalState? = synchronized(storageLock) {
        val payload = try {
            readPayload()
        } catch (error: java.io.FileNotFoundException) {
            if (file.baseFile.exists() || backupFile.exists()) throw error
            return@synchronized null
        }
        check(payload.size in (IV_BYTES + 1)..MAX_BYTES)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, secretKey(create = false), GCMParameterSpec(128, payload, 0, IV_BYTES))
        val plain = cipher.doFinal(payload, IV_BYTES, payload.size - IV_BYTES)
        val data = try {
            JSONObject(plain.toString(Charsets.UTF_8))
        } finally {
            plain.fill(0)
        }
        val pending = data.optJSONObject("pending")?.let {
            TeamPendingRequest(it.getString("request_id"), it.getString("message"), it.getString("collaboration_mode"))
        }
        TeamLocalState(
            TeamConnection(data.getString("address"), data.getString("device_id"), data.getString("token")),
            pending,
        )
    }

    fun write(state: TeamLocalState) = synchronized(storageLock) {
        val data = JSONObject()
            .put("address", state.connection.address)
            .put("device_id", state.connection.deviceId)
            .put("token", state.connection.token)
            .put("pending", state.pending?.payload())
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, secretKey(create = true))
        val plain = data.toString().toByteArray(Charsets.UTF_8)
        val encrypted = try {
            cipher.doFinal(plain)
        } finally {
            plain.fill(0)
        }
        check(cipher.iv.size == IV_BYTES)
        val payload = cipher.iv + encrypted
        check(payload.size <= MAX_BYTES)
        val stream = file.startWrite()
        try {
            stream.write(payload)
            stream.fd.sync()
            file.finishWrite(stream)
            // AtomicFile may log a failed rename instead of throwing. Confirm the new payload.
            check(readPayload().contentEquals(payload))
        } catch (failure: Exception) {
            file.failWrite(stream)
            throw failure
        }
    }

    fun clear() = synchronized(storageLock) {
        file.delete()
        check(!file.baseFile.exists() && !backupFile.exists() && !File(file.baseFile.path + ".new").exists())
    }

    private fun readPayload(): ByteArray = file.openRead().use { stream ->
        val payload = ByteArray(MAX_BYTES + 1)
        var size = 0
        while (size < payload.size) {
            val count = stream.read(payload, size, payload.size - size)
            if (count < 0) break
            size += count
        }
        payload.copyOf(size)
    }

    private fun secretKey(create: Boolean): SecretKey {
        val keyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        (keyStore.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        check(create)
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE).run {
            init(KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .build())
            generateKey()
        }
    }

    private companion object {
        const val IV_BYTES = 12
        const val MAX_BYTES = 32 * 1024
        const val KEYSTORE = "AndroidKeyStore"
        const val KEY_ALIAS = "eta_agents_pc_team_v1"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        val storageLock = Any()
    }
}
