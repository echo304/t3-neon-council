import http from 'node:http';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeFrame(opcode, payloadBuffer) {
  const len = payloadBuffer.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuffer]);
}

function tryDecodeFrame(buffer) {
  if (buffer.length < 2) return null;
  const firstByte = buffer[0];
  const secondByte = buffer[1];
  const fin = (firstByte & 0x80) !== 0;
  const opcode = firstByte & 0x0f;
  const masked = (secondByte & 0x80) !== 0;
  let payloadLen = secondByte & 0x7f;
  let offset = 2;

  if (payloadLen === 126) {
    if (buffer.length < offset + 2) return null;
    payloadLen = buffer.readUInt16BE(offset);
    offset += 2;
  } else if (payloadLen === 127) {
    if (buffer.length < offset + 8) return null;
    payloadLen = Number(buffer.readBigUInt64BE(offset));
    offset += 8;
  }

  let maskKey = null;
  if (masked) {
    if (buffer.length < offset + 4) return null;
    maskKey = buffer.subarray(offset, offset + 4);
    offset += 4;
  }

  if (buffer.length < offset + payloadLen) return null;

  const payload = Buffer.allocUnsafe(payloadLen);
  buffer.copy(payload, 0, offset, offset + payloadLen);
  if (masked && maskKey) {
    for (let i = 0; i < payloadLen; i++) {
      payload[i] ^= maskKey[i & 3];
    }
  }

  return {
    fin,
    opcode,
    payload,
    bytesConsumed: offset + payloadLen
  };
}

export class LocalWsBridge extends EventEmitter {
  constructor({ host = '127.0.0.1', port = 43773, portRange = 1 } = {}) {
    super();
    this.host = host;
    this.basePort = port;
    this.portRange = Math.max(1, portRange);
    this.port = null;
    this.server = null;
    this.activeSocket = null;
    this.pingTimer = null;
  }

  get isConnected() {
    return Boolean(this.activeSocket && !this.activeSocket.destroyed);
  }

  async start() {
    if (this.server) return;
    this.server = http.createServer((req, res) => {
      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, extensionConnected: this.isConnected }));
        return;
      }
      res.writeHead(426, { 'Content-Type': 'text/plain' });
      res.end('Upgrade Required');
    });

    this.server.on('upgrade', (req, socket) => {
      const key = req.headers['sec-websocket-key'];
      if (!key) {
        socket.destroy();
        return;
      }

      const accept = crypto
        .createHash('sha1')
        .update(key + WS_MAGIC_GUID)
        .digest('base64');

      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${accept}`,
          '',
          ''
        ].join('\r\n')
      );

      this._attachSocket(socket);
    });

    // Several MCP sessions may run at once: take the first free port in the range.
    for (let offset = 0; ; offset++) {
      const candidate = this.basePort + offset;
      try {
        await new Promise((resolve, reject) => {
          this.server.once('error', reject);
          this.server.listen(candidate, this.host, () => {
            this.server.off('error', reject);
            resolve();
          });
        });
        this.port = candidate;
        break;
      } catch (err) {
        if (err.code !== 'EADDRINUSE' || offset + 1 >= this.portRange) {
          this.server = null;
          const last = this.basePort + this.portRange - 1;
          err.message = `ports ${this.basePort}-${last} unavailable: ${err.message}`;
          throw err;
        }
      }
    }

    this.pingTimer = setInterval(() => {
      if (this.isConnected) {
        this.activeSocket.write(encodeFrame(0x9, Buffer.alloc(0)));
      }
    }, 20_000);
    this.pingTimer.unref();
  }

  _attachSocket(socket) {
    if (this.activeSocket && !this.activeSocket.destroyed) {
      this.activeSocket.destroy();
    }
    this.activeSocket = socket;
    let rxBuffer = Buffer.alloc(0);
    let fragmentedChunks = [];

    socket.on('data', (chunk) => {
      rxBuffer = Buffer.concat([rxBuffer, chunk]);
      while (true) {
        const frame = tryDecodeFrame(rxBuffer);
        if (!frame) break;
        rxBuffer = rxBuffer.subarray(frame.bytesConsumed);

        if (frame.opcode === 0x8) {
          // Close
          socket.write(encodeFrame(0x8, Buffer.alloc(0)));
          socket.end();
          break;
        } else if (frame.opcode === 0x9) {
          // Ping -> Pong
          socket.write(encodeFrame(0xA, frame.payload));
        } else if (frame.opcode === 0xA) {
          // Pong
        } else if (frame.opcode === 0x1 || frame.opcode === 0x0) {
          fragmentedChunks.push(frame.payload);
          if (frame.fin) {
            const fullText = Buffer.concat(fragmentedChunks).toString('utf8');
            fragmentedChunks = [];
            try {
              const parsed = JSON.parse(fullText);
              this.emit('message', parsed);
            } catch (err) {
              console.error('[wsBridge] Invalid JSON message:', err.message);
            }
          }
        }
      }
    });

    const onDisconnect = () => {
      if (this.activeSocket === socket) {
        this.activeSocket = null;
        this.emit('disconnected');
      }
    };

    socket.on('close', onDisconnect);
    socket.on('error', onDisconnect);
    this.emit('connected');
  }

  send(obj) {
    if (!this.isConnected) {
      return false;
    }
    const payload = Buffer.from(JSON.stringify(obj), 'utf8');
    this.activeSocket.write(encodeFrame(0x1, payload));
    return true;
  }

  async stop() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.activeSocket && !this.activeSocket.destroyed) {
      this.activeSocket.destroy();
    }
    if (this.server) {
      await new Promise((resolve) => this.server.close(resolve));
      this.server = null;
    }
  }
}
