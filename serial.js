// COM ports. The local server lists them by name, like Mission Planner does.
// Without it (GitHub Pages, no pyserial) the browser shows its own port picker.
const comPorts = (() => {
  const onServer = location.hostname === '127.0.0.1';
  const known = new Map();
  const wanted = {};
  let list = null, asking = false, tried = false;

  async function call(path, body, key) {
    const headers = { 'X-Mini': location.hash.slice(1), ...(key ? { 'X-Session': key } : {}) };
    const response = await fetch('/' + path, { method: 'POST', headers, body, keepalive: path === 'serial-close' });
    if (response.status === 423) throw new Error('Порт зайнятий або зник. Закрий Mission Planner та інші програми, що його тримають.');
    // The server was restarted and has a new key: fetch the page with it.
    if (response.status === 403 && path === 'ports' && !link) location.replace('/start' + location.search);
    if (!response.ok) throw new Error('Зв’язок із COM-портом перервався.');
    return response;
  }

  // Same shape as a Web Serial port, so the rest of the page does not care which one it has.
  class LocalPort {
    readable = null;
    writable = null;
    key = '';

    async open({ baudRate, parity = 'none', stopBits = 1 }) {
      const key = await (await call('serial-open', JSON.stringify({ name: this.name, baudRate, parity, stopBits }))).text();
      let closed = false;
      this.key = key;
      this.readable = new ReadableStream({
        async pull(controller) {
          while (!closed) {
            const bytes = new Uint8Array(await (await call('serial-read', '', key)).arrayBuffer());
            if (closed) return;
            if (bytes.length) return controller.enqueue(bytes);
          }
        },
        cancel() { closed = true; },
      });
      this.writable = new WritableStream({ write: bytes => call('serial-write', bytes, key) });
    }

    async close() {
      const key = this.key;
      this.key = '';
      this.readable = this.writable = null;
      if (key) await call('serial-close', '', key);
    }
  }

  async function refresh() {
    if (!onServer || !location.hash || asking) return;
    asking = true;
    try {
      const found = await (await call('ports', '')).json();
      list = found && found.map(info => {
        if (!known.has(info.name)) known.set(info.name, new LocalPort());
        return Object.assign(known.get(info.name), info);
      });
    } catch { list = null; }
    asking = false;
    tried = true;
    for (const id of ['com', 'probe-com']) fill($(id), id);
  }

  function fill(select, id) {
    // The header list belongs to USB only; render() decides about it.
    select.closest('label').hidden = !list || select.id === 'com' && $('transport').value === 'UDP';
    if (!list) return;
    const signature = list.map(port => port.name + port.title).join('|');
    if (select.dataset.ports !== signature) {
      select.dataset.ports = signature;
      select.replaceChildren(...list.map(port => new Option(port.name + (port.title ? ' · ' + port.title : ''), port.name)));
      // A board that restarts comes back under the same name: never move to another port by itself.
      if (wanted[id] && !list.some(port => port.name === wanted[id])) select.add(new Option(wanted[id] + ' · від’єднано', wanted[id]));
      if (!select.length) select.add(new Option('COM-портів немає', ''));
      if (wanted[id]) select.value = wanted[id];
    }
    select.onchange = () => { wanted[id] = select.value; };
    wanted[id] ??= list.length ? select.value : undefined;
  }

  async function choose(id = 'com') {
    if (list) {
      const name = $(id).value;
      await refresh();
      const port = list?.find(item => item.name === name);
      if (!port) throw new Error(name ? name + ' від’єднано. Перевір USB-кабель або вибери інший порт.' : 'COM-портів немає. Перевір USB-кабель.');
      return port;
    }
    if (!('serial' in navigator)) throw new Error('Потрібен Chrome або Edge на комп’ютері.');
    const asked = performance.now();
    try { return await navigator.serial.requestPort(); }
    catch (error) {
      if (error.name === 'NotFoundError' && performance.now() - asked < 400)
        throw new Error('Цей браузер не показує вікна вибору COM-порту. Відкрий сторінку в Chrome або Edge.');
      throw error;
    }
  }

  // Ports that may hold a bootloader. The browser returns only those the user has already allowed.
  async function candidates(first) {
    if (!list) return (await navigator.serial.getPorts()).filter(port => port.connected !== false);
    await refresh();
    return (list || []).filter(port => port.usb).sort((a, b) => same(b, first) - same(a, first));
  }
  const same = (a, b) => a === b || Boolean(a?.serial && a.serial === b?.serial);

  addEventListener('pagehide', () => { for (const port of known.values()) if (port.key) void port.close().catch(() => {}); });
  if (onServer && !location.hash) {
    fetch('/miniardu-ready').then(answer => answer.text())
      .then(text => { if (text === 'MiniArduAll') location.replace('/start' + location.search); }).catch(() => {});
  }
  // The list needs helpers from app.js, which loads after this file.
  addEventListener('DOMContentLoaded', () => {
    void refresh();
    setInterval(() => { if (!document.hidden) void refresh(); }, 2000);
  });
  return { choose, candidates, same, refresh, get listed() { return Boolean(list); },
    // True when the browser's own window is the only way to choose a port.
    get missing() { return !onServer || tried && !list; },
    get usable() { return Boolean(list) || 'serial' in navigator; } };
})();
