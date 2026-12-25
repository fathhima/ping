import { createChatSocket } from "/socket-client.js";

const form = document.querySelector("#chat-form");
const input = document.querySelector("#message-input");
const sendButton = document.querySelector("#send-button");
const messages = document.querySelector("#messages");
const emptyState = document.querySelector("#empty-state");
const notice = document.querySelector("#notice");
const connection = document.querySelector("#connection");
const connectionText = document.querySelector("#connection-text");
const socket = createChatSocket();
const records = new Map();
const pending = new Map();
let busy = false;
let loading = true;
let queuedEvents = [];
let syncing = false;
let queuedDeltas = [];
let syncGeneration = 0;

function status(text, state = "") {
  connection.className = "connection " + state;
  connectionText.textContent = text;
}
function showNotice(text = "") { notice.textContent = text; }
function updateControls() {
  sendButton.disabled = !socket.connected || busy || loading || !input.value.trim();
  input.setAttribute("aria-busy", String(busy));
}
function scrollToEnd() {
  const area = document.querySelector(".chat-area");
  area.scrollTop = area.scrollHeight;
}
function updateEmpty() { emptyState.hidden = messages.children.length > 0; }
function element(tag, className, text) {
  const item = document.createElement(tag);
  item.className = className;
  if (text !== undefined) item.textContent = text;
  return item;
}
function createMessage(id, role) {
  const article = element("article", "message " + role);
  const avatar = element("div", "avatar", role === "user" ? "Y" : "✳");
  avatar.setAttribute("aria-hidden", "true");
  const body = element("div", "message-body");
  const name = element("div", "message-name", role === "user" ? "You" : "Ping");
  const bubble = element("div", "bubble", "");
  const meta = element("div", "message-meta", "");
  body.append(name, bubble, meta);
  article.append(avatar, body);
  messages.append(article);
  const record = { article, bubble, meta, role, attemptId: null, sequence: 0, status: "", retryable: false };
  records.set(id, record);
  updateEmpty();
  return record;
}
function getRecord(id, role) { return records.get(id) || createMessage(id, role); }
function messageId(message) { return String(message._id); }
function showSaved(message, replace = true) {
  const id = messageId(message);
  if (message.role === "user" && message.clientMessageId && pending.has(message.clientMessageId)) {
    const oldId = pending.get(message.clientMessageId);
    const old = records.get(oldId);
    if (old && !records.has(id)) {
      records.delete(oldId);
      records.set(id, old);
    } else if (old && oldId !== id) {
      old.article.remove();
      records.delete(oldId);
    }
    pending.delete(message.clientMessageId);
  }
  const record = getRecord(id, message.role);
  if (replace) record.bubble.textContent = message.content || (message.status === "generating" ? "Thinking…" : "");
  record.status = message.status;
  record.meta.textContent = message.status === "generating" ? "Thinking…" : message.status === "partial" ? "Response interrupted" : message.status === "failed" ? "Response unavailable" : "";
  return record;
}
function setBusy(value, message = "") {
  busy = value;
  showNotice(message);
  updateControls();
}
function handleStart(data) {
  const record = getRecord(data.messageId, "assistant");
  if (record.attemptId !== data.attemptId) {
    record.attemptId = data.attemptId;
    record.sequence = 0;
    record.bubble.textContent = "Thinking…";
    record.meta.textContent = "Thinking…";
    record.retryable = false;
  }
  record.status = "generating";
  setBusy(true, "Ping is thinking…");
  scrollToEnd();
}
function handleSnapshot(snapshot) {
  if (!snapshot) return;
  const record = getRecord(snapshot.messageId, "assistant");
  if (record.attemptId === snapshot.attemptId && record.status !== "generating") return;
  if (record.attemptId && record.attemptId !== snapshot.attemptId && record.status !== "generating") return;
  if (record.attemptId === snapshot.attemptId && snapshot.sequence < record.sequence) return;
  record.attemptId = snapshot.attemptId;
  record.sequence = snapshot.sequence;
  record.status = "generating";
  record.bubble.textContent = snapshot.text || "Thinking…";
  record.meta.textContent = "Thinking…";
  setBusy(true, "Ping is thinking…");
  scrollToEnd();
}
async function requestSnapshot() {
  if (syncing || !socket.connected) return;
  syncing = true;
  const generation = ++syncGeneration;
  try {
    const snapshot = await socket.emitWithAck("reply:sync");
    if (generation !== syncGeneration || !socket.connected) return;
    if (snapshot) handleSnapshot(snapshot);
    else { queuedDeltas = []; await loadHistory(); }
  } catch {
    queuedDeltas = [];
    if (socket.connected) showNotice("Couldn’t sync the current reply. Reconnecting may help.");
  } finally {
    if (generation === syncGeneration) {
      syncing = false;
      const deltas = queuedDeltas;
      queuedDeltas = [];
      for (const delta of deltas) handleDelta(delta);
    }
  }
}
function handleDelta(data) {
  if (syncing) { queuedDeltas.push(data); return; }
  const record = records.get(data.messageId);
  if (!record || record.attemptId !== data.attemptId || data.sequence > record.sequence + 1) {
    queuedDeltas.push(data);
    void requestSnapshot();
    return;
  }
  if (data.sequence <= record.sequence || record.status !== "generating") return;
  if (record.sequence === 0) record.bubble.textContent = "";
  record.bubble.textContent += data.text;
  record.sequence = data.sequence;
  scrollToEnd();
}
function handleDone(data) {
  const id = messageId(data.message);
  const record = records.get(id);
  if (record?.attemptId && record.attemptId !== data.attemptId) return;
  const saved = showSaved(data.message);
  saved.attemptId = data.attemptId;
  saved.status = "complete";
  setBusy(false);
  scrollToEnd();
}
function handleError(data) {
  const record = getRecord(data.messageId, "assistant");
  if (record.attemptId && record.attemptId !== data.attemptId) return;
  record.attemptId = data.attemptId;
  record.status = "failed";
  if (record.bubble.textContent === "Thinking…") record.bubble.textContent = "";
  const errors = {
    quota: "The assistant has reached its usage limit. Please try again later.",
    timeout: "The response timed out.",
    blocked: "The assistant couldn’t answer that message.",
    input_too_large: "The message is too large for the available context.",
    provider_error: "The assistant couldn’t respond. Please try again later.",
  };
  const text = errors[data.code] || "The response could not be completed.";
  record.meta.textContent = text;
  if (data.retryable) {
    const retry = element("button", "retry", "Try again");
    retry.type = "button";
    retry.addEventListener("click", () => retryReply(data.messageId, retry));
    record.meta.append(" ", retry);
  }
  setBusy(false, text);
}
const handlers = {
  "message:created": (message) => { showSaved(message); scrollToEnd(); },
  "reply:start": handleStart,
  "reply:delta": handleDelta,
  "reply:snapshot": handleSnapshot,
  "reply:done": handleDone,
  "reply:error": handleError,
};
for (const [event, handler] of Object.entries(handlers)) {
  socket.on(event, (data) => {
    if (loading) queuedEvents.push([handler, data]);
    else handler(data);
  });
}
async function loadHistory() {
  let cursor = null;
  const pages = [];
  do {
    const params = new URLSearchParams({ limit: "100" });
    if (cursor) params.set("before", cursor);
    const response = await fetch("/api/messages?" + params, { credentials: "same-origin", cache: "no-store" });
    if (!response.ok) throw new Error("History unavailable");
    const page = await response.json();
    pages.unshift(page.messages);
    cursor = page.nextCursor;
  } while (cursor);
  for (const page of pages) for (const message of page) showSaved(message);
  updateEmpty();
  scrollToEnd();
}
async function synchronize() {
  loading = true;
  updateControls();
  try {
    await loadHistory();
    const events = queuedEvents;
    queuedEvents = [];
    loading = false;
    for (const [handler, data] of events) handler(data);
    await requestSnapshot();
    if (!socket.connected) return;
    status("Connected", "online");
    updateControls();
  } catch {
    loading = false;
    setBusy(false, "Couldn’t load your conversation. Reconnect to try again.");
    status("Connection issue", "offline");
  }
}
socket.on("connect", () => { status("Syncing"); void synchronize(); });
socket.on("disconnect", () => {
  syncGeneration++;
  syncing = false;
  queuedDeltas = [];
  loading = false;
  status("Disconnected", "offline");
  showNotice("Connection lost. Reconnecting…");
  updateControls();
});
socket.on("connect_error", () => { status("Connection issue", "offline"); showNotice("Unable to connect. Please check your connection."); updateControls(); });
async function submitMessage(clientMessageId, text) {
  setBusy(true, "Sending your message…");
  try {
    const reply = await socket.emitWithAck("message:send", { clientMessageId, text });
    if (!reply.ok) {
      const pendingId = pending.get(clientMessageId);
      const record = records.get(pendingId);
      if (record) { record.status = "failed"; record.meta.textContent = reply.message || "Message could not be sent."; }
      setBusy(false, reply.message || "Message could not be sent.");
      return;
    }
    const pendingId = pending.get(clientMessageId);
    const record = records.get(pendingId);
    if (record) record.meta.textContent = "Sent";
    if (["complete", "failed", "partial"].includes(reply.status)) {
      setBusy(false);
      await loadHistory();
    }
  } catch {
    const pendingId = pending.get(clientMessageId);
    const record = records.get(pendingId);
    if (record) {
      record.meta.textContent = "Delivery could not be confirmed. ";
      const button = element("button", "retry", "Try sending again");
      button.type = "button";
      button.addEventListener("click", () => { button.disabled = true; void submitMessage(clientMessageId, text); });
      record.meta.append(button);
    }
    setBusy(false, "Delivery could not be confirmed. You can retry with the same message.");
  }
}
async function retryReply(messageId, button) {
  if (!socket.connected || busy) return;
  button.disabled = true;
  setBusy(true, "Retrying the response…");
  try {
    const reply = await socket.emitWithAck("message:retry", { messageId });
    if (!reply.ok) setBusy(false, reply.message || "Couldn’t retry the response.");
  } catch {
    setBusy(false, "Couldn’t confirm the retry. Reloading history may help.");
  } finally { button.disabled = false; }
}
form.addEventListener("submit", (event) => {
  event.preventDefault();
  const text = input.value.trim();
  if (!text || !socket.connected || busy || loading) return;
  const id = crypto.randomUUID();
  const localId = "pending:" + id;
  const record = createMessage(localId, "user");
  record.bubble.textContent = text;
  record.meta.textContent = "Sending…";
  pending.set(id, localId);
  input.value = "";
  input.style.height = "";
  scrollToEnd();
  void submitMessage(id, text);
});
input.addEventListener("input", () => {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 150) + "px";
  updateControls();
});
input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    form.requestSubmit();
  }
});
for (const suggestion of document.querySelectorAll(".suggestion")) {
  suggestion.addEventListener("click", () => { input.value = suggestion.dataset.prompt; input.dispatchEvent(new Event("input")); input.focus(); });
}
async function initialize() {
  status("Connecting");
  updateControls();
  try {
    await loadHistory();
    socket.connect();
  } catch {
    loading = false;
    status("Connection issue", "offline");
    showNotice("Couldn’t load your conversation. Refresh the page to try again.");
  }
}
void initialize();
