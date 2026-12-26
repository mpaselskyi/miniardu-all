// Writes every unsaved value of the parameter table, each confirmed by the board.
window.paramWriter=(()=>{
  const limits={1:[0,255],2:[-128,127],3:[0,65535],4:[-32768,32767],5:[0,4294967295],6:[-2147483648,2147483647]};
  let writing=false, stopped=false, referenceName='';
  function problem(param,value) {
    if (!param) return 'немає на борту';
    if (!Number.isFinite(value) || Math.fround(value)!==value) return 'втрата точності';
    if (param.type===9) return '';
    const span=limits[param.type];
    return span && Number.isInteger(value) && value>=span[0] && value<=span[1] ? '' : 'не той тип';
  }
  // The value of a typed text, or NaN. Fractions are rounded to the board's float, whole numbers must fit exactly.
  function number(text) {
    const value=text.trim() ? Number(text.trim().replace(',','.')) : NaN;
    return Number.isInteger(value) ? value : Math.fround(value);
  }
  // Why nothing can be written now, or an empty string.
  function blocked() {
    if (!link?.online) return 'Підключи борт.';
    if (link.board.payload[6]&128) return 'Борт озброєний. Роззброй його.';
    if (!paramsComplete || uncertainMap===configured) return 'Зчитай параметри з борта.';
    if (performance.now()<motorUntil) return 'Триває тест мотора.';
    return operation || opening ? 'Дочекайся завершення попередньої дії.' : '';
  }
  // Motor outputs that change owners are switched off first, so no motor ever has two outputs.
  function plan(entries) {
    const final=new Map(entries.map(i=>[i.name,i.value]));
    const output=servoFunctions().filter(p=>final.has(p.name));
    const owners=new Map();
    for(const pin of servoFunctions()) {
      const code=final.get(pin.name)??pin.value;
      if (!motorNumber(code)) continue;
      if (owners.has(code) && (final.has(pin.name)||final.has(owners.get(code))))
        throw new Error('Повторне призначення мотора · '+owners.get(code)+' і '+pin.name);
      owners.set(code,pin.name);
    }
    const release=output.filter(p=>owners.has(p.value)&&owners.get(p.value)!==p.name)
      .map(param=>({param,name:param.name,value:0,temporary:true}));
    return [...release,...entries];
  }
  // Ask for the value once more when the confirmation did not come. Undefined means the board is silent.
  async function valueOnBoard(board,name) {
    const request=new Uint8Array(20);
    request.set([255,255,board.board.sys,board.board.comp]);
    request.set(new TextEncoder().encode(name),4);
    try {
      const reply=await board.request(20,request,m=>m.id===22 && textAt(m.payload.subarray(8,24))===name);
      return reply.data.getFloat32(0,true);
    } catch { return undefined; }
  }
  // Differences of the compared file that can be written and are not waiting for it yet.
  function takeable() {
    if (!reference || !paramsComplete) return 0;
    const waiting=new Map(paramTable.drafts());
    let n=0;
    for (const [name,value] of reference) {
      const param=configured.get(name);
      if (param && param.value!==value && !paramProtection.locked(name) && !problem(param,value) && waiting.get(name)!==valueText(value)) n++;
    }
    return n;
  }
  function controls() {
    const missing=takeable();
    $('compare-take').hidden=!reference;
    $('compare-take').textContent='Взяти всі з файлу · '+missing;
    $('compare-take').disabled=!missing || writing || Boolean(operation);
    const n=paramTable.drafts().length, why=blocked();
    $('write-params').textContent='Записати зміни · '+n;
    $('write-params').disabled=!n || Boolean(why) || writing;
    $('write-params').title=n && !writing ? why : '';
    $('cancel-params').disabled=!n || writing;
    $('stop-params').hidden=!writing;
  }
  async function write() {
    const say=text=>set('diff-status',text), why=blocked();
    if (writing || why) return say(why);
    const board=link, params=configured;
    const entries=paramTable.drafts().map(([name,text])=>({name,value:number(text),param:params.get(name)}));
    if (!entries.length) return;
    const wrong=entries.filter(i=>paramProtection.locked(i.name) || problem(i.param,i.value));
    if (wrong.length) return say('Нічого не записано. Виправ значення: '+names(wrong.map(i=>i.name))+'.');
    let queue;
    try { queue=plan(entries); } catch(e) { return say('Нічого не записано. '+e.message+'.'); }
    if (document.querySelector('#outputs tr.selected, #modes .changed') &&
        !confirm('Запис скине незаписані зміни серв і режимів. Продовжити?')) return;
    const temporary=queue.length-entries.length;
    if (!confirm('Записати на SYS '+board.board.sys+' змін: '+entries.length+'?\n'+
      entries.slice(0,12).map(i=>i.name+' · '+valueText(i.param.value)+' → '+valueText(i.value)).join('\n')+
      (entries.length>12?'\n… ще '+(entries.length-12):'')+
      (temporary?'\nДля обміну моторів тимчасово вимикаються виходи: '+queue.slice(0,temporary).map(i=>i.name).join(', ')+'.':''))) return;
    if (board!==link || params!==configured || blocked()) return say('Нічого не записано. '+(blocked() || 'Борт змінився.'));
    writing=true; stopped=false;
    const failed=[];
    let done=0, reason='', unknown=false;
    // A closed connection also clears the table with its unsaved values.
    const lost=()=>'Зв’язок перервався.'+(params!==configured?' Незаписані зміни скинуто: підключись і внеси їх ще раз.':'');
    await run('batch',async()=>{
      controls();
      try {
        for (const [index,item] of queue.entries()) {
          if (stopped) { reason='Зупинено.'; break; }
          if (board!==link || params!==configured || !board.online) { reason=lost(); break; }
          if (board.board.payload[6]&128) { reason='Борт озброєно, запис зупинено.'; break; }
          say('Записую '+item.name+' · '+(index+1)+' / '+queue.length);
          let result;
          try { result=await board.setParam(item.param,item.value); }
          catch { result=board.online ? await valueOnBoard(board,item.name) : undefined; }
          if (board!==link || params!==configured) { reason=lost(); break; }
          if (result===undefined) {
            unknown=true;
            failed.push(item.name);
            reason='Борт не відповідає.';
            break;
          }
          item.param.value=result;
          if (result===item.value) {
            if (!item.temporary) { done++; paramTable.forget(item.name); }
          } else {
            failed.push(item.name+' (на борту '+valueText(result)+')');
            // The next writes would give a motor two outputs.
            if (temporary && /^SERVO\d+_FUNCTION$/.test(item.name)) { reason='Обмін моторів зупинено.'; break; }
          }
        }
      } finally {
        writing=false;
        if (params===configured) {
          const doubtful=unknown || (temporary>0 && done<entries.length);
          // A new map makes the servo and mode pages show the written values.
          paramTable.keep(configured=new Map(configured));
          if (defaults && defaultsOf===params) defaultsOf=configured;
          if (doubtful) { uncertainMap=configured; paramsComplete=false; }
          if (!paramTable.drafts().length) backToDiff();
          drawParams();
          reason+=doubtful?' Зчитай параметри з борта ще раз.':'';
        }
      }
    },'diff-status');
    writing=false;
    controls();
    say('Записано й підтверджено '+done+' із '+entries.length+'. '+
      (failed.length?'Не записано: '+names(failed)+'. ':'')+reason);
  }
  // Without unsaved values the compared file shows what still differs.
  function backToDiff() {
    $('only-drafts').checked=false;
    if (reference) $('only-diff').checked=true;
  }
  const names=list=>list.slice(0,6).join(', ')+(list.length>6?' і ще '+(list.length-6):'');
  // Values of a file become unsaved values of the table.
  function take(file,label) {
    const skipped=[], unknown=[], unfit=[];
    let same=0, loaded=0;
    for (const [name,value] of file) {
      const param=configured.get(name);
      if (!param) unknown.push(name);
      else if (param.value===value) { same++; paramTable.forget(name); }
      else if (paramProtection.locked(name)) skipped.push(name);
      else if (problem(param,value)) unfit.push(name);
      else { loaded++; paramTable.draft(name,valueText(value)); }
    }
    $('only-drafts').checked=loaded>0;
    if (loaded) { $('search').value=''; $('group').value='0'; $('only-masks').checked=$('only-diff').checked=false; $('favorites').setAttribute('aria-pressed','false'); }
    drawParams();
    controls();
    set('diff-status',label+' · '+(loaded?'змін '+loaded+', ще не записано':'відмінностей немає')+' · однакових '+same+
      (skipped.length?' · лише для читання пропущено '+skipped.length:'')+
      (unfit.length?' · не той тип: '+names(unfit):'')+
      (unknown.length?' · немає на борту '+unknown.length+': '+names(unknown)+'. Частина може з’явитися після запису й перезавантаження.':''));
  }
  async function choose(input) {
    const file=input.files[0];
    input.value='';
    return file && {name:file.name,values:parseParams(await file.text())};
  }
  $('load-params').onclick=()=>$('load-file').click();
  $('load-file').onchange=async()=>{
    try {
      const board=link, file=await choose($('load-file'));
      if (!file) return;
      if (!paramsComplete) await readParams();
      if (board!==link || !paramsComplete) throw new Error('Спершу зчитай параметри з борта.');
      if (operation) throw new Error('Дочекайся завершення попередньої дії.');
      take(file.values,file.name);
    } catch(e) { set('diff-status',e.message); }
  };
  $('compare').onclick=()=>$('file').click();
  $('file').onchange=async()=>{
    try {
      const file=await choose($('file'));
      if (!file) return;
      reference=file.values;
      referenceName=file.name;
      $('compare-close').textContent='Закрити порівняння · '+file.name;
      $('compare-close').hidden=false;
      $('only-diff').checked=true;
      if (loadingParams) void prioritize(loadingParams);
      drawParams();
      controls();
    } catch(e) { set('diff-status',e.message); }
  };
  $('compare-take').onclick=()=>take(reference,referenceName);
  $('compare-close').onclick=()=>{
    reference=null;
    $('compare-close').hidden=true;
    $('only-diff').checked=false;
    drawParams();
    controls();
  };
  $('write-params').onclick=()=>void write();
  $('stop-params').onclick=()=>{ stopped=true; };
  $('cancel-params').onclick=()=>{
    paramTable.forgetAll();
    backToDiff();
    drawParams();
    controls();
  };
  return {controls};
})();
