"use strict";

const pageNames = ["customer", "team", "tasks", "sessions", "settings"];
const navigation = Array.from(document.querySelectorAll(".nav-button"));
const views = pageNames.map(name => document.getElementById(name + "-view"));
const mounts = pageNames.map(name => document.getElementById(name + "-content"));
const pageTitle = document.getElementById("page-title");
const serviceStatus = document.getElementById("service-status");
const mobileServiceStatus = document.getElementById("mobile-service-status");
const statusDot = document.getElementById("sidebar-status-dot");
const dialog = document.getElementById("dialog");
const dialogTitle = document.getElementById("dialog-title");
const dialogBody = document.getElementById("dialog-body");
const theme = document.getElementById("theme");
const chatHistory = document.getElementById("customer-history");
const chatThreads = document.getElementById("customer-threads");
const chatControls = document.getElementById("customer-controls");
const chatTitle = document.getElementById("customer-thread-title");
const chatThreadMode = document.getElementById("customer-thread-mode");
const chatTranscript = mounts[0];
const chatStatus = document.getElementById("customer-status");
const chatComposer = document.getElementById("customer-composer");
const chatInput = document.getElementById("customer-message");
const chatMode = document.getElementById("customer-mode");
const chatModeControl = document.getElementById("customer-mode-control");
const chatModeDescription = document.getElementById("customer-mode-description");
const chatSend = document.getElementById("customer-send");
const chatNew = document.getElementById("customer-new");
const chatHistoryToggle = document.getElementById("customer-history-toggle");
const teamModes = {
  captain: {label: "队长模式", description: "队长派活，子代理只与队长沟通"},
  swarm: {label: "蜂群模式", description: "子代理可以直接沟通和协作"}
};
const requestStatuses = {
  received: "已收件",
  needs_clarification: "等待补充信息",
  in_progress: "处理中",
  completed: "已收到结果",
  canceled: "已取消"
};
const messageTime = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit"
});
const maxDateMillis = 8.64e15;

let pageIndex = 0;
let activeDialogId = null;
let returnFocus = null;
let contentSnapshot = "";
let dialogSnapshot = "";
let composing = false;
let ready = false;
let stateTimer;
let chatState;
let activeChatId = null;
let pendingChat = null;
let chatSequence = 0;
let chatActiveDraft = null;
const chatDrafts = new Map();
let chatRenderedThread;
let chatRenderedTurns = "";

const windowsBridge = window.chrome?.webview;
const androidBridge = window.agentsPcTeamNative;

function send(type, data = {}) {
  const message = JSON.stringify({type, ...data});
  if (windowsBridge) windowsBridge.postMessage(message);
  else if (androidBridge) androidBridge.postMessage(message);
}

function element(tag, style = "", label) {
  const node = document.createElement(tag);
  if (style) node.className = style;
  if (typeof label === "string") node.textContent = label;
  return node;
}

function bind(node, state, action) {
  node.dataset.key = state.id;
  node.dataset.control = state.id;
  node.dataset.action = action;
  node.disabled = state.enabled === false;
  return node;
}

function renderField(state) {
  const field = bind(element(state.type), state, state.type);
  field.id = "control-" + state.id;
  if (state.label) field.setAttribute("aria-label", state.label);
  if (state.type === "select") {
    for (const [index, label] of state.options.entries()) {
      field.append(new Option(label, String(index), false, index === state.selected));
    }
    field.selectedIndex = state.selected;
    return field;
  }

  field.readOnly = state.readOnly;
  field.placeholder = state.placeholder || "";
  if (state.type === "input") {
    field.type = state.password ? "password" : "text";
    if (state.maxLength > 0) field.maxLength = state.maxLength;
    if (state.password) {
      field.autocomplete = "off";
      field.dataset.hasValue = String(state.hasValue);
      if (state.hasValue) field.placeholder = "已设置，输入可替换";
    }
  } else {
    field.rows = state.readOnly ? 7 : 3;
  }
  if (!state.password) field.value = state.value;
  if (state.password && !state.readOnly) {
    const wrapper = element("div", "password-field");
    wrapper.dataset.key = "password-" + state.id;
    const clear = bind(element("button", "button button-quiet", "清除"), state, "clear");
    clear.dataset.key = "clear-" + state.id;
    clear.type = "button";
    clear.hidden = !state.hasValue;
    wrapper.append(field, clear);
    return wrapper;
  }
  return field;
}

function renderForm(state) {
  const form = element("div", "content-form");
  for (const {label, field} of state.rows) {
    const rendered = renderNode(field);
    if (label.type && label.type !== "label") {
      const actions = element("div", "content-row");
      const left = renderNode(label);
      if (left) actions.append(left);
      if (rendered) actions.append(rendered);
      form.append(actions);
      continue;
    }
    if (!rendered) continue;
    const group = element("div", "form-field");
    if (field.id) group.dataset.key = "field-" + field.id;
    if (label.text) {
      const associatedLabel = element(field.id ? "label" : "span", "", label.text);
      if (field.id) associatedLabel.htmlFor = "control-" + field.id;
      group.append(associatedLabel);
    }
    group.append(rendered);
    form.append(group);
  }
  return form;
}

function renderTreeRows(state, rows, root = false) {
  const list = element("ul");
  for (const row of rows) {
    const item = element("li");
    item.dataset.key = row.id;
    const title = row.cells.filter(Boolean).join(" · ");
    const group = root && row.id.startsWith("/");
    if (group) {
      item.append(element("h3", "roster-heading", title));
      if (!row.children.length) item.append(element("p", "muted roster-empty", "暂无记录"));
    } else {
      const button = bind(element("button", "tree-item", title), state, "tree");
      button.type = "button";
      button.dataset.row = row.id;
      button.setAttribute("aria-pressed", String(row.selected));
      item.append(button);
    }
    if (row.children.length) item.append(renderTreeRows(state, row.children));
    list.append(item);
  }
  return list;
}

function renderNode(state) {
  switch (state.type) {
    case "label": {
      const heading = state.name === "cardTitle" || state.name === "pageTitle";
      const label = element(heading ? "h3" : "p", "content-label", state.text);
      if (state.name === "muted") label.classList.add("muted");
      if (heading) label.classList.add("cardTitle");
      if (state.tone) label.dataset.tone = state.tone;
      if (state.status) label.dataset.status = state.status;
      return label;
    }
    case "input":
    case "textarea":
    case "select":
      return renderField(state);
    case "button": {
      const appearance = state.danger ? "danger" : state.primary ? "primary" : "secondary";
      const button = bind(element("button", "button button-" + appearance, state.text), state, "click");
      button.type = "button";
      if (state.checkable) button.setAttribute("aria-pressed", String(state.checked));
      return button;
    }
    case "check": {
      const label = element("label", "check-field");
      label.dataset.key = "check-" + state.id;
      const input = bind(element("input"), state, "check");
      input.type = "checkbox";
      input.checked = state.checked;
      label.append(input, element("span", "", state.text));
      return label;
    }
    case "form":
      return renderForm(state);
    case "tree": {
      const tree = element("section", "panel team-roster");
      tree.dataset.key = "tree-" + state.id;
      tree.setAttribute("aria-label", "团队成员和设备");
      tree.append(renderTreeRows(state, state.rows, true));
      return tree;
    }
    case "row":
    case "stack":
    case "items":
    case "card": {
      const wrapper = element(state.type === "card" ? "article" : "div", "content-" + state.type);
      if (state.type === "card") wrapper.classList.add("card");
      if (state.type === "items") wrapper.classList.add("record-list");
      if (state.role === "sessionPager") wrapper.classList.add("pager");
      appendNodes(wrapper, state.children, state.type !== "row");
      return wrapper;
    }
    default:
      return null;
  }
}

function appendNodes(container, states, groupButtons = true) {
  let actions;
  for (const state of states) {
    const node = renderNode(state);
    if (!node) continue;
    if (groupButtons && state.type === "button") {
      if (!actions) {
        actions = element("div", "actions content-actions");
        container.append(actions);
      }
      actions.append(node);
      continue;
    }
    actions = null;
    if (container.dataset.settings !== undefined && state.label && state.id) {
      const group = element("div", "form-field");
      group.dataset.key = "setting-" + state.id;
      const label = element("label", "", state.label);
      label.htmlFor = "control-" + state.id;
      group.append(label, node);
      container.append(group);
    } else {
      container.append(node);
    }
  }
}

function nodeKey(node) {
  return node.nodeType === Node.ELEMENT_NODE ? node.dataset.key : undefined;
}

function sameNode(current, next) {
  return current.nodeName === next.nodeName && nodeKey(current) === nodeKey(next);
}

// Keep controls mounted while background updates arrive, including during IME entry.
function updateChildren(parent, draft) {
  let current = parent.firstChild;
  for (const next of Array.from(draft.childNodes)) {
    let match = current;
    while (match && !sameNode(match, next)) match = match.nextSibling;
    if (!match) {
      parent.insertBefore(next, current);
      continue;
    }
    while (current !== match) {
      const following = current.nextSibling;
      current.remove();
      current = following;
    }
    updateNode(match, next);
    current = match.nextSibling;
  }
  while (current) {
    const rest = current.nextSibling;
    current.remove();
    current = rest;
  }
}

function updateNode(current, next) {
  if (current.nodeType === Node.TEXT_NODE) {
    if (current.data !== next.data) current.data = next.data;
    return;
  }
  const selectedIndex = next.selectedIndex;
  for (const attr of Array.from(current.attributes)) {
    if (!next.hasAttribute(attr.name)) current.removeAttribute(attr.name);
  }
  for (const attr of next.attributes) {
    if (current.getAttribute(attr.name) !== attr.value) current.setAttribute(attr.name, attr.value);
  }
  updateChildren(current, next);

  switch (current.tagName) {
    case "INPUT":
      if (current.type === "checkbox") {
        current.checked = next.checked;
        break;
      }
      if (current.type === "password") break;
      // Falls through for editable text inputs.
    case "TEXTAREA":
      if ((current !== document.activeElement || current.readOnly) && current.value !== next.value) {
        current.value = next.value;
      }
      break;
    case "SELECT":
      current.selectedIndex = selectedIndex;
      break;
  }
}

function renderContent(mount, content, settings = false) {
  const draft = element("div");
  if (settings) draft.dataset.settings = "";
  appendNodes(draft, content);
  mount.dataset.loadingLabel = "";
  updateChildren(mount, draft);
}

function threadTitle(thread) {
  return thread.messages[0]?.text.trim().split(/\r?\n/, 1)[0] || "客服对话";
}

function historyOpen(open) {
  chatHistory.parentElement.classList.toggle("history-open", open);
  chatHistoryToggle.setAttribute("aria-expanded", String(open));
}

function renderChatHistory(requests, controls) {
  const historyDraft = element("div");
  for (const request of requests) {
    const button = element("button", "chat-thread");
    button.type = "button";
    button.dataset.key = request.id;
    button.dataset.chatId = request.id;
    const title = threadTitle(request);
    button.title = title;
    if (activeChatId === request.id) button.setAttribute("aria-current", "true");
    button.append(element("strong", "", title));
    const historyDetail = [requestStatuses[request.status], teamModes[request.mode]?.label,
      request.updatedAt > 0 && request.updatedAt <= maxDateMillis ? messageTime.format(request.updatedAt) : null].filter(Boolean).join(" · ");
    if (historyDetail) button.append(element("small", "", historyDetail));
    historyDraft.append(button);
  }
  updateChildren(chatThreads, historyDraft);
  const controlsDraft = element("div");
  for (const control of controls) {
    const button = renderNode(control);
    button.classList.add("button-quiet");
    controlsDraft.append(button);
  }
  updateChildren(chatControls, controlsDraft);
}

function renderChatTranscript(request) {
  const requestId = request?.id || null;
  const changedThread = requestId !== chatRenderedThread;
  const turns = JSON.stringify(request?.messages || []);
  const changedTurns = turns !== chatRenderedTurns;
  const nearEnd = chatTranscript.scrollHeight - chatTranscript.scrollTop - chatTranscript.clientHeight < 80;
  const draft = element("div");
  if (request) {
    const messages = element("div", "chat-turns");
    for (const [index, turn] of request.messages.entries()) {
      const message = element("article", "chat-message");
      message.dataset.key = "turn-" + index;
      message.dataset.speaker = turn.role;
      const author = element("p", "chat-message-author", turn.role === "user" ? "需求方" : "客服");
      if (turn.at > 0 && turn.at <= maxDateMillis) {
        const time = element("time", "", messageTime.format(turn.at));
        time.dateTime = new Date(turn.at).toISOString();
        author.append(time);
      }
      message.append(author);
      message.append(element("p", "chat-message-body", turn.text));
      messages.append(message);
    }
    if (request.status || request.progress) {
      const progress = element("p", "chat-progress cardTitle",
        [requestStatuses[request.status], request.progress].filter(Boolean).join(" · "));
      progress.dataset.key = "progress";
      progress.dataset.status = request.status;
      messages.append(progress);
    }
    if (request.actions.length) {
      const tools = element("div", "actions chat-thread-actions");
      tools.dataset.key = "actions";
      appendNodes(tools, request.actions, false);
      messages.append(tools);
    }
    draft.append(messages);
  } else {
    const empty = element("div", "chat-empty");
    empty.append(element("h3", "", chatState.controls.owner ? "暂无待处理对话" : "你想让团队做什么？"));
    draft.append(empty);
  }
  updateChildren(chatTranscript, draft);
  chatTranscript.dataset.loadingLabel = "";
  if (changedThread || (changedTurns && nearEnd)) chatTranscript.scrollTop = chatTranscript.scrollHeight;
  chatRenderedThread = requestId;
  chatRenderedTurns = turns;
}

function showChatMode() {
  chatModeDescription.textContent = teamModes[chatMode.value].description;
}

function updateChatSend() {
  chatSend.disabled = chatInput.disabled || chatComposer.hidden || !!pendingChat
    || !!chatState?.composer.busy || !chatInput.value.trim();
}

function renderChat() {
  if (!chatState) return;
  const {threads, composer, controls, notice} = chatState;
  const request = threads.find(item => item.id === activeChatId) || (controls.owner ? threads[0] : undefined);
  activeChatId = request?.id || null;
  renderChatHistory(threads, [controls.refresh, controls.role, controls.older].filter(Boolean));
  renderChatTranscript(request);
  chatTitle.textContent = request ? threadTitle(request) : controls.owner ? "客服对话" : "新建对话";
  chatThreadMode.hidden = !request?.mode || !Object.hasOwn(teamModes, request.mode);
  if (!chatThreadMode.hidden) chatThreadMode.textContent = teamModes[request.mode].label;
  chatNew.hidden = !composer.visible;
  chatNew.disabled = !ready;
  const answer = !!request?.pendingReply;
  chatComposer.hidden = !composer.visible || (!!request && !answer);
  chatModeControl.hidden = answer;
  chatInput.placeholder = answer ? "回复客服的补充问题…" : "告诉客服你想完成什么…";
  chatInput.maxLength = answer ? 2000 : 4000;
  const draftKey = answer ? JSON.stringify([request.id, request.clarificationId]) : null;
  if (chatActiveDraft !== draftKey) {
    chatActiveDraft = draftKey;
    chatInput.value = chatDrafts.get(draftKey) || "";
  }
  chatInput.disabled = !composer.enabled;
  chatInput.readOnly = !!pendingChat;
  chatMode.disabled = !composer.enabled || !!pendingChat;
  chatComposer.setAttribute("aria-busy", String(composer.busy || !!pendingChat));
  const message = pendingChat ? "正在发送…" : notice?.text || "";
  chatStatus.hidden = !message;
  chatStatus.textContent = message;
  chatStatus.dataset.tone = notice?.error ? "error" : "";
  updateChatSend();
}

function receiveChat(state) {
  if (!state) return;
  if (chatState && chatState.scope !== state.scope) {
    pendingChat = null;
    activeChatId = null;
    chatDrafts.clear();
    chatInput.value = "";
  }
  if (chatState && chatState.controls.owner !== state.controls.owner) activeChatId = null;
  chatState = state;
  const {submission, selectedId} = state;
  if (pendingChat && submission?.clientId === pendingChat.id) {
    if (submission.success) {
      chatDrafts.delete(pendingChat.draftKey);
      if (chatActiveDraft === pendingChat.draftKey) chatInput.value = "";
      if (pendingChat.draftKey === null && activeChatId === null) activeChatId = selectedId || null;
    }
    pendingChat = null;
  }
  renderChat();
}

chatMode.addEventListener("change", showChatMode);
chatInput.addEventListener("input", () => {
  if (chatInput.value) chatDrafts.set(chatActiveDraft, chatInput.value);
  else chatDrafts.delete(chatActiveDraft);
  updateChatSend();
});
chatInput.addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.shiftKey && !composing && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    if (!chatSend.disabled) chatComposer.requestSubmit();
  }
});
chatComposer.addEventListener("submit", event => {
  event.preventDefault();
  if (chatSend.disabled || pendingChat) return;
  const text = chatInput.value.trim();
  if (!text || text.length > chatInput.maxLength) return;
  const clientId = Date.now().toString(36) + "-" + (++chatSequence);
  pendingChat = {id: clientId, draftKey: chatActiveDraft};
  const thread = chatActiveDraft === null ? null : chatState.threads.find(item => item.id === activeChatId);
  const message = {text, clientId, scope: chatState.scope};
  send("customerSend", thread
    ? {...message, threadId: thread.id, clarificationId: thread.clarificationId}
    : {...message, mode: chatMode.value});
  renderChat();
});
chatNew.addEventListener("click", () => {
  activeChatId = null;
  historyOpen(false);
  renderChat();
  if (!chatInput.disabled) chatInput.focus();
});
chatHistoryToggle.addEventListener("click", () => {
  const open = chatHistoryToggle.getAttribute("aria-expanded") !== "true";
  historyOpen(open);
  if (open) {
    const target = chatThreads.querySelector('[aria-current="true"], .chat-thread') || chatNew;
    if (!target.hidden) target.focus();
  }
});
chatHistory.addEventListener("keydown", event => {
  if (event.key !== "Escape" || chatHistoryToggle.getAttribute("aria-expanded") !== "true") return;
  historyOpen(false);
  chatHistoryToggle.focus();
});
chatThreads.addEventListener("click", event => {
  const thread = event.target.closest("button[data-chat-id]");
  if (!thread) return;
  const wasOpen = chatHistoryToggle.getAttribute("aria-expanded") === "true";
  activeChatId = thread.dataset.chatId;
  historyOpen(false);
  renderChat();
  if (wasOpen) chatTranscript.focus({preventScroll: true});
});

function updateDialog(state) {
  if (!state) {
    if (dialog.open) dialog.close();
    if (activeDialogId !== null) {
      dialogBody.replaceChildren();
      activeDialogId = null;
      dialogSnapshot = "";
      if (returnFocus?.isConnected) returnFocus.focus({preventScroll: true});
      returnFocus = null;
    }
    return;
  }
  const changedDialog = state.id !== activeDialogId;
  if (changedDialog) {
    if (!dialog.open) returnFocus = document.activeElement;
    activeDialogId = state.id;
    dialogBody.replaceChildren();
    dialogSnapshot = "";
  }
  dialogTitle.textContent = state.title;
  const snapshot = JSON.stringify(state.content);
  if (snapshot !== dialogSnapshot) {
    renderContent(dialogBody, state.content);
    dialogSnapshot = snapshot;
  }
  if (!dialog.open) dialog.showModal();
  if (changedDialog) {
    const field = dialogBody.querySelector("input:not([readonly]):enabled, textarea:not([readonly]):enabled, select:enabled");
    (field || document.getElementById("dialog-close")).focus({preventScroll: true});
  }
}

function receive(event) {
  const state = event.data;
  if (!state || !Number.isInteger(state.page) || !views[state.page] || !Array.isArray(state.content)) return;
  ready = true;
  if (pageIndex !== state.page) {
    if (pageIndex !== 0) mounts[pageIndex].replaceChildren();
    else historyOpen(false);
    contentSnapshot = "";
    pageIndex = state.page;
    window.scrollTo(0, 0);
  }
  for (const [index, button] of navigation.entries()) {
    const active = index === pageIndex;
    button.classList.toggle("is-active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
    button.disabled = false;
    views[index].hidden = !active;
  }
  pageTitle.textContent = navigation[pageIndex].textContent.trim();
  const routeLabels = { local: "本机", lan: "局域网直连", public: "配置地址" };
  const route = navigation[pageIndex].dataset.page === "team" && routeLabels[state.connectionRoute];
  const status = route ? `${state.serviceStatus} · ${route}` : state.serviceStatus;
  if (serviceStatus.textContent !== status) {
    serviceStatus.textContent = status;
    mobileServiceStatus.textContent = status;
  }
  statusDot.dataset.state = /失败|不可用|离线|拒绝|无效/.test(state.serviceStatus) ? "error"
    : /已连接|在线|正常/.test(state.serviceStatus) ? "online" : "";
  mobileServiceStatus.dataset.state = statusDot.dataset.state;

  const snapshot = JSON.stringify(pageIndex === 0 ? state.customer : state.content);
  if (snapshot !== contentSnapshot) {
    if (pageIndex === 0) receiveChat(state.customer);
    else renderContent(mounts[pageIndex], state.content, pageIndex === 4);
    contentSnapshot = snapshot;
  }
  updateDialog(state.dialog);
}

for (const [page, button] of navigation.entries()) {
  button.disabled = true;
  button.addEventListener("click", () => send("navigate", {page}));
}

document.addEventListener("click", event => {
  const button = event.target.closest("button[data-control]");
  if (!button) return;
  const id = button.dataset.control;
  if (button.dataset.action === "tree") send("select", {id, row: button.dataset.row});
  else if (button.dataset.action === "clear") {
    document.getElementById("control-" + id).value = "";
    send("change", {id, value: ""});
  } else send("click", {id});
});

function sendInput(field, type) {
  if (field.matches("input[type=text][data-control], input[type=password][data-control], textarea[data-control]")) {
    send(type, {id: field.dataset.control, value: field.value});
  }
}

document.addEventListener("input", event => {
  if (!composing && !event.isComposing) sendInput(event.target, "input");
});

document.addEventListener("compositionstart", () => { composing = true; });
document.addEventListener("compositionend", event => {
  composing = false;
  sendInput(event.target, "input");
});

document.addEventListener("change", event => {
  const control = event.target;
  const id = control.dataset.control;
  if (!id) return;
  if (control.dataset.action === "select") send("change", {id, value: control.selectedIndex});
  else if (control.dataset.action === "check") send("toggle", {id});
  else sendInput(control, "change");
});

document.addEventListener("keydown", event => {
  if (event.key !== "Enter" || composing || event.isComposing) return;
  if (!event.target.matches("input[type=text][data-control], input[type=password][data-control]")) return;
  event.preventDefault();
  sendInput(event.target, "submit");
});

document.addEventListener("focusout", event => {
  if (event.target.matches("input[type=password][data-control]")) event.target.value = "";
});

function closeDialog() {
  if (activeDialogId !== null) send("closeDialog", {id: activeDialogId});
}

document.getElementById("dialog-close").addEventListener("click", closeDialog);
dialog.addEventListener("cancel", event => {
  event.preventDefault();
  closeDialog();
});

function setTheme(value) {
  const mode = ["light", "dark"].includes(value) ? value : "system";
  theme.value = mode;
  document.documentElement.dataset.theme = mode;
}

try {
  setTheme(localStorage.getItem("agents-pc-team-theme"));
} catch {
  setTheme("system");
}
theme.addEventListener("change", () => {
  setTheme(theme.value);
  try {
    localStorage.setItem("agents-pc-team-theme", theme.value);
  } catch {
    // The current window still uses the selected theme.
  }
});

windowsBridge?.addEventListener("message", receive);
window.addEventListener("agents-pc-team-state", receive);
if (windowsBridge || androidBridge) {
  function watchState() {
    window.clearInterval(stateTimer);
    if (document.hidden) return;
    send("getState");
    stateTimer = window.setInterval(() => send("getState"), 250);
  }
  document.addEventListener("visibilitychange", watchState);
  watchState();
  window.setTimeout(() => {
    if (!ready) mounts[0].dataset.loadingLabel = "应用尚未响应，请重新打开窗口。";
  }, 5000);
} else {
  mounts[0].dataset.loadingLabel = "请在 Agents-PC Team 中打开此界面。";
}
