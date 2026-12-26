const $ = id => document.getElementById(id);
const set = (id, text) => { $(id).textContent = text; };
function showTheme(dark) {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  $('theme').setAttribute('aria-pressed', String(dark));
  set('theme', dark ? '☀ Світла' : '☾ Темна');
}
showTheme(document.documentElement.dataset.theme === 'dark');
$('theme').onclick = () => {
  showTheme(document.documentElement.dataset.theme !== 'dark');
  try { localStorage.setItem('miniardu.theme', document.documentElement.dataset.theme); }
  catch { /* The theme still works for the current session. */ }
};

const supported = 'serial' in navigator;
const groups = [
  ['Усі групи', /^/], ['Фільтри IMU та notch', /^INS_.*(?:FILT|NTCH|HNTCH)/],
  ['Гіроскопи й акселерометри', /^(INS|AHRS)/], ['EKF', /^(EK[23]|EKF)/],
  ['Акумулятори й монітори', /^(BATT|BAT[0-9])/], ['Мотори й ESC', /^(MOT|SERVO|ESC|BRD_PWM)/],
  ['GPS і компас', /^(GPS|COMPASS)/], ['Лідар, оптичний потік і барометр', /^(RNGFND|FLOW|BARO)/],
  ['UART і MAVLink', /^(SERIAL|MAV[0-9_]|SR[0-9])/], ['Пульт і канали', /^(RC[0-9_]|RSSI)/],
  ['PreArm і failsafe', /^(ARMING|FS_)/], ['PID і налаштування польоту', /^(ATC|PID|PSC|ACRO|ANGLE|WPNAV)/],
  ['Інші', /^/],
];
const protocolNames = new Map([[-1,'Вимкнено'],[0,'Console'],[1,'MAVLink 1'],[2,'MAVLink 2'],[5,'GPS'],
  [9,'Далекомір'],[11,'LiDAR 360'],[16,'ESC телеметрія'],[18,'Оптичний потік'],[23,'RCIN'],[28,'Lua'],
  [32,'MSP'],[33,'DJI FPV'],[42,'DisplayPort'],[43,'MAVLink HL'],[45,'DDS']]);
const baudCodes = new Map([[1,1200],[2,2400],[4,4800],[9,9600],[19,19200],[38,38400],[57,57600],
  [111,111100],[115,115200],[230,230400],[460,460800],[921,921600],[1500,1500000],[2000,2000000]]);

let link, page = 'diagnostics', opening = false, operation = '', uartBusy = false, uartNext = 0;
const rawChannels = new Map();
let lastPrearmPass = 0;
let loadingParams = null;
let paramsComplete = false;
let live = new Map(), esc = new Map(), ranging = new Map(), batteries = new Map(), log = [], configured = new Map(), rates = new Map();
let reference = null, firmware = null, motorUntil = 0, uartSample = -Infinity, uartError = '';
const numeric = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 3 });

// Status of each part of the board, read by the «Діагностика» screen.
const health = new Map();
for (const [index, [name]] of groups.entries()) $('group').add(new Option(name, index));
function servoFunctions() {
  return [...configured.values()].filter(p => /^SERVO[0-9]+_FUNCTION$/.test(p.name))
    .sort((a,b) => a.name.localeCompare(b.name,'en',{numeric:true}));
}
let uncertainMap = null;
function swapOutput(number, name, status = 'map-status') {
  const board = link, params = configured;
  const code = motorCode(number);
  return run('motor-map', async () => {
    if (!paramsComplete || uncertainMap === params) throw new Error('Зчитай параметри повторно.');
    if (performance.now() < motorUntil) throw new Error('Дочекайся завершення тесту.');
    const pins = servoFunctions();
    const target = pins.find(p => p.name === name);
    const previous = pins.find(p => p.value === code);
    if (!target || previous === target) return;
    const old = target.value;
    if (old && !motorNumber(old)) throw new Error('Спочатку звільни вихід з іншою функцією.');
    if (pins.filter(p => p.value === code).length > 1 ||
        (old && pins.filter(p => p.value === old).length > 1))
      throw new Error('Спочатку вимкни дублікати на вкладці «Серви».');
    const describe = v => v ? 'Мотор ' + motorNumber(v) : 'Вимкнено';
    const changes = [[target,code]];
    if (previous) changes.push([previous,old]);
    if (!confirm('Записати на борт?\n' + changes.map(([p,v]) =>
      p.name.split('_')[0] + ' · ' + describe(p.value) + ' → ' + describe(v)).join('\n'))) return;
    // Release the old owner before assigning its motor to another pin.
    const writes = previous ? [[previous,0],[target,code]] : [[target,code]];
    if (previous && old) writes.push([previous,old]);
    try {
      for (const [pin,value] of writes) {
        if (board !== link || params !== configured || !board?.online || board.board.payload[6] & 128)
          throw new Error('Перевір зв’язок та ARM.');
        pin.value = await board.setParam(pin,value);
        if (pin.value !== value) throw new Error('Борт не підтвердив запис.');
      }
      set(status,'Призначення підтверджено. Перезавантаж контролер перед тестом.');
    } catch (error) {
      uncertainMap = params;
      throw new Error(error.message + ' Можливий частковий запис. Зчитай параметри повторно.');
    } finally {
      window.channelView.syncFunctions(changes.map(([p]) => p.name));
      drawParams();
    }
  },status);
}
function motorOptions(blocked) {
  const pad = $('motor-pad');
  const steps = motorSteps();
  const pins = paramsComplete ? servoFunctions() : [];
  const motors = pins.filter(p => motorNumber(p.value));
  const duplicate = new Set(motors.map(p => p.value)).size !== motors.length;
  const signature = JSON.stringify([steps,pins.map(p => [p.name,p.value]),motorHint()]);
  if (pad.dataset.key !== signature) {
    pad.dataset.key = signature;
    pad.replaceChildren();
    for (const {seq,motor,name} of steps) {
      const cell = document.createElement('div');
      const button = document.createElement('button');
      button.textContent = name + ' · ' + String.fromCharCode(64+seq);
      button.onclick = () => runMotor(seq,false);
      cell.append(button);
      if (motor) {
        const code = motorCode(motor);
        const picker = document.createElement('select');
        picker.setAttribute('aria-label','Вихід мотора '+motor);
        picker.add(new Option('Вибери вихід',''));
        picker.options[0].disabled = true;
        for (const pin of pins) {
          if (pin.value && !motors.includes(pin)) continue;
          if (!motors.some(p => p.value === code) && pin.value) continue;
          picker.add(new Option(pin.name.split('_')[0],pin.name));
          if (pin.value === code) picker.value = pin.name;
        }
        picker.onchange = () => {
          const target = picker.value;
          picker.value = motors.find(p => p.value === code)?.name || '';
          void swapOutput(motor,target);
        };
        cell.append(picker);
      }
      pad.append(cell);
    }
    if (steps.length) {
      const all = document.createElement('button');
      all.textContent = 'Усі по черзі';
      all.onclick = () => runMotor(1,true);
      pad.append(all);
    }
    set('test-path',duplicate ? 'Повторні призначення моторів. Перевір вкладку «Серви».' : motorHint());
  }
  const unsafe = uncertainMap === configured || duplicate;
  for (const b of pad.querySelectorAll('button')) b.disabled = blocked || unsafe;
  for (const p of pad.querySelectorAll('select')) p.disabled = unsafe || !paramsComplete ||
    !link?.online || Boolean(operation || opening || link.board.payload[6] & 128) || performance.now() < motorUntil;
}
for (const button of document.querySelectorAll('nav button')) {
  button.onclick = () => {
    page = button.dataset.page;
    if (page === 'params') drawParams();
    if (loadingParams) prioritize(loadingParams);
    for (const tab of document.querySelectorAll('nav button')) {
      const selected = tab === button;
      tab.setAttribute('aria-pressed', selected);
      $(tab.dataset.page).hidden = !selected;
    }
    render();
    scrollTo(0,0);
  };
}

function tableRow(body, values) {
  const row = body.insertRow();
  for (const value of values) row.insertCell().textContent = value ?? '—';
  return row;
}

function card(id, text, detail = '', state = '') { health.set(id, { text, detail, state }); }

function fresh(item, ms = 3500) {
  return item && performance.now() - item.time < ms ? item.message : undefined;
}

async function requestChannels(board) {
  await board.send(76,command(board.board,511,[65,100000]));
  await sleep(2200);
  if (board !== link || !board.online || fresh(live.get(65))) return;
  // REQUEST_DATA_STREAM, MAV_DATA_STREAM_RC_CHANNELS, 5 Hz
  await board.send(66,Uint8Array.of(5,0,board.board.sys,board.board.comp,3,1));
  await sleep(1800);
  if (board !== link || !board.online || fresh(live.get(65))) return;
  await board.send(76,command(board.board,511,[35,200000]));
}

$('retry-rc').onclick = async () => {
  if (!link?.online) return;
  $('retry-rc').disabled = true;
  try { await requestChannels(link); }
  catch (error) { set('notice',error.message); }
  finally { $('retry-rc').disabled = false; }
};

function onMessage(message) {
  if (message.id === 35) {
    const recent = fresh(live.get(65),1800);
    if (recent && !recent.raw) return;
    const port = message.payload[20];
    if (port > 2) return;
    const payload = new Uint8Array(42);
    payload.fill(255,4,40);
    payload.set(message.payload.subarray(0,4));
    let count = 0;
    for (const [bank,item] of rawChannels) {
      if (performance.now()-item.time > 1600) rawChannels.delete(bank);
    }
    rawChannels.set(port,{time:performance.now(),payload:message.payload});
    for (const [bank,item] of rawChannels) {
      const n = Math.min(8,18-bank*8);
      payload.set(item.payload.subarray(4,4+n*2),4+16*bank);
      count = Math.max(count,8*bank+n);
    }
    payload[40]=count;
    payload[41]=message.payload[21];
    message={id:65,raw:true,payload,data:new DataView(payload.buffer)};
  }
  const time = performance.now();
  live.set(message.id, { message, time });
  window.channelView?.receive(message, time);
  window.accelCalibration?.receive(message);
  if (message.id === 147) batteries.set(message.payload[32], { message, time });
  if (message.id === 132 || message.id === 173) ranging.set(message.id === 132 ? message.payload[11] : -1, { message, time });
  if (message.id >= 11030 && message.id <= 11032) {
    const u16 = offset => message.data.getUint16(offset, true);
    for (let i = 0; i < 4; i++) {
      const id = 1 + 4 * (message.id - 11030) + i;
      const count = u16(32 + i * 2);
      if ((!count && !esc.has(id)) || esc.get(id)?.count === count) continue;
      esc.set(id, { time, count, values: [id, (u16(i * 2) / 100).toFixed(2),
        (u16(8 + i * 2) / 100).toFixed(2), u16(24 + i * 2), message.payload[40 + i]] });
    }
  }
  if (message.id === 253) {
    const text = textAt(message.payload.subarray(1, 51));
    if (!text) return;
    const severity = message.payload[0];
    if (log[0]?.text === text && log[0].severity === severity) log.shift();
    log.unshift({ text, time, severity, stamp: new Date().toLocaleTimeString('uk-UA') });
    log = log.slice(0, 50);
    const messages = $('messages');
    messages.replaceChildren();
    for (const item of log.slice(0, 12)) {
      const row = document.createElement('li');
      const level = document.createElement('strong');
      level.textContent = ['Аварія','Тривога','Критично','Помилка','Увага','Подія','Інфо','Діагностика'][item.severity] || 'Інфо';
      row.className = item.severity <= 3 ? 'error' : item.severity === 4 ? 'caution' : 'info';
      row.append(item.stamp + ' ', level, ' ' + item.text);
      messages.append(row);
    }
  }
}

function render() {
  const online = Boolean(link?.online);
  const armed = online && Boolean(link.board.payload[6] & 128);
  const disabled = Boolean(operation || opening);
  if (!online && link?.board && $('notice').dataset.state !== 'warn') {
    $('notice').dataset.state = 'warn';
    set('notice', 'Втрачено HEARTBEAT. Перевір підключення.');
  } else if ($('notice').dataset.state === 'warn') {
    $('notice').dataset.state = '';
    if (online) set('notice', 'Зв’язок із бортом відновлено.');
  }
  set('link', online ? `SYS ${link.board.sys} · ${armed ? 'ARMED' : 'DISARMED'}` : link ? 'Чекаю HEARTBEAT' : 'Відключено');
  $('link').dataset.state = armed ? 'warn' : online ? 'ok' : '';
  const udp = $('transport').value === 'UDP';
  $('transport').disabled = Boolean(link) || disabled;
  $('udp-options').hidden = !udp;
  $('udp-port').disabled = Boolean(link) || disabled;
  document.querySelector('.baud').hidden = udp;
  $('com-options').hidden = udp || !comPorts.listed;
  $('com').disabled = Boolean(link) || disabled;
  $('connect').textContent = link ? 'Відключити' : 'Підключити';
  $('connect').disabled = disabled || (!udp && !comPorts.usable);
  renderBoards();
  $('refresh-data').disabled = !online || disabled || Boolean(loadingParams);
  set('refresh-data',loadingParams ? 'Зчитую…' : '↻ Оновити');
  $('read-params').disabled = !online || disabled || Boolean(loadingParams);
  $('load-params').disabled = !online || disabled || Boolean(loadingParams);
  $('compare').disabled = $('compare-close').disabled = operation === 'batch';
  window.paramWriter?.controls();
  window.accelCalibration?.render();
  $('save-params').disabled = !paramsComplete || disabled;
  $('read-uart').disabled = !online || disabled || Boolean(loadingParams);
  $('reboot').disabled = udp || armed || disabled || !comPorts.usable;
  $('flash').disabled = !firmware || udp || armed || disabled || !comPorts.usable;
  const why = motorBlocked();
  motorOptions(Boolean(why));
  set('motor-why', why);
  $('motor-why').hidden = !why;

  const status = online ? fresh(live.get(1)) : null;
  const sensors = bit => {
    if (!status) return ['Очікую дані'];
    const masks = [0, 4, 8].map(offset => status.data.getUint32(offset, true) & bit);
    if (!masks[0]) return ['Не виявлено'];
    if (!masks[1]) return ['Вимкнено'];
    return masks[2] ? ['Справний', '', 'ok'] : ['Помилка', '', 'warn'];
  };
  for (const [key, bit] of [['gyro', 1], ['accel', 2], ['mag', 4], ['baro', 8], ['flow', 64]]) card(key, ...sensors(bit));
  const imu = online && fresh(live.get(27));
  if (imu) {
    for (const [key, offset, unit] of [['gyro', 14, 'мрад/с'], ['accel', 8, 'мg']]) {
      const xyz = [0, 2, 4].map(i => imu.data.getInt16(offset + i, true));
      health.get(key).detail = (`X ${xyz[0]} · Y ${xyz[1]} · Z ${xyz[2]} ${unit}`);
    }
  }
  card('heartbeat', online ? 'Є зв’язок' : 'Немає HEARTBEAT',
    online ? `MAVLink ${link.board.v2 ? '2' : '1'} · SYS ${link.board.sys}` : '', online ? 'ok' : '');
  const prearm = sensors(268435456);
  if (prearm[2] === 'ok' && !armed) lastPrearmPass = live.get(1).time;
  const reasons = [...new Set(log.filter(item => item.time > lastPrearmPass &&
    performance.now()-item.time < 45000 && /^(prearm|arm):/i.test(item.text))
    .map(item => item.text.replace(/^(prearm|arm):\s*/i,'')))];
  const blocked = !armed && online && (prearm[2] === 'warn' || reasons.length > 0);
  card('precheck', armed ? 'Борт озброєний' : blocked ? 'Є блокування' :
    prearm[2] === 'ok' ? 'Перевірка пройдена' : 'Немає підтвердження',
    blocked ? (reasons[0] || 'Очікую причину від борта') : '', blocked ? 'warn' : prearm[2]);
  health.get('precheck').reasons = blocked ? reasons : [];
  const calibration = [...log].filter(item => performance.now() - item.time < 45000 &&
    /calibrat|prearm:.*(?:accel|compass|gyros?)/i.test(item.text));
  const mag = online && fresh(live.get(191));
  const magResult = online && fresh(live.get(192), 45000);
  card('calibration', mag ? `Компас ${mag.payload[12] + 1} · калібрування ${mag.payload[16]}%`
    : magResult ? `Компас ${magResult.payload[40] + 1} · ${magResult.payload[42] === 4
      ? (magResult.payload[43] ? 'калібрування збережено' : 'калібрування завершено, очікує збереження')
      : `статус калібрування ${magResult.payload[42]}`}`
      : calibration[0]?.text || '');

  const gps = online ? fresh(live.get(24)) : undefined;
  const fix = gps?.payload[28];
  const sats = gps?.payload[29];
  card('gps', gps ? (fix >= 3 ? `Fix ${(['', '', '2D', '3D', 'DGPS', 'RTK Float', 'RTK Fixed'])[fix] || fix}`
    : fix === 2 ? '2D fix' : 'Немає fix') : 'Немає GPS_RAW_INT',
  gps && sats !== 255 ? `${sats} супутників` : '', gps ? fix >= 3 ? 'ok' : 'warn' : '');

  const distances = online ? [...ranging.values()].map(item => fresh(item)).filter(Boolean) : [];
  const ranges = distances.filter(msg => msg.id === 132 && msg.payload[10] === 0);
  const measures = ranges.length ? ranges : distances;
  const rangeLabel = measures.map(msg => {
    if (msg.id === 173) return `${numeric.format(msg.data.getFloat32(0, true))} м`;
    const cm = msg.data.getUint16(8, true);
    const valid = cm >= msg.data.getUint16(4, true) && cm <= msg.data.getUint16(6, true) && msg.payload[38] !== 1;
    return `#${msg.payload[11]} ${valid ? numeric.format(cm / 100) + ' м' : 'поза діапазоном'}`;
  });
  card('range', measures.length ? 'Надходять виміри' : 'Немає вимірів', rangeLabel.join(' · '), measures.length ? 'ok' : '');
  const voltage = status?.data.getUint16(14, true);
  const current = status?.data.getInt16(16, true);
  const remaining = status?.data.getInt8(30);
  card('battery', status && voltage !== 65535 && voltage > 0 ? `${numeric.format(voltage / 1000)} В` : 'Немає напруги',
    status ? `${current >= 0 ? numeric.format(current / 100) + ' А' : 'Струм невідомий'}${remaining >= 0 ? ' · ' + remaining + '%' : ''}` : '',
    status && voltage !== 65535 && voltage > 0 ? 'ok' : '');

  window.renderDiagnostics?.();
  if (page === 'uart') renderUart();
  if (page === 'inspector') window.mavInspector?.paint();
  window.channelView?.render();
  window.frameView?.();
  window.quickView?.();
}

function renderUart() {
  const table = $('uart-rows');
  const prior = new Map([...table.rows].map(row => [row.dataset.port,row]));
  const reason = !link?.online ? 'Підключи контролер через USB або UDP.' : link.board.payload[6] & 128 ? 'Для перевірки потрібен роззброєний контролер.'
    : operation ? 'Триває інша операція.' : '';
  // The notice takes the place of the status line, so the table never moves. A short operation only disables buttons.
  const notice = operation ? '' : reason;
  set('uart-help',notice);
  $('uart-help').hidden = !notice;
  $('uart-status').hidden = Boolean(notice);
  const progress = $('param-progress');
  set('read-uart',loadingParams ? 'Зчитую параметри…' + (progress.hasAttribute('value') ? ' '+progress.value+' / '+progress.max : '')
    : 'Зчитати конфігурацію SERIALn');
  const ports = [...new Set([...rates.keys(), ...[...configured.keys()].filter(key => /^SERIAL\d+_PROTOCOL$/.test(key)).map(key => key.split('_')[0])])];
  const hasFreshSample = performance.now() - uartSample < 5500 && link?.online;
  let index = 0;
  for (const port of ports.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) {
    const entry = hasFreshSample ? rates.get(port) : null;
    const protocol = configured.get(port + '_PROTOCOL')?.value;
    const baud = configured.get(port + '_BAUD')?.value;
    const values = [entry ? `${port} · ${entry.device}` : port,
      protocolNames.get(protocol) ?? protocol,
      baud === undefined ? undefined : baudCodes.get(baud) ?? (baud < 2000 ? baud * 1000 : baud),
      entry ? numeric.format(entry.rx * 8) + ' / ' + numeric.format(entry.tx * 8) : undefined,
      entry ? numeric.format(entry.rx) : undefined, entry ? numeric.format(entry.tx) : undefined, entry?.dropped];
    const row = prior.get(port) || tableRow(table, values);
    prior.delete(port);
    row.dataset.port = port;
    if (table.rows[index] !== row) table.insertBefore(row,table.rows[index]);
    index++;
    values.forEach((v,i) => {
      const cell = row.cells[i];
      cell.textContent = v ?? '—';
      delete cell.dataset.state;
    });
    const action = row.cells[7] || row.insertCell();
    if (/^SERIAL[1-9]$/.test(port)) {
      if (!action.firstChild) {
        const button = document.createElement('button');
        button.textContent = 'Пробити';
        button.onclick = () => probeBoardPort(port);
        action.append(button);
      }
      action.firstChild.disabled = Boolean(reason);
      action.firstChild.title = reason;
      window.uartSwap?.paint(port,action,reason);
      const known = recognised.get(port) || '';
      const note = action.querySelector('.port-found') || action.appendChild(document.createElement('small'));
      note.className = 'port-found';
      if (note.textContent !== known) note.textContent = note.title = known;
    }
    if (entry?.rx > 0) row.cells[4].dataset.state = 'ok';
    if (entry?.tx > 0) row.cells[5].dataset.state = 'ok';
    if (entry?.dropped > 0) row.cells[6].dataset.state = 'warn';
  }
  for (const row of prior.values()) row.remove();
  window.uartSwap?.status(reason);
  set('uart-status', uartError || (hasFreshSample ? 'Живі лічильники з @SYS/uarts.txt'
    : link?.online ? 'Очікую знімок @SYS/uarts.txt…' : 'Підключи борт для живих лічильників.'));
}

function uartProgress(id,stage,fraction,stats,state='running') {
  const panel=$(id+'-progress');
  panel.hidden=false;
  panel.dataset.state=state;
  set(id+'-stage',stage);
  const pct=Math.min(100,Math.floor(fraction*100));
  $(id+'-bar').value=pct;
  set(id+'-percent',pct+'%');
  set(id+'-stats',stats);
}

// What each port was last recognised as, for the table. Cleared with the board.
const recognised = new Map();
// Read a port of the board. While the board answers one request it runs nothing else, so its own
// driver cannot take bytes: each answer is an unbroken piece of the stream. The pieces stay far
// below the 500 ms at which ArduPilot reports a stuck main loop.
async function readBoardPort(board, device, {baud = 0, limit, named, enough, progress}) {
  const pieces = [];
  let size = 0, replies = 0, sent = 0;
  const receive = ({id,payload}) => {
    if (id !== 126 || payload[6] !== device || !(payload[7] & 1) || payload[8] > 70) return;
    replies++;
    size += payload[8];
    pieces.push(payload.slice(9,9+payload[8]));
    while (size > 12000) size -= pieces.shift().length;
  };
  const joined = () => { const all = new Uint8Array(size); let at = 0; for (const p of pieces) { all.set(p,at); at += p.length; } return all; };
  const request = new Uint8Array(79);
  const view = new DataView(request.buffer);
  view.setUint32(0,baud,true);
  view.setUint16(4,80,true);    // Listen for 80 ms, then leave the board alone: it also has to talk to us.
  request[6] = device;
  request[7] = 2 | 16;          // Respond, in several messages.
  board.pending.add(receive);
  try {
    while (sent < limit) {
      if (link !== board || !board.online || board.board.payload[6] & 128) throw new Error('Перевірку перервано.');
      await board.send(126,request);
      sent++;
      await sleep(300);
      const bytes = joined(), detected = named(bytes);
      progress(sent,bytes,detected);
      if (enough(sent,bytes,detected)) break;
    }
    const bytes = joined();
    return {bytes, replies, detected:named(bytes)};
  } finally { board.pending.delete(receive); }
}

function probeBoardPort(port) {
  return run('probe-port', async () => {
    const board = link;
    if (!board?.online || board.board.payload[6] & 128) return;
    if ($('transport').value === 'UDP' && !confirm('Перевірити ' + port + ' через UDP? Не вибирай порт поточного зв’язку. Читання RX може перервати потік даних до контролера.')) return;
    const device = 100 + Number(port.slice(6));
    const code = configured.get(port+'_BAUD')?.value, protocol = configured.get(port+'_PROTOCOL')?.value;
    const speed = code === undefined ? 0 : baudCodes.get(code) ?? (code < 2000 ? code*1000 : code);
    const expected = protocol === undefined ? '' : ' У параметрах: ' + (protocolNames.get(protocol) ?? protocol) + (speed ? ', ' + speed + ' бод' : '') + '.';
    // A weak checksum is enough when the board is set up for the same thing.
    const named = bytes => {
      const found = bytes.length ? detectUart(bytes) : '';
      if (protocol === 16 && found.startsWith('Ймовірно телеметрія ESC')) return found.replace('Ймовірно т','Т');
      if (protocol === 23 && found.startsWith('Ймовірно SBUS')) return 'SBUS';
      return protocol === 42 && found === 'MSP' ? 'MSP від відеопередавача (DisplayPort)' : found;
    };
    const flowing = performance.now() - uartSample < 5500 && rates.get(port)?.rx > 0;
    const hex = bytes => set('hex',[...bytes.subarray(0,64)].map(n => n.toString(16).padStart(2,'0')).join(' '));
    const show = (title,fraction,bytes,detected,state='running') => {
      uartProgress('port',port+' · '+title,fraction,'RX '+bytes.length+' Б · '+(detected || (bytes.length ? 'Протокол ще не визначено' : 'Байтів ще немає')),state);
      hex(bytes);
    };
    const finish = (bytes,detected,text) => {
      show('Завершено',1,bytes,detected || (bytes.length ? 'Протокол не визначено' : 'Байтів немає'),'done');
      recognised.set(port,detected || (bytes.length ? 'Невідомий протокол' : 'Байтів немає'));
      set('port-result',port+' · '+text);
    };
    set('port-result',port+' · читаю RX…');
    show('Читаю RX',0,new Uint8Array(),'');
    const panel = $('port-progress');
    if (panel.getBoundingClientRect().bottom > innerHeight) panel.scrollIntoView({block:'nearest'});
    // A GPS driver without a fix on the format changes the speed itself every 1.2 s, so listen for a while.
    let result;
    try {
      result = await readBoardPort(board,device,{limit:40,named,
        progress:(n,bytes,detected) => show('Читаю RX',n/40,bytes,detected),
        enough:(n,bytes,detected) => detected && !detected.startsWith('Ймовірно') ? n >= (detected.startsWith('MAVLink') ? 8 : 3) : !bytes.length && n >= 10});
    } catch (error) {
      $('port-progress').dataset.state = 'stopped';
      throw error;
    }
    let {bytes,detected} = result;
    if (detected) return finish(bytes,detected,detected+'.'+expected);
    if (!bytes.length) return finish(bytes,'',flowing
      ? 'дані на порт ідуть, але їх читає окремий потік борта і через MAVLink він їх не віддає. Так буває з приймачем керування.'+expected
      : protocol === 42 ? 'за 3 с жодного байта. Для DisplayPort це може бути нормально: борт передає картинку, а відеопередавач буває мовчить. Якщо OSD на екрані є, порт працює.'
      : 'за 3 с жодного байта. Перевір живлення пристрою, дріт TX пристрою → RX борта і чи не переплутані TX та RX.'+expected);
    const speeds = [115200,57600,38400,9600,19200,230400,420000,460800,921600].filter(n => n !== speed);
    if (!confirm(port+': байти є, але протокол не впізнано'+(speed ? ' на '+speed+' бод' : '')+'.\nСпробувати інші швидкості? До перезапуску контролера цей порт може працювати неправильно.'))
      return finish(bytes,'','байти є, протокол не впізнано. Часта причина: інша швидкість.'+expected);
    let match = 0;
    try {
      for (const [index,baud] of speeds.entries()) {
        const found = await readBoardPort(board,device,{baud,limit:6,named,
          progress:(n,piece,name) => show(baud+' бод · '+(index+1)+' із '+speeds.length,(index+n/6)/speeds.length,piece,name),
          enough:(n,piece,name) => n >= 3 && name && !name.startsWith('Ймовірно')});
        if (found.detected) { bytes = found.bytes; detected = found.detected; match = baud; break; }
      }
    } finally {
      // Give the port its configured speed back.
      if (speed && link === board && board.online) {
        const back = new Uint8Array(79);
        new DataView(back.buffer).setUint32(0,speed,true);
        back[6] = device;
        await board.send(126,back).catch(() => {});
      }
    }
    finish(bytes,detected && detected+' · '+match+' бод',(match ? detected+' на швидкості '+match+' бод.' : 'жодна з '+(speeds.length+1)+' швидкостей не дала відомого протоколу. Можливий інвертований сигнал або невідомий пристрій.')+
      expected+' Перезапусти контролер, щоб порт працював як раніше.');
  }, 'port-result');
}

async function pollUart() {
  if (!['uart','inspector'].includes(page) || !link?.online || uartBusy || operation || performance.now() < uartNext) return;
  const connection = link;
  uartBusy = true;
  try {
    const measured = await connection.uart();
    if (connection !== link) return;
    rates = measured;
    uartSample = performance.now();
    uartError = '';
  } catch (error) {
    if (connection !== link) return;
    uartError = `@SYS/uarts.txt недоступний. ${error.message} Можна виміряти потік через USB–UART нижче.`;
  } finally {
    uartBusy = false;
    // Read less often on the inspector: these requests show up in its own list.
    uartNext = performance.now() + (uartError ? 7000 : page === 'inspector' ? 2500 : 1000);
  }
}

function clearBoard() {
  link = null;
  $('props').checked = false;
  set('map-status','');
  live.clear();
  rawChannels.clear();
  window.channelView?.clear();
  ranging.clear();
  esc.clear();
  batteries.clear();
  rates.clear();
  recognised.clear();
  uartSample = -Infinity;
  set('hex','');
  set('port-result','');
  uartProgress('port','Перевірка порту',0,'Натисни «Пробити» біля потрібного порту.','idle');
  loadingParams = null;
  paramsComplete = false;
  $('loading-params').hidden = true;
  configured = new Map();
  uartError = '';
  uartNext = 0;
  lastPrearmPass = 0;
  log = [];
  $('messages').replaceChildren();
  drawParams();
}

async function disconnect() {
  const current = link;
  clearBoard();
  if (current) await current.close();
  render();
}

async function startBoard(current) {
  void readParams();
  void requestChannels(current).catch(error => { if (link === current) set("rc-info",error.message); });
  for (const [id, interval] of [[1,500000],[24,500000],[27,300000],[29,500000],[30,100000],[36,200000],[100,300000],[124,500000],[132,300000],[147,700000],
    [11030,300000],[11031,300000],[11032,300000]]) {
    if (!current.board.v2 && id > 255) continue;
    await current.send(76, command(current.board, 511, [id, interval]));
  }
}

// Boards heard on this port. The picker appears once there is a choice.
function renderBoards() {
  const picker = $('board-picker');
  const now = performance.now();
  const list = link?.board ? [...link.hub.boards].filter(([sys,item]) => sys === link.board.sys || now-item.time < 10000)
    .map(([sys]) => sys).sort((a,b) => a-b) : [];
  picker.hidden = list.length < 2;
  if (picker.dataset.key !== list.join()) {
    picker.dataset.key = list.join();
    picker.replaceChildren(...list.map(sys => new Option('Борт SYS '+sys,sys)));
  }
  if (picker.hidden) return;
  if (document.activeElement !== picker) picker.value = link.board.sys;
  picker.disabled = Boolean(operation || opening) || now < motorUntil;
}
$('board-picker').onchange = async () => {
  const picker = $('board-picker'), previous = link, sys = Number(picker.value);
  if (!previous?.board || sys === previous.board.sys) return;
  if (operation || opening || performance.now() < motorUntil ||
      (document.querySelector('#outputs tr.selected, #modes .changed') &&
       !confirm('Незаписані зміни серв або режимів буде скинуто. Перейти на SYS '+sys+'?'))) {
    picker.value = previous.board.sys;
    return;
  }
  picker.blur();
  const hub = previous.hub;
  clearBoard();
  previous.release();
  const current = link = new BoardLink(hub,onMessage,sys);
  set('notice','Вибрано борт SYS '+sys+'.');
  render();
  try { await startBoard(current); }
  catch (error) { if (link === current) set('notice',error.message); }
};

$('transport').onchange = () => {
  set('notice', $('transport').value === 'UDP'
    ? (location.hostname === '127.0.0.1' ? 'UDP · Надішли MAVLink на IP цього ПК та вибраний порт.'
      : 'Відкриється локальна сторінка. Якщо вона недоступна, запусти START-UDP.cmd з репозиторію на цьому ПК.')
    : 'Підключи контролер через USB і вибери його COM-порт.');
  render();
};
$('connect').onclick = async () => {
  opening = true;
  render();
  let port;
  try {
    if (link) {
      await disconnect();
      set('notice', 'Зв’язок закрито.');
      return;
    }
    if ($('transport').value === 'UDP') {
      if (location.hostname !== '127.0.0.1' || !location.hash) {
        location.assign('http://127.0.0.1:18766/udp?port=' + encodeURIComponent($('udp-port').value));
        return;
      }
      port = await openUdp($('udp-port').value);
    } else {
      port = await comPorts.choose();
      await port.open({ baudRate: +$('baud').value, bufferSize: 65536 });
    }
    window.mavInspector?.clear();
    const hub = new LinkHub(port, error => {
      if (link?.hub !== hub) return;
      set('notice', error ? `Зв’язок перервався. ${error.message}` : 'USB-зв’язок закрито.');
      void disconnect();
    });
    const current = link = new BoardLink(hub, onMessage);
    set('notice', 'Порт відкрито. Очікую HEARTBEAT від ArduPilot…');
    const started = performance.now();
    while (link === current && !current.online) {
      await Promise.race([sleep(150), hub.reading]);
      if (!current.online && performance.now() - started > 7000) throw new Error('Немає HEARTBEAT. Перевір порт і джерело телеметрії.');
    }
    if (link !== current) return;
    set('notice', 'ArduPilot підключено.');
    await startBoard(current);
  } catch (error) {
    if (link) await disconnect();
    else if (port?.readable) await port.close().catch(() => {});
    if (error.name !== 'NotFoundError') set('notice', error.message);
  } finally {
    opening = false;
    render();
  }
};

function isCopter(type) { return [2, 3, 4, 13, 14, 15, 29, 35, 43].includes(type); }

async function run(label, action, statusId = 'notice') {
  if (operation) return;
  operation = label;
  render();
  try { await action(); }
  catch (error) { if (error.name !== 'NotFoundError') set(statusId, error.message); }
  finally { operation = ''; render(); }
}

function groupOf(name) { return groups.findIndex(([label, match], index) => index > 0 && match.test(name)); }
function valueText(value) {
  if (value === undefined) return '—';
  if (Number.isInteger(value)) return String(value);
  // The shortest number that gives the same float on the board: 0.135, not 0.13500001.
  for (let digits = 6; digits < 9; digits++) {
    const short = Number(value.toPrecision(digits));
    if (Math.fround(short) === Math.fround(value)) return String(short);
  }
  return String(Number(value.toPrecision(9)));
}

const favoriteKey = 'miniardu.favorites';
let favorites = new Set();
try {
  favorites = new Set(JSON.parse(localStorage.getItem(favoriteKey) || '[]'));
} catch { /* Storage may be unavailable in a private window. */ }

function updateFavorites() {
  set('favorites', '★ Улюблені · ' + favorites.size);
}

$('favorites').onclick = () => {
  const active = $('favorites').getAttribute('aria-pressed') !== 'true';
  $('favorites').setAttribute('aria-pressed', active);
  $('group').value = '0';
  $('search').value = '';
  $('only-diff').checked = false;
  drawParams();
};

function favoriteStar(name) {
  const star = document.createElement('button');
  star.className = 'favorite-star';
  function refresh() {
    const active = favorites.has(name);
    star.textContent = active ? '★' : '☆';
    star.setAttribute('aria-pressed', active);
    star.title = (active ? 'Прибрати з улюблених ' : 'Додати в улюблені ') + name;
    star.setAttribute('aria-label', star.title);
  }
  refresh();
  star.onclick = () => {
    if (favorites.has(name)) favorites.delete(name);
    else favorites.add(name);
    refresh();
    updateFavorites();
    if ($('favorites').getAttribute('aria-pressed') === 'true') drawParams();
    try { localStorage.setItem(favoriteKey, JSON.stringify([...favorites])); }
    catch { set('diff-status', 'Браузер дозволяє зберегти список лише до перезавантаження сторінки.'); }
  };
  return star;
}

function describeCatalogItem() {
  const name = $('catalog-list').value;
  describeParameter(name,$('catalog-values'));
}
function describeParameter(name,pane) {
  const info = paramInfo(name);
  pane.replaceChildren();
  if (!name) return;
  const title = document.createElement('strong');
  title.textContent = name;
  pane.append(title);
  const description = document.createElement('p');
  description.textContent = parameterDocs(name) || 'Для цього параметра немає опису в довіднику ArduCopter.';
  pane.append(description);
  const current = configured.get(name)?.value;
  if (current !== undefined) {
    const value = document.createElement('p');
    value.className = 'help-current';
    value.textContent = 'На борту · ' + describedValue(name,current);
    pane.append(value);
  }
  if (defaultValue(name) !== undefined) {
    const value = document.createElement('p');
    value.textContent = 'Типове · ' + describedValue(name,defaultValue(name));
    pane.append(value);
  }
  if (!info) return;
  if (info.bits) {
    const preview = document.createElement('button');
    preview.textContent = 'Спробувати маску без запису';
    preview.onclick = () => openMask(name,configured.get(name)?.value ?? 0, true);
    pane.append(preview);
  }
  if (info.unit) return pane.append(' · Одиниця вимірювання — ' + info.unit);
  for (const [code,text] of Object.entries(info.bits || info.values).sort(([a],[b]) => a-b)) {
    const line = document.createElement('div');
    const key = document.createElement('b');
    key.textContent = info.bits ? 'Біт ' + code : code;
    if (current !== undefined && (info.bits ? (current & (1<<Number(code))) : current === Number(code))) line.className='help-active';
    line.append(key, ' · ' + text);
    pane.append(line);
  }
}
function filterCatalog() {
  const query = $('catalog-query').value.trim().toUpperCase();
  const names = parameterDocs.names.filter(name => {
    if ($('catalog-masks').checked && !paramInfo(name)?.bits) return false;
    if (name.includes(query)) return true;
    const info = paramInfo(name);
    return parameterDocs(name).toUpperCase().includes(query) || Object.values(info?.bits || info?.values || {}).some(v => v.toUpperCase().includes(query));
  });
  const list = $('catalog-list');
  list.replaceChildren(...names.map(n => new Option(n,n)));
  list.value = names.includes(query) ? query : (!query ? 'BATT_MONITOR' : names[0] || '');
  set('catalog-count','Знайдено ' + names.length + ' з ' + parameterDocs.names.length);
  describeCatalogItem();
}
set('catalog-title','Довідник ArduCopter · ' + parameterDocs.names.length + ' параметрів');
$('catalog').ontoggle = () => { if ($('catalog').open) filterCatalog(); };
$('catalog-list').onchange = describeCatalogItem;
$('catalog-query').oninput = $('catalog-masks').onchange = filterCatalog;

function drawParams() {
  if (page === 'params' && paramsComplete && defaultsOf !== configured && link?.online) void loadDefaults();
  updateFavorites();
  const onlyFavorites = $('favorites').getAttribute('aria-pressed') === 'true';
  const onlyDrafts = $('only-drafts').checked;
  const masks = $('only-masks').checked;
  const hideSpecial = $('hide-special').checked;
  const actual = new Map([...configured].map(([key, item]) => [key, item.value]));
  const query = $('search').value.trim().toUpperCase();
  const group = +$('group').value;
  const names = onlyFavorites ? [...favorites] : [...new Set([...(reference?.keys() || []), ...actual.keys()])];
  const comparable = reference && !paramsComplete
    ? new Map([...reference].filter(([key]) => actual.has(key))) : reference;
  const comparison = comparable && actual.size ? compareParams(comparable, actual) : null;
  // A file may hold only some parameters: those it does not mention are not a difference.
  const differing = comparison?.diff.filter(entry => entry[1] !== undefined) || [];
  const different = new Map(differing.map(entry => [entry[0], entry[3]]));
  const shown = names.filter(name => (!hideSpecial || !paramProtection.locked(name)) && (!group || groupOf(name) === group) &&
    (!masks || paramInfo(name)?.bits) && (!$('only-diff').checked || different.has(name)) &&
    (!onlyDrafts || paramTable.has(name)) &&
    (!query || name.includes(query) || parameterDocs(name).toUpperCase().includes(query) ||
      paramLabel(name,actual.get(name)).toUpperCase().includes(query) ||
      paramLabel(name,reference?.get(name)).toUpperCase().includes(query) ||
      Object.values(paramInfo(name)?.bits || {}).some(label => label.toUpperCase().includes(query))));
  const categories = new Map(shown.map(name => [name,groupOf(name)]));
  shown.sort((a,b) => categories.get(a)-categories.get(b) || paramCollator.compare(a,b));
  paramTable.update(shown,actual,different,JSON.stringify([query,group,onlyFavorites,masks,hideSpecial,$('only-diff').checked,onlyDrafts]));
  if (onlyFavorites && !favorites.size) {
    set('diff-status', 'Натисни «Улюблені» ще раз і познач потрібні параметри зірочкою ☆.');
    return;
  }
  if (!shown.length && (names.length || masks)) {
    set('diff-status', !names.length ? 'Зчитай параметри або відкрий довідник для перегляду масок.' : 'Нічого не знайдено. Перевір пошук і фільтри.');
    return;
  }
  set('diff-status', comparison ? `Збігів ${comparison.equal} · відмінностей ${differing.length} · немає у файлі ${comparison.diff.length - differing.length} · рядків ${shown.length}`
    : actual.size ? `Зчитано ${actual.size} параметрів · показано ${shown.length}`
    : reference ? `У файлі ${reference.size} параметрів. Зчитай дані з борта.` : 'Зчитай параметри з борта.');
}

// Default values belong to one reading of the board; undefined means unknown.
let defaults = null, defaultsOf = null;
async function loadDefaults() {
  const params = configured, source = link;
  defaultsOf = params;
  defaults = null;
  let result = null;
  // Try again after a lost packet. An older firmware never answers: the column stays empty.
  for (let attempt = 0; attempt < 3 && !result && link === source && source.online; attempt++) {
    if (attempt) await sleep(1500);
    try { result = await source.defaults(); } catch (error) { console.info('Defaults: ' + error.message); }
  }
  if (defaultsOf !== params || configured !== params) return;
  defaults = result;
  drawParams();
}
function defaultValue(name) { return defaultsOf === configured ? defaults?.get(name) : undefined; }

// typed: the text from the table; without it a mask opens its editor.
async function editParam(name, typed) {
  if (paramProtection.locked(name)) return set('diff-status',name+' · лише читання.');
  if (operation) return;
  if (!link?.online || (link.board.payload[6] & 128)) {
    set('diff-status', 'Для запису потрібен роззброєний підключений борт.');
    return;
  }
  paramTable.select(name,false);
  $('catalog').open=false;
  const param = configured.get(name);
  const text = typed?.replace(',','.') ?? await openMask(name,param.value);
  if (configured.get(name) !== param || !link?.online || (link.board.payload[6] & 128)) return;
  if (text === null) return;
  const value = Math.fround(Number(text.trim()));
  if (paramInfo(name)?.bits && (!Number.isInteger(value) || value !== Number(text.trim()))) {
    set('diff-status','Маску неможливо передати без втрати точності. Запис скасовано.');
    return;
  }
  const ranges = { 1: [0, 255], 2: [-128, 127], 3: [0, 65535], 4: [-32768, 32767],
    5: [0, 4294967295], 6: [-2147483648, 2147483647] };
  const range = ranges[param.type];
  if (!text.trim() || !Number.isFinite(value) || (!range && param.type !== 9) ||
      (range && (!Number.isInteger(Number(text)) || value < range[0] || value > range[1] || value !== Number(text)))) {
    set('diff-status', 'Значення не відповідає типу параметра MAVLink.');
    return;
  }
  if (/^SERVO\d+_FUNCTION$/.test(name) && motorNumber(value) &&
      value !== param.value && servoFunctions().some(p => p.value === value)) {
    paramTable.forget(name);
    return swapOutput(motorNumber(value),name,'diff-status');
  }
  await run('write-param', async () => {
    if (!link?.online || (link.board.payload[6] & 128)) throw new Error('Запис скасовано. Борт має бути роззброєний.');
    param.value = await link.setParam(param, value);
    if (/^SERVO\d+_FUNCTION$/.test(name)) window.channelView.syncFunctions([name]);
    paramTable.forget(name);
    drawParams();
    set('diff-status', $('diff-status').textContent + ' · ' + (param.value === value ? `${name} = ${valueText(param.value)} · підтверджено бортом`
      : `${name} · борт повернув ${valueText(param.value)} замість ${valueText(value)}`));
  }, 'diff-status');
}

function priorityNames() {
  const names = ['FRAME_CLASS','FRAME_TYPE'];
  if (page === 'diagnostics') names.push(...window.diagnosticParams);
  else if (page === 'telemetry') {
    names.push('RCMAP_ROLL','RCMAP_PITCH','RCMAP_THROTTLE','RCMAP_YAW','FLTMODE_CH');
    for (let n=1;n<=16;n++) names.push('RC'+n+'_OPTION','SERVO'+n+'_FUNCTION');
    for (let n=1;n<=6;n++) names.push('FLTMODE'+n);
  } else if (page === 'servos') {
    for (let n=1;n<=16;n++) {
      for (const key of ['FUNCTION','MIN','TRIM','MAX','REVERSED']) names.push('SERVO'+n+'_'+key);
    }
  } else if (page === 'modes') {
    names.push('FLTMODE_CH', 'FLTMODE1','FLTMODE2','FLTMODE3','FLTMODE4','FLTMODE5','FLTMODE6');
  } else if (page === 'inspector') {
    for (let n=0;n<=9;n++) names.push('SERIAL'+n+'_PROTOCOL','SERIAL'+n+'_OPTIONS');
    for (let n=1;n<=6;n++) names.push('MAV'+n+'_OPTIONS');
  } else if (page === 'uart') {
    for (let n=0;n<=9;n++) names.push('SERIAL'+n+'_PROTOCOL','SERIAL'+n+'_BAUD');
  } else if (page === 'params') {
    const query = $('search').value.trim().toUpperCase();
    if (/^[A-Z][A-Z0-9_]{1,15}$/.test(query)) names.push(query);
    if (reference) names.push(...[...reference.keys()].slice(0,24));
  }
  return [...names,...favorites];
}

async function prioritize(job) {
  if (!job.connection.requestParameter) return;
  const revision = ++job.revision;
  for (const name of priorityNames()) {
    if (job !== loadingParams || revision !== job.revision || !job.connection.online) return;
    if (configured.has(name) || job.asked.has(name)) continue;
    try {
      await job.connection.requestParameter(name);
      job.asked.add(name);
    } catch { return; }
    await sleep(45);
  }
}

async function readParams() {
  if (!link?.online || loadingParams || operation) return;
  if ((document.querySelector('#outputs tr.selected, #modes .changed') || paramTable.dirty()) &&
      !confirm('Повторне зчитування скине незаписані зміни. Продовжити?')) return;
  const job = {connection:link, asked:new Set(), revision:0};
  loadingParams = job;
  paramsComplete = false;
  configured = new Map();
  $('loading-params').hidden = false;
  $('param-progress').hidden = false;
  $('param-progress').removeAttribute('value');
  set('param-count','Зчитую параметри у фоні…');
  set('servo-state','Виходи з’являтимуться в міру зчитування.');
  drawParams();
  render();
  let lastDraw = 0;
  function publish(param) {
    if (job !== loadingParams || configured.has(param.name)) return;
    configured.set(param.name,param);
  }
  try {
    const full = job.connection.parameters((count,total) => {
      if (job !== loadingParams) return;
      if (total) {
        $('param-progress').max = total;
        $('param-progress').value = count;
      }
      set('param-count','Параметри у фоні · ' + count + ' / ' + (total || '?'));
      // Redrawing would close an open list.
      if (page === 'params' && performance.now()-lastDraw > 750 && document.activeElement?.tagName !== 'SELECT') {
        lastDraw = performance.now();
        drawParams();
      }
    },publish);
    void prioritize(job);
    const result = await full;
    if (job !== loadingParams) return;
    for (const param of result.values()) publish(param);
    for (const name of configured.keys()) if (!result.has(name)) configured.delete(name);
    paramsComplete = true;
    set('servo-state','Зчитано. Редагуй потрібний рядок таблиці.');
  } catch (error) {
    if (job === loadingParams) {
      set('param-count',error.message + ' Доступно ' + configured.size + '. Повтори зчитування.');
      $('param-progress').removeAttribute('value');
      set('servo-state','Список неповний. Повтори зчитування.');
    }
  } finally {
    if (job === loadingParams) {
      loadingParams = null;
      $('loading-params').hidden = paramsComplete;
      $('param-progress').hidden = !paramsComplete;
      drawParams();
      render();
    }
  }
}

$('refresh-data').onclick = async () => {
  const board = link, before = configured;
  await readParams();
  if (board === link && before !== configured && paramsComplete)
    set('notice','Оновлено ' + configured.size + ' параметрів · ' + new Date().toLocaleTimeString('uk-UA'));
};
$('read-params').onclick = $('read-uart').onclick = readParams;
for (const id of ['group', 'search', 'only-diff', 'only-drafts', 'only-masks', 'hide-special']) $(id).oninput = drawParams;
let searchTimer;
$('search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { if (loadingParams) void prioritize(loadingParams); },300);
});
$('save-params').onclick = () => {
  const contents = [...configured.values()].sort((a, b) => a.name.localeCompare(b.name))
    .map(param => `${param.name},${param.value}\n`).join('');
  const url = URL.createObjectURL(new Blob([contents], { type: 'text/plain' }));
  const download = document.createElement('a');
  download.href = url;
  download.download = 'MiniArdu-SYS' + (link?.board?.sys ?? 0) + '-' + new Date().toISOString().slice(0,10) + '.param';
  download.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

$('props').onchange = render;
// Why the test buttons are off, or an empty string.
function motorBlocked() {
  if (!link?.online) return 'Підключи борт.';
  if (performance.now() < motorUntil) return 'Триває тест мотора.';
  if (!isCopter(link.board.payload[4])) return 'Це не коптер.';
  if (link.board.payload[6] & 128) return 'Борт озброєний. Роззброй його.';
  if (operation || opening) return 'Дочекайся завершення попередньої дії.';
  if (!$('props').checked) return 'Зніми пропелери й постав галочку «Пропелери знято». Тоді кнопки ввімкнуться.';
  return '';
}
// Follow the output during the test, to tell a silent ESC from a missing signal.
async function watchOutput(motor, until) {
  const step = motorSteps().find(item => item.seq === motor);
  const pin = step?.motor && servoFunctions().find(p => motorNumber(p.value) === step.motor);
  const number = pin ? parseInt(pin.name.slice(5)) : 0, watched = link;
  if (!number || number > 8) return;
  let low = 65535, high = 0;
  while (performance.now() < until && link === watched) {
    const pwm = fresh(live.get(36))?.data.getUint16(2 + 2 * number, true);
    if (pwm) { low = Math.min(low, pwm); high = Math.max(high, pwm); }
    await sleep(80);
  }
  if (link !== watched || !high) return;
  set('motor-status', high - low > 10
    ? step.name + ' · SERVO' + number + ' отримав ' + high + ' мкс. Якщо мотор стояв, перевір акумулятор і регулятор або додай газу.'
    : 'Борт прийняв тест, але сигнал на SERVO' + number + ' не змінився (' + high + ' мкс).');
}
function runMotor(motor,sequential) { return run('motor', async () => {
  const steps = motorSteps().length;
  const count = sequential ? steps : 1;
  const power = +$('throttle').value, duration = +$('seconds').value;
  if (!steps || motor > steps) throw new Error('Перевір конфігурацію рами.');
  if (!link?.online || !isCopter(link.board.payload[4]) || (link.board.payload[6] & 128) ||
      !$('props').checked || performance.now() < motorUntil) throw new Error('Перевір зв’язок, ARM і пропелери.');
  if (!Number.isInteger(power) || power < 1 || power > 15 || duration < 0.5 || duration > 3 ||
      !Number.isInteger(motor) || motor < 1 || motor > 12) throw new Error('Перевір номер мотора, газ і тривалість.');
  motorUntil = performance.now() + duration * 1000 * (count * 1.5 - 0.5) + 1800;
  const asked = performance.now();
  set('motor-status', 'Очікую підтвердження від борта…');
  try {
    const ack = await link.cmd(209, [motor, 0, power, duration, count, 1]);
    if (ack.payload[2] !== 0) motorUntil = 0;
    if (ack.payload[2] === 0) {
      set('motor-status', 'Борт прийняв тест. Перевір обертання й телеметрію ESC.');
      if (!sequential) void watchOutput(motor, asked + duration * 1000 + 700);
    } else {
      // The board explains the refusal in a text message that may come a little later.
      await sleep(600);
      const reasons = log.filter(item => item.time > asked && item.severity <= 4).map(item => item.text);
      set('motor-status', 'Борт відхилив тест: ' + (reasons.join('; ') || 'MAV_RESULT ' + ack.payload[2]) + '.');
    }
  } catch {
    set('motor-status', 'Підтвердження не прийшло. Дочекайся завершення заданого часу тесту.');
  }
}, 'motor-status'); }

const requestPrearm = () => run('prearm', async () => {
  const result = await link.cmd(401, []);
  set('notice', result.payload[2] === 0 ? 'Запит PreArm прийнято. Дивись статус і повідомлення борта.'
    : `Запит PreArm відхилено. MAV_RESULT ${result.payload[2]}.`);
});

$('probe').onclick = async () => {
  $('probe').disabled = true;
  const picker = $('probe-baud');
  picker.disabled = true;
  try {
    const port = await comPorts.choose('probe-com');
    if (port === link?.port) throw new Error('Вибери окремий USB–UART адаптер.');
    const speeds = +picker.value ? [+picker.value] : [115200,57600,38400,9600,19200,230400,420000,460800,921600,100000];
    const history=$('probe-history');
    history.replaceChildren();
    set('probe-status','Перевіряю швидкості адаптера…');
    let successes=0;
    const duration=speeds.length===1 ? 2500 : 1300;
    for (const [index,baudRate] of speeds.entries()) {
      const stage=(index+1)+'/'+speeds.length+' · '+baudRate+' бод · '+(baudRate===100000?'8E2':'8N1');
      const row=document.createElement('li');
      history.append(row);
      row.textContent=baudRate+' бод · відкриваю порт…';
      uartProgress('probe',stage,index/speeds.length,'Відкриваю порт…');
      const options=baudRate===100000 ? {parity:'even',stopBits:2} : {};
      try {
        await port.open({baudRate,bufferSize:65536,...options});
      } catch (error) {
        row.textContent=baudRate+' бод · '+error.message;
        row.dataset.state='warn';
        continue;
      }
      const sample=new Uint8Array(65536);
      let count=0,reader,timer,ticker,problem;
      const start=performance.now();
      function update() {
        const elapsed=performance.now()-start;
        const stats='RX '+count+' Б · '+numeric.format(count/Math.max(1,elapsed))+' кБ/с';
        row.textContent=baudRate+' бод · '+stats;
        uartProgress('probe',stage,(index+Math.min(.99,elapsed/duration))/speeds.length,stats+' · Слухаю RX…');
      }
      try {
        reader=port.readable.getReader();
        timer=setTimeout(()=>void reader.cancel().catch(()=>{}),duration);
        ticker=setInterval(update,100);
        update();
        for (;;) {
          const {value,done}=await reader.read();
          if (done) break;
          if (count<sample.length) sample.set(value.subarray(0,sample.length-count),count);
          count+=value.length;
        }
      } catch (error) { problem=error.message; }
      finally {
        clearTimeout(timer);
        clearInterval(ticker);
        reader?.releaseLock();
        await port.close();
      }
      const detected=detectUart(sample.subarray(0,count));
      const rate=numeric.format(count/Math.max(1,performance.now()-start));
      const result=baudRate+' бод · RX '+count+' Б · '+rate+' кБ/с';
      row.textContent=result+' · '+(problem || detected || (count?'Невідомий протокол':'Без даних'));
      row.dataset.state=problem?'warn':detected?'ok':'';
      if (!problem) successes++;
      if (detected && !problem) {
        uartProgress('probe','Знайдено · '+detected,1,result,'done');
        set('probe-status','Завершено на швидкості '+baudRate+' бод.');
        return;
      }
    }
    const status=successes?'Протокол не визначено':'Не вдалося прочитати порт';
    uartProgress('probe',status,1,'Перевірено швидкостей без помилок · '+successes+'/'+speeds.length,'done');
    set('probe-status',status+'. Дивись результати за швидкостями.');
  } catch (error) {
    if (error.name !== 'NotFoundError') {
      set('probe-status',error.message);
      uartProgress('probe','Перервано',$('probe-bar').value/100,error.message,'stopped');
    }
  } finally {
    picker.disabled = false;
    $('probe').disabled = false;
  }
};

$('apj').onchange = async () => {
  firmware = null;
  $('flash-status').dataset.state = '';
  $('flash-progress').value = 0;
  render();
  try {
    const file = $('apj').files[0];
    firmware = file ? await loadFirmware(file) : null;
    set('flash-status', firmware ? `${firmware.name} · ${firmware.fits ? 'плату звірю перед записом' : 'Board ID ' + firmware.board} · ${numeric.format(firmware.image.length / 1000)} кБ`
      : 'Очікую файл прошивки.');
  } catch (error) { set('flash-status', error.message); $('flash-status').dataset.state = 'warn'; }
  render();
};
const flashProgress = (value, text) => { $('flash-progress').value = value; set('flash-status', text); };
const needPort = shown => { $('flash-pick').hidden = !shown || comPorts.listed; };
// The board in use, or the one the user chooses now.
async function takePort() {
  if (!link) return comPorts.choose();
  const port = link.port;
  await disconnect();
  return port;
}
function runFlash(label, action) {
  return run(label, async () => {
    $('flash-status').dataset.state = '';
    try { await action(await takePort()); }
    catch (error) { if (error.name !== 'NotFoundError') $('flash-status').dataset.state = 'warn'; throw error; }
    finally { needPort(false); }
  }, 'flash-status');
}
$('reboot').onclick = () => runFlash('reboot', async port => {
  const loader = await reachBootloader(port, 0, flashProgress, needPort);
  await loader.close();
  flashProgress(0, 'Плата в bootloader: ' + portName(loader.port) + ', Board ID ' + loader.info.board + '. Щоб повернути її в роботу, вийми і встав USB.');
});
$('flash').onclick = () => runFlash('flash', port => programApj(port, firmware,
  (id, name) => confirm(`Записати ${firmware.name}?\n${name}, Board ID ${id}`), flashProgress, needPort));
// The browser lets the page see a new port only after the user allows it.
$('flash-pick').onclick = () => comPorts.choose().catch(() => {});

drawParams();
render();
if (location.hostname === '127.0.0.1' && location.hash && location.search.startsWith('?port=')) {
  const query = new URLSearchParams(location.search), requested = Number(query.get('port'));
  if (Number.isInteger(requested) && requested >= 1024 && requested <= 65535) $('udp-port').value = requested;
  // USB comes first. Only an address with "udp" in it, such as the simulator's, starts with UDP.
  if (query.has('udp')) {
    $('transport').value = 'UDP';
    $('transport').onchange();
  }
}
setInterval(() => { render(); void pollUart(); }, 850);
if (!supported && location.hostname !== '127.0.0.1') set('notice', 'Для USB-підключення відкрий цю сторінку в настільному Chrome або Edge з підтримкою Web Serial.');
