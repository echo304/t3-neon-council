import crypto from 'node:crypto';
import { resolveAdvisors, buildAdvisorPrompt } from './personas.mjs';
import { collectWorkspaceContext } from './contextCollector.mjs';
import { notifyMacOS, persistCouncilReport, formatCouncilReport } from './notifier.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function randomJitter(minMs, maxMs) {
  if (maxMs <= minMs) return Math.max(0, minMs);
  return Math.floor(minMs + Math.random() * (maxMs - minMs));
}

export class SwarmDispatcher {
  constructor(wsBridge, policy = {}) {
    this.wsBridge = wsBridge;
    this.policy = {
      minDelayMs: policy.minDelayMs ?? 8_000,
      maxDelayMs: policy.maxDelayMs ?? 22_000,
      throttleCooldownMs: policy.throttleCooldownMs ?? 120_000,
      taskTimeoutMs: policy.taskTimeoutMs ?? 420_000
    };

    this.jobs = new Map();
    this.queue = [];
    this.isProcessing = false;
    this.pausedForUser = false;
    this.pauseReason = null;
    this.resumeWaiters = [];
    this.pendingTasks = new Map(); // taskId -> { resolve, reject, timer }

    this.wsBridge.on('message', (msg) => this._handleExtensionMessage(msg));
    this.wsBridge.on('connected', () => {
      this._pushStateToExtension();
    });
  }

  async summon({
    question,
    workspaceRoot = process.cwd(),
    filePaths = [],
    includeGitDiff = true,
    advisors: advisorIds,
    focuses,
    minDelaySec,
    maxDelaySec
  }) {
    const selectedAdvisors = resolveAdvisors({ focuses, advisorIds });
    const contextText = await collectWorkspaceContext({
      workspaceRoot,
      filePaths,
      includeGitDiff
    });

    const jobId = `council-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}-${crypto.randomBytes(2).toString('hex')}`;
    const job = {
      id: jobId,
      question,
      workspaceRoot,
      contextText,
      status: 'queued',
      createdAt: new Date().toISOString(),
      completedAt: null,
      reportPath: null,
      pacing: {
        minDelayMs: typeof minDelaySec === 'number' ? Math.max(0, minDelaySec * 1000) : this.policy.minDelayMs,
        maxDelayMs: typeof maxDelaySec === 'number' ? Math.max(0, maxDelaySec * 1000) : this.policy.maxDelayMs
      },
      tasks: selectedAdvisors.map((advisor) => ({
        taskId: `${jobId}__${advisor.id}`,
        advisorId: advisor.id,
        advisorName: advisor.name,
        advisorRole: advisor.role,
        advisorFocus: advisor.focus,
        prompt: buildAdvisorPrompt(advisor, question, contextText),
        status: 'pending',
        startedAt: null,
        completedAt: null,
        result: null,
        error: null
      }))
    };

    this.jobs.set(jobId, job);
    this.queue.push(jobId);
    this._pushStateToExtension();
    this._processQueue().catch((err) => {
      console.error('[SwarmDispatcher] Queue error:', err);
    });

    return {
      jobId: job.id,
      status: job.status,
      extensionConnected: this.wsBridge.isConnected,
      advisors: job.tasks.map((t) => ({ id: t.advisorId, name: t.advisorName })),
      pacingSeconds: {
        min: job.pacing.minDelayMs / 1000,
        max: job.pacing.maxDelayMs / 1000
      },
      expectedReportPath: `${workspaceRoot}/.council/${job.id}.md`
    };
  }

  getStatus(jobId) {
    if (jobId) {
      const job = this.jobs.get(jobId);
      if (!job) return null;
      return this._summarizeJob(job);
    }
    return {
      extensionConnected: this.wsBridge.isConnected,
      pausedForUser: this.pausedForUser,
      pauseReason: this.pauseReason,
      jobs: Array.from(this.jobs.values()).slice(-10).map((j) => this._summarizeJob(j))
    };
  }

  getResult(jobId) {
    const job = jobId
      ? this.jobs.get(jobId)
      : Array.from(this.jobs.values()).at(-1);
    if (!job) return null;
    return {
      ...this._summarizeJob(job),
      markdown: formatCouncilReport(job)
    };
  }

  resumeFromUserPause() {
    this.pausedForUser = false;
    this.pauseReason = null;
    const waiters = this.resumeWaiters.splice(0);
    for (const resolve of waiters) resolve();
    this._pushStateToExtension();
    return { resumed: true };
  }

  _summarizeJob(job) {
    return {
      jobId: job.id,
      status: job.status,
      createdAt: job.createdAt,
      completedAt: job.completedAt,
      reportPath: job.reportPath,
      extensionConnected: this.wsBridge.isConnected,
      pausedForUser: this.pausedForUser,
      pauseReason: this.pauseReason,
      tasks: job.tasks.map((t) => ({
        taskId: t.taskId,
        advisorId: t.advisorId,
        advisorName: t.advisorName,
        status: t.status,
        startedAt: t.startedAt,
        completedAt: t.completedAt,
        error: t.error
      }))
    };
  }

  async _waitWhilePaused() {
    if (!this.pausedForUser) return;
    await new Promise((resolve) => this.resumeWaiters.push(resolve));
  }

  async _waitForExtensionConnection() {
    if (this.wsBridge.isConnected) return;
    await new Promise((resolve) => {
      const onConn = () => {
        this.wsBridge.off('connected', onConn);
        resolve();
      };
      this.wsBridge.on('connected', onConn);
    });
  }

  async _processQueue() {
    if (this.isProcessing) return;
    this.isProcessing = true;

    try {
      while (this.queue.length > 0) {
        const jobId = this.queue.shift();
        const job = this.jobs.get(jobId);
        if (!job) continue;

        job.status = 'running';
        this._pushStateToExtension();

        for (let i = 0; i < job.tasks.length; i++) {
          const task = job.tasks[i];

          await this._waitWhilePaused();
          await this._waitForExtensionConnection();

          // Paced sequential dispatch: apply natural jitter delay before subsequent advisors
          if (i > 0) {
            const delayMs = randomJitter(job.pacing.minDelayMs, job.pacing.maxDelayMs);
            task.status = `waiting_delay_${Math.round(delayMs / 1000)}s`;
            this._pushStateToExtension();
            await sleep(delayMs);
            await this._waitWhilePaused();
          }

          await this._executeSingleTask(job, task);
          this._pushStateToExtension();
        }

        const anyFailed = job.tasks.some((t) => t.status === 'failed');
        const allFailed = job.tasks.every((t) => t.status === 'failed');
        job.status = allFailed ? 'failed' : anyFailed ? 'completed_with_warnings' : 'completed';
        job.completedAt = new Date().toISOString();

        try {
          job.reportPath = await persistCouncilReport(job);
        } catch (err) {
          console.error('[SwarmDispatcher] Failed to write report:', err.message);
        }

        notifyMacOS(
          'T3 Neon 조언자 위원회 완료',
          `${job.tasks.filter((t) => t.status === 'completed').length}/${job.tasks.length}명 검토 완료 (${job.id})`
        );
        this._pushStateToExtension();
      }
    } finally {
      this.isProcessing = false;
    }
  }

  async _executeSingleTask(job, task, attempt = 1) {
    task.status = 'running';
    task.startedAt = new Date().toISOString();
    task.error = null;
    this._pushStateToExtension();

    const response = await new Promise((resolve) => {
      const onTimeout = () => {
        this.pendingTasks.delete(task.taskId);
        resolve({ type: 'TASK_FAILED', error: 'Task timed out waiting for Chrome extension response.' });
      };
      let timer = setTimeout(onTimeout, this.policy.taskTimeoutMs);

      this.pendingTasks.set(task.taskId, {
        // The extension queues tasks from every session; restart the clock once it actually begins ours.
        restartTimer: () => {
          clearTimeout(timer);
          timer = setTimeout(onTimeout, this.policy.taskTimeoutMs);
        },
        resolve: (msg) => {
          clearTimeout(timer);
          this.pendingTasks.delete(task.taskId);
          resolve(msg);
        }
      });

      const sent = this.wsBridge.send({
        type: 'RUN_ADVISOR_TASK',
        jobId: job.id,
        taskId: task.taskId,
        advisorId: task.advisorId,
        advisorName: task.advisorName,
        prompt: task.prompt
      });

      if (!sent) {
        clearTimeout(timer);
        this.pendingTasks.delete(task.taskId);
        resolve({ type: 'TASK_FAILED', error: 'Chrome extension disconnected before dispatch.' });
      }
    });

    if (response.type === 'TASK_COMPLETED') {
      task.status = 'completed';
      task.result = response.text || '';
      task.completedAt = new Date().toISOString();
      return;
    }

    if (response.type === 'TASK_NEEDS_USER') {
      this.pausedForUser = true;
      this.pauseReason = response.reason || `${task.advisorName} 탭에서 사용자 확인(로그인 등)이 필요합니다.`;
      task.status = 'paused_for_user';
      task.error = this.pauseReason;
      job.status = 'paused_for_user';
      notifyMacOS('T3 Neon 위원회 확인 필요', this.pauseReason);
      this._pushStateToExtension();

      await this._waitWhilePaused();
      job.status = 'running';
      if (attempt < 3) {
        return this._executeSingleTask(job, task, attempt + 1);
      }
    }

    if (response.type === 'TASK_RATE_LIMITED' && attempt < 2) {
      task.status = 'cooldown_rate_limited';
      task.error = `속도 제한 감지: ${Math.round(this.policy.throttleCooldownMs / 1000)}초 대기 후 재시도`;
      this._pushStateToExtension();
      await sleep(this.policy.throttleCooldownMs);
      return this._executeSingleTask(job, task, attempt + 1);
    }

    task.status = 'failed';
    task.error = response.error || response.reason || 'Unknown execution error';
    task.completedAt = new Date().toISOString();
  }

  _handleExtensionMessage(msg) {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'RESUME_FROM_POPUP') {
      this.resumeFromUserPause();
      return;
    }

    if (msg.type === 'REQUEST_STATE') {
      this._pushStateToExtension();
      return;
    }

    if (msg.taskId && this.pendingTasks.has(msg.taskId)) {
      const pending = this.pendingTasks.get(msg.taskId);
      if (msg.type === 'TASK_STARTED') {
        pending.restartTimer();
        return;
      }
      pending.resolve(msg);
    }
  }

  _pushStateToExtension() {
    if (!this.wsBridge.isConnected) return;
    this.wsBridge.send({
      type: 'STATE_SYNC',
      state: this.getStatus()
    });
  }
}
