// 授業表(曜日×時限→授業名)の鍵・保存・OCR結果の変換。試作では端末にだけ保存する(GAS・スプレッドシートは次の段階)。
import { storage } from '../data/storage';
import { rememberValue } from '../data/liveStore';
import { gradeOf, electiveSubjectsOf, electiveGroupsOf } from '../profile/profile';
import subjects from '../../data/timetableSubjects.json';
import shortNames from '../../data/subjectShort.json';

import settingsOptions from '../../data/settingsOptions.json';

// 授業名の省略形(無ければ、そのままの名前)
export const shortSubject = (name) => shortNames[name] || name;

export const WEEKDAYS = ['月', '火', '水', '木', '金'];
export const PERIODS = [1, 2, 3, 4, 5, 6, 7];
const DAY_LABELS = [...WEEKDAYS, '特', '土']; // 読み取りで受ける曜日の見出し(土曜は特曜日として「特」に入れる)

// 共有の鍵: 1年は「学年-組」(例 1-2)、2・3年は「学年-講座の記号」(例 2-A)。対象外は null
export function timetableKeyOf(studentId, courseLetter) {
  const grade = gradeOf(studentId);
  if (!grade) return null;
  if (grade === 1) return `1-${Number(studentId.slice(2, 4))}`;
  return courseLetter ? `${grade}-${courseLetter}` : null;
}

const storageKey = (key) => 'timetable:' + key;

export function loadTimetable(key) {
  try {
    const raw = storage.get(storageKey(key));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

// 初回だけ、この端末の授業表と、送りかけ・自分の案・キャッシュを消してから読む(読み取りが直らない古い状態を捨てるため)
export function loadTimetableAfterReset(key) {
  const flag = 'timetableCleanup2:' + key;
  try {
    if (!storage.get(flag)) {
      storage.remove(storageKey(key));
      ['timetableSheet:', 'timetableMine:', 'timetableMineBase:', 'timetableRejected:', 'timetablePending:'].forEach((p) => rememberValue(p + key, null));
      storage.set(flag, '1');
    }
  } catch { /* 消せなくても、通常どおり読む */ }
  return loadTimetable(key);
}

export function saveTimetable(key, table) {
  return storage.set(storageKey(key), JSON.stringify(table));
}

// 読み取りで照合する教科名(学年の教科 + その学年の選択教科。重ならないように)
export function subjectsFor(key) {
  const grade = key.split('-')[0];
  return [...new Set([...(subjects[grade] || []), ...electiveSubjectsOf(grade)])];
}

// 決定版の表で、教科群の名前(例: 社会教科)の枠を、生徒が選んだ教科名に置き換える。選んでいなければ群の名前のまま
export function resolveElectiveBlock(block, grade, chosen = []) {
  if (!Array.isArray(block)) return block;
  const names = Object.fromEntries(Object.entries(electiveGroupsOf(grade)).map(([group, g]) => [group, g.subjects.find((s) => chosen.includes(s)) || group]));
  return block.map((row) => row.map((c) => (typeof c === 'string' && names[c] !== undefined ? names[c] : c)));
}

// 表に書くときは群の名前(社会教科など)にする。選んだ教科への置き換えは、読むときに生徒ごとにする
export function groupNameOf(name, grade) {
  const hit = Object.entries(electiveGroupsOf(grade)).find(([, g]) => g.subjects.includes(name));
  return hit ? hit[0] : name;
}
export function groupNamesOf(block, grade) {
  return Array.isArray(block) ? block.map((row) => row.map((c) => (typeof c === 'string' ? groupNameOf(c, grade) : c))) : block;
}

// 手入力の候補: 学年の教科から、選択教科の群の教科を外し、選んだ選択教科だけを足す
export function manualSubjectsFor(key, chosen = []) {
  const grade = key.split('-')[0];
  const electives = electiveSubjectsOf(grade);
  return [...new Set([...(subjects[grade] || []).filter((n) => !electives.includes(n)), ...chosen])];
}

// 全学年の選択教科(表の枠に選択教科の印を付けるため)
const ALL_ELECTIVES = Object.keys(settingsOptions.electiveSubjectsByGrade).flatMap((g) => electiveSubjectsOf(g));

export function clearTimetable(key) {
  storage.remove(storageKey(key));
}

export function emptyTable() {
  return Object.fromEntries(WEEKDAYS.map((w) => [w, {}]));
}

// 教室の字: 3桁の数字(221)か、室・館・場で終わるもの。先生の名前は入れない
const ROOM = /^(\d{3}|.*(室|館|場))$/;

// 1つの枠を { name, room } にする。教科名は候補に一致したものを使い、一致しなければ学年の字と空白の後ろを落とす
function cellOf(cell) {
  const text = cell.lines.join(' ');
  const tokens = text.split(/\s+/).filter(Boolean);
  const name = cell.match ? cell.match.candidate : text.replace(/^\d年/, '').split(/\s+/)[0] || '';
  const room = tokens.find((x) => ROOM.test(x) && x !== name) || '';
  return { name, room, elective: ALL_ELECTIVES.includes(name) };
}

// 保存の形(新: { name, room } / 旧: 文字だけ)を { name, room } にそろえる
export function cellValue(v) {
  if (!v) return { name: '', room: '', elective: false };
  return typeof v === 'string' ? { name: v, room: '', elective: false } : { name: v.name || '', room: v.room || '', elective: !!v.elective };
}

// buildGridByLabels の結果を、曜日→時限→授業名の表にする(読めなかった枠は空のまま)
export function tableFromOcr(grid) {
  const table = emptyTable();
  grid.rows.forEach((row) => {
    row.cells.forEach((cell, c) => {
      const day = grid.dayLabels[c] === '土' ? '特' : grid.dayLabels[c];
      if (DAY_LABELS.includes(day) && cell.raw) (table[day] ||= {})[row.period] = cellOf(cell);
    });
  });
  return table;
}
