async function loadApj(file) {
  if (/\.(hex|bin|dfu)$/i.test(file.name)) throw new Error('Тут потрібен файл .apj. Файли .hex, .bin і .dfu пишуть через режим DFU (кнопка BOOT), наприклад у Mission Planner.');
  if (file.size > 32 * 1024 * 1024) throw new Error('Завеликий файл .apj.');
  const apj = JSON.parse(await file.text());
  if (!['APJFWv1', 'PX4FWv1'].includes(apj.magic) || !Number.isInteger(apj.board_id) ||
      apj.board_id <= 0 || !apj.image) throw new Error('Некоректний файл .apj.');
  // Every ArduPilot build carries extf_image, mostly an empty one. Only its size tells if it is used.
  if (apj.extf_image_size > 0) throw new Error('Частина цієї прошивки пишеться в зовнішню flash. Mini Ardu цього ще не вміє, проший у Mission Planner.');
  const compressed = Uint8Array.from(atob(apj.image), byte => byte.charCodeAt(0));
  const reader = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 16 * 1024 * 1024) throw new Error('Розпакований розмір прошивки перевищує 16 МіБ.');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (!size || (apj.image_size !== undefined && apj.image_size !== size)) throw new Error('Розмір image у .apj не збігається.');
  const image = new Uint8Array(Math.ceil(size / 4) * 4).fill(255);
  let offset = 0;
  for (const chunk of chunks) { image.set(chunk, offset); offset += chunk.length; }
  return { board: apj.board_id, image, name: file.name };
}

function flashCrc(image, flashSize) {
  let crc = 0;
  for (let i = 0; i < flashSize; i++) {
    crc ^= i < image.length ? image[i] : 255;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return crc >>> 0;
}

// One open port that may hold the ArduPilot bootloader.
class Bootloader {
  queue = [];
  lost = false;
  wake = null;
  beat = null;
  ack = null;

  static async open(port) {
    await port.open({ baudRate: 115200, bufferSize: 16384 });
    return new Bootloader(port);
  }

  constructor(port) {
    this.port = port;
    this.reader = port.readable.getReader();
    this.writer = port.writable.getWriter();
    this.writer.closed.catch(() => {});
    this.receiving = this.receive();
  }

  async receive() {
    const parser = new PacketReader();
    try {
      for (;;) {
        const { done, value } = await this.reader.read();
        if (done) break;
        if (!this.info) for (const message of parser.push(value)) {
          if (message.id === 0 && message.comp === 1 && message.payload[5] === 3) this.beat = message;
          if (message.id === 77 && message.data.getUint16(0, true) === 246) this.ack = message;
        }
        for (const byte of value) this.queue.push(byte);
        if (this.queue.length > 65536) this.queue.length = 0;
        this.wake?.();
      }
    } catch { /* The next exchange reports the lost port. */ }
    this.lost = true;
    this.wake?.();
  }

  async exchange(command, bytes = 0, timeout = 2000) {
    const until = performance.now() + timeout;
    await this.writer.write(Uint8Array.from([...command, 0x20]));
    while (this.queue.length < bytes + 2 && !this.lost && performance.now() < until)
      await Promise.race([new Promise(resolve => { this.wake = resolve; }), sleep(Math.min(100, until - performance.now()))]);
    if (this.queue.length < bytes + 2) throw new Error(this.lost ? 'Зв’язок із платою обірвався.' : 'Bootloader не відповів.');
    const response = Uint8Array.from(this.queue.splice(0, bytes + 2));
    if (response[bytes] !== 0x12 || response[bytes + 1] !== 0x10) {
      const code = response[bytes] === 0x12 ? response[bytes + 1] : 0;
      throw Object.assign(new Error('Bootloader відповів: ' + ({0x11:'операція не вдалася (FAILED)', 0x13:'запит некоректний (INVALID)'}[code] ||
        'незрозуміло, ' + [...response].map(byte => byte.toString(16).padStart(2, '0')).join(' ')) + '.'), {code});
    }
    return bytes === 4 ? new DataView(response.buffer).getUint32(0, true) : undefined;
  }

  // Null when something else is on this port.
  async identify(attempts = 2) {
    for (let attempt = 0; attempt < attempts && !this.lost; attempt++) {
      this.queue.length = 0;
      try {
        await this.exchange([0x21], 0, 300);
        const revision = await this.exchange([0x22, 1], 4, 500);
        const board = await this.exchange([0x22, 2], 4, 500);
        const size = await this.exchange([0x22, 4], 4, 500);
        if (revision < 2 || revision > 20 || !board || !size) continue;
        return this.info = { revision, board, size };
      } catch { /* A USB bootloader may still be starting, or this is not one. */ }
    }
    return null;
  }

  // Erase and write the whole image. A failure tells at which byte the board stopped accepting it.
  async write(image, progress) {
    // After a broken attempt the bootloader still holds a few old words and would write them into
    // the erased flash. Asking for the checksum makes it drop them first.
    await this.exchange([0x29], 4, 7000);
    progress(0, 'Стираю стару прошивку, до 25 с…');
    await this.exchange([0x23], 0, 25000);
    for (let offset = 0; offset < image.length; offset += 252) {
      const part = image.subarray(offset, offset + 252);
      try { await this.exchange([0x27, part.length, ...part]); }
      catch (error) { error.offset = offset; throw error; }
      if (offset % (252 * 16) === 0) progress(95 * offset / image.length, 'Записую ' + Math.floor(100 * offset / image.length) + ' %. Не виймай кабель.');
    }
    progress(96, 'Перевіряю CRC…');
    if (await this.exchange([0x29], 4, 7000) !== flashCrc(image, this.info.size)) throw Object.assign(new Error('CRC не збігся.'), {offset:-1});
  }

  // Leave the bootloader and start the firmware.
  async boot() { await this.writer.write(Uint8Array.of(0x30, 0x20)).catch(() => {}); }

  async close() {
    await this.reader.cancel().catch(() => {});
    await this.receiving;
    this.reader.releaseLock();
    this.writer.releaseLock();
    await this.port.close().catch(() => {});
  }
}

const portName = port => port.name || 'вибраний порт';

// Ask a running ArduPilot to restart into its bootloader. Returns the bootloader if it is already there.
async function leaveArduPilot(port, progress) {
  progress(0, 'Перевіряю ' + portName(port) + '…');
  const loader = await Bootloader.open(port);
  let ready = false;
  try {
    if (await loader.identify()) { ready = true; return loader; }
    for (const until = performance.now() + 2500; !loader.beat && !loader.lost && performance.now() < until;) await sleep(50);
    if (!loader.beat) {
      progress(0, 'ArduPilot не відповідає на ' + portName(port) + '. Перевір вибраний порт або вийми і встав USB-кабель.');
      return null;
    }
    if (loader.beat.payload[6] & 128) throw new Error('Борт озброєний. Спочатку роззброй його.');
    progress(0, 'Переводжу плату в bootloader…');
    await loader.writer.write(frame(76, command(loader.beat, 246, [3]), 0, loader.beat.v2));
    for (const until = performance.now() + 1500; !loader.ack && !loader.lost && performance.now() < until;) await sleep(30);
    if (loader.ack?.payload[2]) throw new Error('Борт відмовився переходити в bootloader. MAV_RESULT ' + loader.ack.payload[2] + '.');
    progress(0, 'Шукаю bootloader…');
    return null;
  } finally { if (!ready) await loader.close(); }
}

// Try every port again and again, as Mission Planner does: the board may come back on another one.
async function findBootloader(first, wantedBoard, progress, needPort) {
  const start = performance.now(), limit = 60000;
  let other = '';
  while (performance.now() - start < limit) {
    for (const port of await comPorts.candidates(first)) {
      let loader;
      try { loader = await Bootloader.open(port); } catch { continue; }
      const info = await loader.identify().catch(() => null);
      if (info && (!wantedBoard || info.board === wantedBoard)) return loader;
      if (info && comPorts.same(port, first)) return loader;
      if (info) other = ' Є bootloader іншої плати, ID ' + info.board + '.';
      await loader.close();
    }
    const left = Math.ceil((limit - (performance.now() - start)) / 1000);
    if (performance.now() - start > 6000) {
      needPort(true);
      progress(0, 'Bootloader ще не видно. Перевір порт або вийми USB-кабель і встав знову. Шукаю ще ' + left + ' с.' + other);
    }
    await sleep(250);
  }
  throw new Error('Bootloader не знайдено. Якщо на платі ніколи не було ArduPilot, спершу запиши файл with_bl.hex через DFU.' + other);
}

async function reachBootloader(port, wantedBoard, progress, needPort) {
  return await leaveArduPilot(port, progress) || await findBootloader(port, wantedBoard, progress, needPort);
}

async function programApj(port, firmware, confirm, progress, needPort) {
  const loader = await reachBootloader(port, firmware.board, progress, needPort);
  needPort(false);
  let erased = false;
  try {
    const { revision, board, size } = loader.info;
    if (revision < 3 || revision > 5) throw new Error(`Версія протоколу bootloader ${revision} не підтримується.`);
    if (board !== firmware.board) throw new Error(`Файл не для цієї плати: ID плати ${board}, ID у файлі ${firmware.board}. Нічого не стерто.`);
    if (size < firmware.image.length || size > 16 * 1024 * 1024 || size % 4) throw new Error('Прошивка не вміщується або bootloader повернув некоректний розмір flash.');
    if (!confirm(board, portName(loader.port))) {
      progress(0, 'Запис скасовано. Плата повертається до старої прошивки.');
      return false;
    }
    erased = true;
    try { await loader.write(firmware.image, progress); }
    catch (error) {
      if (loader.lost || error.offset === undefined) throw error;
      const place = failure => failure.offset < 0 ? '' : ' Місце: байт ' + failure.offset + ' із ' + firmware.image.length + '.';
      progress(0, error.message + place(error) + ' Стираю й пишу ще раз, спроба 2 з 2…');
      await sleep(1500);   // Let the bootloader give up on a half-received block.
      const info = loader.info;
      if (!await loader.identify(4)) { loader.info = info; error.message += place(error); throw error; }
      try { await loader.write(firmware.image, progress); }
      catch (again) {
        again.message += place(again);
        if (again.offset >= 0 && again.offset === error.offset) again.message += ' Обидві спроби спинилися там само: схоже, плата не приймає запис у цьому місці flash.';
        throw again;
      }
    }
    erased = false;
    progress(100, 'Записано, CRC збігся. Плата запускається, тепер можна підключатися.');
    return true;
  } catch (error) {
    if (erased) error.message += ' Прошивка на платі неповна, але bootloader цілий. Вийми і встав USB та натисни «Прошити» ще раз. Якщо не допоможе, запиши файл with_bl.hex через DFU (кнопка BOOT); він може скинути параметри.';
    throw error;
  } finally {
    // Never leave a board with working firmware waiting in the bootloader.
    if (!erased) await loader.boot();
    await loader.close();
  }
}
