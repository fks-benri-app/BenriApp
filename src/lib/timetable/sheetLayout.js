// 時間割のシートで、クラスの表の範囲(A1形式)を、鍵から計算する。
import layout from '../../data/timetableLayout.json';

const colIndex = (letter) => letter.charCodeAt(0) - 64; // A=1
const colLetter = (n) => String.fromCharCode(64 + n);
const STRIDE = layout.blockRows + layout.blockGap;

export function blockRangeOf(key) {
  const [grade, letter] = String(key).split('-');
  const g = layout.grades[grade];
  const idx = g ? g.letters.indexOf(letter) : -1;
  if (idx < 0) return null;
  const top = layout.startRow + idx * STRIDE;
  const left = colIndex(g.left);
  return `${colLetter(left)}${top}:${colLetter(left + 6)}${top + layout.blockRows - 1}`; // 7列(見出し1＋月〜金・特の6)
}
