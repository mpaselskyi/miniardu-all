const crcExtra = new Map([
  [0, 50], [1, 124], [20, 214], [21, 159], [22, 220], [23, 168], [24, 24], [27, 144], [30, 39],
  [35, 244], [36, 222], [66, 148], [65, 118], [76, 152], [77, 143], [100, 175], [110, 84], [126, 220], [132, 85], [147, 154],
  [173, 83], [191, 92], [192, 36], [253, 83], [11030, 144], [11031, 133], [11032, 85],
]);

if (typeof mavFields !== 'undefined') {
  for (const [id,definition] of Object.entries(mavFields)) crcExtra.set(Number(id),definition[1]);
}

function checksum(bytes, extra) {
  let crc = 65535;
  for (const byte of [...bytes, extra]) {
    let t = byte ^ (crc & 255);
    t ^= (t << 4) & 255;
    crc = ((crc >>> 8) ^ (t << 8) ^ (t << 3) ^ (t >>> 4)) & 65535;
  }
  return crc;
}

// Ground stations use 255 / 190. A board forwards nothing between two links with the same numbers,
// so this page needs its own component to see Mission Planner on another port.
const OWN_COMP = 25;

function frame(id, payload, seq, v2) {
  let length = payload.length;
  while (v2 && length > 1 && payload[length - 1] === 0) length--;
  const header = v2 ? [253, length, 0, 0, seq, 255, OWN_COMP, id & 255, id >>> 8, id >>> 16]
    : [254, length, seq, 255, OWN_COMP, id];
  const bytes = new Uint8Array(header.length + length + 2);
  bytes.set(header);
  bytes.set(payload.subarray(0, length), header.length);
  const crc = checksum(bytes.subarray(1, -2), crcExtra.get(id));
  bytes.set([crc & 255, crc >>> 8], bytes.length - 2);
  return bytes;
}

class PacketReader {
  pending = new Uint8Array();
  onUnknown = null;

  push(chunk) {
    const bytes = new Uint8Array(this.pending.length + chunk.length);
    bytes.set(this.pending);
    bytes.set(chunk, this.pending.length);
    const messages = [];
    let offset = 0;
    while (offset < bytes.length) {
      const v2 = bytes[offset] === 253;
      if (!v2 && bytes[offset] !== 254) { offset++; continue; }
      const header = v2 ? 10 : 6;
      if (offset + header > bytes.length) break;
      const length = bytes[offset + 1];
      const end = offset + header + length;
      const tail = end + 2 + (v2 && (bytes[offset + 2] & 1) ? 13 : 0);
      if (tail > bytes.length) break;
      const id = v2 ? bytes[offset + 7] | bytes[offset + 8] << 8 | bytes[offset + 9] << 16 : bytes[offset + 5];
      const extra = crcExtra.get(id);
      if (extra !== undefined) {
        if (checksum(bytes.subarray(offset + 1, end), extra) !== (bytes[end] | bytes[end + 1] << 8)) {
          offset++;
          continue;
        }
        const payload = new Uint8Array(255);
        payload.set(bytes.subarray(offset + header, end));
        messages.push({ id, v2, length, seq:bytes[offset+(v2?4:2)], sys: bytes[offset + (v2 ? 5 : 3)], comp: bytes[offset + (v2 ? 6 : 4)],
          payload, data: new DataView(payload.buffer) });
      } else {
        // Without a definition the checksum cannot be verified, so report the header only.
        this.onUnknown?.({id, length, v2, seq:bytes[offset+(v2?4:2)], sys:bytes[offset+(v2?5:3)], comp:bytes[offset+(v2?6:4)]});
      }
      offset = tail;
    }
    this.pending = bytes.slice(offset);
    return messages;
  }
}

const encode = new TextEncoder();
const decode = new TextDecoder();
const textAt = bytes => decode.decode(bytes).split('\0')[0];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function command(board, id, params) {
  const bytes = new Uint8Array(33);
  const data = new DataView(bytes.buffer);
  params.forEach((value, i) => data.setFloat32(4 * i, value, true));
  data.setUint16(28, id, true);
  bytes.set([board.sys, board.comp], 30);
  return bytes;
}

function parseParams(text) {
  const params = new Map();
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.split('#')[0].trim();
    if (!line) continue;
    const fields = line.split('\t');
    const pair = fields.length >= 5 ? fields.slice(2, 4) : line.split(/\s*[,=]\s*|\s+/);
    const [name, value] = pair;
    const parsed = Number(value);
    const number = Math.fround(parsed);
    if (Number.isInteger(parsed) && parsed!==number)
      throw new Error('Рядок '+(index+1)+' · число неможливо передати без втрати точності.');
    if (pair.length !== 2 || !/^[A-Z][A-Z0-9_]{0,15}$/.test(name) ||
        !/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i.test(value) ||
        !Number.isFinite(number) || params.has(name)) {
      throw new Error(`Перевір параметр у рядку ${index + 1}.`);
    }
    params.set(name, number);
  }
  if (!params.size) throw new Error('У файлі немає параметрів.');
  return params;
}

function compareParams(reference, actual) {
  const diff = [];
  let equal = 0;
  for (const name of [...new Set([...reference.keys(), ...actual.keys()])].sort()) {
    const a = reference.get(name);
    const b = actual.get(name);
    if (a === b) equal++;
    else diff.push([name, a, b, a === undefined ? 'Тільки на борту' : b === undefined ? 'Тільки у файлі' : 'Відрізняється']);
  }
  return { diff, equal };
}

function uartStats(text) {
  if (!text.startsWith('UARTV1')) throw new Error('Невідомий формат статистики UART.');
  const ports = new Map();
  for (const line of text.split('\n')) {
    const match = /^(SERIAL\d+|IOMCU)\s+(\S+).*?TXBD=\s*(\d+)\s+RXBD=\s*(\d+)\s+RXDRP=\s*(\d+)/.exec(line);
    if (match) ports.set(match[1], { device: match[2], tx: +match[3] / 10000, rx: +match[4] / 10000, dropped: +match[5] });
  }
  if (!ports.size) throw new Error('Прошивка не повернула лічильники UART.');
  return ports;
}

const crc8 = (bytes, start, end, poly) => {
  let crc = 0;
  for (; start < end; start++) {
    crc ^= bytes[start];
    for (let bit = 0; bit < 8; bit++) crc = ((crc << 1) ^ (crc & 128 ? poly : 0)) & 255;
  }
  return crc;
};
const crc16 = (bytes, start, end) => {
  let crc = 0;
  for (; start < end; start++) {
    crc ^= bytes[start] << 8;
    for (let bit = 0; bit < 8; bit++) crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 65535;
  }
  return crc;
};
const sumOf = (bytes, start, end) => { let sum = 0; while (start < end) sum += bytes[start++]; return sum; };
const hexDigits = (bytes, at) => /^[0-9a-f]{2}$/i.test(decode.decode(bytes.subarray(at, at + 2))) ? parseInt(decode.decode(bytes.subarray(at, at + 2)), 16) : -1;

// Each entry: name, valid frames needed, and a check that returns the length of a whole valid frame at i, or 0.
// Weak checksums need more frames in a row.
const uartFormats = [
  ['GPS UBX', 1, (b, i, left) => {
    if (b[i] !== 0xb5 || b[i+1] !== 0x62 || left < 8) return 0;
    const end = i + 6 + (b[i+4] | b[i+5] << 8);
    if (end + 2 > b.length) return 0;
    let x = 0, y = 0;
    for (let p = i + 2; p < end; p++) { x = (x + b[p]) & 255; y = (y + x) & 255; }
    return b[end] === x && b[end+1] === y ? end + 2 - i : 0;
  }],
  ['GPS NMEA', 1, (b, i) => {
    if (b[i] !== 36 || !(b[i+1] >= 65 && b[i+1] <= 90)) return 0;
    let end = i + 1, crc = 0;
    while (end < b.length && end - i < 120 && b[end] !== 42 && b[end] >= 32 && b[end] < 127) crc ^= b[end++];
    return b[end] === 42 && end - i > 5 && hexDigits(b, end + 1) === crc ? end + 3 - i : 0;
  }],
  ['GPS Septentrio SBF', 1, (b, i, left) => {
    if (b[i] !== 36 || b[i+1] !== 64 || left < 8) return 0;
    const length = b[i+6] | b[i+7] << 8;
    return length >= 8 && length % 4 === 0 && length <= left && crc16(b, i + 4, i + length) === (b[i+2] | b[i+3] << 8) ? length : 0;
  }],
  ['MSP', 2, (b, i, left) => mspFrame(b, i, left, fn => fn !== 182 && fn !== 0x1f01 && fn !== 0x1f02)],
  ['MSP DisplayPort (OSD)', 2, (b, i, left) => mspFrame(b, i, left, fn => fn === 182)],
  ['MSP оптичний потік / далекомір', 2, (b, i, left) => mspFrame(b, i, left, fn => fn === 0x1f01 || fn === 0x1f02)],
  ['CRSF / ELRS', 3, (b, i, left) => {
    const length = b[i+1];
    return [0xc8, 0xea, 0xee, 0xec].includes(b[i]) && length >= 3 && length <= 62 && left >= length + 2 &&
      crc8(b, i + 2, i + length + 1, 0xd5) === b[i+length+1] ? length + 2 : 0;
  }],
  ['Ghost (GHST)', 3, (b, i, left) => {
    const length = b[i+1];
    return [0x82, 0x83, 0x89].includes(b[i]) && length >= 3 && length <= 62 && left >= length + 2 &&
      crc8(b, i + 2, i + length + 1, 0xd5) === b[i+length+1] ? length + 2 : 0;
  }],
  ['FlySky iBUS', 2, (b, i, left) => b[i] === 32 && b[i+1] === 64 && left >= 32 &&
    ((65535 - sumOf(b, i, i + 30)) & 65535) === (b[i+30] | b[i+31] << 8) ? 32 : 0],
  ['Ймовірно SBUS', 3, (b, i, left) => b[i] === 15 && left >= 25 && [0, 4, 20, 36, 52].includes(b[i+24]) && !(b[i+23] & 0xf0) &&
    (left < 26 || b[i+25] === 15) ? 25 : 0],
  ['Лідар Benewake / TFmini', 3, (b, i, left) => b[i] === 0x59 && b[i+1] === 0x59 && left >= 9 && (sumOf(b, i, i + 8) & 255) === b[i+8] ? 9 : 0],
  ['Оптичний потік MicoLink (MTF)', 2, (b, i, left) => b[i] === 0xef && left >= 7 + b[i+5] && b[i+5] <= 64 &&
    (sumOf(b, i, i + 6 + b[i+5]) & 255) === b[i+6+b[i+5]] ? 7 + b[i+5] : 0],
  ['Оптичний потік CXOF', 4, (b, i, left) => b[i] === 0xfe && b[i+1] === 4 && left >= 9 && b[i+8] === 0xaa ? 9 : 0],
  ['Ймовірно телеметрія ESC (BLHeli / KISS)', 3, (b, i, left) => left >= 10 && b[i] < 180 && b[i+1] + b[i+2] > 0 && crc8(b, i, i + 9, 7) === b[i+9] ? 10 : 0],
];
function mspFrame(b, i, left, wanted) {
  if (b[i] !== 36 || ![60, 62, 33].includes(b[i+2])) return 0;
  if (b[i+1] === 77 && left >= 6 + b[i+3]) {
    const end = i + 5 + b[i+3];
    let sum = 0;
    for (let p = i + 3; p < end; p++) sum ^= b[p];
    return sum === b[end] && wanted(b[i+4]) ? end + 1 - i : 0;
  }
  if (b[i+1] === 88 && left >= 9) {
    const end = i + 8 + (b[i+6] | b[i+7] << 8);
    return end < b.length && crc8(b, i + 3, end, 0xd5) === b[end] && wanted(b[i+4] | b[i+5] << 8) ? end + 1 - i : 0;
  }
  return 0;
}

// Name the protocol in a piece of a UART stream, or return an empty string.
function detectUart(bytes) {
  const messages = new PacketReader().push(bytes);
  if (messages.length > 1 || messages.length && bytes.length < 600) {
    const from = new Map();
    for (const m of messages) {
      const key = m.sys + ' / ' + m.comp;
      if (!from.has(key)) from.set(key, new Set());
      from.get(key).add(typeof mavFields !== 'undefined' && mavFields[m.id]?.[0] || '#' + m.id);
    }
    const version = [...new Set(messages.map(m => m.v2 ? 2 : 1))].sort().join(' і ');
    return 'MAVLink ' + version + ' · ' + [...from].slice(0, 3).map(([key, names]) => 'SYS / COMP ' + key + ': ' + [...names].slice(0, 4).join(', ') +
      (names.size > 4 ? '…' : '')).join('; ');
  }
  let best = '', most = 0;
  for (const [name, needed, frame] of uartFormats) {
    let found = 0, covered = 0;
    for (let i = 0; i < bytes.length;) {
      const length = frame(bytes, i, bytes.length - i);
      if (length) { found++; covered += length; i += length; }
      else i++;
    }
    // The right format explains most of the stream; chance matches of weak checks do not.
    if (found >= needed && covered > most && (needed < 3 || covered * 2 > bytes.length)) { most = covered; best = name; }
  }
  if (best) return best;
  // Torn frames: a driver on the board took a part of the bytes. Typical headers still show the format.
  let ubx = 0;
  for (let i = 0; i + 5 < bytes.length; i++)
    if (bytes[i] === 0xb5 && bytes[i+1] === 0x62 && [1,2,5,6,10,13,16,19,33,39,41].includes(bytes[i+2]) && bytes[i+5] < 8) ubx++;
  const text = decode.decode(bytes);
  if (ubx >= 2) return 'Ймовірно GPS UBX (пакети неповні)';
  if ((text.match(/\$(?:G[NPLABQ]|BD)[A-Z]{3},/g) || []).length >= 2) return 'Ймовірно GPS NMEA (пакети неповні)';
  if ((text.match(/\$[MX][<>]/g) || []).length >= 3) return 'Ймовірно MSP (пакети неповні)';
  const printable = bytes.reduce((n, b) => n + (b >= 32 && b < 127 || b === 10 || b === 13 || b === 9), 0);
  if (bytes.length >= 24 && printable > bytes.length * .97) return 'Текст: «' + text.replace(/\s+/g, ' ').trim().slice(0, 40) + '»';
  return '';
}
