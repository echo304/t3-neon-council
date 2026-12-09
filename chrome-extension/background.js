// Each MCP session binds the first free port from this range (see COUNCIL_WS_PORT / COUNCIL_WS_PORT_RANGE).
const WS_BASE_PORT = 43773;
const WS_PORT_RANGE = 10;
const KEEPALIVE_ALARM = 'council_ws_keepalive';
// Minimum gap between Gemini tasks, even when they come from different sessions.
const MIN_TASK_GAP_MS = 8000;

const sockets = new Map(); // port -> WebSocket
const serverStates = new Map(); // port -> latest STATE_SYNC state
let sweepTimer = null;
let councilGroupId = null;
let taskChain = Promise.resolve();
let lastTaskEndedAt = 0;

function isOpen(socket) {
  return Boolean(socket && socket.readyState === WebSocket.OPEN);
}

function anyConnected() {
  for (const socket of sockets.values()) {
    if (isOpen(socket)) return true;
  }
  return false;
}

function updateBadge() {
  const connected = anyConnected();
  chrome.action.setBadgeText({ text: connected ? 'ON' : '' });
  chrome.action.setBadgeBackgroundColor({ color: connected ? '#1a73e8' : '#5f6368' });
}

function connectPort(port) {
  const existing = sockets.get(port);
  if (existing && (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)) {
    return;
  }

  let socket;
  try {
    socket = new WebSocket(`ws://127.0.0.1:${port}`);
  } catch {
    return;
  }
  sockets.set(port, socket);

  socket.onopen = () => {
    updateBadge();
    sendTo(socket, { type: 'REQUEST_STATE' });
  };

  socket.onmessage = (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    if (msg.type === 'STATE_SYNC' && msg.state) {
      serverStates.set(port, msg.state);
      return;
    }

    if (msg.type === 'RUN_ADVISOR_TASK') {
      enqueueTask(socket, msg);
    }
  };

  socket.onclose = () => {
    if (sockets.get(port) === socket) {
      sockets.delete(port);
      serverStates.delete(port);
    }
    updateBadge();
  };

  socket.onerror = () => socket.close();
}

function connectAll() {
  for (let i = 0; i < WS_PORT_RANGE; i++) {
    connectPort(WS_BASE_PORT + i);
  }
}

function startSweep() {
  connectAll();
  if (!sweepTimer) {
    sweepTimer = setInterval(connectAll, 4000);
  }
}

function sendTo(socket, obj) {
  if (isOpen(socket)) {
    socket.send(JSON.stringify(obj));
    return true;
  }
  return false;
}

// Gemini runs one task at a time across all sessions.
function enqueueTask(socket, msg) {
  taskChain = taskChain.then(async () => {
    if (!isOpen(socket)) return; // session ended while queued
    const waitMs = lastTaskEndedAt + MIN_TASK_GAP_MS - Date.now();
    if (lastTaskEndedAt && waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      if (!isOpen(socket)) return;
    }
    sendTo(socket, { type: 'TASK_STARTED', taskId: msg.taskId });
    try {
      await handleRunAdvisorTask(socket, msg);
    } finally {
      lastTaskEndedAt = Date.now();
    }
  }).catch(() => {});
}

function mergedState() {
  const states = Array.from(serverStates.values());
  const paused = states.find((s) => s.pausedForUser);
  const jobs = states
    .flatMap((s) => s.jobs || [])
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  return {
    extensionConnected: anyConnected(),
    pausedForUser: Boolean(paused),
    pauseReason: paused?.pauseReason || null,
    jobs
  };
}

async function ensureCouncilTabGroup(tabId) {
  try {
    if (councilGroupId !== null) {
      await chrome.tabGroups.get(councilGroupId);
      await chrome.tabs.group({ groupId: councilGroupId, tabIds: [tabId] });
      return councilGroupId;
    }
  } catch {
    councilGroupId = null;
  }

  councilGroupId = await chrome.tabs.group({ tabIds: [tabId] });
  await chrome.tabGroups.update(councilGroupId, {
    title: 'Council',
    color: 'blue',
    collapsed: true
  });
  return councilGroupId;
}

function waitForTabLoaded(tabId, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error('Gemini 탭 로딩 시간이 초과되었습니다.'));
    }, timeoutMs);

    function listener(updatedId, info) {
      if (updatedId === tabId && info.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        setTimeout(resolve, 1500); // SPA 초기 렌더링 여유 시간
      }
    }
    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function focusTabForUser(tabId) {
  try {
    if (councilGroupId !== null) {
      await chrome.tabGroups.update(councilGroupId, { collapsed: false });
    }
    const tab = await chrome.tabs.update(tabId, { active: true });
    if (tab?.windowId) {
      await chrome.windows.update(tab.windowId, { focused: true });
    }
  } catch {
    // Ignore focus errors
  }
}

async function handleRunAdvisorTask(socket, msg) {
  const { taskId, advisorName, prompt } = msg;
  let tab;

  try {
    tab = await chrome.tabs.create({
      url: 'https://gemini.google.com/app',
      active: false
    });
    await ensureCouncilTabGroup(tab.id);
    await waitForTabLoaded(tab.id);

    const response = await chrome.tabs.sendMessage(tab.id, {
      type: 'EXECUTE_TASK',
      taskId,
      advisorName,
      prompt
    });

    if (response?.status === 'COMPLETED') {
      sendTo(socket, { type: 'TASK_COMPLETED', taskId, text: response.text });
    } else if (response?.status === 'NEEDS_USER') {
      await focusTabForUser(tab.id);
      sendTo(socket, { type: 'TASK_NEEDS_USER', taskId, reason: response.reason });
    } else if (response?.status === 'RATE_LIMITED') {
      sendTo(socket, { type: 'TASK_RATE_LIMITED', taskId, reason: response.reason });
    } else {
      sendTo(socket, {
        type: 'TASK_FAILED',
        taskId,
        error: response?.error || '알 수 없는 콘텐츠 스크립트 오류'
      });
    }
  } catch (err) {
    sendTo(socket, {
      type: 'TASK_FAILED',
      taskId,
      error: err?.message || String(err)
    });
  }
}

// Popup 메시지 처리
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'GET_POPUP_STATE') {
    sendResponse({
      connected: anyConnected(),
      state: mergedState()
    });
    return true;
  }

  if (msg?.type === 'RESUME_COUNCIL') {
    // A login wall is Chrome-wide, so resume every session.
    for (const socket of sockets.values()) {
      sendTo(socket, { type: 'RESUME_FROM_POPUP' });
    }
    sendResponse({ ok: true });
    return true;
  }

  if (msg?.type === 'EXPAND_COUNCIL_GROUP') {
    if (councilGroupId !== null) {
      chrome.tabGroups.update(councilGroupId, { collapsed: false }).catch(() => {});
    }
    sendResponse({ ok: true });
    return true;
  }

  return false;
});

// MV3 Service Worker Keepalive Alarm
chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.4 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE_ALARM) {
    startSweep();
  }
});

chrome.runtime.onStartup.addListener(startSweep);
chrome.runtime.onInstalled.addListener(startSweep);
startSweep();
