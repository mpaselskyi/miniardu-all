// SWAP: exchanges TX and RX of a board port through bit 3 of SERIALn_OPTIONS.
window.uartSwap = (() => {
  const SWAP = 8;
  const boards = new WeakMap();   // Link → {id, tries, busy, pending}. id: undefined unknown yet, 0 not told.
  const state = () => {
    if (!link) return {pending:new Map()};
    if (!boards.has(link)) boards.set(link, {id:undefined, tries:0, busy:false, pending:new Map(), told:''});
    return boards.get(link);
  };
  async function askBoard() {
    const board = link, known = state();
    if (!board?.online || known.id !== undefined || known.busy || operation) return;
    known.busy = true;
    try {
      const version = await board.request(76, command(board.board, 512, [148]), message => message.id === 148);
      known.id = version.data.getUint16(30, true);   // Upper half of board_version.
    } catch { if (++known.tries >= 3) known.id = 0; }
    known.busy = false;
    if (board === link && page === 'uart') render();
  }
  const fixed = () => noSwapBoards.has(state().id);

  // Why the button of a port is off, or an empty string.
  function blocked(param) {
    if (fixed()) return 'Процесор F4 не вміє міняти TX і RX.';
    if (param) return '';
    return paramsComplete ? 'Прошивка не має параметра SERIALn_OPTIONS для цього порту.' : 'Спершу зчитай параметри.';
  }
  // Called for each row of the port table; reason is the common one, for example an armed board.
  function paint(port, cell, reason) {
    let button = cell.querySelector('.swap');
    if (!button) {
      button = document.createElement('button');
      button.className = 'swap';
      button.textContent = 'SWAP';
      button.setAttribute('aria-label', 'SWAP TX і RX, ' + port);
      button.onclick = () => toggle(port);
      cell.firstChild.after(button);
    }
    const param = configured.get(port + '_OPTIONS'), on = Boolean(param?.value & SWAP), why = reason || blocked(param);
    button.setAttribute('aria-pressed', String(on));
    button.disabled = Boolean(why);
    button.title = why || (on ? 'TX і RX поміняно місцями. Натисни, щоб повернути.' : 'Поміняти TX і RX місцями');
  }
  function status(reason) {
    void askBoard();
    const {id, pending, told} = state(), ports = [...pending.keys()];
    set('swap-status', told || (!link?.online ? 'SWAP міняє TX і RX порту місцями.'
      : fixed() ? 'SWAP недоступний: процесор F4 не вміє міняти TX і RX. Поміняй місцями два дроти.'
      : 'SWAP міняє TX і RX порту місцями.' + (id === 0 ? ' Чи вміє це процесор борта, не підтверджено.' : '')));
    $('swap-restart').hidden = !ports.length;
    $('swap-restart').disabled = Boolean(reason);
  }
  const toggle = port => run('swap', async () => {
    const board = link, param = configured.get(port + '_OPTIONS'), known = state();
    if (!board?.online || board.board.payload[6] & 128) throw new Error('Для SWAP потрібен роззброєний підключений борт.');
    if (!param || fixed()) return;
    const before = param.value, on = !(before & SWAP), next = before ^ SWAP;
    if (Math.fround(next) !== next) throw new Error('Значення ' + param.name + ' неможливо передати без втрати точності.');
    if ($('transport').value === 'UDP' && !confirm((on ? 'Увімкнути' : 'Вимкнути') + ' SWAP на ' + port +
        ' через UDP? Не вибирай порт поточного зв’язку: після перезапуску він може замовкнути.')) return;
    known.told = port + ' · записую SWAP…';
    try {
      param.value = await board.setParam(param, next);
      if (param.value !== next) throw new Error('борт повернув ' + param.value + ' замість ' + next + '.');
      if (!known.pending.has(port)) known.pending.set(port, before);
      else if (known.pending.get(port) === next) known.pending.delete(port);
      known.told = port + ' · SWAP ' + (on ? 'увімкнено' : 'вимкнено') + ', борт підтвердив. ' +
        (known.pending.has(port) ? 'Діє після перезапуску контролера.' : 'Перезапуск не потрібен.');
      drawParams();
    } catch (error) { known.told = port + ' · SWAP не записано: ' + error.message; }
  }, 'swap-status');

  $('swap-restart').onclick = async () => {
    const known = state();
    await window.restartBoard();
    const answer = $('command-result').textContent;
    if (answer) known.told = answer;
    if (answer.startsWith('Перезапуск прийнято')) known.pending.clear();
    render();
  };
  return {paint, status};
})();
