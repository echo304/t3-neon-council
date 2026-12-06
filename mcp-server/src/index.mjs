#!/usr/bin/env node
import { LocalWsBridge } from './wsBridge.mjs';
import { SwarmDispatcher } from './swarmDispatcher.mjs';
import { startMcpStdioServer } from './mcpServer.mjs';

const port = Number(process.env.COUNCIL_WS_PORT || 43773);
const minDelayMs = Number(process.env.COUNCIL_MIN_DELAY_MS || 8000);
const maxDelayMs = Number(process.env.COUNCIL_MAX_DELAY_MS || 22000);

const bridge = new LocalWsBridge({ host: '127.0.0.1', port });
const dispatcher = new SwarmDispatcher(bridge, { minDelayMs, maxDelayMs });

bridge.on('connected', () => {
  console.error(`[t3-neon-council] Chrome extension connected on ws://127.0.0.1:${port}`);
});

bridge.on('disconnected', () => {
  console.error('[t3-neon-council] Chrome extension disconnected');
});

async function main() {
  try {
    await bridge.start();
    console.error(`[t3-neon-council] Local WebSocket bridge listening on ws://127.0.0.1:${port}`);
  } catch (err) {
    console.error(`[t3-neon-council] Failed to bind ws://127.0.0.1:${port}: ${err.message}`);
    process.exit(1);
  }

  const rl = startMcpStdioServer(dispatcher);

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await bridge.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  // MCP stdio transport: the client closing stdin means the session is over.
  rl.on('close', shutdown);
}

main();
