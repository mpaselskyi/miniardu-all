(() => {
  const compact = $('compact');
  function density(enabled) {
    document.documentElement.classList.toggle('compact',enabled);
    compact.setAttribute('aria-pressed',String(enabled));
    compact.textContent = enabled ? '✓ Компактно' : 'Компактно';
  }
  density(document.documentElement.classList.contains('compact'));
  compact.onclick = () => {
    const enable = compact.getAttribute('aria-pressed') !== 'true';
    density(enable);
    if (enable) showTheme(true);
    try {
      localStorage.setItem('miniardu.compact',String(enable));
      if (enable) localStorage.setItem('miniardu.theme','dark');
    } catch {}
  };

  // One row per thing to try: state, live numbers, what to do, where to go, and the user's own mark.
  const number = v => numeric.format(v);
  const go = name => () => document.querySelector('nav [data-page="'+name+'"]').click();
  const states = {ok:'Є дані',warn:'Увага',none:'Немає даних'};
  const rows = new Map(), checked = new Set(), travel = new Map();
  const seen = new Map();
  let board = null, params = null, whole = false, lastOutputs = [];

  // What the board is configured to use. A device that is switched off is never shown,
  // a device that is switched on but silent is a problem.
  const value = name => params?.get(name)?.value;
  // While the parameters are loading, a row waits only for those it depends on.
  const outputs = Array.from({length:16},(_,i) => 'SERVO'+(i+1)+'_FUNCTION');
  const needs = {
    gps:['EK3_ENABLE','EK3_SRC1_POSXY','EK3_SRC1_VELXY','EK3_SRC1_POSZ','EK3_SRC1_VELZ','EK3_SRC1_YAW','EK3_SRC3_YAW'],
    compass:['COMPASS_ENABLE','COMPASS_USE','EK3_SRC1_YAW','EK3_SRC3_YAW'],
    radio:['RC_PROTOCOLS'],
    motors:['FRAME_CLASS','FRAME_TYPE',...outputs],
  };
  const known = names => whole || names.every(name => params.has(name));
  window.diagnosticParams = ['GPS1_TYPE','GPS2_TYPE',...new Set(Object.values(needs).flat()),'BATT_MONITOR','FLOW_TYPE',
    'RNGFND1_TYPE','RNGFND2_TYPE','SERVO_BLH_BDMASK','EK3_SRC2_POSXY','EK3_SRC2_YAW'];
  function inUse() {
    const sources = suffix => [1,2,3].map(set => value('EK3_SRC'+set+'_'+suffix)).filter(v => v !== undefined);
    const ekf3 = value('EK3_ENABLE') !== 0 && sources('POSXY').length > 0;
    const from = (code,...names) => names.some(name => sources(name).includes(code));
    const compass = value('COMPASS_ENABLE') !== 0 && ['','2','3'].some(n => value('COMPASS_USE'+n) > 0);
    return {
      gps:!known(needs.gps) ? [] : [['1','GPS1_TYPE','GPS_TYPE'],['2','GPS2_TYPE','GPS_TYPE2']]
        .filter(([,name,old]) => (value(name) ?? value(old)) > 0).map(([n]) => Number(n)),
      gpsNeeded:!ekf3 || from(3,'POSXY','VELXY','POSZ','VELZ') || from(2,'YAW') || from(3,'YAW'),
      compass:known(needs.compass) && compass && (!ekf3 || from(1,'YAW') || from(3,'YAW')),
      flow:value('FLOW_TYPE') > 0,
      ranges:[...'123456789A'].map((n,i) => [i,value('RNGFND'+n+'_TYPE')]).filter(([,type]) => type > 0).map(([i]) => i),
      battery:['','2','3','4','5','6','7','8','9'].some(n => value('BATT'+n+'_MONITOR') > 0),
      radio:known(needs.radio) && value('RC_PROTOCOLS') !== 0,
      escTelemetry:value('SERVO_BLH_BDMASK') > 0 ||
        [...params.values()].some(p => /^SERIAL\d+_PROTOCOL$/.test(p.name) && p.value === 16),
    };
  }

  function sensorState(bit) {
    const sys = link?.online && fresh(live.get(1))?.data;
    if (!sys) return ['none','Немає даних'];
    if (!(sys.getUint32(0,true)&bit)) return ['absent','Не виявлено'];
    if (!(sys.getUint32(4,true)&bit)) return ['none','Вимкнено'];
    return sys.getUint32(8,true)&bit ? ['ok','Справний'] : ['warn','Помилка'];
  }

  function checks() {
    const list = [], online = Boolean(link?.online);
    const packet = id => online ? fresh(live.get(id)) : null;
    const armed = online && Boolean(link.board.payload[6] & 128);
    const busy = Boolean(operation || opening);
    const add = (key,title,state,value,facts,hint,action) => {
      // Give a new row time to hear its device before calling it a problem.
      if (!seen.has(key)) seen.set(key,performance.now());
      if (state === 'warn' && /^Немає (даних|напруги|вимірів|сигналу)$/.test(value) && performance.now()-seen.get(key) < 4000)
        [state,value,hint] = ['none','Чекаю дані…',''];
      list.push({key,title,state,value,facts:facts.filter(Boolean),hint,action});
    };
    const fact = (name,value,bad=false) => ({name,value,bad});

    add('link','Зв’язок',online ? 'ok' : 'warn',online ? 'SYS '+link.board.sys+' · '+$('transport').value : 'Зв’язок втрачено',[
      online && fact('MAVLink',link.board.v2 ? '2' : '1'),
      fact('Параметри',paramsComplete ? configured.size : loadingParams ? 'зчитую…' : 'не зчитано')],
      params ? 'Звір номер борта і збережи копію параметрів до будь-яких змін.' : 'Зчитую параметри, щоб знати, що увімкнено на борту.',
      {text:'Зберегти копію',run:() => $('save-params').click(),off:!paramsComplete || busy});

    const pre = health.get('precheck'), calibration = health.get('calibration')?.text;
    add('prearm','PreArm',!online ? 'none' : pre?.state || 'none',!online ? 'Немає даних' : armed ? 'Борт озброєний' : pre?.state === 'ok' ? 'Пройдено' : pre?.state === 'warn' ? 'Є блокування' : 'Не підтверджено',[
      ...(online && pre?.reasons || []).map(text => fact('',text,true)),
      online && calibration && !pre?.reasons?.includes(calibration.replace(/^prearm:\s*/i,'')) && fact('Калібрування',calibration)],
      pre?.state === 'warn' ? pre.reasons?.length ? 'Усунь причину й повтори перевірку.' : 'Борт ще не назвав причину. Запусти перевірку.' : 'Запусти перевірку перед польотом.',
      {text:'Перевірити PreArm',run:requestPrearm,off:!online || armed || busy});

    if (!params) return list;
    const use = inUse();

    const sys = packet(1)?.data, volts = sys?.getUint16(14,true);
    const powered = volts > 0 && volts !== 65535;
    const amps = sys?.getInt16(16,true), left = sys?.getInt8(30);
    const power = [sys && amps >= 0 && fact('Струм',number(amps/100)+' А'),
      sys && left >= 0 && fact('Залишок',left+' %')];
    if (online) for (const [id,item] of [...batteries].sort((a,b) => a[0]-b[0])) {
      const m = fresh(item,6000);
      if (!m) continue;
      const cells = [10,12,14,16,18,20,22,24,26,28,41,43,45,47].map(o => m.data.getUint16(o,true)).filter(v => v && v !== 65535);
      const used = m.data.getInt32(0,true), temp = m.data.getInt16(8,true);
      if (batteries.size > 1 && cells.length) power.push(fact('Монітор '+(id+1),number(cells.reduce((a,b) => a+b,0)/1000)+' В'));
      if (used >= 0) power.push(fact(batteries.size > 1 ? 'Витрачено '+(id+1) : 'Витрачено',used+' мА·год'));
      if (temp !== 32767) power.push(fact('Температура',number(temp/100)+' °C'));
    }
    if (sys) power.push(fact('CPU',number(sys.getUint16(12,true)/10)+' %'));
    if (use.battery) add('power','Живлення',powered ? 'ok' : 'warn',powered ? number(volts/1000)+' В' : 'Немає напруги',power,
      powered ? 'Звір напругу з мультиметром.' : 'Монітор увімкнено, але напруги немає. Перевір акумулятор і BATT_MONITOR.');

    const attitude = packet(30)?.data;
    const [roll,pitch,yaw] = [4,8,12].map(o => attitude ? attitude.getFloat32(o,true)*180/Math.PI : NaN);
    const gyro = sensorState(1), accel = sensorState(2);
    const imu = [gyro[0],accel[0]];
    const tilt = Number.isFinite(roll) && Number.isFinite(pitch);
    add('imu','Горизонт',imu.includes('warn') ? 'warn' : tilt && imu.every(v => v === 'ok') ? 'ok' : 'none',
      tilt ? (Math.round(roll)||0)+'° / '+(Math.round(pitch)||0)+'°' : 'Немає даних',[
        fact('Гіроскоп',gyro[1].toLowerCase(),gyro[0] === 'warn'),fact('Акселерометр',accel[1].toLowerCase(),accel[0] === 'warn')],
      'Крен / тангаж. Нахили борт праворуч: крен зросте. Опусти ніс: тангаж зменшиться.',
      {text:'Авіагоризонт',run:go('telemetry')});

    function sensor(key,title,bit,reading,facts,hint,action) {
      let [state,text] = sensorState(bit);
      if (state === 'absent') state = 'warn';
      add(key,title,state,state === 'ok' && reading || text,facts,hint,action);
    }
    if (use.compass) sensor('compass','Компас',4,Number.isFinite(yaw) && ((yaw+360)%360).toFixed(0)+'°',[],
      'Курс. Поверни борт праворуч на чверть кола: має додатися 90°.');
    const pressure = packet(29)?.data.getFloat32(4,true);
    sensor('baro','Барометр',8,Number.isFinite(pressure) && pressure.toFixed(2).replace('.',',')+' гПа',[],
      'Підніми борт на метр: тиск впаде приблизно на 0,12 гПа.');

    for (const n of use.gps) {
      const gps = packet(n === 1 ? 24 : 124);
      const [fix,sats,hdop] = !gps ? [] : n === 1 ? [gps.payload[28],gps.payload[29],gps.data.getUint16(20,true)]
        : [gps.payload[32],gps.payload[33],gps.data.getUint16(24,true)];
      // ArduPilot leaves GPS enabled by default, so an unused receiver that is not there is not a problem.
      if (!use.gpsNeeded && !fix) continue;
      add('gps'+n,use.gps.length > 1 || n > 1 ? 'GPS '+n : 'GPS',fix >= 3 ? 'ok' : use.gpsNeeded ? 'warn' : 'none',!gps ? 'Немає даних' :
        ['Не виявлено','Немає fix','2D fix','3D fix','DGPS','RTK Float','RTK Fixed'][fix] || 'Fix '+fix,[
          fix > 0 && sats !== 255 && fact('Супутники',sats,!sats && use.gpsNeeded),fix > 0 && hdop !== 65535 && fact('HDOP',number(hdop/100)),
],
        !use.gpsNeeded ? 'Борт літає без GPS: EKF його не використовує, тому це не проблема.' : !fix ? 'GPS увімкнено, але приймач не відповідає. Перевір дроти й порт.' :
          fix < 3 ? 'Винеси борт під відкрите небо й дочекайся 3D fix.' : 'Фіксація є. Простеж, щоб кількість супутників не падала.');
    }

    const kinds = {0:'Лідар',1:'Ультразвук',2:'Інфрачервоний',3:'Радар'};
    const sides = {0:'вперед',2:'праворуч',4:'назад',6:'ліворуч',24:'вгору',25:'вниз'};
    const rulerHint = 'Постав рівну мішень на відомій відстані та звір із рулеткою.';
    for (const i of use.ranges) {
      // DISTANCE_SENSOR carries the instance number, the older RANGEFINDER does not.
      const item = ranging.get(i) || (i === use.ranges[0] ? ranging.get(-1) : null);
      const m = item?.message, active = online && item && performance.now()-item.time < 3500, old = m?.id === 173;
      const title = (m && !old && kinds[m.payload[10]] || 'Далекомір')+(use.ranges.length > 1 ? ' '+(i+1) : '');
      if (!active) {
        add('range'+i,title,'warn','Немає вимірів',[],'Датчик увімкнено, але відстань не надходить. Перевір дроти й порт.');
        continue;
      }
      const cm = old ? m.data.getFloat32(0,true)*100 : m.data.getUint16(8,true);
      const low = m.data.getUint16(4,true), high = m.data.getUint16(6,true), quality = m.payload[38];
      const valid = Number.isFinite(cm) && cm > 0 && (old || cm >= low && cm <= high && quality !== 1);
      add('range'+i,title,valid ? 'ok' : 'warn',valid ? number(cm/100)+' м' : 'Поза межами',[
        !old && fact('Межі',number(low/100)+'–'+number(high/100)+' м'),
        !old && fact('Напрямок',sides[m.payload[12]] || 'код '+m.payload[12]),
        !old && quality > 1 && quality <= 100 && fact('Якість',quality+' %')],rulerHint);
    }

    if (use.flow) {
      const flow = packet(100), quality = flow?.payload[25];
      add('flow','Оптичний потік',quality && sensorState(64)[0] !== 'warn' ? 'ok' : 'warn',flow ? 'Якість '+quality : 'Немає даних',flow ? [
        fact('X',flow.data.getInt16(20,true)),fact('Y',flow.data.getInt16(22,true))] : [],
        flow ? 'Поводи текстурою перед датчиком: X та Y мають змінюватися.' : 'Датчик увімкнено, але даних немає. Перевір дроти й порт.');
    }

    const rc = packet(65), channels = [];
    if (rc) for (let i=0;i<Math.min(18,rc.payload[40]);i++) {
      const v = rc.data.getUint16(4+2*i,true);
      if (!v || v === 65535) continue;
      const seen = travel.get(i) || [v,v];
      travel.set(i,[Math.min(seen[0],v),Math.max(seen[1],v)]);
      const roles = window.channelView?.roles(i+1) || [];
      channels.push({name:'CH'+(i+1),value:v,bar:Math.max(0,Math.min(100,(v-1000)/10)),
        moved:travel.get(i)[1]-travel.get(i)[0] > 200,role:roles.join(' · ')});
    }
    const moved = channels.filter(c => c.moved).length;
    if (use.radio) add('rc','Пульт',channels.length ? 'ok' : 'warn',channels.length ? 'Каналів: '+channels.length : 'Немає сигналу',channels,
      !channels.length ? 'Увімкни пульт і перевір зв’язок із приймачем.' : 'Порухай кожен стік і перемикач.'+(channels.length ? ' Відреагували: '+moved+' із '+channels.length+'.' : '')+
      (rc && rc.payload[41] !== 255 ? ' RSSI '+rc.payload[41]+'/254.' : ''),{text:'Канали RC',run:go('telemetry')});

    // On a repeated reading the outputs are briefly unknown: keep the rows as they were.
    const ready = paramsComplete || needs.motors.every(name => configured.has(name));
    if (!ready) list.push(...lastOutputs);
    else {
      const motors = servoFunctions().filter(p => motorNumber(p.value));
      const escs = online ? [...esc.values()].filter(e => performance.now()-e.time < 3500).sort((a,b) => a.values[0]-b.values[0]) : [];
      const needed = motorSteps().filter(s => s.motor).map(s => s.motor);
      const lost = needed.filter(n => !motors.some(p => motorNumber(p.value) === n));
      const silent = use.escTelemetry && !escs.length;
      add('motors','Мотори',lost.length || silent || !motors.length ? 'warn' : 'ok',motors.length ? 'Моторів: '+motors.length : 'Не призначено',[
        lost.length && fact('','Без виходу: '+lost.map(n => 'мотор '+n).join(', '),true),
        silent && fact('','Телеметрію ESC увімкнено, але даних немає',true),
        ...escs.map(({values:[id,v,a,rpm,temp]}) => fact('ESC '+id,rpm+' об/хв · '+v+' В · '+a+' А · '+temp+' °C'))],
        silent ? 'Під’єднай акумулятор: від USB регулятори не працюють.' : 'Зніми пропелери й прокрути мотори по одному.',
        {text:'Тест моторів',run:go('motors')});

      const servos = servoFunctions().filter(p => p.value > 0 && !motorNumber(p.value));
      const output = packet(36)?.data;
      if (servos.length) add('servos','Серви','ok','Виходів: '+servos.length,servos.map(p => {
        const n = parseInt(p.name.slice(5)), pwm = output && n <= 8 ? output.getUint16(2+2*n,true) : 0;
        return fact('SERVO'+n,describedValue(p.name,p.value)+(pwm ? ' · '+pwm+' мкс' : ''));
      }),'Прожени кожну серву: Мін, Центр, Макс.',{text:'Тест серв',run:go('servos')});
      lastOutputs = list.filter(item => item.key === 'motors' || item.key === 'servos');
    }

    // Other subsystems the board itself reports as enabled and broken.
    for (const [key,title,bit] of [['ahrs','Оцінка положення',0x200000],['logging','Запис логів',0x1000000],['proximity','Датчики перешкод',0x4000000]])
      if (sensorState(bit)[0] === 'warn') add(key,title,'warn','Помилка',[],'Контролер повідомляє про збій. Причину дивись у повідомленнях нижче.');
    return list;
  }

  function createRow(key) {
    const node = document.createElement('article');
    node.innerHTML = '<h3></h3><div class="value"></div><div class="info"><div class="facts"></div><p class="hint"></p></div><div class="act"></div><label><input type="checkbox">Перевірено</label>';
    const part = name => node.querySelector(name);
    const box = part('input');
    box.onchange = () => { if (box.checked) checked.add(key); else checked.delete(key); paint(); };
    const row = {node,box,title:part('h3'),value:part('.value'),facts:part('.facts'),hint:part('.hint'),button:null,signature:''};
    row.act = part('.act');
    rows.set(key,row);
    return row;
  }
  function write(node,text) { if (node.textContent !== String(text)) node.textContent = text; }
  function paintFacts(row,facts) {
    const signature = JSON.stringify(facts);
    if (row.signature === signature) return;
    row.signature = signature;
    row.facts.classList.toggle('bars',facts.some(f => f.bar !== undefined));
    row.facts.replaceChildren(...facts.map(f => {
      const item = document.createElement('span'), name = document.createElement('small');
      name.textContent = f.name+(f.moved ? ' ✓' : '');
      if (f.name) item.append(name);
      item.append(String(f.value));
      if (f.bad) item.className = 'bad';
      if (f.bar !== undefined) {
        const track = document.createElement('div');
        track.className = 'track';
        track.style.setProperty('--position',f.bar+'%');
        item.className = f.moved ? 'moved' : '';
        item.append(track,f.role);
        item.title = f.role;
      }
      return item;
    }));
  }
  function summary(list) {
    const warn = list.filter(i => i.state === 'warn').length;
    return 'Перевірено '+list.filter(i => checked.has(i.key)).length+' із '+list.length+(warn ? ' · Увага: '+warn : '');
  }
  function paint() {
    if (board !== link) { board = link; checked.clear(); travel.clear(); seen.clear(); params = null; whole = false; lastOutputs = []; }
    if (paramsComplete || !whole && configured.size) { params = configured; whole = paramsComplete; }
    if (page !== 'diagnostics') return;
    const ready = Boolean(link?.board);
    $('diag-empty').hidden = ready;
    $('diag-export').disabled = !ready;
    $('diag-reset').disabled = !checked.size;
    const list = ready ? checks() : [];
    set('diag-total',ready ? summary(list) : '');
    for (const [key,row] of rows) if (!list.some(i => i.key === key)) { row.node.remove(); rows.delete(key); }
    list.forEach((item,index) => {
      const row = rows.get(item.key) || createRow(item.key);
      if ($('diag-rows').children[index] !== row.node) $('diag-rows').insertBefore(row.node,$('diag-rows').children[index] || null);
      row.node.dataset.level = item.state;
      write(row.title,item.title);
      write(row.value,item.value);
      write(row.hint,item.hint);
      paintFacts(row,item.facts);
      row.box.checked = checked.has(item.key);
      if (item.action) {
        if (!row.button) row.act.append(row.button = document.createElement('button'));
        write(row.button,item.action.text);
        row.button.onclick = item.action.run;
        row.button.disabled = Boolean(item.action.off);
      }
    });
  }
  $('diag-reset').onclick = () => { checked.clear(); travel.clear(); paint(); };
  $('diag-export').onclick = () => {
    render();
    const list = checks(), date = new Date();
    const lines = ['MiniArdu · Діагностика',date.toLocaleString('uk-UA')+' · '+Intl.DateTimeFormat().resolvedOptions().timeZone,
      $('link').textContent+' · '+$('transport').value,summary(list),'',
      ...list.map(i => (checked.has(i.key) ? '[x] ' : '[ ] ')+i.title+' | '+states[i.state]+' | '+i.value+' | '+
        i.facts.map(f => (f.name+' '+f.value).trim()).join(', ')),
      '','Журнал поточного сеансу · останні '+log.length+' повідомлень',
      ...log.map(e => e.stamp+' · MAV_SEVERITY '+e.severity+' · '+e.text),
      '','[x] означає, що людина позначила перевірку. Вимкнені в параметрах пристрої не показано.'];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\uFEFF'+lines.join('\r\n')],{type:'text/plain;charset=utf-8'}));
    a.download = 'MiniArdu-SYS'+link.board.sys+'-'+date.toISOString().replace(/[:.]/g,'-')+'.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href),30000);
  };
  window.renderDiagnostics = paint;
  paint();
  setInterval(paint,250);
})();
