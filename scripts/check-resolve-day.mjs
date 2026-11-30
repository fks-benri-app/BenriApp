// resolveDay の確認(assert)。実行: node --experimental-default-type=module scripts/check-resolve-day.mjs
import assert from 'node:assert/strict';
import { resolveDay, parseTemplates } from '../src/lib/timetable/resolveDay.js';

const DAYS = ['月', '火', '水', '木', '金'];
const base = [['1-1', ...DAYS, '特'], ...[1, 2, 3, 4, 5, 6, 7].map((p) => [p, ...DAYS.map((d) => `${d}${p}`), `特${p}`])];
base[7] = [7, '', '', '', 'LHR', '', ''];
const templates = {
  '通常': { 1: { start: '8:40', end: '9:35' }, 2: { start: '9:45', end: '10:40' }, 3: { start: '10:50', end: '11:45' }, 4: { start: '12:40', end: '13:35' }, 5: { start: '13:45', end: '14:40' }, 6: { start: '14:50', end: '15:45' } },
  '木曜日': { 1: { start: '8:40', end: '9:35' }, 2: { start: '9:45', end: '10:40' }, 3: { start: '10:50', end: '11:45' }, 4: { start: '12:25', end: '13:20' }, 5: { start: '13:30', end: '14:25' }, 6: { start: '14:35', end: '15:30' }, 7: { start: '15:35', end: '16:30' } },
};
const names = (r) => r.map((c) => c.name);

// 月曜の午後の特曜日: 4〜6限が特1〜3になる
let r = resolveDay({ date: new Date(2026, 10, 30), key: '1-1', base, special: [['11/30', '午後']], annual: [], templates });
assert.deepEqual(names(r), ['月1', '月2', '月3', '特1', '特2', '特3']);

// 木曜の午後の特曜日: 4・5限だけが特1・2。6・7限は変わらない
r = resolveDay({ date: new Date(2026, 11, 3), key: '1-1', base, special: [['12/3', '午後']], annual: [], templates });
assert.deepEqual(names(r), ['木1', '木2', '木3', '特1', '特2', '木6', 'LHR']);

// 年間予定表の JSON: 対象の学年だけ、1限のカードを変える(時間は木曜日の時程)
const annual = [['12/3', '修学旅行', 'true', 'false', 'false', '木曜日', '{"periods":[{"period":1,"title":"修学旅行","room":"","time":"","color":"pink"}]}']];
r = resolveDay({ date: new Date(2026, 11, 3), key: '1-1', base, special: [], annual, templates });
assert.equal(r[0].name, '修学旅行');
assert.equal(r[0].color, 'pink');
assert.equal(r[0].start, '8:40');
// 対象外の学年(2年)は、JSON を当てない
r = resolveDay({ date: new Date(2026, 11, 3), key: '2-A', base, special: [], annual, templates });
assert.equal(r[0].name, '木1');
// 時程テンプレート: 名前の行の下に「限・開始・終了」、空の行で区切る
const tpl = parseTemplates([['通常'], [1, '8:40', '9:35'], [2, '9:45', '10:40'], [''], ['木曜日'], [7, '15:35', '16:30']]);
assert.deepEqual(tpl['通常'][2], { start: '9:45', end: '10:40' });
assert.deepEqual(tpl['木曜日'][7], { start: '15:35', end: '16:30' });
// 臨時版の授業交換: 12/3の5限(木)と、12/4の2限(金)を入れ替える → 12/3の5限は「金2」になる
r = resolveDay({ date: new Date(2026, 11, 3), key: '1-1', base, special: [], annual: [], templates, temporary: [{ date: '12/3', json: JSON.stringify({ swap: [[{ date: '12/3', period: 5 }, { date: '12/4', period: 2 }]] }) }] });
assert.equal(r.find((x) => x.period === 5).name, '金2');
// 臨時版の授業の変更(periods): 12/3の2限だけ変わる
r = resolveDay({ date: new Date(2026, 11, 3), key: '1-1', base, special: [], annual: [], templates, temporary: [{ date: '12/3', json: JSON.stringify({ periods: [{ period: 2, title: '補講', color: 'blue' }] }) }] });
assert.equal(r.find((x) => x.period === 2).name, '補講');
assert.equal(r.find((x) => x.period === 1).name, '木1');
console.log('resolveDay: ok');
