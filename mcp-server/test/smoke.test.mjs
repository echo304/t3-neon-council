import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import readline from 'node:readline';

const TEST_PORT = 43799;

function encodeClientMaskedTextFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const mask = crypto.randomBytes(4);
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81;
    header[1] = 0x80 | len;
  } else {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    masked[i] = payload[i] ^ mask[i & 3];
  }
  return Buffer.concat([header, mask, masked]);
}

function decodeServerFrames(buf) {
  const messages = [];
  let offset = 0;
  while (offset + 2 <= buf.length) {
    const opcode = buf[offset] & 0x0f;
    let len = buf[offset + 1] & 0x7f;
    let headerLen = 2;
    if (len === 126) {
      if (offset + 4 > buf.length) break;
      len = buf.readUInt16BE(offset + 2);
      headerLen = 4;
    } else if (len === 127) {
      if (offset + 10 > buf.length) break;
      len = Number(buf.readBigUInt64BE(offset + 2));
      headerLen = 10;
    }
    if (offset + headerLen + len > buf.length) break;
    const payload = buf.subarray(offset + headerLen, offset + headerLen + len);
    offset += headerLen + len;
    if (opcode === 0x1) {
      messages.push(JSON.parse(payload.toString('utf8')));
    }
  }
  return { messages, remaining: buf.subarray(offset) };
}

async function connectMockExtension(port, onMessage) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
      const key = crypto.randomBytes(16).toString('base64');
      socket.write(
        [
          'GET / HTTP/1.1',
          `Host: 127.0.0.1:${port}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${key}`,
          'Sec-WebSocket-Version: 13',
          '',
          ''
        ].join('\r\n')
      );
    });

    let upgraded = false;
    let rx = Buffer.alloc(0);

    socket.on('data', (chunk) => {
      rx = Buffer.concat([rx, chunk]);
      if (!upgraded) {
        const idx = rx.indexOf('\r\n\r\n');
        if (idx === -1) return;
        const header = rx.subarray(0, idx).toString('utf8');
        assert.ok(header.includes('101 Switching Protocols'), 'Expected 101 handshake');
        upgraded = true;
        rx = rx.subarray(idx + 4);
        resolve({
          send: (obj) => socket.write(encodeClientMaskedTextFrame(JSON.stringify(obj))),
          close: () => socket.destroy()
        });
      }
      if (rx.length > 0) {
        const decoded = decodeServerFrames(rx);
        rx = decoded.remaining;
        for (const msg of decoded.messages) {
          onMessage(msg);
        }
      }
    });

    socket.once('error', reject);
  });
}

async function run() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 't3-council-test-'));
  const sampleFile = path.join(tmpDir, 'sample.ts');
  await fs.writeFile(sampleFile, 'export const add = (a: number, b: number) => a + b;\n', 'utf8');

  const serverProc = spawn('node', ['src/index.mjs'], {
    cwd: path.resolve(new URL('..', import.meta.url).pathname),
    env: {
      ...process.env,
      COUNCIL_WS_PORT: String(TEST_PORT),
      COUNCIL_MIN_DELAY_MS: '150',
      COUNCIL_MAX_DELAY_MS: '250'
    },
    stdio: ['pipe', 'pipe', 'pipe']
  });

  const pendingRpc = new Map();
  const rl = readline.createInterface({ input: serverProc.stdout });
  rl.on('line', (line) => {
    const msg = JSON.parse(line);
    if (msg.id && pendingRpc.has(msg.id)) {
      pendingRpc.get(msg.id)(msg);
      pendingRpc.delete(msg.id);
    }
  });

  const rpc = (id, method, params = {}) =>
    new Promise((resolve) => {
      pendingRpc.set(id, resolve);
      serverProc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

  // Wait for server WS bridge to bind
  await new Promise((resolve) => {
    serverProc.stderr.on('data', (d) => {
      if (d.toString().includes('listening on')) resolve();
    });
  });

  const dispatchedAt = [];
  let extClient;
  extClient = await connectMockExtension(TEST_PORT, (msg) => {
    if (msg.type === 'RUN_ADVISOR_TASK') {
      dispatchedAt.push({ advisorId: msg.advisorId, prompt: msg.prompt, ts: Date.now() });
      assert.ok(msg.prompt.includes('sample.ts'), 'Expected local file content in advisor prompt');
      setTimeout(() => {
        extClient.send({
          type: 'TASK_COMPLETED',
          taskId: msg.taskId,
          text: `[Mock Neon Review by ${msg.advisorName}] Looks clean and minimal.`
        });
      }, 40);
    }
  });

  const initRes = await rpc(1, 'initialize', { protocolVersion: '2024-11-05' });
  assert.equal(initRes.result.serverInfo.name, 't3-neon-council');

  const toolsRes = await rpc(2, 'tools/list');
  assert.equal(toolsRes.result.tools.length, 5);

  const summonRes = await rpc(3, 'tools/call', {
    name: 'summon_council',
    arguments: {
      question: '이 add 함수의 설계를 검토해 줘',
      workspace_root: tmpDir,
      file_paths: ['sample.ts'],
      include_git_diff: false,
      advisors: ['architect', 'simplifier']
    }
  });

  const summonData = JSON.parse(summonRes.result.content[0].text);
  assert.ok(summonData.jobId.startsWith('council-'));

  // Poll until completed
  let status;
  for (let i = 0; i < 30; i++) {
    const statusRes = await rpc(10 + i, 'tools/call', {
      name: 'get_council_status',
      arguments: { job_id: summonData.jobId }
    });
    status = JSON.parse(statusRes.result.content[0].text);
    if (status.status === 'completed') break;
    await new Promise((r) => setTimeout(r, 100));
  }

  assert.equal(status.status, 'completed', 'Job should reach completed state');
  assert.equal(dispatchedAt.length, 2, 'Both advisors should have been dispatched');
  const gapMs = dispatchedAt[1].ts - dispatchedAt[0].ts;
  assert.ok(gapMs >= 140, `Expected paced sequential delay >= 140ms, got ${gapMs}ms`);

  const resultRes = await rpc(99, 'tools/call', {
    name: 'get_council_result',
    arguments: { job_id: summonData.jobId }
  });
  const markdown = resultRes.result.content[0].text;
  assert.ok(markdown.includes('아키텍처 비평가'));
  assert.ok(markdown.includes('단순화·대안 제안가'));

  const diskReport = await fs.readFile(path.join(tmpDir, '.council', 'latest.md'), 'utf8');
  assert.ok(diskReport.includes(summonData.jobId));

  // Caller-defined focuses: one advisor per focus, each prompt carries its own focus.
  const focusesSummon = await rpc(200, 'tools/call', {
    name: 'summon_council',
    arguments: {
      question: '이 add 함수가 느린 이유를 봐줘',
      workspace_root: tmpDir,
      file_paths: ['sample.ts'],
      include_git_diff: false,
      focuses: ['핫패스 알고리즘', '메모리 할당']
    }
  });
  const focusesData = JSON.parse(focusesSummon.result.content[0].text);
  assert.deepEqual(focusesData.advisors.map((a) => a.id), ['focus_1', 'focus_2']);
  for (let i = 0; i < 30; i++) {
    const statusRes = await rpc(210 + i, 'tools/call', {
      name: 'get_council_status',
      arguments: { job_id: focusesData.jobId }
    });
    status = JSON.parse(statusRes.result.content[0].text);
    if (status.status === 'completed') break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(status.status, 'completed', 'Focus job should complete');
  const focusTasks = dispatchedAt.slice(2);
  assert.equal(focusTasks.length, 2);
  assert.ok(focusTasks[0].prompt.includes('핫패스 알고리즘') && !focusTasks[0].prompt.includes('메모리 할당'));
  assert.ok(focusTasks[1].prompt.includes('메모리 할당'));

  extClient.close();
  serverProc.kill('SIGTERM');
  await fs.rm(tmpDir, { recursive: true, force: true });
  console.log(`PASS: End-to-end MCP + WS + Paced Sequential Queue verified (delay gap: ${gapMs}ms)`);
}

function spawnServer(env) {
  const proc = spawn('node', ['src/index.mjs'], {
    cwd: path.resolve(new URL('..', import.meta.url).pathname),
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe']
  });
  const ready = new Promise((resolve) => {
    let stderr = '';
    proc.stderr.on('data', (d) => {
      stderr += d.toString();
      const m = stderr.match(/listening on ws:\/\/127\.0\.0\.1:(\d+)/);
      if (m) resolve({ port: Number(m[1]) });
    });
    proc.once('exit', (code) => resolve({ exitCode: code, stderr }));
  });
  return { proc, ready };
}

async function runConcurrentSessions() {
  const env = { COUNCIL_WS_PORT: '43810', COUNCIL_WS_PORT_RANGE: '2' };
  const a = spawnServer(env);
  const b = spawnServer(env);
  const [ra, rb] = await Promise.all([a.ready, b.ready]);
  assert.ok(ra.port && rb.port, `Both sessions should bind (got ${JSON.stringify([ra, rb])})`);
  assert.notEqual(ra.port, rb.port, 'Sessions should bind different ports');
  assert.deepEqual([ra.port, rb.port].sort(), [43810, 43811]);

  // Each session's bridge serves its own extension connection.
  // The server may push STATE_SYNC in the same packet as the handshake, before `client` exists.
  const states = await Promise.all(
    [ra.port, rb.port].map(async (port) => {
      let gotState;
      const stateReceived = new Promise((resolve) => (gotState = resolve));
      const client = await connectMockExtension(port, (msg) => {
        if (msg.type === 'STATE_SYNC') gotState(msg.state);
      });
      client.send({ type: 'REQUEST_STATE' });
      const state = await stateReceived;
      client.close();
      return state;
    })
  );
  assert.ok(states.every((s) => s.extensionConnected === true));

  // With the whole range taken, a third session fails fast instead of hanging.
  const c = spawnServer(env);
  const rc = await c.ready;
  assert.equal(rc.exitCode, 1, 'Third session should exit when the range is full');

  // Closing stdin ends the session and frees its port.
  const exited = new Promise((resolve) => a.proc.once('exit', resolve));
  a.proc.stdin.end();
  assert.equal(await exited, 0);
  b.proc.kill('SIGTERM');
  console.log(`PASS: Concurrent sessions bind separate ports (${ra.port}, ${rb.port})`);
}

run()
  .then(runConcurrentSessions)
  .catch((err) => {
    console.error('FAIL:', err);
    process.exit(1);
  });
