window.mavInspector=(()=>{
  const entries=new Map(), senders=new Map();
  let chosen='',addresses=new Map(),polling=false,whoKey='';
  let selected='', paused=false,signature='',fieldKey='',started=performance.now();
  const getters={float:'Float32',double:'Float64',int64_t:'BigInt64',uint64_t:'BigUint64',
    int32_t:'Int32',uint32_t:'Uint32',int16_t:'Int16',uint16_t:'Uint16',int8_t:'Int8',uint8_t:'Uint8'};
  const types={1:'літак',2:'квадрокоптер',3:'коаксіальний коптер',4:'гелікоптер',10:'ровер',11:'човен',12:'підводний апарат',
    13:'гексакоптер',14:'октокоптер',15:'трикоптер',19:'VTOL',20:'VTOL',21:'VTOL',22:'VTOL',23:'VTOL',24:'VTOL',25:'VTOL',
    29:'додекакоптер',35:'декакоптер',43:'мультиротор'};
  const roles={5:'Антенний трекер',6:'Наземна станція',18:'Бортовий комп’ютер',26:'Підвіс',27:'ADS-B',30:'Камера',31:'Зарядна станція',
    32:'FLARM',33:'Сервопривід',34:'Remote ID',36:'Батарея',37:'Парашут',38:'Логер',39:'OSD',40:'IMU',41:'GPS',42:'Лебідка',44:'Прожектор',48:'Захват'};
  // Official MAV_COMPONENT ranges: [from,to,name].
  const components=[[1,1,'Польотний контролер'],[25,67,'Власний пристрій'],[68,68,'Радіомодем'],[69,99,'Власний пристрій'],
    [100,105,'Камера'],[140,153,'Сервопривід'],[154,154,'Підвіс'],[155,155,'Логер'],[156,156,'ADS-B'],[157,157,'OSD'],[158,158,'Периферія'],
    [159,159,'Підвіс'],[160,160,'FLARM'],[161,161,'Парашут'],[169,169,'Лебідка'],[171,175,'Підвіс'],[180,181,'Батарея'],
    [190,190,'Наземна станція'],[191,194,'Бортовий комп’ютер'],[195,195,'Планувальник маршруту'],[196,196,'Обхід перешкод'],
    [197,197,'Візуальна одометрія'],[200,202,'IMU'],[220,221,'GPS'],[236,238,'Remote ID'],[240,240,'Міст UDP'],[241,241,'Міст UART'],
    [242,242,'Тунель'],[243,243,'Прожектор']];
  function who(s) {
    const beat=s.beat;
    if (beat) {
      const [type,autopilot]=beat;
      if (types[type]) return [({3:'ArduPilot',12:'PX4'}[autopilot]||'Автопілот')+' · '+types[type],''];
      if (roles[type]) return [roles[type],''];
    }
    const name=components.find(([from,to])=>s.comp>=from&&s.comp<=to)?.[2];
    return [name||'Невідомий пристрій',!beat?'без HEARTBEAT'+(name?', назва за номером COMP':''):name?'назва за номером COMP':''];
  }
  const binNow=now=>Math.floor(now/250);
  function track(m) {
    const source=m.sys+' / '+m.comp, now=performance.now();
    let s=senders.get(source);
    if (!s) senders.set(source,s={source,sys:m.sys,comp:m.comp,bins:new Map(),beat:null,foreign:new Set()});
    const bin=binNow(now), b=s.bins.get(bin)||[0,0,0];
    b[0]++; b[1]+=m.length+(m.v2?12:8);
    if (s.seq!==undefined) b[2]+=(m.seq-s.seq-1)&255;
    s.bins.set(bin,b);
    for (const t of s.bins.keys()) if (t<bin-20) s.bins.delete(t);
    s.seq=m.seq; s.last=now;
    return s;
  }
  // The checksum of an unknown message is not verified: count it only for a sender we already trust.
  function unknown(m) {
    if (senders.has(m.sys+' / '+m.comp)) track(m).foreign.add(m.id);
  }
  function field(m,[name,type,offset,length,unit]) {
    if(type==='char') return textAt(m.payload.subarray(offset,offset+(length||1))) || '—';
    const size=Number(getters[type].match(/\d+/)[0])/8;
    let count=length||1;
    if(m.id===385 && name==='payload') count=Math.min(count,m.payload[4]);
    const values=Array.from({length:count},(_,i)=>{
      const n=m.data['get'+getters[type]](offset+i*size,true);
      return typeof n==='number' && !Number.isInteger(n) ? Number(n.toPrecision(7)) : String(n);
    });
    return values.join(', ')+(unit?' '+unit:'');
  }
  function receive(m) {
    const source=m.sys+' / '+m.comp, sender=track(m);
    if (m.id===0) sender.beat=[m.payload[4],m.payload[5]];
    if (!mavFields[m.id]) return;
    const key=source+'#'+m.id;
    const now=performance.now();
    if (!entries.has(key)) {
      if (entries.size>=1024) return;
      entries.set(key,{key,source,name:mavFields[m.id][0],count:0,bins:new Map()});
    }
    const e=entries.get(key);
    e.last=now; e.m=m; e.count++;
    const bin=Math.floor(now/250);
    e.bins.set(bin,(e.bins.get(bin)||0)+1);
    for(const t of e.bins.keys()) if(t<bin-20) e.bins.delete(t);
  }
  async function askAddresses() {
    const port=link?.port;
    if (page!=='inspector'||paused||polling||!port?.sources) return;
    polling=true;
    try { addresses=new Map((await port.sources()).map(([sys,comp,address,rival])=>[sys+' / '+comp,{address,rival}])); }
    catch { addresses.clear(); }
    polling=false;
  }
  function paintSenders(now) {
    const mine=link?.board && link.board.sys+' / '+link.board.comp, udp=Boolean(link?.port?.sources);
    const list=[...senders.values()].sort((a,b)=>(b.source===mine)-(a.source===mine) || a.sys-b.sys || a.comp-b.comp);
    if (!senders.has(chosen)) chosen='';
    const body=$('mi-senders'), key=list.map(s=>s.source).join();
    if (whoKey!==key || !body.rows.length) {
      whoKey=key;
      body.replaceChildren();
      if (!list.length) tableRow(body,['Ще ніхто не надсилає MAVLink.']).cells[0].colSpan=7;
      for (const s of list) {
        const row=tableRow(body,['',s.source,'','','','','']);
        row.cells[0].append(document.createElement('button'),document.createElement('small'));
        row.onclick=()=>{chosen=chosen===s.source?'':s.source;paint();};
      }
    }
    $('mi-who').classList.toggle('no-address',!udp);
    list.forEach((s,i)=>{
      const row=body.rows[i], cells=row.cells, [name,basis]=who(s), sum=[0,0,0];
      for (const [t,b] of s.bins) if (t>binNow(now)-20) b.forEach((n,j)=>sum[j]+=n);
      const seconds=Math.max(1,Math.min(5,(now-started)/1000)), silent=now-s.last>5000;
      const at=udp && addresses.get(s.source), rival=s.comp===1 && at?.rival;
      const notes=[s.source===mine && 'цей борт',basis,s.foreign.size && 'невідомі повідомлення: '+[...s.foreign].slice(0,5).join(', '),
        rival && 'той самий номер іде ще з '+rival+': інший борт з таким SYSID або другий шлях'].filter(Boolean);
      const button=cells[0].firstChild;
      put(button,name); put(cells[0].lastChild,notes.join(' · '));
      row.classList.toggle('rival',Boolean(rival));
      put(cells[2],at?.address||'—');
      put(cells[3],(sum[0]/seconds).toFixed(1).replace('.',','));
      put(cells[4],(sum[1]/seconds/1000).toFixed(2).replace('.',','));
      // A flight controller forwards only part of what others say, so gaps mean loss for autopilots only.
      put(cells[5],s.comp===1 && !silent ? (100*sum[2]/Math.max(1,sum[0]+sum[2])).toFixed(1).replace('.',',')+' %' : '—');
      put(cells[6],silent ? 'мовчить '+Math.round((now-s.last)/1000)+' с' : 'щойно');
      row.classList.toggle('stale',silent);
      row.classList.toggle('current',chosen===s.source);
      button.setAttribute('aria-pressed',String(chosen===s.source));
    });
  }
  // The board's own MAVLink ports. Whoever talks there may never show up as a sender:
  // the board keeps packets addressed to itself and forwards only broadcasts.
  // MAVn is the n-th SERIAL port with a MAVLink protocol, counted from SERIAL0.
  const adapters=[0x10c4,0x0403,0x1a86,0x067b];   // CP210x, FTDI, CH340, PL2303
  function boardPorts() {
    if (!link?.online) return [];
    const value=name=>configured.get(name)?.value;
    const fresh=performance.now()-uartSample<6500;
    const vendor=link.port?.sources ? 0 : link.port?.getInfo?.().usbVendorId;
    return Array.from({length:10},(_,n)=>'SERIAL'+n).filter(port=>[1,2,43].includes(value(port+'_PROTOCOL'))).map((port,i,all)=>{
      const entry=fresh ? rates.get(port) : null, usb=/^OTG/.test(entry?.device||'');
      // Earlier ports must be known, or the count is wrong.
      const counted=Array.from({length:Number(port.slice(6))},(_,k)=>value('SERIAL'+k+'_PROTOCOL')).every(v=>v!==undefined);
      const options=counted ? value('MAV'+(i+1)+'_OPTIONS') : undefined;
      const closed=options!==undefined ? options&2 ? 'MAV'+(i+1)+'_OPTIONS' : '' : value(port+'_OPTIONS')&1024 ? port+'_OPTIONS' : '';
      const mine=usb && vendor && !adapters.includes(vendor);
      const heard=entry?.rx>0;
      const notes=[mine ? 'USB борта, ймовірно зв’язок цієї сторінки' : usb && 'USB борта',
        !entry ? (fresh ? 'лічильників цього порту немає' : uartError ? 'прошивка не дає лічильників портів' : 'чекаю лічильники') :
        mine ? '' : heard ? 'сюди борту надсилають дані'+(vendor && !adapters.includes(vendor) ? '' : ' (це може бути й сама сторінка)') : 'сюди ніхто не надсилає',
        entry && 'борт передає '+entry.tx.toFixed(2).replace('.',',')+' кБ/с',
        closed && 'пересилання вимкнено в '+closed+', тому пристрою з цього порту тут не видно'].filter(Boolean);
      return {port,title:port+(entry?' · '+entry.device:'')+' · '+(protocolNames.get(value(port+'_PROTOCOL'))||'MAVLink High Latency'),
        note:notes.join(' · '),rx:entry ? entry.rx.toFixed(2).replace('.',',') : '—',state:!entry ? '—' : heard ? 'надсилають' : 'тиша',quiet:!heard};
    });
  }
  function paintPorts() {
    const list=boardPorts(), body=$('mi-ports'), key=list.map(p=>p.port).join();
    if (body.dataset.key!==key) {
      body.dataset.key=key;
      body.replaceChildren();
      if (list.length) {
        const head=document.createElement('th');
        head.colSpan=7; head.scope='rowgroup'; head.textContent='MAVLink-порти борта';
        body.insertRow().append(head);
      }
      for (const {port} of list) {
        const row=tableRow(body,['','—','—','—','','—','']);
        row.dataset.port=port;
        row.cells[0].append(document.createElement('strong'),document.createElement('small'));
      }
    }
    list.forEach((p,i)=>{
      const row=body.rows[i+1], cells=row.cells;
      put(cells[0].firstChild,p.title); put(cells[0].lastChild,p.note);
      put(cells[4],p.rx); put(cells[6],p.state);
      row.classList.toggle('stale',p.quiet);
    });
  }
  const put=(node,text)=>{ if (node.textContent!==text) node.textContent=text; };
  function paint() {
    if (page!=='inspector'||paused) return;
    const now=performance.now(), query=$('mi-query').value.trim().toUpperCase();
    paintSenders(now);
    paintPorts();
    const source=chosen;
    const list=[...entries.values()].filter(e=>(!source||source===e.source)&&
      (!query||e.name.includes(query)||String(e.m.id)===query)).sort((a,b)=>a.m.id-b.m.id || a.source.localeCompare(b.source));
    if (!list.some(e=>e.key===selected)) selected=list[0]?.key || '';
    const key=list.map(e=>e.key).join(',');
    const body=$('mi-rows');
    if (signature!==key) {
      signature=key;
      body.replaceChildren();
      for(const e of list) {
        const row=tableRow(body,['',e.source,'','']);
        const button=document.createElement('button');
        button.textContent=e.m.id+' · '+e.name;
        row.cells[0].append(button);
        row.onclick=()=>{selected=e.key;paint();};
      }
    }
    let total=0;
    list.forEach((e,i)=>{
      const row=body.rows[i];
      let count=0;
      for(const [t,n] of e.bins) if(t>Math.floor(now/250)-20) count+=n;
      row.cells[2].textContent=(count/Math.max(1,Math.min(5,(now-started)/1000))).toFixed(1);
      row.cells[3].textContent=e.count;
      total+=e.count;
      row.classList.toggle('stale',now-e.last>5000);
      row.classList.toggle('current',selected===e.key);
      row.querySelector('button').setAttribute('aria-pressed',String(selected===e.key));
    });
    set('mi-count',(link?.online?'Підключено':'Немає HEARTBEAT')+' · Показано '+list.length+' з '+entries.size+' потоків · '+total+' пакетів RX');
    const e=entries.get(selected);
    const fields=$('mi-fields');
    if (!e) {
      fieldKey='';
      set('mi-name',entries.size?'Немає збігів':'Очікую пакети MAVLink');
      set('mi-detail','');
      fields.replaceChildren();
      return;
    }
    const m=e.m;
    set('mi-name',e.name+' · #'+m.id);
    set('mi-detail','SYS / COMP '+e.source+' · MAVLink '+(m.v2?2:1)+' · SEQ '+m.seq+' · '+m.length+' Б · '+((now-e.last)/1000).toFixed(1)+' с тому');
    const schema=mavFields[m.id][2];
    if (fieldKey!==selected) {
      fieldKey=selected;
      fields.replaceChildren();
      for(const [name,type,,len] of schema) tableRow(fields,[name,'',type+(len?'['+len+']':'')]);
      fields.closest('.mi-box').scrollTop=0;
    }
    schema.forEach((def,i)=>{
      const cell=fields.rows[i].cells[1],value=field(m,def);
      if(cell.textContent!==value) cell.textContent=value;
    });
  }
  function pause(value) {
    paused=value;
    $('mi-pause').setAttribute('aria-pressed',String(value));
    set('mi-pause',value?'Продовжити':'Пауза');
    $('mi-query').disabled=value;
    $('mi-rows').inert=$('mi-senders').inert=value;
    paint();
  }
  function clear() {
    started=performance.now();
    entries.clear(); senders.clear(); addresses.clear();
    selected=chosen=whoKey=fieldKey=signature='';
    $('mi-rows').replaceChildren();
    $('mi-fields').replaceChildren();
    $('mi-senders').replaceChildren();
    $('mi-query').value='';
    pause(false);
  }
  $('mi-pause').onclick=()=>pause(!paused);
  $('mi-clear').onclick=clear;
  $('mi-query').oninput=paint;
  setInterval(paint,300);
  setInterval(askAddresses,1000);
  return {receive,unknown,clear,paint};
})();
