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

    @Test
    fun readsAssignedTasksWithOmittedDefaultsAndNullableLease() {
        val response = """
            {"ok":true,"assignments":[{"task_id":"task","agent_id":"worker","device_id":"pc",
                "runtime":"codex","state":"assigned","evidence_id":null,
                "task":{"task_id":"task","title":"Check","brief":"Run the check","acceptance":"Report",
                    "lifecycle":"open","created_by":"lead","created_at":1000,"updated_at":2000,
                    "version":1,"revision":1,"ready":true,"lease_owner":null,"lease_until":100000,
                    "lease_start_sec":1,"blockedBy":["prior"]}}]}
        """.trimIndent()
        val task = json.decodeFromString<WireWorkerAssignments>(response).assignments.single()

        assertEquals(WireAssignmentState.ASSIGNED, task.state)
        assertEquals(WireCollaborationMode.CAPTAIN, task.collaborationMode)
        assertNull(task.evidenceId)
        assertNull(task.task.leaseOwner)
        assertEquals(100_000L, task.task.leaseUntil)
        assertEquals(1L, task.task.leaseStartSec)
        assertEquals(listOf("prior"), task.task.blockedBy)
        assertEquals(emptyList<String>(), task.task.writeScopes)
        assertThrows(SerializationException::class.java) {
            json.decodeFromString<WireWorkerAssignments>(response.replace("\"runtime\":\"codex\"", "\"runtime\":{}"))
        }
    }
}
