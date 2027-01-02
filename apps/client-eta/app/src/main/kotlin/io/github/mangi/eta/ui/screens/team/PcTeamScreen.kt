package io.github.mangi.eta.ui.screens.team

import android.os.Build
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import io.github.mangi.eta.R
import io.github.mangi.eta.team.TeamApi
import io.github.mangi.eta.team.TeamApiError
import io.github.mangi.eta.team.TeamLocalState
import io.github.mangi.eta.team.TeamPendingRequest
import io.github.mangi.eta.team.TeamSessionSync
import io.github.mangi.eta.team.TeamStore
import io.github.mangi.eta.team.WireAssignment
import io.github.mangi.eta.team.WireRoster
import io.github.mangi.eta.team.objects
import io.github.mangi.eta.team.text
import io.github.mangi.eta.ui.components.ScaffoldPage
import io.github.mangi.eta.ui.components.SettingsTextField
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import top.yukonga.miuix.kmp.basic.Card
import top.yukonga.miuix.kmp.basic.SmallTitle
import top.yukonga.miuix.kmp.basic.Text
import top.yukonga.miuix.kmp.basic.TextButton
import top.yukonga.miuix.kmp.preference.ArrowPreference
import top.yukonga.miuix.kmp.preference.SwitchPreference
import top.yukonga.miuix.kmp.theme.MiuixTheme

private enum class TeamPage(val title: Int) {
    Chat(R.string.team_chat),
    Members(R.string.team_members),
    Tasks(R.string.team_tasks),
    Sessions(R.string.team_sessions),
    Connection(R.string.team_connection),
}

@Composable
internal fun PcTeamScreen(onBack: () -> Unit) {
    val context = LocalContext.current.applicationContext
    val api = remember(context) { TeamApi(context) }
    val store = remember(context) { TeamStore(context) }
    val sessionSync = remember(context, api) { TeamSessionSync(context, api) }
    val scope = rememberCoroutineScope()
    val state = remember { TeamScreenState() }
    var page by rememberSaveable { mutableStateOf(TeamPage.Chat.name) }
    var address by rememberSaveable { mutableStateOf("") }
    var name by rememberSaveable { mutableStateOf(Build.MODEL) }
    var code by remember { mutableStateOf("") }
    var draft by remember { mutableStateOf("") }
    var answer by remember { mutableStateOf("") }
    var swarm by rememberSaveable { mutableStateOf(false) }
    fun run(action: suspend () -> Unit) {
        if (state.busy) return
        state.busy = true
        scope.launch { state.perform(action) }
    }

    LaunchedEffect(store) {
        state.busy = true
        state.perform {
            state.local = withContext(Dispatchers.IO) { store.read() }
            state.refresh(api, TeamPage.valueOf(page))
        }
    }

    val local = state.local
    val activePage = if (local == null) TeamPage.Connection else TeamPage.valueOf(page)
    ScaffoldPage(title = stringResource(R.string.team_title), onBack = onBack) {
        state.error?.let { error ->
            item(key = "team_error") { TeamCard { Text(stringResource(error)) } }
        }
        if (state.busy) {
            item(key = "team_busy") { TeamCard { Text(stringResource(R.string.team_working)) } }
        }
        if (local != null) {
            item(key = "team_navigation") {
                TeamCard {
                    TeamPage.entries.filterNot { it == activePage }.forEach { target ->
                        ArrowPreference(
                            title = stringResource(target.title),
                            enabled = !state.busy,
                            onClick = {
                                page = target.name
                                run { state.refresh(api, target) }
                            },
                        )
                    }
                }
            }
            item(key = "team_section") {
                SmallTitle(stringResource(activePage.title))
            }
            if (activePage != TeamPage.Connection) {
                item(key = "team_refresh") {
                    TeamCard {
                        TextButton(
                            text = stringResource(R.string.team_refresh),
                            enabled = !state.busy,
                            onClick = { run { state.refresh(api, activePage) } },
                        )
                    }
                }
            }
        }

        when (activePage) {
            TeamPage.Connection -> item(key = "team_pair") {
                TeamCard {
                    if (local == null) {
                        Text(stringResource(R.string.team_pair_instructions))
                        SettingsTextField(stringResource(R.string.team_address), address, enabled = !state.busy) { address = it }
                        SettingsTextField(stringResource(R.string.team_device_name), name, enabled = !state.busy) { name = it }
                        SettingsTextField(stringResource(R.string.team_pair_code), code, secret = true, enabled = !state.busy) { code = it }
                        TextButton(
                            text = stringResource(R.string.team_pair),
                            enabled = !state.busy && address.isNotBlank() && name.isNotBlank() && code.isNotBlank(),
                            onClick = {
                                run {
                                    val connection = api.pair(address, name, code)
                                    val next = TeamLocalState(connection)
                                    withContext(Dispatchers.IO) { store.write(next) }
                                    code = ""
                                    state.local = next
                                    page = TeamPage.Chat.name
                                    state.refresh(api, TeamPage.Chat)
                                }
                            },
                        )
                    } else {
                        Text(local.connection.address)
                        if (state.confirmForget) {
                            Text(stringResource(R.string.team_forget_explanation))
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                TextButton(
                                    text = stringResource(R.string.team_cancel),
                                    onClick = { state.confirmForget = false },
                                )
                                TextButton(
                                    text = stringResource(R.string.team_forget),
                                    enabled = !state.busy,
                                    onClick = {
                                        run {
                                            withContext(Dispatchers.IO) { store.clear() }
                                            state.reset()
                                            draft = ""
                                            answer = ""
                                        }
                                    },
                                )
                            }
                        } else {
                            TextButton(
                                text = stringResource(R.string.team_forget),
                                enabled = !state.busy,
                                onClick = { state.confirmForget = true },
                            )
                        }
                    }
                }
            }
            TeamPage.Chat -> {
                if (local == null) return@ScaffoldPage
                val selected = state.requests.firstOrNull { it.text("request_id") == state.selectedRequest }
                if (selected == null) {
                    item(key = "team_compose") {
                        TeamCard {
                            val pending = local.pending
                            if (pending != null) {
                                Text(stringResource(R.string.team_pending))
                                Text(pending.message)
                            } else {
                                SwitchPreference(
                                    title = stringResource(R.string.team_swarm),
                                    summary = stringResource(if (swarm) R.string.team_swarm_hint else R.string.team_captain_hint),
                                    checked = swarm,
                                    enabled = !state.busy,
                                    onCheckedChange = { swarm = it },
                                )
                                SettingsTextField(
                                    stringResource(R.string.team_message), draft, singleLine = false, enabled = !state.busy,
                                ) { draft = it }
                            }
                            TextButton(
                                text = stringResource(if (pending == null) R.string.team_send else R.string.team_retry),
                                enabled = !state.busy && (pending != null || draft.isNotBlank()),
                                onClick = {
                                    val request = pending ?: TeamPendingRequest.create(draft.trim(), if (swarm) "swarm" else "captain")
                                    run {
                                        val saved = local.copy(pending = request)
                                        withContext(Dispatchers.IO) { store.write(saved) }
                                        state.local = saved
                                        draft = ""
                                        api.submit(local.connection, request)
                                        val sent = local.copy(pending = null)
                                        withContext(Dispatchers.IO) { store.write(sent) }
                                        state.local = sent
                                        state.refresh(api, TeamPage.Chat)
                                        state.selectedRequest = request.id
                                    }
                                },
                            )
                        }
                    }
                    items(state.requests, key = { "request-" + it.getString("request_id") }) { request ->
                        TeamCard {
                            ArrowPreference(
                                title = request.text("message").orEmpty(),
                                summary = requestStatus(request.text("status")),
                                onClick = {
                                    answer = ""
                                    state.selectedRequest = request.getString("request_id")
                                },
                            )
                        }
                    }
                    if (state.requestCursor != null) {
                        item(key = "team_more_requests") {
                            TeamCard {
                                TextButton(
                                    text = stringResource(R.string.team_load_more),
                                    enabled = !state.busy,
                                    onClick = { run { state.loadRequests(api, append = true) } },
                                )
                            }
                        }
                    }
                } else {
                    item(key = "team_thread") {
                        TeamCard {
                            TextButton(
                                text = stringResource(R.string.team_all_requests),
                                onClick = { state.selectedRequest = null },
                            )
                            TeamInfo(stringResource(R.string.team_message), selected.text("message"))
                            Text(requestStatus(selected.text("status")))
                            selected.objects("clarifications").forEach { clarification ->
                                TeamInfo(stringResource(R.string.team_question), clarification.text("question"))
                                clarification.text("answer")?.let { TeamInfo(stringResource(R.string.team_answer), it) }
                            }
                            selected.text("result")?.let { TeamInfo(stringResource(R.string.team_reply), it) }
                            val question = selected.objects("clarifications").lastOrNull()?.takeIf { it.isNull("answer") }
                            if (question != null && selected.text("status") == "needs_clarification") {
                                SettingsTextField(stringResource(R.string.team_answer), answer, singleLine = false, enabled = !state.busy) { answer = it }
                                TextButton(
                                    text = stringResource(R.string.team_send),
                                    enabled = !state.busy && answer.isNotBlank(),
                                    onClick = {
                                        run {
                                            api.answer(local.connection, selected.getString("request_id"), question.getString("clarification_id"), answer.trim())
                                            answer = ""
                                            state.refresh(api, TeamPage.Chat)
                                        }
                                    },
                                )
                            }
                        }
                    }
                }
            }
            TeamPage.Members -> {
                val agents = state.roster?.agents.orEmpty()
                val devices = state.roster?.devices.orEmpty()
                items(agents, key = { "agent-${it.agentId}" }) { agent ->
                    val device = devices.firstOrNull { it.deviceId == agent.deviceId }
                    val parent = agents.firstOrNull { it.agentId == agent.parentAgentId }
                    TeamCard {
                        TeamInfo(
                            agent.name,
                            summary(agent.role.wireValue, agent.status.wireValue, device?.name, parent?.name, agent.currentTaskId),
                        )
                    }
                }
                items(devices, key = { "device-${it.deviceId}" }) { device ->
                    TeamCard { TeamInfo(device.name, summary(device.platform, device.presence.wireValue)) }
                }
                if (state.roster != null && agents.isEmpty() && devices.isEmpty()) teamEmpty(R.string.team_empty)
            }
            TeamPage.Tasks -> {
                items(state.tasks, key = { "task-${it.taskId}" }) { assignment ->
                    TeamCard { TeamInfo(assignment.task.title, assignment.state.wireValue) }
                }
                if (state.loaded == TeamPage.Tasks && state.tasks.isEmpty()) teamEmpty(R.string.team_no_tasks)
            }
            TeamPage.Sessions -> {
                if (local == null) return@ScaffoldPage
                item(key = "team_sync_eta") {
                    TeamCard {
                        Text(stringResource(R.string.team_sync_explanation))
                        TextButton(
                            text = stringResource(R.string.team_sync_eta),
                            enabled = !state.busy,
                            onClick = {
                                run {
                                    state.syncedSessions = sessionSync.sync(local.connection)
                                    state.refresh(api, TeamPage.Sessions)
                                }
                            },
                        )
                        state.syncedSessions?.let { Text(stringResource(R.string.team_sync_result, it)) }
                    }
                }
                teamRows("session", state.sessions.values.toList().asReversed(), "id", "source_session_id") { record ->
                    val deviceId = record.text("device_id")
                    summary(record.text("source"), state.roster?.devices
                        ?.firstOrNull { it.deviceId == deviceId }?.name ?: deviceId)
                }
                if (state.moreSessions) {
                    item(key = "team_more_sessions") {
                        TeamCard {
                            TextButton(
                                text = stringResource(R.string.team_load_more),
                                enabled = !state.busy,
                                onClick = { run { state.loadSessions(api, append = true) } },
                            )
                        }
                    }
                } else if (state.loaded == TeamPage.Sessions && state.sessions.isEmpty()) teamEmpty(R.string.team_no_sessions)
            }
        }
    }
}

private class TeamScreenState {
    var local by mutableStateOf<TeamLocalState?>(null)
    var busy by mutableStateOf(false)
    var error by mutableStateOf<Int?>(null)
    var loaded by mutableStateOf<TeamPage?>(null)
    var confirmForget by mutableStateOf(false)
    var roster by mutableStateOf<WireRoster?>(null)
    var requests by mutableStateOf<List<JSONObject>>(emptyList())
    var selectedRequest by mutableStateOf<String?>(null)
    var requestCursor by mutableStateOf<String?>(null)
    var tasks by mutableStateOf<List<WireAssignment>>(emptyList())
    var sessions by mutableStateOf<Map<String, JSONObject>>(emptyMap())
    var syncedSessions by mutableStateOf<Int?>(null)
    var moreSessions by mutableStateOf(false)
    private var sessionCursor = 0L

    suspend fun perform(action: suspend () -> Unit) {
        error = null
        try {
            action()
        } catch (failure: CancellationException) {
            throw failure
        } catch (failure: TeamApiError) {
            error = when {
                failure.reason in setOf("PAIRING_REJECTED", "PAIR_CODE_INVALID") -> R.string.team_invalid_code
                failure.status == 401 || failure.status == 403 -> R.string.team_unauthorized
                else -> R.string.team_server_error
            }
        } catch (_: IllegalArgumentException) {
            error = R.string.team_invalid_input
        } catch (_: Exception) {
            error = R.string.team_failed
        } finally {
            busy = false
        }
    }

    suspend fun refresh(api: TeamApi, page: TeamPage) {
        val connection = local?.connection ?: return
        if (page == TeamPage.Connection) return
        api.heartbeat(connection)
        when (page) {
            TeamPage.Chat -> loadRequests(api, append = false)
            TeamPage.Members -> roster = api.roster(connection)
            TeamPage.Tasks -> tasks = api.tasks(connection)
            TeamPage.Sessions -> {
                roster = api.roster(connection)
                loadSessions(api, append = false)
            }
            TeamPage.Connection -> Unit
        }
        loaded = page
    }

    suspend fun loadRequests(api: TeamApi, append: Boolean) {
        val connection = local?.connection ?: return
        val response = api.customerRequests(connection, if (append) requestCursor else null)
        val incoming = response.objects("requests")
        if (append) {
            requests = (requests + incoming).distinctBy { it.getString("request_id") }
            requestCursor = response.text("next_cursor")
        } else {
            if (requests.isEmpty()) requestCursor = response.text("next_cursor")
            requests = (incoming + requests).distinctBy { it.getString("request_id") }
            val selected = selectedRequest
            if (selected != null && incoming.none { it.text("request_id") == selected }) {
                val response = api.customerRequest(connection, selected)
                val detail = response.optJSONObject("request") ?: response
                requests = requests.map { if (it.text("request_id") == selected) detail else it }
            }
        }
    }

    suspend fun loadSessions(api: TeamApi, append: Boolean) {
        val connection = local?.connection ?: return
        val response = api.sessionChanges(connection, if (append) sessionCursor else 0)
        val records = if (append) sessions.toMutableMap() else linkedMapOf()
        response.objects("changes").forEach { change ->
            val record = change.getJSONObject("record")
            val id = record.getString("id")
            if (record.optBoolean("deleted")) records.remove(id) else records[id] = record
        }
        sessions = records
        sessionCursor = response.getLong("cursor")
        moreSessions = response.optBoolean("has_more")
    }

    fun reset() {
        local = null
        loaded = null
        confirmForget = false
        roster = null
        requests = emptyList()
        selectedRequest = null
        requestCursor = null
        tasks = emptyList()
        sessions = emptyMap()
        syncedSessions = null
        moreSessions = false
        sessionCursor = 0
    }
}

private fun LazyListScope.teamRows(
    group: String,
    rows: List<JSONObject>,
    idKey: String,
    titleKey: String,
    title: (JSONObject) -> String? = { it.text(titleKey) },
    describe: (JSONObject) -> String?,
) {
    items(rows, key = { "$group-${it.getString(idKey)}" }) { entry ->
        TeamCard { TeamInfo(title(entry) ?: entry.getString(idKey), describe(entry)) }
    }
}

private fun LazyListScope.teamEmpty(message: Int) {
    item(key = "team_empty") { TeamCard { Text(stringResource(message)) } }
}

@Composable
private fun TeamCard(content: @Composable () -> Unit) {
    Card(modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp)) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            content()
        }
    }
}

@Composable
private fun TeamInfo(title: String, summary: String?) {
    Text(title, style = MiuixTheme.textStyles.body1)
    if (!summary.isNullOrBlank()) {
        Text(summary, style = MiuixTheme.textStyles.body2, color = MiuixTheme.colorScheme.onSurfaceVariantSummary)
    }
}

private fun summary(vararg values: String?): String = values.filterNotNull().filter(String::isNotBlank).joinToString(" · ")

@Composable
private fun requestStatus(status: String?): String = stringResource(
    when (status) {
        "received" -> R.string.team_status_received
        "needs_clarification" -> R.string.team_status_question
        "in_progress" -> R.string.team_status_active
        "completed" -> R.string.team_status_complete
        "canceled" -> R.string.team_status_canceled
        else -> R.string.team_status_unknown
    },
)
