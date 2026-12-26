// Accelerometer calibration. The board leads: it names the next position, the page shows it and answers "ready".
window.accelCalibration = (() => {
  const CALIBRATE = 241, POSITION = 42429, SUCCESS = 16777215, FAILED = 16777216;
  // up: where "up" points in the axes of the board (X nose, Y right, Z down).
  const poses = [
    {name:'Рівно', text:'Постав рівно, як перед зльотом.', roll:0, pitch:0, up:[0,0,-1]},
    {name:'Лівий бік', text:'Постав на лівий бік.', roll:-90, pitch:0, up:[0,1,0]},
    {name:'Правий бік', text:'Постав на правий бік.', roll:90, pitch:0, up:[0,-1,0]},
    {name:'Ніс униз', text:'Постав носом униз.', roll:0, pitch:-90, up:[-1,0,0]},
    {name:'Ніс угору', text:'Постав носом угору.', roll:0, pitch:90, up:[1,0,0]},
    {name:'Догори дном', text:'Переверни догори дном.', roll:180, pitch:0, up:[0,0,1]},
  ];
  // phase: idle, start, wait (for the person), measure, done, failed. step is 0..5.
  let owner = null, phase = 'idle', step = 0, answered = 0, note = '', restart = false;

  // The drone as flat shapes, body axes, drawn far to near.
  const box = (kind,x1,x2,y1,y2,z1,z2) => [
    [[x1,y1,z1],[x2,y1,z1],[x2,y2,z1],[x1,y2,z1]], [[x1,y1,z2],[x2,y1,z2],[x2,y2,z2],[x1,y2,z2]],
    [[x1,y1,z1],[x2,y1,z1],[x2,y1,z2],[x1,y1,z2]], [[x1,y2,z1],[x2,y2,z1],[x2,y2,z2],[x1,y2,z2]],
    [[x1,y1,z1],[x1,y2,z1],[x1,y2,z2],[x1,y1,z2]], [[x2,y1,z1],[x2,y2,z1],[x2,y2,z2],[x2,y1,z2]],
  ].map(points => ({kind,points}));
  const shapes = [...box('body',-26,26,-13,13,-6,6), ...box('battery',-18,14,-8,8,-16,-6), ...box('nose',26,38,-7,7,-5,5)];
  for (const x of [-1,1]) for (const y of [-1,1]) {
    shapes.push({kind:'arm',points:[[x*16-3,y*12,0],[x*16+3,y*12,0],[x*38+3,y*40,0],[x*38-3,y*40,0]]});
    shapes.push({kind:'leg',points:[[x*18-2,y*11,5],[x*18+2,y*11,5],[x*18+2,y*11,20],[x*18-2,y*11,20]]});
    shapes.push({kind:x > 0 ? 'prop front' : 'prop',points:Array.from({length:24},(_,i) =>
      [x*38+21*Math.cos(i*Math.PI/12), y*40+21*Math.sin(i*Math.PI/12), -6])});
  }
  const rad = Math.PI/180;
  function turn([x,y,z], roll, pitch) {
    const [cr,sr,cp,sp] = [Math.cos(roll*rad),Math.sin(roll*rad),Math.cos(pitch*rad),Math.sin(pitch*rad)];
    const y1 = y*cr-z*sr, z1 = y*sr+z*cr;
    return [x*cp+z1*sp, y1, z1*cp-x*sp];
  }
  // Seen from behind, slightly from the right and above: the left of the drone is on the left.
  function look([x,y,z]) {
    const [c,s,ce,se] = [Math.cos(-28*rad),Math.sin(-28*rad),Math.cos(24*rad),Math.sin(24*rad)];
    const far = x*c-y*s;
    return [x*s+y*c, z*ce-far*se, far*ce+z*se];
  }
  const svg = (name, attributes) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg',name);
    for (const key in attributes) node.setAttribute(key,attributes[key]);
    return node;
  };
  const path = points => points.map(p => p[0].toFixed(1)+','+p[1].toFixed(1)).join(' ');
  function draw(target, roll, pitch) {
    const placed = shapes.map(s => ({kind:s.kind,points:s.points.map(p => turn(p,roll,pitch))}));
    const floor = Math.max(...placed.flatMap(s => s.points.map(p => p[2])));
    const ground = Array.from({length:40},(_,i) => look([78*Math.cos(i*Math.PI/20),78*Math.sin(i*Math.PI/20),0]));
    const items = placed.map(s => {
      const points = s.points.map(([x,y,z]) => look([x,y,z-floor]));
      return {kind:s.kind,points,far:points.reduce((sum,p) => sum+p[2],0)/points.length};
    }).sort((a,b) => b.far-a.far);
    target.replaceChildren(svg('polygon',{class:'ground',points:path(ground)}),
      ...items.map(i => svg('polygon',{class:i.kind,points:path(i.points)})));
  }
  let shown = {roll:0,pitch:0}, moving = 0;
  function show(pose) {
    const from = shown, start = performance.now();
    if (from.roll === pose.roll && from.pitch === pose.pitch) return;
    shown = {roll:pose.roll,pitch:pose.pitch};
    cancelAnimationFrame(moving);
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const frame = now => {
      const t = still ? 1 : Math.min(1,Math.max(0,now-start)/450), k = t*t*(3-2*t);
      draw($('accel-picture'),from.roll+(pose.roll-from.roll)*k,from.pitch+(pose.pitch-from.pitch)*k);
      if (t < 1) moving = requestAnimationFrame(frame);
    };
    moving = requestAnimationFrame(frame);
  }

  const cells = poses.map(pose => {
    const cell = document.createElement('li'), picture = svg('svg',{viewBox:'-85 -130 170 170','aria-hidden':'true'});
    draw(picture,pose.roll,pose.pitch);
    cell.append(picture,pose.name);
    return cell;
  });
  $('accel-steps').append(...cells);
  draw($('accel-picture'),0,0);

  const armed = board => Boolean(board.board.payload[6] & 128);
  function blocked() {
    if (!link?.online) return 'Підключи борт.';
    if (armed(link)) return 'Борт озброєний. Роззброй його.';
    if (performance.now() < motorUntil) return 'Триває тест мотора.';
    return operation || opening ? 'Дочекайся завершення попередньої дії.' : '';
  }
  // Degrees between the way the board lies now and the way it must lie. Undefined without fresh data.
  function error() {
    const imu = link?.online && fresh(live.get(27),1500);
    if (!imu) return undefined;
    const a = [8,10,12].map(offset => imu.data.getInt16(offset,true)), size = Math.hypot(...a);
    if (size < 300) return undefined;
    return Math.acos(Math.max(-1,Math.min(1,a.reduce((sum,v,i) => sum+v*poses[step].up[i],0)/size)))/rad;
  }
  // The gyros are calibrated first and the board may be silent for many seconds.
  function ask(board, id, params, timeout) {
    return board.request(76, command(board.board,id,params), message => message.id === 77 &&
      message.data.getUint16(0,true) === id && message.payload[2] !== 5 &&
      (!message.payload[8] || message.payload[8] === 255) &&
      (!message.payload[9] || message.payload[9] === OWN_COMP), timeout);
  }
  const refusal = code => ({1:'Борт зайнятий. Зачекай 5 секунд і повтори.',3:'Ця прошивка не вміє такого калібрування.',
    4:'Не вийшло. Тримай борт нерухомо й повтори.'}[code] || 'Борт відмовив · MAV_RESULT '+code+'.');

  function receive(message) {
    if (message.id !== 76 || message.data.getUint16(28,true) !== POSITION || phase === 'start') return;
    const value = message.data.getFloat32(0,true), running = phase === 'wait' || phase === 'measure';
    if (value >= 1 && value <= 6) {
      const next = value-1;
      // The board repeats its request every second. The first repeats after an answer may be old.
      if (phase === 'measure' && next === step && performance.now()-answered < 3500) return;
      if (phase === 'measure' && next === step) note = 'Положення не записалося. Натисни «Далі» ще раз.';
      else if (phase !== 'wait' || next !== step) note = '';
      owner = link;
      const fresh = phase !== 'wait' || next !== step;
      phase = 'wait'; step = next;
      render();
      if (fresh && page === 'accel' && !$('accel-next').disabled) $('accel-next').focus({preventScroll:true});
    } else if (running && (value === SUCCESS || value === FAILED)) {
      phase = value === SUCCESS ? 'done' : 'failed';
      restart = phase === 'done';
      note = '';
      render();
      if (phase === 'done') void refresh(link);
    }
  }
  // The board does not tell the new numbers itself.
  async function refresh(board) {
    const names = [...configured.keys()].filter(name => /^(INS_ACC(\d)?(OFFS|SCAL)_[XYZ]|INS\d_ACC(OFFS|SCAL)_[XYZ]|AHRS_TRIM_[XYZ])$/.test(name));
    const params = configured;
    for (const name of names) {
      const request = new Uint8Array(20);
      request.set([255,255,board.board.sys,board.board.comp]);
      request.set(new TextEncoder().encode(name),4);
      try {
        const reply = await board.request(20,request,m => m.id === 22 && textAt(m.payload.subarray(8,24)) === name);
        if (board !== link || params !== configured) return;
        params.get(name).value = reply.data.getFloat32(0,true);
      } catch { if (board !== link || !board.online) return; }
    }
    if (page === 'params') drawParams();
  }

  const begin = () => run('accel', async () => {
    const board = link;
    owner = board; phase = 'start'; step = 0; note = ''; restart = false;
    render();
    try {
      const ack = await ask(board,CALIBRATE,[0,0,0,0,1,0,0],35000);
      if (board !== link) return;
      if (ack.payload[2]) throw new Error(refusal(ack.payload[2]));
      phase = 'wait';
    } catch (e) { if (board === link) { phase = 'idle'; note = e.message; } }
  }, 'accel-note');
  const ready = () => run('accel', async () => {
    const board = link;
    phase = 'measure'; note = ''; answered = performance.now();
    render();
    try {
      const ack = await ask(board,POSITION,[step+1],3000);
      if (board === link && ack.payload[2] && phase === 'measure') { phase = 'wait'; note = 'Борт ще не готовий. Натисни «Далі» ще раз.'; }
    } catch (e) { if (board === link && phase === 'measure') { phase = 'wait'; note = e.message+' Натисни «Далі» ще раз.'; } }
  }, 'accel-note');
  const single = (type, working, finished) => run('accel', async () => {
    const board = link;
    owner = board; phase = 'idle'; step = 0; note = working; restart = false;
    render();
    try {
      const ack = await ask(board,CALIBRATE,[0,0,0,0,type,0,0],35000);
      if (board !== link) return;
      note = ack.payload[2] ? refusal(ack.payload[2]) : finished;
      if (!ack.payload[2]) await refresh(board);
    } catch (e) { if (board === link) note = e.message; }
  }, 'accel-note');

  $('accel-next').onclick = () => {
    if (blocked()) return;
    if (phase === 'wait') return void ready();
    if (phase === 'done') return void window.restartBoard();
    void begin();
  };
  $('accel-simple').onclick = () => {
    if (!blocked() && confirm('Просте калібрування замінить точне, зроблене за 6 положень. Борт стоїть рівно?'))
      void single(4,'Калібрую. Не рухай борт до 10 секунд…','Просте калібрування записано.');
  };
  $('accel-level').onclick = () => {
    if (!blocked()) void single(2,'Записую рівень. Не рухай борт…','Рівень горизонту записано.');
  };

  function render() {
    if (owner && owner !== link) { owner = null; phase = 'idle'; step = 0; note = ''; restart = false; }
    if (page !== 'accel') return;
    const why = blocked(), running = phase === 'wait' || phase === 'measure', off = running ? error() : undefined;
    const lies = off !== undefined && off < 25;
    show(phase === 'done' ? poses[0] : poses[step]);
    cells.forEach((cell,i) => {
      cell.dataset.state = phase === 'done' || (running && i < step) ? 'ok' : running && i === step ? 'now' : '';
      if (cell.dataset.state === 'now') cell.setAttribute('aria-current','step'); else cell.removeAttribute('aria-current');
    });
    set('accel-count', running ? 'Положення '+(step+1)+' із 6' : phase === 'done' ? 'Готово' : '6 положень');
    set('accel-title', {idle:'Постав рівно й почни.',start:'Не рухай борт.',done:'Калібрування записано.',
      failed:'Калібрування не вдалося.'}[phase] || poses[step].text);
    set('accel-hint', phase === 'measure' ? 'Записую, не рухай…' : phase === 'start' ? 'Борт калібрує гіроскопи, це до 30 секунд.' :
      phase === 'done' ? 'Перезапусти борт: без цього він не озброїться.' :
      phase === 'failed' ? 'Борт рухався або стояв не так, як на малюнку. Почни ще раз.' :
      phase === 'wait' ? (off === undefined ? 'Тримай нерухомо й натисни «Далі».' : lies ? '✓ Лежить правильно. Тримай нерухомо.' :
        'Ще не так: різниця '+Math.round(off)+'°.') : 'Далі сторінка сама покаже кожне положення.');
    $('accel-hint').dataset.state = phase === 'wait' && off !== undefined ? lies ? 'ok' : 'warn' : phase === 'failed' ? 'warn' : phase === 'done' ? 'ok' : '';
    const button = $('accel-next');
    set('accel-next', phase === 'done' ? 'Перезапустити борт' : running ? 'Далі' : phase === 'failed' ? 'Почати ще раз' : 'Почати');
    button.disabled = Boolean(why) || phase === 'measure' || phase === 'start' || (phase === 'done' && !restart);
    for (const id of ['accel-simple','accel-level']) $(id).disabled = Boolean(why) || running || phase === 'start';
    set('accel-note', note || (operation === 'accel' ? '' : why));
  }
  // The position hint follows the hands, so it is refreshed more often than the rest of the page.
  setInterval(() => { if (page === 'accel' && phase === 'wait') render(); },200);
  return {receive,render};
})();
