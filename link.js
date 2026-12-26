// One port. Several boards with different SYSID may share it.
class LinkHub {
  parser = new PacketReader();
  boards = new Map();
  active = null;
  sequence = 0;
  closed = false;

  constructor(port, onLost) {
    this.port = port;
    this.reader = port.readable.getReader();
    this.writer = port.writable.getWriter();
    this.onLost = onLost;
    this.parser.onUnknown = message => window.mavInspector?.unknown(message);
    this.reading = this.read();
  }

  async read() {
    try {
      while (!this.closed) {
        const { value, done } = await this.reader.read();
        if (done) break;
        for (const message of this.parser.push(value)) {
          window.mavInspector?.receive(message);
          if (message.id === 0 && message.comp === 1 && message.sys && message.payload[5] === 3)
            this.boards.set(message.sys,{message,time:performance.now()});
          this.active?.accept(message);
        }
      }
    } catch (error) {
      if (!this.closed) this.onLost(error);
    } finally {
      this.reader.releaseLock();
      if (!this.closed) this.onLost();
    }
  }

  async write(board, id, payload) {
    if (this.port.udp) this.port.sys = board.sys;
    await this.writer.write(frame(id, payload, this.sequence++ & 255, board.v2));
  }

  async close() {
    this.closed = true;
    await this.reader.cancel().catch(() => {});
    await this.reading;
    this.writer.releaseLock();
    await this.port.close().catch(() => {});
  }
}

// The board the page works with. Choosing another one makes a new BoardLink on the same hub.
class BoardLink {
  pending = new Set();
  ftpSequence = 0;
  closed = false;
  board = null;
  heartbeat = 0;

  constructor(hub, onMessage, sys = 0) {
    this.hub = hub;
    this.onMessage = onMessage;
    this.sys = sys;
    const known = hub.boards.get(sys);
    if (known) {
      this.board = known.message;
      this.heartbeat = known.time;
    }
    hub.active = this;
  }

  get port() { return this.hub.port; }
  get online() { return !this.closed && this.board && performance.now() - this.heartbeat < 3600; }

  accept(message) {
    if (this.closed) return;
    const known = this.hub.boards.get(message.sys);
    if (message.id === 0 && known?.message === message && (!this.sys || this.sys === message.sys)) {
      this.sys = message.sys;
      this.board = message;
      this.heartbeat = known.time;
    }
    if (message.sys !== this.board?.sys || message.comp !== this.board.comp) return;
    for (const receive of this.pending) receive(message);
    this.onMessage(message);
  }

  async send(id, payload) {
    if (!this.online) throw new Error('Немає свіжого HEARTBEAT від борта.');
    await this.hub.write(this.board, id, payload);
  }

  // Leave the port open for the next board.
  release() { this.closed = true; }

  async close() {
    this.release();
    await this.hub.close();
  }

  request(id, payload, match, timeout = 1400) {
    return new Promise((resolve, reject) => {
      const finish = (error, message) => {
        clearTimeout(timer);
        this.pending.delete(receive);
        if (error) reject(error);
        else resolve(message);
      };
      const receive = message => { if (match(message)) finish(null, message); };
      const timer = setTimeout(() => finish(new Error('Борт не відповів на запит.')), timeout);
      this.pending.add(receive);
      this.send(id, payload).catch(finish);
    });
  }

  async cmd(id, params) {
    return this.request(76, command(this.board, id, params), message =>
      message.id === 77 && message.data.getUint16(0, true) === id &&
      (!message.payload[8] || message.payload[8] === 255) &&
      (!message.payload[9] || message.payload[9] === OWN_COMP));
  }

  async requestParameter(name) {
    const request = new Uint8Array(20);
    request.set([255,255,this.board.sys,this.board.comp]);
    request.set(encode.encode(name),4);
    await this.send(20,request);
  }

  async parameters(progress, publish) {
    const values = new Map();
    let count = 0;
    let changed = performance.now();
    const receive = message => {
      if (message.id !== 22) return;
      const index = message.data.getUint16(6, true);
      const total = message.data.getUint16(4, true);
      const name = textAt(message.payload.subarray(8, 24));
      if (!name || !total || total > 32768) return;
      const param = { name, value: message.data.getFloat32(0, true), type: message.payload[24] };
      if (index === 65535) {
        publish?.(param);
        return;
      }
      if (index >= total) return;
      if (total !== count) { values.clear(); count = total; }
      if (!values.has(index)) changed = performance.now();
      values.set(index, param);
      publish?.(param);
    };
    const wait = async (idle, timeout) => {
      const start = performance.now();
      while ((!count || values.size < count) && performance.now() - start < timeout &&
          performance.now() - Math.max(changed, start) < idle) {
        if (!this.online) throw new Error('Зв’язок перервався під час зчитування.');
        progress(values.size, count);
        await sleep(130);
      }
    };
    this.pending.add(receive);
    try {
      for (let attempt = 0; attempt < 2 && !count; attempt++) {
        await this.send(21, Uint8Array.of(this.board.sys, this.board.comp));
        await wait(3000, 90000);
      }
      for (let attempt = 0; attempt < 2 && values.size < count; attempt++) {
        for (let index = 0, retries = 0; index < count && retries < 256; index++) {
          if (values.has(index)) continue;
          await this.send(20, Uint8Array.of(index & 255, index >>> 8, this.board.sys, this.board.comp, ...new Uint8Array(16)));
          retries++;
          await sleep(25);
        }
        await wait(1800, 5000);
      }
      if (!count || values.size !== count) throw new Error(`Отримано ${values.size} із ${count || '?'} параметрів. Повтори зчитування.`);
      return new Map([...values.values()].map(param => [param.name, param]));
    } finally {
      this.pending.delete(receive);
    }
  }

  async setParam(param, value) {
    const bytes = new Uint8Array(23);
    new DataView(bytes.buffer).setFloat32(0, value, true);
    bytes.set([this.board.sys, this.board.comp], 4);
    bytes.set(encode.encode(param.name), 6);
    bytes[22] = param.type;
    const readback = await this.request(23, bytes, msg => msg.id === 22 &&
      textAt(msg.payload.subarray(8, 24)) === param.name &&
      (msg.data.getUint16(6,true) === 65535 || msg.data.getFloat32(0,true) === value), 2300);
    return readback.data.getFloat32(0, true);
  }

  async ftp(op, session, offset, size, data = new Uint8Array()) {
    const sequence = this.ftpSequence++ & 65535;
    const payload = new Uint8Array(254);
    const view = new DataView(payload.buffer);
    payload.set([0, this.board.sys, this.board.comp, sequence & 255, sequence >>> 8, session, op, size]);
    view.setUint32(11, offset, true);
    payload.set(data, 15);
    const match = message => message.id === 110 && message.payload[8] === op &&
      message.data.getUint16(3, true) === ((sequence + 1) & 65535) &&
      (message.payload[1] === 255 || message.payload[1] === 0) &&
      (message.payload[2] === OWN_COMP || message.payload[2] === 0);
    let reply;
    try { reply = await this.request(110, payload, match); }
    catch { reply = await this.request(110, payload, match); }
    if (reply.payload[6] !== 128) {
      if (op === 5 && reply.payload[6] === 129 && reply.payload[15] === 6) return null;
      throw new Error(`MAVFTP: код ${reply.payload[15]}.`);
    }
    return reply;
  }

  // The board keeps one open file at a time, so readers wait for each other.
  readFile(name, limit) {
    const read = async () => {
      const path = encode.encode(name + '\0');
      const opened = await this.ftp(4, 0, 0, path.length, path);
      const session = opened.payload[5];
      const size = opened.data.getUint32(15, true);
      try {
        // ArduPilot's virtual files often report a placeholder size. Read until EOF.
        const bytes = new Uint8Array(limit);
        let offset = 0;
        while (offset < limit) {
          const part = await this.ftp(5, session, offset, Math.min(239, limit - offset));
          if (!part) return bytes.subarray(0, offset);
          const length = part.payload[7];
          if (!length || length > 239 || length > limit - offset) throw new Error('Некоректний блок файлу ' + name + '.');
          bytes.set(part.payload.subarray(15, 15 + length), offset);
          offset += length;
          if (offset === size || length < 239) return bytes.subarray(0, offset);
        }
        throw new Error('Неочікуваний розмір файлу ' + name + '.');
      } finally {
        await this.ftp(1, session, 0, 0).catch(() => {});
      }
    };
    const result = (this.reading || Promise.resolve()).then(read);
    this.reading = result.catch(() => {});
    return result;
  }

  async uart() {
    return uartStats(decode.decode(await this.readFile('@SYS/uarts.txt', 16384)));
  }

  // Default values of this firmware: name → value. Needs a board built with parameter defaults.
  async defaults() {
    return packedDefaults(await this.readFile('@PARAM/param.pck?withdefaults=1', 131072));
  }
}
// ArduPilot's packed list: the board adds a default only where the value differs from it.
function packedDefaults(bytes) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (bytes.length < 6 || data.getUint16(0, true) !== 0x671c) throw new Error('Прошивка не віддає типових значень.');
  const readers = {1:[1,o => data.getInt8(o)], 2:[2,o => data.getInt16(o, true)], 3:[4,o => data.getInt32(o, true)], 4:[4,o => data.getFloat32(o, true)]};
  const result = new Map();
  let offset = 6, name = '';
  while (offset < bytes.length) {
    if (!bytes[offset]) { offset++; continue; }   // Padding before a block boundary.
    const [size, read] = readers[bytes[offset] & 15] || [];
    const other = bytes[offset] >> 4 & 1, common = bytes[offset+1] & 15, length = (bytes[offset+1] >> 4) + 1;
    const value = offset + 2 + length;
    if (!size || value + size * (1 + other) > bytes.length) throw new Error('Некоректний список типових значень.');
    name = name.slice(0, common) + decode.decode(bytes.subarray(offset + 2, value));
    result.set(name, read(value + size * other));
    offset = value + size * (1 + other);
  }
  if (result.size !== data.getUint16(2, true)) throw new Error('Список типових значень неповний.');
  return result;
}
async function openUdp(portNumber) {
  const headers = { 'X-Mini': location.hash.slice(1) };
  async function exchange(path, body) {
    const response = await fetch('/' + path, {method: 'POST', headers, body});
    if (response.status === 423) throw new Error('Не вдалося відкрити UDP ' + portNumber + '. Відключи попередню сесію або перевір порт.');
    if (!response.ok) throw new Error('Помилка UDP. Перевір локальний порт і перезапусти udp.py.');
    return response;
  }
  headers['X-Session'] = await (await exchange('open', portNumber)).text();
  let closed = false;
  const port = {
    udp: true,
    sys: 0,
    readable: new ReadableStream({
      async pull(controller) {
        // The browser never calls pull again after an empty one, so wait here until data comes.
        while (!closed) {
          const response = await exchange('read');
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (closed) return;
          if (bytes.length) return controller.enqueue(bytes);
        }
      },
      cancel() { closed = true; },
    }),
    writable: new WritableStream({write: bytes => {
      headers['X-Sys'] = String(port.sys);
      return exchange('send', bytes);
    }}),
    sources: async () => (await exchange('sources')).json(),
    close: () => exchange('close'),
  };
  return port;
}
