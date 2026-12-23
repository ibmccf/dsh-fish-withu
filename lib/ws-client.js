// Minimal RFC 6455 WebSocket client over node:http(s), with custom headers.
// The plugin needs one WebSocket (DashScope realtime ASR) and should not depend
// on an external package; Node's global WebSocket cannot set Authorization.
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import https from 'node:https'

export class SimpleWebSocket extends EventEmitter {
  constructor(url, options = {}) {
    super()
    const target = new URL(url)
    const key = crypto.randomBytes(16).toString('base64')
    const transport = target.protocol === 'wss:' ? https : http
    const headers = {
      ...(options.headers || {}),
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': key,
    }
    this.readyState = 0
    this.buffer = Buffer.alloc(0)
    this.fragments = []
    const req = transport.request({
      hostname: target.hostname,
      port: target.port || (target.protocol === 'wss:' ? 443 : 80),
      path: target.pathname + target.search,
      method: 'GET',
      headers,
    })
    req.on('upgrade', (res, socket, head) => {
      this.socket = socket
      this.readyState = 1
      socket.on('data', chunk => this._onData(chunk))
      socket.on('error', error => this.emit('error', error))
      socket.on('close', () => {
        if (this.readyState === 3) return
        this.readyState = 3
        this.emit('close', 1006, '')
      })
      if (head && head.length) this._onData(head)
      this.emit('open')
    })
    req.on('response', res => {
      this.emit('error', new Error(`WebSocket upgrade failed: HTTP ${res.statusCode}`))
      res.resume()
    })
    req.on('error', error => this.emit('error', error))
    req.end()
  }

  send(data) {
    if (this.readyState !== 1 || !this.socket) throw new Error('WebSocket is not open')
    this._sendFrame(1, Buffer.from(typeof data === 'string' ? data : Buffer.from(data)))
  }

  close(code = 1000, reason = '') {
    if (this.readyState !== 1 || !this.socket) return
    const body = Buffer.alloc(2 + Buffer.byteLength(reason))
    body.writeUInt16BE(code, 0)
    body.write(reason, 2)
    try { this._sendFrame(8, body) } catch { /* socket already gone */ }
    this.readyState = 2
    try { this.socket.end() } catch { /* already closed */ }
  }

  _sendFrame(opcode, payload) {
    const length = payload.length
    let header
    if (length < 126) {
      header = Buffer.alloc(6)
      header[1] = 0x80 | length
    } else if (length < 65536) {
      header = Buffer.alloc(8)
      header[1] = 0x80 | 126
      header.writeUInt16BE(length, 2)
    } else {
      header = Buffer.alloc(14)
      header[1] = 0x80 | 127
      header.writeBigUInt64BE(BigInt(length), 2)
    }
    header[0] = 0x80 | opcode
    const mask = crypto.randomBytes(4)
    mask.copy(header, header.length - 4)
    const masked = Buffer.allocUnsafe(length)
    for (let i = 0; i < length; i++) masked[i] = payload[i] ^ mask[i & 3]
    this.socket.write(Buffer.concat([header, masked]))
  }

  _onData(chunk) {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk
    for (;;) {
      if (this.buffer.length < 2) return
      const b0 = this.buffer[0]
      const b1 = this.buffer[1]
      const fin = (b0 & 0x80) !== 0
      const opcode = b0 & 0x0f
      const masked = (b1 & 0x80) !== 0
      let length = b1 & 0x7f
      let offset = 2
      if (length === 126) {
        if (this.buffer.length < 4) return
        length = this.buffer.readUInt16BE(2)
        offset = 4
      } else if (length === 127) {
        if (this.buffer.length < 10) return
        length = Number(this.buffer.readBigUInt64BE(2))
        offset = 10
      }
      let maskKey = null
      if (masked) {
        if (this.buffer.length < offset + 4) return
        maskKey = this.buffer.subarray(offset, offset + 4)
        offset += 4
      }
      if (this.buffer.length < offset + length) return
      let payload = this.buffer.subarray(offset, offset + length)
      if (masked) {
        payload = Buffer.from(payload)
        for (let i = 0; i < payload.length; i++) payload[i] ^= maskKey[i & 3]
      }
      this.buffer = this.buffer.subarray(offset + length)
      this._handleFrame(fin, opcode, payload)
    }
  }

  _handleFrame(fin, opcode, payload) {
    if (opcode === 9) { this._sendFrame(10, payload); return }
    if (opcode === 10) return
    if (opcode === 8) {
      this.readyState = 3
      try { this.socket.end() } catch { /* already closed */ }
      this.emit('close', payload.length >= 2 ? payload.readUInt16BE(0) : 1005,
        payload.length > 2 ? payload.subarray(2).toString() : '')
      return
    }
    if (opcode === 0) {
      this.fragments.push(payload)
      if (fin) { const all = Buffer.concat(this.fragments); this.fragments = []; this.emit('message', all) }
      return
    }
    if (opcode === 1 || opcode === 2) {
      if (fin) this.emit('message', payload)
      else this.fragments = [payload]
    }
  }
}
