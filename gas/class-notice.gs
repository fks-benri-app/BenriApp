// 次の授業の10分前に、生徒へ知らせる。5分おきのトリガーから sendClassStartNotices を呼ぶ。
// 生徒ごとの表は、アプリの計算(resolveDay・resolveElectiveBlock)を移したもの。移す元は src/lib/timetable/resolveDay.js と ownTimetable.js。変えたら両方直す。
// 名簿(学年・講座・選んだ教科)は buildClassRoster が毎朝作る。講座や教科を変えた生徒は、翌朝から反映される。

const CLASS_NOTICE_MIN_ = 10;
const CLASS_NOTICE_TABS_ = ['決定版', '年間予定表', '特曜日日程', '時程テンプレート', '臨時版'];
const DAY_COL_G_ = { 1: '月', 2: '火', 3: '水', 4: '木', 5: '金' }; // getDay() の値 → 列の見出し
const GRADE_FLAG_COL_G_ = { 1: 2, 2: 3, 3: 4 }; // 年間予定表の C・D・E 列
// src/data/settingsOptions.json の electiveSubjectsByGrade と同じ値(変えたら両方直す)
const ELECTIVE_GROUPS_ = {
  1: { '芸術教科': { subjects: ['美術', '音楽', '書道'] } },
  2: { '理科教科': { subjects: ['地学', '生物'] }, '社会教科': { subjects: ['地理探究', '日本史', '世界史'] } },
  3: { '社会教科': { subjects: ['世界史', '日本史', '政治経済', '地理研究'] }, '理科教科': { subjects: ['地学', '生物'] } },
};

function hasOwnG_(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
function jstParts_(ms) {
  const j = new Date(ms + 9 * 3600000);
  return { y: j.getUTCFullYear(), m: j.getUTCMonth() + 1, d: j.getUTCDate(), wd: j.getUTCDay(), hh: j.getUTCHours(), mm: j.getUTCMinutes() };
}
// 「8:40」の時刻を、その日の ms(UTC)にする。取れなければ null
function jstMs_(y, m, d, hm) {
  const t = /^(\d{1,2}):(\d{2})/.exec(String(hm || ''));
  return t ? Date.UTC(y, m - 1, d, +t[1], +t[2]) - 9 * 3600000 : null;
}
// 「11/30」「2026/11/30」「2026-11-30」を、月/日の文字にそろえる(resolveDay.js の mdOf と同じ)
function mdOfG_(s) { return String(s).split(/[/-]/).slice(-2).map(function (x) { return +x; }).join('/'); }
function findRowG_(rows, md) { return (rows || []).find(function (r) { return r[0] && mdOfG_(r[0]) === md; }); }
function nameOfG_(v) { return String(v ?? ''); }

function gradeOfG_(id) {
  if (!/^\d{6}$/.test(id)) return null;
  const j = jstParts_(Date.now());
  const year = j.m >= 4 ? j.y : j.y - 1;
  const grade = year - (2000 + Number(id.slice(0, 2))) + 1;
  return grade >= 1 && grade <= 3 ? grade : null;
}
// 生徒の表の鍵(例 2-A)。1年は学籍番号から決まる(timetableKeyOf と同じ)
function timetableKeyOfG_(id, letter) {
  const grade = gradeOfG_(id);
  if (!grade) return null;
  if (grade === 1) return '1-' + Number(id.slice(2, 4));
  return letter ? grade + '-' + letter : null;
}

// 選んだ教科の群を、生徒の教科に置き換える(群の名前のままなら、そのまま)
function groupPickG_(name, grade, chosen) {
  const groups = ELECTIVE_GROUPS_[grade] || {};
  if (!hasOwnG_(groups, name)) return name;
  return groups[name].subjects.find(function (s) { return chosen.indexOf(s) >= 0; }) || name;
}
function resolveElectiveBlockG_(block, grade, chosen) {
  const groups = ELECTIVE_GROUPS_[grade] || {};
  return block.map(function (row) { return row.map(function (c) { return hasOwnG_(groups, String(c)) ? groupPickG_(String(c), grade, chosen) : c; }); });
}

// 決定版の全体から、鍵の1クラスの表(見出し＋1〜7限)を切り出す。タブ全体は A1 から読む
function blockOfKeyG_(values, key) {
  const [g, letter] = String(key).split('-');
  const i = (TABLE_LAYOUT_.letters[g] || []).indexOf(letter);
  if (i < 0) return null;
  const top = TABLE_LAYOUT_.startRow + i * (TABLE_LAYOUT_.blockRows + TABLE_LAYOUT_.blockGap);
  const c0 = TABLE_LAYOUT_.left[g].charCodeAt(0) - 65;
  return values.slice(top - 1, top - 1 + TABLE_LAYOUT_.blockRows).map(function (r) {
    const row = [];
    for (let k = 0; k < 7; k++) row.push(r[c0 + k] ?? '');
    return row;
  });
}

// 時程テンプレートのタブを読む(parseTemplates と同じ)
function parseTemplatesG_(rows) {
  const out = {};
  let cur = null;
  (rows || []).forEach(function (r) {
    const a = String(r[0] ?? '').trim();
    if (!a) { cur = null; return; }
    if (/^\d+$/.test(a)) { if (cur) cur[+a] = { start: r[1] || '', end: r[2] || '' }; return; }
    cur = out[a] = {};
  });
  return out;
}

// resolveDay.js の移植。day: { y, m, d, wd }。ctx: { annual, special, templates, temporary, chosen }
// withTemp: false のときは臨時版を入れない(授業交換の相手の日を求めるとき)
function resolveDayG_(day, key, base, ctx, withTemp) {
  const wd = DAY_COL_G_[day.wd];
  const md = day.m + '/' + day.d;
  const an = findRowG_(ctx.annual, md);
  if (!wd && !an) return [];
  const grade = Number(String(key).split('-')[0]);
  const col = base[0].indexOf(wd);
  const tokuCol = base[0].indexOf('特');
  const cell = function (p, c) { return nameOfG_((base[p] || [])[c]); };
  const cards = {};
  for (let p = 1; p <= 7; p++) cards[p] = { name: cell(p, col), color: null };

  if (withTemp) (ctx.temporary || []).forEach(function (e) {
    const c = JSON.parse(e.json);
    if (mdOfG_(e.date) === md) (c.periods || []).forEach(function (x) { cards[x.period] = { name: groupPickG_(x.title, grade, ctx.chosen), color: x.color || null }; });
    (c.swap || []).forEach(function (pair) {
      const a = pair[0], b = pair[1];
      const mine = mdOfG_(a.date) === md ? a : mdOfG_(b.date) === md ? b : null;
      if (!mine) return;
      const other = mine === a ? b : a;
      const parts = mdOfG_(other.date).split('/').map(Number);
      const od = { y: day.y, m: parts[0], d: parts[1], wd: new Date(Date.UTC(day.y, parts[0] - 1, parts[1])).getUTCDay() };
      const card = resolveDayG_(od, key, base, ctx, false).find(function (x) { return x.period === other.period; });
      cards[mine.period] = { name: card ? card.name : '', color: card ? card.color : null };
    });
  });

  const sp = findRowG_(ctx.special, md);
  if (sp) {
    const map = sp[1] === '午前' ? { 1: 1, 2: 2, 3: 3 } : wd === '木' ? { 4: 1, 5: 2 } : { 4: 1, 5: 2, 6: 3 };
    Object.keys(map).forEach(function (p) { cards[p] = { name: cell(map[p], tokuCol), color: null }; });
  }

  const flagged = !!an && String(an[GRADE_FLAG_COL_G_[grade]]).toLowerCase() === 'true';
  let tName = wd === '木' ? '木曜日' : '通常';
  if (an && an[5]) tName = an[5] === '考査' ? (flagged ? '考査_考査' : '考査_授業') : an[5];
  if (flagged && an && an[6]) {
    JSON.parse(an[6]).periods.forEach(function (c) {
      cards[c.period] = c.title === '' ? { name: '', color: null, hidden: true } : { name: c.title, color: c.color };
    });
  }

  const times = ctx.templates[tName] || {};
  const out = [];
  for (let p = 1; p <= 7; p++) {
    if (cards[p].hidden || (!times[p] && !cards[p].name)) continue;
    out.push({ period: p, name: cards[p].name, start: (times[p] && times[p].start) || '', end: (times[p] && times[p].end) || '', color: cards[p].color });
  }
  return out;
}

// 名簿: 学年・講座ごとに、生徒の番号と選んだ教科を PropertiesService に置く(毎朝5時のトリガー)
function buildClassRoster() {
  const byKey = {};
  fsListDocs_('/users').forEach(function (d) {
    const id = d.name.split('/').pop();
    const f = d.fields || {};
    const letter = (f.courseLetter && f.courseLetter.stringValue) || '';
    const key = timetableKeyOfG_(id, letter);
    if (!key) return;
    const values = (f.electiveSubjects && f.electiveSubjects.arrayValue && f.electiveSubjects.arrayValue.values) || [];
    const chosen = values.map(function (v) { return v.stringValue; }).filter(function (s) { return typeof s === 'string'; });
    (byKey[key] = byKey[key] || []).push({ id: id, chosen: chosen });
  });
  const props = PropertiesService.getScriptProperties();
  const old = JSON.parse(props.getProperty('rosterKeys') || '[]');
  old.filter(function (k) { return !hasOwnG_(byKey, k); }).forEach(function (k) { props.deleteProperty('roster:' + k); });
  Object.keys(byKey).forEach(function (k) { props.setProperty('roster:' + k, JSON.stringify(byKey[k])); });
  props.setProperty('rosterKeys', JSON.stringify(Object.keys(byKey)));
}

// 5分おきに呼ぶ。学校の時間(7〜18時)だけ働き、開始の10分前に入った授業を、その生徒へ1回だけ送る
function sendClassStartNotices() {
  const now = Date.now();
  const j = jstParts_(now);
  if (j.hh < 7 || j.hh >= 18) return;
  const props = PropertiesService.getScriptProperties();
  const keys = JSON.parse(props.getProperty('rosterKeys') || '[]');
  if (!keys.length) return;
  const res = writerCall_('readMany', { reads: CLASS_NOTICE_TABS_.map(function (tab) { return { tab: tab }; }) });
  const base = res.values[0], annual = res.values[1], special = res.values[2], tmplRows = res.values[3], temp = res.values[4];
  const ctxBase = {
    mineAll: mineAllG_(j),
    annual: annual,
    special: special,
    templates: parseTemplatesG_(tmplRows),
    temporary: (temp || []).filter(function (r) { return String(r[4]).toLowerCase() === 'true'; }).map(function (r) { return { date: r[0], json: r[2] }; }),
  };
  keys.forEach(function (key) {
    const block = blockOfKeyG_(base, key);
    if (!block) return;
    const raw = props.getProperty('roster:' + key);
    (raw ? JSON.parse(raw) : []).forEach(function (st) {
      try {
        classNoticesForStudent_(st, key, block, ctxBase, j, now);
      } catch (e) {
        console.error('授業の通知に失敗(' + st.id + '): ' + e);
      }
    });
  });
}

// 今日の日付の、本人が出した未承認の案(アプリが RTDB の mine/{M-D} に写したもの)。今日の分だけ読む(転送量を抑える)
function mineAllG_(j) {
  try {
    return rtdbGet_('mine/' + j.m + '-' + j.d) || {};
  } catch (e) {
    console.error('案の読み取りに失敗: ' + e);
    return {};
  }
}
function mineOfStudentG_(mineAll, id) {
  const v = (mineAll || {})[id];
  if (typeof v === 'string') { try { return JSON.parse(v); } catch (e) { return []; } }
  return Array.isArray(v) ? v : [];
}

function classNoticesForStudent_(st, key, block, ctxBase, j, now) {
  const grade = Number(String(key).split('-')[0]);
  const b = resolveElectiveBlockG_(block, grade, st.chosen);
  // 確定した臨時版の後に、本人の案を重ねる(同じ案は1回だけ。2回入ると交換が打ち消される)
  const temporary = ctxBase.temporary.slice();
  mineOfStudentG_(ctxBase.mineAll, st.id).forEach(function (m) {
    if (!temporary.some(function (c) { return mdOfG_(c.date) === mdOfG_(m.date) && c.json === m.json; })) temporary.push(m);
  });
  const ctx = { annual: ctxBase.annual, special: ctxBase.special, templates: ctxBase.templates, temporary: temporary, chosen: st.chosen };
  const cache = CacheService.getScriptCache();
  resolveDayG_(j, key, b, ctx, true).forEach(function (it) {
    if (!it.name) return;
    const startMs = jstMs_(j.y, j.m, j.d, it.start);
    if (startMs === null) return;
    if (now < startMs - CLASS_NOTICE_MIN_ * 60000 || now >= startMs) return;
    const dedupe = 'classNotice:' + j.y + '-' + j.m + '-' + j.d + ':' + st.id + ':' + it.period;
    if (cache.get(dedupe)) return; // 同じ授業の知らせは1回だけ(6時間覚える)
    const prefs = getNotifyPrefs_(st.id); // 生徒が通知をオフにした授業は、送らない
    if (!prefs.remindClass.on || prefs.remindClassOff.indexOf(it.name) >= 0) return;
    cache.put(dedupe, '1', 21600);
    sendPushToStudent_(st.id, '次の授業は' + it.name + 'です', it.start + '～' + it.end, APP_URL + '#/calendar');
  });
}

// 通知の時間割のトリガーを作り直す(一度だけ実行する)
function setupClassNoticeTrigger() {
  const names = ['sendClassStartNotices', 'buildClassRoster'];
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (names.indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sendClassStartNotices').timeBased().everyMinutes(1).create();
  ScriptApp.newTrigger('buildClassRoster').timeBased().everyDays(1).atHour(5).create();
}
