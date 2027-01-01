package io.github.mangi.eta.team

import android.content.Context
import android.util.AtomicFile
import io.github.mangi.eta.data.db.EtaDatabase
import java.io.File
import java.io.FileNotFoundException
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/** Runs only on request. The sync journal contains identifiers and timestamps, plus the pending batch ID. */
internal class TeamSessionSync(context: Context, private val api: TeamApi) {
    private val appContext = context.applicationContext
    private val journal = AtomicFile(File(appContext.noBackupFilesDir, "agents-pc-team-session-index-v1.json"))

    suspend fun sync(connection: TeamConnection): Int = withContext(Dispatchers.IO) {
        lock.withLock {
            val accountId = api.sessionChanges(connection, 0).getString("account_id")
            var state = readJournal(accountId, connection.deviceId)
            var changedCount = 0

            suspend fun upload(batch: Batch) {
                val receipt = api.syncSessions(connection, batch.payload(accountId, connection.deviceId))
                check(receipt.getString("account_id") == accountId)
                check(receipt.getString("device_id") == connection.deviceId)
                check(receipt.getString("batch_id") == batch.id && receipt.getLong("device_sequence") == batch.sequence)
                check(receipt.getInt("accepted_records") == batch.entries.size)
                val known = state.known.toMutableMap()
                batch.entries.forEach { entry ->
                    if (entry.deleted) known.remove(entry.id) else known[entry.id] = entry.updatedAt
                }
                val acknowledged = Journal(accountId, connection.deviceId, batch.sequence + 1, known)
                writeJournal(acknowledged)
                state = acknowledged
                changedCount += receipt.getInt("changed_records")
            }

            state.pending?.let { upload(it) }
            val local = EtaDatabase.get(appContext).conversationDao().conversationIdentities().associate { conversation ->
                val sessionId = conversation.id
                val updatedAt = conversation.updatedAt.coerceIn(0, MAX_SAFE_INTEGER)
                check(sessionId.isNotEmpty() && sessionId.length <= 512 && sessionId.none {
                    it == '/' || it == '\\' || it.code < 32 || it.code == 127
                })
                sessionId to updatedAt
            }
            val changes = buildList {
                local.forEach { (id, updatedAt) ->
                    if (state.known[id] != updatedAt) add(Entry(id, updatedAt))
                }
                val deletedAt = System.currentTimeMillis()
                state.known.keys.forEach { id ->
                    if (id !in local) add(Entry(id, deletedAt, deleted = true))
                }
            }
            for (entries in changes.chunked(BATCH_SIZE)) {
                val batch = Batch(UUID.randomUUID().toString(), state.sequence, entries)
                // Preserve this exact batch across a timeout or process exit after the server commits.
                writeJournal(state.copy(pending = batch))
                upload(batch)
            }
            changedCount
        }
    }

    private fun readJournal(accountId: String, deviceId: String): Journal {
        val data = try {
            JSONObject(journal.readFully().toString(Charsets.UTF_8))
        } catch (missing: FileNotFoundException) {
            if (journal.baseFile.exists() || File(journal.baseFile.path + ".bak").exists()) throw missing
            return Journal(accountId, deviceId)
        }
        if (data.getString("account_id") != accountId || data.getString("device_id") != deviceId) {
            return Journal(accountId, deviceId)
        }
        val sequence = data.getLong("next_sequence")
        val known = data.getJSONObject("known").let { records ->
            records.keys().asSequence().associateWith(records::getLong)
        }
        val pending = data.optJSONObject("pending")?.let { batch ->
            val entries = batch.objects("entries").map { entry ->
                Entry(entry.getString("id"), entry.getLong("updated_at"), entry.getBoolean("deleted"))
            }
            Batch(batch.getString("id"), sequence, entries)
        }
        return Journal(accountId, deviceId, sequence, known, pending)
    }

    private fun writeJournal(state: Journal) {
        val known = JSONObject().apply { state.known.forEach { (id, time) -> put(id, time) } }
        val data = JSONObject()
            .put("account_id", state.accountId)
            .put("device_id", state.deviceId)
            .put("next_sequence", state.sequence)
            .put("known", known)
            .put("pending", state.pending?.let { batch ->
                val entries = JSONArray()
                batch.entries.forEach { entry ->
                    entries.put(JSONObject().put("id", entry.id).put("updated_at", entry.updatedAt).put("deleted", entry.deleted))
                }
                JSONObject().put("id", batch.id).put("entries", entries)
            })
        val stream = journal.startWrite()
        try {
            stream.write(data.toString().toByteArray(Charsets.UTF_8))
            journal.finishWrite(stream)
        } catch (failure: Exception) {
            journal.failWrite(stream)
            throw failure
        }
    }

    private data class Entry(val id: String, val updatedAt: Long, val deleted: Boolean = false)

    private data class Batch(val id: String, val sequence: Long, val entries: List<Entry>) {
        fun payload(accountId: String, deviceId: String): JSONObject {
            val sessions = JSONArray()
            entries.forEach { entry ->
                sessions.put(JSONObject()
                    .put("id", "$deviceId/eta/${entry.id}")
                    .put("account_id", accountId)
                    .put("device_id", deviceId)
                    .put("source", "eta")
                    .put("source_session_id", entry.id)
                    .put("index_revision", if (entry.deleted) "deleted-${entry.updatedAt}" else "eta-${entry.updatedAt}")
                    .put("index_size_bytes", 0)
                    .put("source_updated_at", entry.updatedAt)
                    .put("deleted", entry.deleted))
            }
            return JSONObject().put("batch_id", id).put("device_sequence", sequence).put("sessions", sessions)
        }
    }

    private data class Journal(
        val accountId: String,
        val deviceId: String,
        val sequence: Long = 1,
        val known: Map<String, Long> = emptyMap(),
        val pending: Batch? = null,
    )

    private companion object {
        const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L
        const val BATCH_SIZE = 100
        val lock = Mutex()
    }
}
