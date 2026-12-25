// Copter frames. FRAME_CLASS/FRAME_TYPE -> place in the motor test sequence, by motor number.
// Taken from AP_MotorsMatrix.cpp (ArduCopter 4.7.0-dev).
const motorOrder = {
  "1/0": [2,4,1,3],
  "1/1": [1,3,4,2],
  "1/16": [2,4,1,3],
  "1/17": [1,3,4,2],
  "1/12": [2,1,3,4],
  "1/18": [2,1,3,4],
  "1/13": [1,4,3,2],
  "1/14": [1,2,3,4],
  "1/2": [1,3,4,2],
  "1/3": [1,3,4,2],
  "1/4": [1,3,4,2],
  "1/5": [1,3,4,2],
  "1/6": [2,4,1,3],
  "1/19": [1,2,3,4],
  "2/0": [1,4,5,2,6,3],
  "2/1": [2,5,6,3,1,4],
  "2/3": [2,5,6,3,1,4],
  "2/13": [1,6,5,4,3,2],
  "2/14": [1,2,3,4,5,6],
  "3/0": [1,5,2,4,8,6,7,3],
  "3/1": [1,5,2,4,8,6,7,3],
  "3/2": [7,3,6,4,8,2,1,5],
  "3/3": [1,5,2,4,8,6,7,3],
  "3/15": [5,1,6,8,4,2,3,7],
  "3/13": [1,8,7,6,5,4,3,2],
  "3/14": [1,2,3,4,5,6,7,8],
  "4/0": [1,7,5,3,8,2,4,6],
  "4/1": [1,7,5,3,8,2,4,6],
  "4/2": [1,7,5,3,8,2,4,6],
  "4/3": [1,7,5,3,8,2,4,6],
  "4/14": [1,2,3,4,5,6,7,8],
  "4/12": [3,1,5,7,4,2,6,8],
  "4/18": [3,1,5,7,4,2,6,8],
  "12/0": [1,2,3,4,5,6,7,8,9,10,11,12],
  "12/1": [1,2,3,4,5,6,7,8,9,10,11,12],
  "5/10": [1,2,3,4,5,6],
  "5/11": [3,1,5,4,2,6],
  "5/0": [2,5,6,4,1,3],
  "14/0": [1,2,3,4,5,6,7,8,9,10],
  "14/1": [1,2,3,4,5,6,7,8,9,10],
  "14/14": [1,2,3,4,5,6,7,8,9,10],
};

// SERVOn_FUNCTION of motors 1–32: 33–40, 82–85, 160–179.
function motorCode(n) { return n <= 8 ? 32+n : n <= 12 ? 73+n : 147+n; }
function motorNumber(code) {
  if (code >= 33 && code <= 40) return code-32;
  if (code >= 82 && code <= 85) return code-73;
  if (code >= 160 && code <= 179) return code-147;
  return 0;
}

// One entry per step of the board's motor test: {seq, motor, name}.
// Steps without a motor number move a servo or an output with its own function.
function motorSteps() {
  const cls = configured.get('FRAME_CLASS')?.value, type = configured.get('FRAME_TYPE')?.value;
  const motor = (n,seq) => ({seq,motor:n,name:'Мотор '+n});
  const other = (name,seq) => ({seq,motor:0,name});
  const table = motorOrder[cls+'/'+type];
  if (table) return table.map((seq,i) => motor(i+1,seq));
  if (cls === 7) return type === 6
    ? [motor(4,1),other('Серва повороту',2),motor(1,3),motor(2,4)]
    : [motor(1,1),motor(4,2),other('Серва повороту',3),motor(2,4)];
  if (cls === 10) return [other('Правий мотор',1),other('Права серва',2),other('Лівий мотор',3),other('Ліва серва',4)];
  const count = ({1:4,2:6,3:8,4:8,5:6,12:12,14:10,17:8})[cls] || 0;
  return Array.from({length:count},(_,i) => other('Тест',i+1));
}
function motorHint() {
  const cls = configured.get('FRAME_CLASS')?.value;
  if (cls === undefined) return 'Очікую параметри рами.';
  if (!cls) return 'Раму не задано. Вкажи FRAME_CLASS і перезавантаж контролер.';
  if (!motorSteps().length) return 'Для цієї рами тест моторів недоступний.';
  if (!motorSteps().some(s => s.motor)) return 'Літери відповідають порядку тестування на схемі.';
  return 'Вибери зайнятий вихід, щоб поміняти два мотори місцями.';
}
