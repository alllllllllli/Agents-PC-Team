package io.github.mangi.eta.team

import android.content.Context
import android.net.ConnectivityManager
import android.net.InetAddresses
import android.net.LinkAddress
import android.net.Network
import android.net.NetworkCapabilities
import io.github.mangi.eta.agent.device.LocalNetworkPermission
import io.github.mangi.eta.agent.mcp.server.McpServerAccess
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.Socket
import java.net.SocketAddress
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit
import javax.net.SocketFactory
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.ConnectionPool
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import org.json.JSONObject

internal const val TEAM_COORDINATION_SERVICE = "Agents-PC Team coordination"

internal class TeamLanRoute(private val context: Context, private val client: OkHttpClient) {
    private data class Link(val network: Network, val addresses: List<LinkAddress>) {
        operator fun contains(address: InetAddress) =
            addresses.any { sameTeamLanPrefix(address.address, it.address.address, it.prefixLength) }
    }

    private data class Candidate(val address: InetAddress, val port: Int, val network: Network) {
        fun isOn(links: List<Link>) = links.any { it.network == network && address in it }
    }
    private data class Route(val candidate: Candidate, val instance: String, val client: OkHttpClient)
    private data class Search(val connection: TeamConnection)

    private var search: Search? = null
    private var route: Route? = null
    private var nextProbe = 0L

    suspend fun clientFor(
        connection: TeamConnection,
        url: HttpUrl,
        discover: suspend () -> JSONObject,
        probe: suspend (OkHttpClient) -> JSONObject,
    ): OkHttpClient? {
        // OkHttp resolves literal origins itself. Keep previously configured IPs on their saved path.
        if (!url.isHttps || url.host == "localhost" || InetAddresses.isNumericAddress(url.host)) return null
        val links = activeLinks()
        if (links.isEmpty()) {
            synchronized(this) {
                search = null
                route = null
                nextProbe = 0L
            }
            return null
        }
        val (round, previous) = synchronized(this) {
            if (search?.connection != connection || route?.candidate?.isOn(links) == false) {
                search = null
                route = null
                nextProbe = 0L
            }
            val now = System.nanoTime()
            if (search != null && nextProbe - now > 0L) return route?.client
            nextProbe = now + TimeUnit.SECONDS.toNanos(15)
            val cached = route
            route = null
            Search(connection).also { search = it } to cached
        }
        val verified = try {
            previous?.takeIf { verified(it, probe) } ?: discoverRoute(url, links, discover, probe)
        } catch (cancelled: CancellationException) {
            synchronized(this) {
                if (search === round) {
                    route = previous
                    nextProbe = 0L
                }
            }
            throw cancelled
        }
        return synchronized(this) {
            if (search !== round) return@synchronized null
            route = verified
            route?.client
        }
    }

    private suspend fun discoverRoute(
        url: HttpUrl,
        links: List<Link>,
        discover: suspend () -> JSONObject,
        probe: suspend (OkHttpClient) -> JSONObject,
    ): Route? {
        val discovery = try {
            withTimeoutOrNull(1800) { discover() }
        } catch (_: IOException) {
            null
        } ?: return null
        val instance = (discovery.opt("instance") as? String)?.takeIf(String::isNotBlank) ?: return null
        return coroutineScope {
            candidates(discovery, links).map { candidate ->
                async {
                    val route = Route(candidate, instance, directClient(url, candidate))
                    route.takeIf { verified(it, probe) }
                }
            }.awaitAll().firstOrNull { it != null }
        }
    }

    fun failed(client: OkHttpClient) {
        synchronized(this) {
            if (route?.client === client) route = null
        }
    }

    private suspend fun verified(route: Route, probe: suspend (OkHttpClient) -> JSONObject): Boolean {
        val health = try {
            withTimeoutOrNull(1800) { probe(route.client) }
        } catch (_: IOException) {
            null
        }
        return health != null && health.opt("service") == TEAM_COORDINATION_SERVICE &&
            health.opt("lan_instance") == route.instance
    }

    private fun activeLinks(): List<Link> = try {
        if (LocalNetworkPermission.accessState(context) == LocalNetworkPermission.AccessState.DENIED) {
            emptyList()
        } else {
            val manager = context.getSystemService(ConnectivityManager::class.java)
            if (manager == null) emptyList() else {
                @Suppress("DEPRECATION")
                manager.allNetworks.flatMap { network ->
                    val caps = manager.getNetworkCapabilities(network) ?: return@flatMap emptyList()
                    if (!caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) &&
                        caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
                    ) return@flatMap emptyList()
                    val addresses = manager.getLinkProperties(network)?.linkAddresses.orEmpty()
                    if (addresses.isEmpty()) emptyList() else listOf(Link(network, addresses))
                }
            }
        }
    } catch (_: SecurityException) {
        emptyList()
    }

    private fun candidates(discovery: JSONObject, links: List<Link>): List<Candidate> {
        val entries = discovery.optJSONArray("candidates") ?: return emptyList()
        val result = linkedSetOf<Candidate>()
        for (index in 0 until minOf(entries.length(), 64)) {
            val entry = entries.optJSONObject(index) ?: continue
            val port = entry.opt("port") as? Int ?: continue
            val literal = entry.opt("address") as? String ?: continue
            if (port !in 1..65535 || '%' in literal || !InetAddresses.isNumericAddress(literal)) continue
            val address = InetAddresses.parseNumericAddress(literal)
            if (!isLanAddress(address)) continue
            val link = links.firstOrNull { address in it } ?: continue
            result += Candidate(address, port, link.network)
            if (result.size == 8) break
        }
        return result.toList()
    }

    private fun directClient(url: HttpUrl, candidate: Candidate): OkHttpClient =
        client.newBuilder()
            .proxy(Proxy.NO_PROXY)
            .dns { host ->
                if (host != url.host) throw UnknownHostException(host)
                listOf(candidate.address)
            }
            .socketFactory(RouteSocketFactory(candidate.address, url.port, candidate.port, candidate.network::bindSocket))
            .connectionPool(ConnectionPool())
            .connectTimeout(1500, TimeUnit.MILLISECONDS)
            .build()

    private fun isLanAddress(address: InetAddress) =
        !address.isLoopbackAddress && !address.isLinkLocalAddress && McpServerAccess.isPrivateNetwork(address)
}

internal fun sameTeamLanPrefix(address: ByteArray, local: ByteArray, prefixLength: Int): Boolean {
    if (address.size != local.size || prefixLength !in 1..address.size * Byte.SIZE_BITS) return false
    val bytes = prefixLength / Byte.SIZE_BITS
    val bits = prefixLength % Byte.SIZE_BITS
    for (index in 0 until bytes) {
        if (address[index] != local[index]) return false
    }
    return bits == 0 ||
        (((address[bytes].toInt() xor local[bytes].toInt()) and 0xff) shr (Byte.SIZE_BITS - bits)) == 0
}

// OkHttp retains the saved URL for Host, SNI, and verification. Only TCP's destination port differs.
internal class RouteSocketFactory(
    private val address: InetAddress,
    private val originPort: Int,
    private val destinationPort: Int,
    private val bind: (Socket) -> Unit,
) : SocketFactory() {
    override fun createSocket(): Socket = object : Socket() {
        override fun connect(endpoint: SocketAddress?, timeout: Int) {
            if (endpoint !is InetSocketAddress || endpoint.address != address || endpoint.port != originPort) {
                throw IOException("Unexpected TCP destination for team LAN route")
            }
            bind(this)
            super.connect(InetSocketAddress(address, destinationPort), timeout)
        }
    }

    override fun createSocket(host: String?, port: Int): Socket = unsupported()
    override fun createSocket(host: InetAddress?, port: Int): Socket = unsupported()
    override fun createSocket(host: String?, port: Int, local: InetAddress?, localPort: Int): Socket = unsupported()
    override fun createSocket(host: InetAddress?, port: Int, local: InetAddress?, localPort: Int): Socket = unsupported()

    private fun unsupported(): Nothing = throw IOException("Expected an unconnected team LAN socket")
}
