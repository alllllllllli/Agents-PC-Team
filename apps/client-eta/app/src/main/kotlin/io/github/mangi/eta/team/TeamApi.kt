package io.github.mangi.eta.team

import android.content.Context
import io.github.mangi.eta.BuildConfig
import java.io.IOException
import java.net.Proxy
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONException
import org.json.JSONObject

internal data class TeamConnection(val address: String, val deviceId: String, val token: String) {
    override fun toString(): String = "TeamConnection(deviceId=$deviceId)"
}

internal class TeamApiError(val status: Int, val reason: String?) : IOException()

internal class TeamApi(context: Context) {
    private val lan = TeamLanRoute(context, client)

    suspend fun pair(address: String, name: String, code: String): TeamConnection {
        val url = parseAddress(address)
        require(name.trim().length in 1..120 && code.trim().length in 1..128)
        val health = send(url, "/health")
        if (health.text("service") != TEAM_COORDINATION_SERVICE) {
            throw TeamApiError(200, "UNEXPECTED_SERVICE")
        }
        val result = try {
            send(
                url, "/devices/pair", body = JSONObject()
                    .put("name", name.trim())
                    .put("code", code.trim())
                    .put("platform", "android"),
            )
        } catch (error: TeamApiError) {
            if (error.status == 401) throw TeamApiError(error.status, "PAIRING_REJECTED")
            throw error
        }
        val deviceId = result.text("device_id")?.takeIf(String::isNotBlank)
        val token = result.text("token")?.takeIf { tokenFormat.matches(it) }
        if (deviceId == null || token == null) throw TeamApiError(200, "INVALID_RESPONSE")
        return TeamConnection(url.toString(), deviceId, token)
    }

    // An empty heartbeat only refreshes the device's last-seen timestamp.
    suspend fun heartbeat(connection: TeamConnection) =
        request(connection, "/devices/heartbeat", JSONObject(), retryOnOrigin = true)

    suspend fun roster(connection: TeamConnection): WireRoster =
        request(connection, "/team/roster") { decodeWireResponse<WireRoster>(it) }

    suspend fun tasks(connection: TeamConnection): List<WireAssignment> =
        request(connection, "/worker/tasks") { decodeWireResponse<WireWorkerAssignments>(it).assignments }

    private inline fun <reified T> decodeWireResponse(response: JSONObject): T =
        try {
            wireJson.decodeFromString<T>(response.toString())
        } catch (_: SerializationException) {
            throw TeamApiError(200, "INVALID_RESPONSE")
        }

    suspend fun customerRequests(connection: TeamConnection, cursor: String? = null) =
        request(connection, "/customer/requests", query = cursor?.let { mapOf("cursor" to it) }.orEmpty())

    suspend fun customerRequest(connection: TeamConnection, id: String) =
        request(connection, "/customer/requests/detail", query = mapOf("request_id" to id))

    suspend fun submit(connection: TeamConnection, pending: TeamPendingRequest) =
        request(connection, "/customer/requests", pending.payload())

    suspend fun answer(connection: TeamConnection, requestId: String, clarificationId: String, answer: String) =
        request(connection, "/customer/requests/answer", JSONObject()
            .put("request_id", requestId)
            .put("clarification_id", clarificationId)
            .put("answer", answer))

    suspend fun sessionChanges(connection: TeamConnection, cursor: Long) =
        request(
            connection,
            "/session-index/changes",
            query = mapOf("cursor" to cursor.toString(), "limit" to "100"),
        )

    suspend fun syncSessions(connection: TeamConnection, batch: JSONObject) =
        request(connection, "/session-index/sync", body = batch)

    private suspend fun request(
        connection: TeamConnection,
        path: String,
        body: JSONObject? = null,
        query: Map<String, String> = emptyMap(),
        retryOnOrigin: Boolean = body == null,
    ): JSONObject = request(connection, path, body, query, retryOnOrigin) { it }

    private suspend fun <T> request(
        connection: TeamConnection,
        path: String,
        body: JSONObject? = null,
        query: Map<String, String> = emptyMap(),
        retryOnOrigin: Boolean = body == null,
        decode: (JSONObject) -> T,
    ): T {
        val url = parseAddress(connection.address)
        val direct = lan.clientFor(
            connection,
            url,
            discover = { send(url, "/network/local", connection.token, maxResponseBytes = 32L * 1024) },
            probe = { send(url, "/health", routeClient = it, maxResponseBytes = 32L * 1024) },
        )
        if (direct != null) {
            try {
                return decode(send(url, path, connection.token, body, query, routeClient = direct))
            } catch (failure: IOException) {
                if (failure is TeamApiError && failure.status < 500 && failure.reason != "INVALID_RESPONSE") {
                    throw failure
                }
                lan.failed(direct)
                if (!retryOnOrigin) throw failure
            }
        }
        return decode(send(url, path, connection.token, body, query))
    }

    private suspend fun send(
        url: HttpUrl,
        path: String,
        token: String? = null,
        body: JSONObject? = null,
        query: Map<String, String> = emptyMap(),
        routeClient: OkHttpClient? = null,
        maxResponseBytes: Long = MAX_RESPONSE_BYTES,
    ): JSONObject = suspendCancellableCoroutine { continuation ->
        val target = url.newBuilder()
            .encodedPath(url.encodedPath.trimEnd('/') + path)
            .apply { query.forEach { (key, value) -> addQueryParameter(key, value) } }
            .build()
        val request = Request.Builder()
            .url(target)
            .header("Accept", "application/json")
            .apply {
                if (token != null) header("X-Team-Device-Token", token)
                if (body != null) post(body.toString().toRequestBody(jsonType))
            }
            .build()
        val requestClient = routeClient ?: when {
            request.method == "GET" -> if (url.isHttps) readClient else debugLocalReadClient
            url.isHttps -> client
            else -> debugLocalClient
        }
        val call = requestClient.newCall(request)
        continuation.invokeOnCancellation { call.cancel() }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (continuation.isActive) continuation.resumeWithException(e)
            }

            override fun onResponse(call: Call, response: Response) {
                try {
                    val result = response.use {
                        if (!continuation.isActive) return
                        readResponse(response, maxResponseBytes)
                    }
                    if (continuation.isActive) continuation.resume(result)
                } catch (error: IOException) {
                    if (continuation.isActive) continuation.resumeWithException(error)
                }
            }
        })
    }

    private fun readResponse(response: Response, maxResponseBytes: Long): JSONObject {
        val source = response.body.source()
        if (source.request(maxResponseBytes + 1)) {
            throw TeamApiError(response.code, "INVALID_RESPONSE")
        }
        val result = try {
            JSONObject(source.readUtf8())
        } catch (_: JSONException) {
            throw TeamApiError(response.code, "INVALID_RESPONSE")
        }
        if (!response.isSuccessful || result.opt("ok") != true) {
            val reason = result.optJSONObject("error")?.text("code")?.takeIf { errorFormat.matches(it) }
            throw TeamApiError(response.code, reason)
        }
        return result
    }

    private companion object {
        const val MAX_RESPONSE_BYTES = 2L * 1024 * 1024
        val jsonType = "application/json; charset=utf-8".toMediaType()
        val wireJson = Json { ignoreUnknownKeys = true }
        val tokenFormat = Regex("[A-Za-z0-9_-]{16,256}")
        val errorFormat = Regex("[A-Z][A-Z0-9_]{0,63}")
        val debugHosts = setOf("127.0.0.1", "::1", "10.0.2.2")
        val client = OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(false)
            .callTimeout(15, TimeUnit.SECONDS)
            .build()
        // Reads can recover from a pooled connection closed by the service between calls.
        val readClient by lazy { client.newBuilder().retryOnConnectionFailure(true).build() }
        val debugLocalClient by lazy { client.newBuilder().proxy(Proxy.NO_PROXY).build() }
        val debugLocalReadClient by lazy { readClient.newBuilder().proxy(Proxy.NO_PROXY).build() }

        fun parseAddress(address: String): HttpUrl {
            val input = address.trim()
            val scheme = input.substringBefore("://").lowercase()
            require(scheme in setOf("http", "https") && "://" in input)
            require('\\' !in input && input.none(Char::isWhitespace))
            val authority = input.substringAfter("://").substringBefore('/')
            require('@' !in authority)
            val url = requireNotNull(input.toHttpUrlOrNull())
            require(url.username.isEmpty() && url.password.isEmpty())
            require(url.query == null && url.fragment == null)
            require(url.isHttps || BuildConfig.DEBUG && url.host in debugHosts)
            return url
        }
    }
}

internal fun JSONObject.objects(key: String): List<JSONObject> {
    val array = optJSONArray(key) ?: return emptyList()
    return List(array.length(), array::getJSONObject)
}

internal fun JSONObject.text(key: String): String? =
    when (val value = opt(key)) {
        is String -> value
        is Number -> value.toString()
        else -> null
    }
