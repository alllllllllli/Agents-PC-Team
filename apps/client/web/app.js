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
const chatSetup = document.getElementById("customer-setup");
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
let setupState;
let setupOpen;
let setupDraft = "";
const setupTurns = [];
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
    if (!setupOpen && activeChatId === request.id) button.setAttribute("aria-current", "true");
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
      const author = element("p", "chat-message-author", turn.role === "user"
        ? (request.assistantName ? "你" : "需求方") : request.assistantName || "客服");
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
    if (request.setupActions) {
      const suggestions = element("div", "setup-suggestions");
      suggestions.setAttribute("aria-label", "配置操作");
      for (const [action, label] of Object.entries(request.setupActions)) {
        const button = element("button", "button button-secondary", label);
        button.dataset.key = action;
        button.dataset.setupAction = action;
        button.type = "button";
        suggestions.append(button);
      }
      messages.append(suggestions);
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

function setupStatusText() {
  const {connection, device, endpoint, platform} = setupState;
  if (connection === "misconfigured") return "请先填写协调服务地址。本机 Windows 可以用 http://127.0.0.1:13090，手机需要可访问的 HTTPS 地址。";
  if (connection === "unreachable") {
    return platform === "android"
      ? "手机连不上协调服务。请确认电脑上的服务已启动，手机填的是同一服务可访问的 HTTPS 地址。"
      : "连不上协调服务。如果服务在这台电脑上，请打开「启动服务端」；如果服务在别处，请核对 HTTPS 地址。";
  }
  if (connection !== "reachable") return "正在检查协调服务连接…";
  const service = `协调服务可访问（${endpoint}）。`;
  if (device === "paired") return service + "这台设备已配对。接下来可以在团队页设置主 Agent 和成员，再到会话页同步索引。";
  if (device === "rejected") return service + "服务拒绝了此设备的凭证。请用新配对码重新配对。";
  if (device === "checking") return service + "正在验证此设备的凭证…";
  if (device === "unverified") return service + "设备凭证暂时无法验证，你可以重新检查。";
  return service + "这台设备还没配对。配对码由服务拥有者生成，在 10 分钟内使用一次。";
}

function setupActions() {
  const actions = {check: "检查连接", settings: "打开连接设置"};
  if (setupState.canLaunchService && setupState.connection === "unreachable") actions.launchService = "启动本机服务";
  if (setupState.connection === "reachable") {
    if (setupState.device === "paired") {
      actions.addMember = "设置团队成员";
      actions.sessions = "打开会话索引";
    } else if (setupState.device !== "checking") {
      actions.pair = "配对此设备";
    }
    if (setupState.platform === "windows") actions.issueCode = "生成配对码";
  }
  return actions;
}

function setupAnswer(text) {
  if (/配对码|密钥|凭证|401|unauthorized|invalid|expired|already used/iu.test(text)) {
    return "拥有者密钥用来签发配对码。使用「启动服务端」启动的服务每次运行都会生成新密钥。请用本次启动窗口中的密钥生成配对码，再把新码填进要配对的设备。每台设备单独签发一个码。";
  }
  if (/安卓|手机|远程|公网|局域网|https|android|frp/iu.test(text)) {
    return "让手机和电脑填写同一个可访问的 HTTPS 协调服务地址。手机上的 127.0.0.1 指向手机自己。电脑上生成一个新配对码，再到手机上配对。";
  }
  if (/会话|索引|同步|codex|opencode|workbuddy|deepseek/iu.test(text)) {
    return "设备配对后，先在来源设备的「会话」页点击「扫描并同步索引」，再在另一台设备点击「更新跨设备索引」。";
  }
  if (/主\s*agent|成员|队长|蜂群|派活|worker|团队/iu.test(text)) {
    return "先在「团队」创建主 Agent，再把固定成员绑定到各自已配对的设备。运行设备 Worker 后，就能在客服对话选择队长或蜂群模式并提交需求。";
  }
  if (/配对/iu.test(text)) return "点击「配对此设备」，填写服务拥有者为这台设备签发的配对码。";
  if (/启动|端口|服务端|服务器/iu.test(text)) return "在服务所在的 Windows 电脑打开「启动服务端」。默认本机地址是 http://127.0.0.1:13090。窗口会显示实际地址和本次启动的拥有者密钥。";
  if (/连接|状态|进度|怎么开始|怎么配置|^开始$|^检查$|health|status/iu.test(text)) {
    send("setupAction", {action: "check"});
    return "我会重新检查当前地址和设备凭证。";
  }
  return "我可以帮你检查服务连接、配对设备、设置主 Agent 和成员，或同步会话索引。你可以直接点击下面的配置操作。";
}

function renderSetup() {
  renderChatTranscript({id: "local-setup", assistantName: "配置助手", actions: [], setupActions: setupActions(), messages: [
    {role: "assistant", text: "我可以带你连接服务、配对设备和设置团队。密钥和配对码请填写在对应的窗口。"},
    ...setupTurns,
    {role: "assistant", text: setupStatusText()}
  ]});
  chatTitle.textContent = "配置助手";
  chatThreadMode.hidden = true;
  chatComposer.hidden = false;
  chatComposer.setAttribute("aria-label", "发送给配置助手");
  chatModeControl.hidden = true;
  chatInput.placeholder = "问我怎么连接、配对或同步…";
  chatInput.maxLength = 600;
  if (chatActiveDraft !== "setup") {
    chatActiveDraft = "setup";
    chatInput.value = setupDraft;
  }
  chatInput.disabled = false;
  chatInput.readOnly = false;
  chatComposer.setAttribute("aria-busy", "false");
  chatStatus.hidden = true;
  updateChatSend();
}

function updateChatSend() {
  if (setupOpen) {
    chatSend.disabled = !chatInput.value.trim();
    return;
  }
  chatSend.disabled = chatInput.disabled || chatComposer.hidden || !!pendingChat
    || !!chatState?.composer.busy || !chatInput.value.trim();
}

function renderChat() {
  if (!chatState) return;
  const {threads, composer, controls, notice} = chatState;
  const request = !setupOpen && (threads.find(item => item.id === activeChatId) || (controls.owner ? threads[0] : undefined));
  if (!setupOpen) activeChatId = request?.id || null;
  renderChatHistory(threads, [controls.refresh, controls.role, controls.older].filter(Boolean));
  chatSetup.hidden = !setupState;
  chatSetup.setAttribute("aria-pressed", String(!!setupOpen));
  chatNew.hidden = !composer.visible;
  chatNew.disabled = !ready;
  if (setupOpen) {
    renderSetup();
    return;
  }
  renderChatTranscript(request);
  chatTitle.textContent = request ? threadTitle(request) : controls.owner ? "客服对话" : "新建对话";
  chatThreadMode.hidden = !request?.mode || !Object.hasOwn(teamModes, request.mode);
  if (!chatThreadMode.hidden) chatThreadMode.textContent = teamModes[request.mode].label;
  const answer = !!request?.pendingReply;
  chatComposer.hidden = !composer.visible || (!!request && !answer);
  chatComposer.setAttribute("aria-label", "发送给客服");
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

function receiveChat(state, setup) {
  if (!state) return;
  if (setup) {
    setupState = setup;
    setupOpen ??= !setup.hasDeviceCredential;
  }
  if (chatState && chatState.scope !== state.scope) {
    pendingChat = null;
    activeChatId = null;
    chatDrafts.clear();
    if (chatActiveDraft !== "setup") chatInput.value = "";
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
  if (setupOpen) setupDraft = chatInput.value;
  else if (chatInput.value) chatDrafts.set(chatActiveDraft, chatInput.value);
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
  if (chatSend.disabled) return;
  const text = chatInput.value.trim();
  if (!text || text.length > chatInput.maxLength) return;
  if (setupOpen) {
    const masked = /[A-Za-z0-9_+/=-]{20,}/.test(text);
    const reply = masked ? "请在对应的密钥或配对码窗口填写这段内容。" : setupAnswer(text);
    setupTurns.push({role: "user", text: masked ? "〔内容已隐藏〕" : text}, {role: "assistant", text: reply});
    if (setupTurns.length > 20) setupTurns.splice(0, 2);
    setupDraft = "";
    chatInput.value = "";
    renderChat();
    return;
  }
  if (pendingChat) return;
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
  setupOpen = false;
  activeChatId = null;
  historyOpen(false);
  renderChat();
  if (!chatInput.disabled) chatInput.focus();
});
chatSetup.addEventListener("click", () => {
  setupOpen = !setupOpen;
  historyOpen(false);
  renderChat();
});
chatTranscript.addEventListener("click", event => {
  const button = event.target.closest("button[data-setup-action]");
  if (!setupOpen || !button || !Object.hasOwn(setupActions(), button.dataset.setupAction)) return;
  send("setupAction", {action: button.dataset.setupAction});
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
  setupOpen = false;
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

  const snapshot = JSON.stringify(pageIndex === 0 ? [state.customer, state.setup] : state.content);
  if (snapshot !== contentSnapshot) {
    if (pageIndex === 0) receiveChat(state.customer, state.setup);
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
