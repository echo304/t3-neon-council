const statusBadge = document.getElementById('statusBadge');
const pauseBanner = document.getElementById('pauseBanner');
const pauseReason = document.getElementById('pauseReason');
const jobContainer = document.getElementById('jobContainer');
const expandBtn = document.getElementById('expandBtn');
const resumeBtn = document.getElementById('resumeBtn');

function render(data) {
  const connected = Boolean(data?.connected);
  statusBadge.textContent = connected ? 'MCP 연결됨' : '연결 대기 중';
  statusBadge.className = `badge ${connected ? 'on' : 'off'}`;

  const state = data?.state || {};
  if (state.pausedForUser) {
    pauseBanner.style.display = 'block';
    pauseReason.textContent = state.pauseReason || 'Chrome 탭에서 상태를 확인한 뒤 재개를 눌러주세요.';
    resumeBtn.disabled = false;
  } else {
    pauseBanner.style.display = 'none';
    resumeBtn.disabled = true;
  }

  const jobs = state.jobs || [];
  if (jobs.length === 0) {
    jobContainer.innerHTML = '<div class="muted">T3 Code에서 위원회를 소집하면 여기에 표시됩니다.</div>';
    return;
  }

  const latest = jobs[jobs.length - 1];
  const rows = (latest.tasks || [])
    .map(
      (t) =>
        `<div class="task-row"><span>${t.advisorName}</span><span class="muted">${t.status}</span></div>`
    )
    .join('');

  jobContainer.innerHTML = `
    <div class="muted" style="margin-bottom:6px;">${latest.jobId} (${latest.status})</div>
    ${rows}
  `;
}

function refresh() {
  chrome.runtime.sendMessage({ type: 'GET_POPUP_STATE' }, (resp) => {
    if (!chrome.runtime.lastError && resp) {
      render(resp);
    }
  });
}

expandBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'EXPAND_COUNCIL_GROUP' });
});

resumeBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'RESUME_COUNCIL' }, () => refresh());
});

refresh();
setInterval(refresh, 2000);
