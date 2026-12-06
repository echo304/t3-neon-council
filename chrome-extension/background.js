const WS_URL = 'ws://127.0.0.1:43773';
const KEEPALIVE_ALARM = 'council_ws_keepalive';

let ws = null;
let reconnectTimer = null;
let councilGroupId = null;
let latestServerState = {
  extensionConnected: false,
  pausedForUser: false,
  pauseReason: null,
  jobs: []
};

function updateBadge(connected) {
  chrome.action.setBadgeText({ text: connected ? 'ON' : '' });
  chrome.action.setBadgeBackgroundColor({ color: connected ? '#1a73e8' : '#5f6368' });
}

function connectWebSocket() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  try {
    ws = new WebSocket(WS_URL);
  } catch {
    scheduleReconnect();
    return;
  }

  ws.onopen = () => {
    updateBadge(true);
    sendToServer({ type: 'REQUEST_STATE' });
  };

  ws.onmessage = async (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    if (msg.type === 'STATE_SYNC' && msg.state) {
      latestServerState = msg.state;
      return;
    }

    if (msg.type === 'RUN_ADVISOR_TASK') {
      await handleRunAdvisorTask(msg);
    }
  };

  ws.onclose = () => {
    ws = null;
    updateBadge(false);
    scheduleReconnect();
  };

  ws.onerror = () => {
    if (ws) ws.close();
  };
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectWebSocket();
  }, 4000);
}

function sendToServer(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(obj));
    return true;
  }
  return false;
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

async function handleRunAdvisorTask(msg) {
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
      sendToServer({ type: 'TASK_COMPLETED', taskId, text: response.text });
    } else if (response?.status === 'NEEDS_USER') {
      await focusTabForUser(tab.id);
      sendToServer({ type: 'TASK_NEEDS_USER', taskId, reason: response.reason });
    } else if (response?.status === 'RATE_LIMITED') {
      sendToServer({ type: 'TASK_RATE_LIMITED', taskId, reason: response.reason });
    } else {
      sendToServer({
        type: 'TASK_FAILED',
        taskId,
        error: response?.error || '알 수 없는 콘텐츠 스크립트 오류'
      });
    }
  } catch (err) {
    sendToServer({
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
      connected: Boolean(ws && ws.readyState === WebSocket.OPEN),
      state: latestServerState
    });
    return true;
  }

  if (msg?.type === 'RESUME_COUNCIL') {
    sendToServer({ type: 'RESUME_FROM_POPUP' });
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
    connectWebSocket();
  }
});

chrome.runtime.onStartup.addListener(connectWebSocket);
chrome.runtime.onInstalled.addListener(connectWebSocket);
connectWebSocket();
