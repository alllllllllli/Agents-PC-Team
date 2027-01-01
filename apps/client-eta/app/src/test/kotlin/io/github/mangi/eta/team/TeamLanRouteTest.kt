package io.github.mangi.eta.team

import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class TeamLanRouteTest {
    @Test
    fun comparesOnlyBitsInTheActiveNetworkPrefix() {
        val local = bytes("172.24.112.24")
        assertFalse(sameTeamLanPrefix(bytes("172.24.112.14"), local, 28))
        assertTrue(sameTeamLanPrefix(bytes("172.24.112.14"), local, 27))
        assertFalse(sameTeamLanPrefix(bytes("172.24.113.14"), local, 24))
        assertFalse(sameTeamLanPrefix(bytes("172.24.112.24"), local, 0))
        assertFalse(sameTeamLanPrefix(bytes("172.24.112.24"), local, 33))
        assertFalse(sameTeamLanPrefix(bytes("fd00::24"), local, 24))
        assertTrue(sameTeamLanPrefix(bytes("fd11:22:33:44::14"), bytes("fd11:22:33:44::24"), 64))
        assertFalse(sameTeamLanPrefix(bytes("fd11:22:33:45::14"), bytes("fd11:22:33:44::24"), 64))
    }

    @Test
    fun mapsTheSavedPortAndBindsBeforeConnecting() {
        val address = InetAddress.getByName("127.0.0.1")
        ServerSocket(0, 1, address).use { listener ->
            val originPort = if (listener.localPort == 443) 8443 else 443
            var bound: Socket? = null
            val factory = RouteSocketFactory(address, originPort, listener.localPort) {
                assertFalse(it.isConnected)
                bound = it
            }
            factory.createSocket().use { socket ->
                assertThrows(IOException::class.java) {
                    socket.connect(InetSocketAddress(address, listener.localPort), 1000)
                }
            }
            factory.createSocket().use { socket ->
                socket.connect(InetSocketAddress(address, originPort), 1000)
                assertSame(socket, bound)
                assertEquals(listener.localPort, socket.port)
                listener.accept().use { accepted ->
                    assertEquals(socket.localPort, accepted.port)
                }
            }
        }
    }

    private fun bytes(address: String) = InetAddress.getByName(address).address
}
