"use strict";

const $ = (id) => document.getElementById(id);
const state = {
  base: "http://127.0.0.1:1234", apiKey: "", online: false, busy: false, abort: null,
  history: [], conversations: [], currentId: null, currentTitle: "New conversation",
  profiles: [], activeProfile: "Local server", temperature: 0.7, maxTokens: 0,
  customInstructions: "", responseDetail: "balanced", autoSpeak: false,
  retryDelay: 5000, lastResponseMs: null, mic: null
};
let toastTimer = null;
let metricsTimer = null;
const transcript = $("transcript");
const messageInput = $("messageInput");

function toast(message) {
  const element = $("toast");
  element.textContent = String(message);
  element.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.remove("show"), 3200);
}
function normalizeBase(value) {
  let url = String(value || "").trim();
  if (!/^https?:\/\//i.test(url)) url = "http://" + url;
  url = url.replace(/^http:\/\/localhost(?=[:/]|$)/i, "http://127.0.0.1");
  return url.replace(/\/$/, "");
}
async function api(path, data, method = "POST") {
  const options = { method, headers: {} };
  if (data !== undefined) {
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(data);
  }
  const response = await fetch(path, options);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.message || payload.error?.message || `HTTP ${response.status}`);
  return payload;
}
function setRobot(mode) {
  ["loginRobot", "mainRobot", "thinkingRobot", "sideRobot"].forEach((id) => {
    const robot = $(id);
    if (!robot) return;
    robot.classList.remove("thinking", "speaking", "error");
    if (mode) robot.classList.add(mode);
  });
}
function setConnection(online) {
  state.online = Boolean(online);
  const label = state.online ? "CONNECTED" : "OFFLINE";
  $("connectionPill").className = "connection-pill " + (state.online ? "online" : "offline");
  $("connectionPill").lastElementChild.textContent = label;
  $("rightStatus").textContent = label;
  $("rightStatus").style.color = state.online ? "var(--green)" : "var(--red)";
}
function statusLogin(message, kind = "") {
  $("loginStatus").textContent = message;
  $("loginStatus").className = "login-status " + kind;
}
function showWorkspace() {
  $("loginScreen").hidden = true;
  $("workspace").hidden = false;
  setConnection(state.online);
  $("serverFooter").textContent = state.activeProfile;
  $("activeProfileLabel").textContent = state.activeProfile;
  renderConversation();
  loadConversationList();
  loadModels();
  loadVoiceStatus();
  refreshMetrics();
  if (metricsTimer) clearInterval(metricsTimer);
  metricsTimer = setInterval(refreshMetrics, 12000);
  messageInput.focus();
}
async function connect() {
  const button = $("connectButton");
  const base = normalizeBase($("serverAddress").value);
  const key = $("apiKey").value.trim();
  button.disabled = true;
  button.textContent = "Checking server…";
  $("loginActions").hidden = true;
  statusLogin("Testing the server and /v1/models compatibility…");
  setRobot("thinking");
  try {
    const result = await api("/api/connect", { base_url: base, api_key: key });
    if (!result.ok) throw new Error(result.message || "The server did not pass the compatibility check.");
    state.base = base;
    state.apiKey = key;
    state.online = true;
    const profiles = await api("/api/config", undefined, "GET").catch(() => ({}));
    state.profiles = profiles.profiles || [];
    const match = state.profiles.find((item) => normalizeBase(item.base_url) === base);
    if (match) {
      state.activeProfile = match.name;
      state.temperature = Number(match.temperature ?? 0.7);
      state.maxTokens = Number(match.max_tokens ?? 0);
      $("profileName").value = match.name;
      $("temperatureInput").value = state.temperature;
      $("maxTokensInput").value = state.maxTokens;
    } else {
      state.activeProfile = "Local server";
    }
    statusLogin(`Connected · ${result.latency_ms ?? "—"} ms`, "ok");
    setRobot("");
    showWorkspace();
  } catch (error) {
    state.base = base;
    state.apiKey = key;
    setConnection(false);
    setRobot("error");
    statusLogin(error.message, "error");
    $("loginActions").hidden = false;
  } finally {
    button.disabled = false;
    button.innerHTML = 'Connect <span aria-hidden="true">↗</span>';
  }
}
$("loginForm").addEventListener("submit", (event) => { event.preventDefault(); connect(); });
$("retryButton").addEventListener("click", connect);
$("continueButton").addEventListener("click", () => {
  state.base = normalizeBase($("serverAddress").value);
  state.apiKey = $("apiKey").value.trim();
  state.online = false;
  showWorkspace();
  setConnection(false);
  toast("Offline mode. Reconnect when your model server is ready.");
  scheduleReconnect();
});

async function postProxy(path, body, signal) {
  const headers = { "Content-Type": "application/json", "X-LM-Target": state.base };
  if (state.apiKey) headers.Authorization = "Bearer " + state.apiKey;
  return fetch("/api/proxy" + path, { method: "POST", headers, body: JSON.stringify(body), signal });
}
async function getProxy(path) {
  const headers = { "X-LM-Target": state.base };
  if (state.apiKey) headers.Authorization = "Bearer " + state.apiKey;
  return fetch("/api/proxy" + path, { headers });
}
async function loadModels() {
  try {
    const response = await getProxy("/v1/models");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const items = (data.data || []).filter((item) => item && typeof item.id === "string");
    const select = $("modelSelect");
    const previous = select.value;
    select.replaceChildren();
    if (!items.length) {
      const option = document.createElement("option");
      option.value = ""; option.textContent = "No models listed"; select.append(option);
      return;
    }
    items.forEach((item) => {
      const option = document.createElement("option");
      option.value = item.id; option.textContent = item.id;
      select.append(option);
    });
    if (items.some((item) => item.id === previous)) select.value = previous;
  } catch (error) {
    $("modelSelect").replaceChildren(new Option("Model unavailable", ""));
    console.warn("Model list check failed:", error.message);
  }
}

function esc(text) {
  return String(text).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}
function markdownToSafeHtml(source) {
  const codeBlocks = [];
  let text = String(source).replace(/```([^\n`]*)\n?([\s\S]*?)```/g, (_match, language, code) => {
    const index = codeBlocks.length;
    codeBlocks.push({ language: language.trim().slice(0, 30), code });
    return `@@LMCHATCODE${index}@@`;
  });
  text = esc(text);
  text = text.replace(/`([^`\n]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>")
    .replace(/^### (.+)$/gm, "<strong>$1</strong>")
    .replace(/^## (.+)$/gm, "<strong>$1</strong>")
    .replace(/^# (.+)$/gm, "<strong>$1</strong>");
  text = text.split(/\n{2,}/).map((part) => {
    const match = part.match(/^@@LMCHATCODE(\d+)@@$/);
    if (match) {
      const item = codeBlocks[Number(match[1])];
      return `<div class="code-wrap"><div class="code-language">${esc(item.language || "CODE")}</div><button class="copy-code" type="button">Copy</button><pre><code>${esc(item.code)}</code></pre></div>`;
    }
    return `<p>${part.replace(/\n/g, "<br>")}</p>`;
  }).join("");
  return text.replace(/@@LMCHATCODE(\d+)@@/g, (_m, index) => {
    const item = codeBlocks[Number(index)];
    return `<div class="code-wrap"><div class="code-language">${esc(item.language || "CODE")}</div><button class="copy-code" type="button">Copy</button><pre><code>${esc(item.code)}</code></pre></div>`;
  });
}
function renderMessage(message, index) {
  const row = document.createElement("article");
  row.className = "message " + message.role;
  const avatar = document.createElement("div");
  avatar.className = "message-avatar";
  avatar.textContent = message.role === "assistant" ? "N" : "YOU";
  const body = document.createElement("div");
  body.className = "message-body";
  body.innerHTML = markdownToSafeHtml(message.content);
  row.append(avatar, body);
  if (message.role === "assistant") {
    const actions = document.createElement("div");
    actions.className = "message-actions";
    const copy = document.createElement("button");
    copy.className = "message-action"; copy.type = "button"; copy.textContent = "Copy response";
    copy.addEventListener("click", () => copyText(message.content));
    const speak = document.createElement("button");
    speak.className = "message-action"; speak.type = "button"; speak.textContent = "Speak";
    speak.addEventListener("click", () => speakText(message.content));
    actions.append(copy, speak);
    body.append(actions);
  }
  body.querySelectorAll(".copy-code").forEach((button) => {
    button.addEventListener("click", () => copyText(button.nextElementSibling?.innerText || ""));
  });
  return row;
}
function renderConversation() {
  transcript.replaceChildren();
  state.history.forEach((message, index) => transcript.append(renderMessage(message, index)));
  const hasMessages = state.history.length > 0;
  $("welcomePanel").hidden = hasMessages;
  transcript.hidden = !hasMessages;
  if (hasMessages) transcript.scrollTop = transcript.scrollHeight;
  $("chatTitle").textContent = state.currentTitle || "New conversation";
}
function createNewConversation() {
  if (state.busy) state.abort?.abort();
  state.history = [];
  state.currentId = null;
  state.currentTitle = "New conversation";
  renderConversation();
  $("runtimeMetrics").textContent = "New conversation";
  messageInput.focus();
}
$("newChatButton").addEventListener("click", createNewConversation);
$("clearChatButton").addEventListener("click", createNewConversation);
$("welcomePanel").querySelectorAll("[data-prompt]").forEach((button) => button.addEventListener("click", () => {
  messageInput.value = button.dataset.prompt;
  resizeInput(); messageInput.focus();
}));

const MODE_GUIDANCE = {
  quick: "Use a direct, concise approach. Answer the request without unnecessary elaboration.",
  guided: "Approach the task carefully. Identify the user's goal and constraints, solve it, then check that the response addresses the request. Give a concise explanation where useful.",
  deep: "Use a thorough problem-solving approach. Break complex work into manageable parts, consider relevant edge cases and alternatives, verify important claims or calculations, and present a well-structured final answer. Do not reveal private internal reasoning; provide conclusions and a concise explanation instead.",
  expert: "Respond with technical precision appropriate to the selected domain profile. State assumptions, account for edge cases, use accurate terminology, and verify the result before answering. Do not expose private internal reasoning."
};
const PROFILE_GUIDANCE = {
  general: "Act as a capable general-purpose assistant.",
  programming: "Programming profile: prioritize correct, runnable code, clear assumptions, error handling, maintainability, security, and tests. Explain important design choices without exposing private chain-of-thought.",
  linux: "Linux troubleshooting profile: establish the system and symptoms, distinguish evidence from hypotheses, prefer reversible commands, explain expected output, and avoid destructive operations unless explicitly justified.",
  math: "Mathematics profile: show the useful solution steps and calculations, check arithmetic and units, and clearly label the final result. Do not invent a derivation.",
  research: "Research profile: distinguish verified facts from uncertainty, avoid unsupported claims, and identify what evidence would be needed to confirm uncertain details.",
  creative: "Creative profile: prioritize originality, coherent style, and the user's constraints. Avoid unnecessary analysis in the final output."
};
function buildSystemPrompt(mode) {
  const options = [];
  options.push("You are NOVA, the assistant inside LM-CHAT.");
  options.push(MODE_GUIDANCE[mode] || MODE_GUIDANCE.guided);
  options.push(PROFILE_GUIDANCE[$("thinkingProfile").value] || PROFILE_GUIDANCE.general);
  const intensity = Number($("thinkingIntensity").value);
  if (intensity === 1) options.push("Keep the reasoning effort focused and efficient; do not overcomplicate the task.");
  if (intensity === 3) options.push("Use extra care with edge cases and verification when the task warrants it. Do not pad the final response.");
  if ($("selfCheck").checked) options.push("Before sending the answer, perform a brief self-check for correctness, omissions, and whether the request was actually fulfilled.");
  if ($("errorDetection").checked) options.push("Check for contradictions, unsupported assumptions, and likely errors. Correct them before responding.");
  if ($("alternatives").checked) options.push("When the task benefits from it, consider at least one alternative approach and explain the trade-off briefly.");
  if ($("explainDecisions").checked) options.push("When useful, include a concise explanation of the approach or key decisions, not private internal reasoning.");
  if ($("factSeparation").checked) options.push("Clearly distinguish established facts from assumptions, estimates, and uncertainty when that distinction matters.");
  if ($("ambiguityDetection").checked) options.push("Notice ambiguous or underspecified requests. Ask a focused clarification when guessing would materially change the answer; otherwise state a reasonable assumption.");
  if ($("contextAnalysis").checked) options.push("Use relevant earlier conversation context and avoid asking the user to repeat details already provided.");
  if ($("mathVerification").checked) options.push("For mathematical work, verify calculations, signs, units, and the final result.");
  if ($("codeReview").checked) options.push("For code-related work, check syntax, edge cases, errors, and security implications where relevant.");
  if ($("uncertaintyDisclosure").checked) options.push("State uncertainty honestly. Do not fabricate facts, capabilities, tests, or sources.");
  if ($("stepByStep").checked) options.push("Show useful, user-facing solution steps when they improve understanding. Do not reveal private internal reasoning.");
  if ($("alternatives").checked) options.push(`When alternatives are useful, provide up to ${Number($("alternativeCount").value)} practical alternatives and explain their trade-offs briefly.`);
  const vocabulary = $("vocabularyLevel").value;
  options.push(`Use ${vocabulary} technical vocabulary, defining specialized terms when needed.`);
  if ($("accuracyPriority").value === "strict") options.push("Use a cautious accuracy-first approach. Do not guess when evidence is inadequate; point out limitations and ask for missing critical information.");
  const detail = $("responseDetail").value;
  if (detail === "short") options.push("Prefer a short answer unless the task requires detail.");
  if (detail === "detailed") options.push("Provide a detailed, well-organized response when useful, without padding.");
  const custom = $("customInstructions").value.trim();
  if (custom) options.push("Additional user instructions:\n" + custom.slice(0, 5000));
  return options.join("\n\n");
}
function extractDelta(chunk) {
  const choice = chunk?.choices?.[0];
  const delta = choice?.delta || {};
  const content = delta.content;
  let text = "";
  if (typeof content === "string") text = content;
  else if (Array.isArray(content)) text = content.map((part) => typeof part === "string" ? part : (part?.text || "")).join("");
  const nativeReasoning = Boolean(delta.reasoning || delta.reasoning_content || delta.thinking);
  return { text, nativeReasoning, done: choice?.finish_reason != null };
}
async function consumeSSE(reader, onChunk) {
  const decoder = new TextDecoder();
  let buffer = "";
  let finished = false;
  const processBlock = (block) => {
    const lines = block.split(/\r?\n/);
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data) continue;
      if (data === "[DONE]") { finished = true; continue; }
      let object;
      try { object = JSON.parse(data); } catch { continue; }
      if (object.error) throw new Error(object.error.message || "The model returned an error.");
      onChunk(extractDelta(object));
    }
  };
  while (!finished) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop() || "";
    blocks.forEach(processBlock);
    if (done) break;
  }
  if (buffer.trim()) processBlock(buffer);
}
function updateGeneration(mode, native = false) {
  $("generationModeLabel").textContent = mode.toUpperCase() + (native ? " · NATIVE SIGNAL" : " · PROMPT GUIDANCE");
  $("generationLabel").textContent = native ? "Model reasoning signal detected" : "NOVA is working";
  $("generationStage").textContent = native ? "Native reasoning event received" : "Processing your request";
  $("generationSubstage").textContent = "Your conversation remains hidden until generation completes.";
}
async function streamModel(messages, body, signal, onEvent) {
  const response = await postProxy("/v1/chat/completions", { ...body, messages }, signal);
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 350);
    throw new Error(`Model API returned HTTP ${response.status}${detail ? ": " + detail : ""}`);
  }
  if (!response.body) throw new Error("The server did not provide a response stream.");
  const reader = response.body.getReader();
  let output = "";
  try {
    await consumeSSE(reader, (part) => { output += part.text; onEvent?.(part); });
  } catch (error) {
    try { await reader.cancel(); } catch { /* Stream already closed. */ }
    throw error;
  }
  return output;
}
async function sendMessage(text) {
  const prompt = String(text || "").trim();
  if (!prompt || state.busy) return;
  if (!state.online) {
    toast("You are offline. Reconnect to your model server first.");
    return;
  }
  state.history.push({ role: "user", content: prompt });
  if (!state.currentTitle || state.currentTitle === "New conversation") state.currentTitle = prompt.slice(0, 62) + (prompt.length > 62 ? "…" : "");
  messageInput.value = "";
  resizeInput();
  $("welcomePanel").hidden = true;
  transcript.hidden = true;
  $("generationPanel").hidden = false;
  state.busy = true;
  state.abort = new AbortController();
  // Persist the user turn before generation so a crash or force-close can recover it.
  await persistCurrentConversation();
  $("sendButton").disabled = true;
  $("stopGenerationButton").disabled = false;
  setRobot("thinking");
  const mode = getModeFromText(prompt);
  updateGeneration(mode, false);
  const started = performance.now();
  let fullResponse = "";
  let failure = "";
  let wasStopped = false;
  let nativeSignal = false;
  const messages = [{ role: "system", content: buildSystemPrompt(mode) }, ...state.history];
  const body = { model: $("modelSelect").value || "local-model", messages, stream: true,
                temperature: state.temperature };
  if (state.maxTokens > 0) body.max_tokens = state.maxTokens;
  try {
    fullResponse = await streamModel(messages, body, state.abort.signal, (part) => {
      if (part.nativeReasoning && !nativeSignal) {
        nativeSignal = true;
        updateGeneration(mode, true);
      }
    });
    const passes = Number($("verificationPasses").value);
    for (let pass = 1; pass <= passes && fullResponse.trim(); pass++) {
      $("generationLabel").textContent = `Quality review · pass ${pass}/${passes}`;
      $("generationStage").textContent = "Reviewing the draft response";
      $("generationSubstage").textContent = "The model is checking the completed draft before it is shown.";
      const reviewMessages = [
        { role: "system", content: "You are a careful answer reviewer. Check the draft for factual errors, contradictions, missing requirements, incorrect calculations, and unsafe or unusable code. Correct genuine issues. Preserve correct material. Return only the revised final answer, not private reasoning or a review transcript. If the draft is already sound, return it with only necessary improvements." },
        ...state.history,
        { role: "assistant", content: fullResponse },
        { role: "user", content: "Review and refine the answer above. Return the final answer only." }
      ];
      const reviewBody = { ...body, messages: reviewMessages };
      const revised = await streamModel(reviewMessages, reviewBody, state.abort.signal, (part) => {
        if (part.nativeReasoning && !nativeSignal) { nativeSignal = true; updateGeneration(mode, true); }
      });
      if (revised.trim()) fullResponse = revised;
    }
  } catch (error) {
    wasStopped = error.name === "AbortError" || state.abort?.signal.aborted;
    if (!wasStopped) failure = error.message || "Unknown model connection error.";
  } finally {
    state.lastResponseMs = Math.round(performance.now() - started);
    state.busy = false;
    state.abort = null;
    $("generationPanel").hidden = true;
    $("sendButton").disabled = false;
    if (failure) {
      setConnection(false);
      setRobot("error");
      $("runtimeMetrics").textContent = "Connection error";
    } else {
      setRobot("success");
      setTimeout(() => { if (!state.busy) setRobot(""); }, 900);
      $("runtimeMetrics").textContent = (wasStopped ? "Stopped" : "Completed") + " · " + state.lastResponseMs + " ms";
    }
  }
  // If Stop is pressed during a second-pass review, retain the already-completed first draft.
  if (fullResponse.trim()) state.history.push({ role: "assistant", content: fullResponse });
  if (failure) state.history.push({ role: "assistant", content: "**Connection error**\n\n" + failure });
  if (wasStopped && !fullResponse.trim()) state.history = state.history.filter((item, index) => !(index === state.history.length - 1 && item.role === "user" && item.content === prompt));
  renderConversation();
  await persistCurrentConversation();
  if (failure) {
    toast(failure);
    scheduleReconnect();
  } else if (!wasStopped && fullResponse.trim() && state.autoSpeak) {
    speakText(fullResponse);
  }
  messageInput.focus();
}
function getModeFromText(prompt) {
  const selection = $("thinkingMode").value;
  if (selection !== "auto") return selection;
  const value = prompt.toLowerCase();
  const complex = prompt.length > 280 || /\b(debug|troubleshoot|compare|analy[sz]e|architecture|implement|algorithm|proof|derive|optimi[sz]e|review|multiple|step.by.step)\b/.test(value) || /```/.test(prompt);
  const moderate = prompt.length > 90 || /\b(explain|why|how does|calculate|write code|plan)\b/.test(value);
  return complex ? "deep" : moderate ? "guided" : "quick";
}
$("composer").addEventListener("submit", (event) => { event.preventDefault(); sendMessage(messageInput.value); });
$("stopGenerationButton").addEventListener("click", () => {
  if (state.abort) {
    $("stopGenerationButton").disabled = true;
    $("generationSubstage").textContent = "Stopping the current generation…";
    state.abort.abort();
  }
});
messageInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault(); $("composer").requestSubmit();
  }
});
messageInput.addEventListener("input", resizeInput);
function resizeInput() {
  messageInput.style.height = "auto";
  messageInput.style.height = Math.min(messageInput.scrollHeight, 160) + "px";
}
$("thinkingMode").addEventListener("change", () => {
  const labels = { auto: "Auto", quick: "Quick", guided: "Guided", deep: "Deep", expert: "Expert" };
  $("thinkingToggle").querySelector("span").textContent = "Thinking: " + labels[$("thinkingMode").value];
  $("thinkingToggle").classList.toggle("active", $("thinkingMode").value !== "quick");
});
$("thinkingToggle").addEventListener("click", () => {
  const order = ["auto", "quick", "guided", "deep", "expert"];
  const index = order.indexOf($("thinkingMode").value);
  $("thinkingMode").value = order[(index + 1) % order.length];
  $("thinkingMode").dispatchEvent(new Event("change"));
  toast("Thinking mode: " + $("thinkingMode").selectedOptions[0].textContent);
});
$("thinkingIntensity").addEventListener("input", () => {
  $("intensityValue").textContent = ["Low", "Medium", "High"][Number($("thinkingIntensity").value) - 1];
});
$("verificationPasses").addEventListener("change", () => { $("verificationCost").textContent = $("verificationPasses").value; });
$("customInstructionsButton").addEventListener("click", () => openDrawer("settingsDrawer"));
$("settingsButton").addEventListener("click", () => openDrawer("settingsDrawer"));
$("reconnectButton").addEventListener("click", reconnectManual);
$("connectionPill").addEventListener("click", reconnectManual);
async function reconnectManual() {
  try {
    const result = await api("/api/connect", { base_url: state.base, api_key: state.apiKey });
    if (!result.ok) throw new Error(result.message);
    setConnection(true); state.retryDelay = 5000; await loadModels();
    $("runtimeMetrics").textContent = `Reconnected · ${result.latency_ms ?? "—"} ms`;
    toast("Model server connected."); setRobot("");
  } catch (error) { setConnection(false); toast(error.message); }
}
let reconnectTimer = null;
function scheduleReconnect() {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  const wait = state.retryDelay;
  $("runtimeMetrics").textContent = `Retrying in ${Math.round(wait / 1000)}s`;
  reconnectTimer = setTimeout(async () => {
    if (state.online || state.busy || $("workspace").hidden) return;
    try {
      const result = await api("/api/connect", { base_url: state.base, api_key: state.apiKey });
      if (!result.ok) throw new Error(result.message);
      setConnection(true); state.retryDelay = 5000; await loadModels();
      $("runtimeMetrics").textContent = "Reconnected"; toast("Model server reconnected.");
    } catch {
      state.retryDelay = Math.min(state.retryDelay * 2, 60000);
      scheduleReconnect();
    }
  }, wait);
}

async function persistCurrentConversation() {
  if (!state.history.length) return;
  try {
    const saved = await api("/api/conversations", {
      id: state.currentId, title: state.currentTitle, messages: state.history
    });
    state.currentId = saved.id;
    loadConversationList();
  } catch (error) { console.warn("Conversation save failed:", error.message); }
}
async function loadConversationList() {
  try {
    const result = await api("/api/conversations", undefined, "GET");
    state.conversations = result.items || [];
    renderConversationList();
  } catch (error) { console.warn("Could not load history:", error.message); }
}
function renderConversationList() {
  const holder = $("conversationList");
  const term = $("conversationSearch").value.toLowerCase().trim();
  const items = state.conversations.filter((item) => String(item.title).toLowerCase().includes(term));
  holder.replaceChildren();
  if (!items.length) {
    const empty = document.createElement("div"); empty.className = "empty-list";
    empty.textContent = term ? "No matching conversations." : "Your conversations will appear here.";
    holder.append(empty); return;
  }
  items.forEach((item) => {
    const row = document.createElement("div"); row.className = "conversation-item" + (item.id === state.currentId ? " active" : "");
    const title = document.createElement("span"); title.className = "title"; title.textContent = item.title || "Untitled conversation";
    title.addEventListener("click", () => openConversation(item.id));
    const remove = document.createElement("button"); remove.className = "delete-conversation"; remove.type = "button"; remove.textContent = "×"; remove.title = "Delete conversation";
    remove.addEventListener("click", async (event) => {
      event.stopPropagation();
      if (!confirm("Delete this saved conversation?")) return;
      await api("/api/conversations/" + encodeURIComponent(item.id), undefined, "DELETE");
      if (state.currentId === item.id) createNewConversation();
      await loadConversationList();
    });
    row.append(title, remove); holder.append(row);
  });
}
async function openConversation(id) {
  try {
    const item = await api("/api/conversations/" + encodeURIComponent(id), undefined, "GET");
    state.currentId = item.id; state.currentTitle = item.title; state.history = item.messages || [];
    renderConversation(); renderConversationList();
    if (window.innerWidth <= 760) $("leftSidebar").classList.remove("open");
  } catch (error) { toast(error.message); }
}
$("conversationSearch").addEventListener("input", renderConversationList);
$("mobileSidebarButton").addEventListener("click", () => {
  $("rightSidebar").classList.remove("mobile-open");
  $("leftSidebar").classList.toggle("open");
});
$("mobileControlsButton").addEventListener("click", () => {
  $("leftSidebar").classList.remove("open");
  $("rightSidebar").classList.toggle("mobile-open");
});

function populateProfileSelect() {
  const select = $("profileSelect");
  if (!select) return;
  select.replaceChildren(new Option("Choose a saved profile…", ""));
  state.profiles.forEach((profile) => select.append(new Option(profile.name, profile.name)));
  select.value = state.profiles.some((item) => item.name === state.activeProfile) ? state.activeProfile : "";
}
$("profileSelect").addEventListener("change", async () => {
  const profile = state.profiles.find((item) => item.name === $("profileSelect").value);
  if (!profile) return;
  try {
    const detail = await api("/api/profiles/" + encodeURIComponent(profile.name), undefined, "GET");
    state.apiKey = detail.api_key || "";
    $("profileApiKey").value = state.apiKey;
  } catch { state.apiKey = ""; }
  $("profileName").value = profile.name;
  $("profileAddress").value = profile.base_url;
  $("temperatureInput").value = profile.temperature ?? 0.7;
  $("maxTokensInput").value = profile.max_tokens ?? 0;
  state.activeProfile = profile.name;
  state.base = normalizeBase(profile.base_url);
  $("serverAddress").value = state.base;
  $("serverFooter").textContent = profile.name;
  $("activeProfileLabel").textContent = profile.name;
  setConnection(false);
  scheduleReconnect();
});
async function saveProfile() {
  const name = $("profileName").value.trim() || "Local server";
  const base = normalizeBase($("profileAddress").value);
  const key = $("profileApiKey").value.trim();
  const result = await api("/api/profiles", { name, base_url: base, api_key: key,
    temperature: Number($("temperatureInput").value), max_tokens: Number($("maxTokensInput").value) });
  state.base = base; state.apiKey = key; state.activeProfile = name;
  state.profiles = state.profiles.filter((item) => item.name !== name);
  state.profiles.push({ name, base_url: base, temperature: Number($("temperatureInput").value), max_tokens: Number($("maxTokensInput").value) });
  populateProfileSelect();
  state.temperature = Number($("temperatureInput").value); state.maxTokens = Number($("maxTokensInput").value);
  $("serverFooter").textContent = name; $("activeProfileLabel").textContent = name;
  toast("Server profile saved. Test the connection to use it.");
  closeDrawers();
  setConnection(false);
  return result;
}
$("saveProfileButton").addEventListener("click", () => saveProfile().catch((error) => toast(error.message)));
$("saveCustomInstructionsButton").addEventListener("click", () => {
  state.customInstructions = $("customInstructions").value.trim();
  localStorage.setItem("lmchat_custom_instructions", state.customInstructions);
  state.responseDetail = $("responseDetail").value;
  localStorage.setItem("lmchat_response_detail", state.responseDetail);
  toast("Response instructions saved on this browser.");
});

function openDrawer(id) {
  ["settingsDrawer", "promptDrawer", "diagnosticsDrawer"].forEach((drawerId) => $(drawerId).hidden = drawerId !== id);
  $("drawerBackdrop").hidden = false;
  if (id === "diagnosticsDrawer") loadDiagnostics();
  if (id === "promptDrawer") loadPrompts();
}
function closeDrawers() {
  ["settingsDrawer", "promptDrawer", "diagnosticsDrawer"].forEach((id) => $(id).hidden = true);
  $("drawerBackdrop").hidden = true;
}
$("drawerBackdrop").addEventListener("click", closeDrawers);
document.querySelectorAll("[data-close-drawer]").forEach((button) => button.addEventListener("click", closeDrawers));
$("promptsButton").addEventListener("click", () => openDrawer("promptDrawer"));
$("diagnosticsButton").addEventListener("click", () => openDrawer("diagnosticsDrawer"));
$("backupButton").addEventListener("click", () => openDrawer("diagnosticsDrawer"));

async function loadPrompts() {
  try {
    const result = await api("/api/prompts", undefined, "GET");
    const holder = $("promptList"); holder.replaceChildren();
    (result.items || []).forEach((item) => {
      const card = document.createElement("div"); card.className = "prompt-entry";
      const name = document.createElement("strong"); name.textContent = item.name;
      const preview = document.createElement("p"); preview.textContent = item.content;
      const use = document.createElement("button"); use.type = "button"; use.textContent = "Use this prompt →";
      use.addEventListener("click", () => { $("customInstructions").value = item.content; state.customInstructions = item.content; closeDrawers(); toast("Prompt loaded into custom instructions."); });
      card.append(name, preview, use); holder.append(card);
    });
  } catch (error) { toast(error.message); }
}
$("addPromptButton").addEventListener("click", async () => {
  try {
    await api("/api/prompts", { name: $("newPromptName").value, content: $("newPromptContent").value });
    $("newPromptName").value = ""; $("newPromptContent").value = "";
    await loadPrompts(); toast("Prompt saved.");
  } catch (error) { toast(error.message); }
});
$("savePromptButton").addEventListener("click", async () => {
  try {
    const content = $("customInstructions").value.trim();
    if (!content) throw new Error("Enter custom instructions first.");
    const name = prompt("Name this prompt:", "My custom prompt");
    if (!name) return;
    await api("/api/prompts", { name, content });
    toast("Saved to prompt library.");
  } catch (error) { toast(error.message); }
});
async function loadDiagnostics() {
  const holder = $("diagnosticsContent"); holder.textContent = "Collecting local diagnostics…";
  try {
    const result = await api("/api/diagnostics", undefined, "GET");
    const lines = [
      ["Application", "LM-CHAT " + result.version], ["Python", result.python],
      ["Current server", state.base], ["Connection", state.online ? "Connected" : "Offline"],
      ["Voice engine", result.voice.available ? result.voice.engine : "Not installed"],
      ["RAM used", result.system.ram_used_mb ? `${result.system.ram_used_mb} / ${result.system.ram_total_mb} MB` : "Unavailable"],
      ["System load", (result.system.load_average || []).join(", ") || "Unavailable"]
    ];
    holder.replaceChildren();
    lines.forEach(([key, value]) => {
      const div = document.createElement("div"); div.className = "diagnostic-line";
      const strong = document.createElement("strong"); strong.textContent = key + ": ";
      div.append(strong, document.createTextNode(value)); holder.append(div);
    });
  } catch (error) { holder.textContent = error.message; }
}
$("refreshDiagnosticsButton").addEventListener("click", loadDiagnostics);
$("downloadBackupButton").addEventListener("click", downloadBackup);
async function downloadBackup() {
  try {
    const response = await fetch("/api/backup", { method: "POST" });
    if (!response.ok) throw new Error("Backup request failed.");
    const blob = await response.blob();
    const anchor = document.createElement("a"); anchor.href = URL.createObjectURL(blob);
    anchor.download = "lm-chat-backup.zip"; anchor.click(); URL.revokeObjectURL(anchor.href);
    toast("Backup downloaded. It contains your local configuration and conversation data.");
  } catch (error) { toast(error.message); }
}
async function exportMarkdown() {
  const text = state.history.map((message) => (message.role === "user" ? "## You" : "## NOVA") + "\n\n" + message.content).join("\n\n");
  downloadBlob(new Blob([text], { type: "text/markdown" }), "lm-chat-conversation.md");
}
function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob); const anchor = document.createElement("a");
  anchor.href = url; anchor.download = name; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$("exportMarkdownButton").addEventListener("click", exportMarkdown);
$("exportJsonButton").addEventListener("click", () => {
  const payload = { title: state.currentTitle, messages: state.history };
  downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }), "lm-chat-conversation.json");
});

async function loadVoiceStatus() {
  try {
    const status = await api("/api/voice/status", undefined, "GET");
    $("voiceAvailability").textContent = status.available ? `Available: ${status.engine}` : (window.speechSynthesis ? "eSpeak NG is not installed; browser speech fallback is available." : status.install_hint);
    $("voiceAvailability").style.color = status.available ? "var(--green)" : "var(--amber)";
    $("voiceToggle").classList.toggle("active", status.available || Boolean(window.speechSynthesis));
  } catch (error) { $("voiceAvailability").textContent = error.message; }
}
async function speakText(text) {
  try {
    const result = await api("/api/voice/speak", {
      text, voice: $("voiceName").value || "en", speed: Number($("voiceSpeed").value),
      pitch: Number($("voicePitch").value), volume: Number($("voiceVolume").value)
    });
    if (!result.ok) throw new Error(result.message);
    setRobot("speaking"); toast("NOVA is speaking."); watchVoice();
  } catch (error) {
    if (window.speechSynthesis && /not installed/i.test(error.message)) {
      const utterance = new SpeechSynthesisUtterance(String(text).slice(0, 12000));
      utterance.rate = Math.max(0.5, Math.min(2, Number($("voiceSpeed").value) / 165));
      utterance.pitch = Math.max(0, Math.min(2, Number($("voicePitch").value) / 48));
      utterance.volume = Math.max(0, Math.min(1, Number($("voiceVolume").value) / 100));
      utterance.onstart = () => setRobot("speaking");
      utterance.onend = () => setRobot("");
      utterance.onerror = () => setRobot("");
      window.speechSynthesis.cancel(); window.speechSynthesis.speak(utterance);
      toast("Using the browser's available speech voice.");
    } else toast(error.message);
  }
}
async function watchVoice() {
  const timer = setInterval(async () => {
    try {
      const status = await api("/api/voice/status", undefined, "GET");
      if (!status.speaking) { clearInterval(timer); if (!state.busy) setRobot(""); }
    } catch { clearInterval(timer); }
  }, 700);
  setTimeout(() => clearInterval(timer), 120000);
}
$("voiceToggle").addEventListener("click", () => openDrawer("settingsDrawer"));
$("testVoiceButton").addEventListener("click", () => speakText("Hello. I am Nova, your LM Chat assistant."));
$("stopVoiceButton").addEventListener("click", async () => {
  try { await api("/api/voice/stop", {}); window.speechSynthesis?.cancel(); setRobot(""); toast("Voice playback stopped."); }
  catch (error) { toast(error.message); }
});
$("autoSpeak").addEventListener("change", () => {
  state.autoSpeak = $("autoSpeak").checked;
  localStorage.setItem("lmchat_auto_speak", state.autoSpeak ? "1" : "0");
});
["voiceName", "voiceSpeed", "voicePitch", "voiceVolume"].forEach((id) => $(id).addEventListener("change", async () => {
  try {
    await api("/api/voice/settings", { voice: $("voiceName").value, speed: Number($("voiceSpeed").value),
      pitch: Number($("voicePitch").value), volume: Number($("voiceVolume").value) });
  } catch (error) { toast(error.message); }
}));

function startVoiceInput() {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) { toast("Voice input is not available in this browser. You can still use robot voice output."); return; }
  if (state.mic) { state.mic.stop(); state.mic = null; $("micButton").classList.remove("active"); return; }
  const recognition = new Recognition();
  recognition.lang = "en-US"; recognition.interimResults = true; recognition.continuous = false;
  state.mic = recognition; $("micButton").classList.add("active"); toast("Listening… speak now.");
  recognition.onresult = (event) => {
    let finalText = "";
    for (let i = event.resultIndex; i < event.results.length; i++) {
      if (event.results[i].isFinal) finalText += event.results[i][0].transcript;
    }
    if (finalText) { messageInput.value = (messageInput.value + " " + finalText).trim(); resizeInput(); }
  };
  recognition.onerror = (event) => toast("Voice input: " + event.error);
  recognition.onend = () => { state.mic = null; $("micButton").classList.remove("active"); messageInput.focus(); };
  recognition.start();
}
$("micButton").addEventListener("click", startVoiceInput);

function copyText(text) {
  navigator.clipboard?.writeText(String(text)).then(() => toast("Copied to clipboard.")).catch(() => toast("Clipboard access was blocked by the browser."));
}
$("importBackupButton").addEventListener("click", () => $("importFileInput").click());
$("importFileInput").addEventListener("change", async () => {
  const file = $("importFileInput").files?.[0];
  if (!file) return;
  try {
    if (file.name.toLowerCase().endsWith(".zip")) {
      const response = await fetch("/api/restore", { method: "POST", headers: { "Content-Type": "application/zip" }, body: await file.arrayBuffer() });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || `HTTP ${response.status}`);
      toast(result.message || "Backup restored.");
      setTimeout(() => window.location.reload(), 1200);
    } else {
      const data = JSON.parse(await file.text());
      const item = Array.isArray(data) ? data[0] : data;
      if (!item || !Array.isArray(item.messages)) throw new Error("This JSON does not contain a conversation with messages.");
      const result = await api("/api/conversations", { title: item.title || file.name, messages: item.messages });
      await loadConversationList(); await openConversation(result.id); toast("Conversation imported.");
    }
  } catch (error) { toast("Import failed: " + error.message); }
  finally { $("importFileInput").value = ""; }
});

async function refreshMetrics() {
  try {
    const result = await api("/api/metrics", undefined, "GET");
    $("ramStat").textContent = result.ram_used_mb ? `${result.ram_used_mb} MB` : "—";
    $("loadStat").textContent = (result.load_average || []).slice(0, 1).join("") || "—";
    $("responseTimeStat").textContent = state.lastResponseMs == null ? "—" : `${state.lastResponseMs} ms`;
  } catch { /* Metrics are optional and do not block chat. */ }
}
function loadBrowserSettings() {
  state.customInstructions = localStorage.getItem("lmchat_custom_instructions") || "";
  state.responseDetail = localStorage.getItem("lmchat_response_detail") || "balanced";
  state.autoSpeak = localStorage.getItem("lmchat_auto_speak") === "1";
  $("customInstructions").value = state.customInstructions;
  $("responseDetail").value = state.responseDetail;
  $("autoSpeak").checked = state.autoSpeak;
}
async function boot() {
  loadBrowserSettings();
  try {
    const config = await api("/api/config", undefined, "GET");
    state.profiles = config.profiles || [];
    state.activeProfile = config.active_profile || "Local server";
    populateProfileSelect();
    const profile = state.profiles.find((item) => item.name === state.activeProfile) || state.profiles[0];
    if (profile) {
      try {
        const detail = await api("/api/profiles/" + encodeURIComponent(profile.name), undefined, "GET");
        state.apiKey = detail.api_key || "";
        $("apiKey").value = state.apiKey;
        $("profileApiKey").value = state.apiKey;
      } catch { /* A missing stored profile key is not fatal. */ }
      $("serverAddress").value = profile.base_url || state.base;
      $("profileAddress").value = profile.base_url || state.base;
      $("profileName").value = profile.name || state.activeProfile;
      $("temperatureInput").value = profile.temperature ?? 0.7;
      $("maxTokensInput").value = profile.max_tokens ?? 0;
      state.base = normalizeBase(profile.base_url || state.base);
      state.temperature = Number(profile.temperature ?? 0.7);
      state.maxTokens = Number(profile.max_tokens ?? 0);
    }
  } catch (error) {
    statusLogin("LM-CHAT backend did not respond: " + error.message, "error");
  }
  // Always show login on startup. A saved profile never bypasses the connection check.
  setConnection(false);
}
boot();
