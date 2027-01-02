package io.github.mangi.eta.team

import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class WireRosterTest {
    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun readsFixedAndTemporaryMembers() {
        val roster = json.decodeFromString<WireRoster>(
            """
            {
                "ok": true,
                "account_id": "team",
                "devices": [
                    {"device_id": "pc", "name": "Desktop", "platform": "windows",
                     "last_seen_at": 1700000000000, "presence": "online"}
                ],
                "agents": [
                    {"agent_id": "lead", "name": "Lead", "role": "lead", "status": "unknown",
                     "parent_agent_id": null, "device_id": null, "current_task_id": null},
                    {"agent_id": "child", "name": "Child", "role": "subagent", "status": "waiting",
                     "parent_agent_id": "worker", "device_id": "pc", "current_task_id": "child-task",
                     "parent_task_id": "task", "temporary": true}
                ],
                "future_field": {}
            }
            """.trimIndent(),
        )

        assertEquals("team", roster.accountId)
        assertEquals(1_700_000_000_000L, roster.devices.single().lastSeenAt)
        assertEquals(WireAgentRole.LEAD, roster.agents.first().role)
        assertNull(roster.agents.first().deviceId)
        assertEquals(WireAgentStatus.WAITING, roster.agents.last().status)
        assertEquals("task", roster.agents.last().parentTaskId)
        assertTrue(roster.agents.last().temporary == true)
    }

    @Test
    fun rejectsMissingRequiredFields() {
        assertThrows(SerializationException::class.java) {
            json.decodeFromString<WireRoster>("""{"ok":true,"agents":[],"devices":[]}""")
        }
    }
}
