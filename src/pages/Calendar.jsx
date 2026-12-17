// カレンダー画面(試作): 自分の学年・講座(組)の授業表を表示する。まだ無いときは、画像・手入力・撮影から作る。
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import BottomNav from '../components/BottomNav';
import { TitleHeader } from '../components/ClassBackdrop';
import { useIdentity } from '../auth/identity';
import { useProfile, gradeOf, electiveGroupsOf } from '../lib/profile/profile';
import { recognizeWithPaddle } from '../lib/timetable/paddleOcr';
import { buildGridByLabels } from '../lib/timetable/timetableGrid';
import { WEEKDAYS, PERIODS, manualSubjectsFor, timetableKeyOf, loadTimetable, loadTimetableAfterReset, saveTimetable, emptyTable, tableFromOcr, subjectsFor, cellValue, resolveElectiveBlock, shortSubject } from '../lib/timetable/ownTimetable';
import { t } from '../lib/ui/text';
import CalendarPdfPane from './CalendarPdfPane';
import { useFontSize } from '../lib/ui/fontSize';
import RelinkNote from '../components/RelinkNote';
import { courseThemeOrNull, shaded } from '../lib/ui/courseTheme';
import timeTemplates from '../data/timeTemplates.json';
import { THEMES } from '../lib/ui/themes';
import { fetchTimetableSheets, fetchTimetableBlock, blockFromTable, initBaseBlock } from '../lib/timetable/timetableSheet';
import { groupNameOf, groupNamesOf } from '../lib/timetable/ownTimetable';
import { annualHas, annualNoteOf, resolveDay, parseTemplates, sameMd, mdOf } from '../lib/timetable/resolveDay';
import { peekLive, rememberValue } from '../lib/data/liveStore';
import { setMineMirror } from '../lib/data/seq';
import { voteTimetable, proposeTimetable } from '../lib/timetable/timetableVote';
import bellIcon from '../assets/images/icons/bell.svg';
import bellOffIcon from '../assets/images/icons/bell-off.svg';
import { useNotifyPrefs } from '../lib/push/notifications';
import Icon from '../components/Icon';
import ModalDialog, { DialogButton } from '../components/ModalDialog';

const MANUAL_DAYS = [...WEEKDAYS, '特']; // 手入力の曜日(特は、特曜日の枠)
const COLUMNS = [...WEEKDAYS, '土', '日']; // 土・日は、年間予定表に行があるときだけ選べる
const LONG_PRESS_MS = 500; // カードを長押ししたら、授業名を直せる
const TEMPLATE = timeTemplates.templates[timeTemplates.default]; // 時程(仮。運営が番号で管理する予定)
const rangeOf = (p) => {
  const x = TEMPLATE.periods.find((y) => y.period === p);
  return x ? `${x.start}〜${x.end}` : '';
};
// 表示している曜日の、今週の日付(月〜金)
const dateOf = (wd) => { const d = new Date(); d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + COLUMNS.indexOf(wd)); return d; };
// 曜日の見出し: 上に小さく曜日、下に日付
const DayHead = ({ w }) => (
  <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', lineHeight: 1.2 }}>
    <span style={{ fontSize: '0.7em', opacity: 0.8 }}>{w}</span>
    <span>{dateOf(w).getDate()}</span>
  </span>
);
const sheetCacheKey = (k) => 'timetableSheet:' + k;
// キャッシュの形をそろえる。初回の書き込み直後は base だけの保存になることがあり、そのまま描画すると templates が無くて落ちる(白画面=フリーズに見える)
const normalizeSheet = (s) => (s && Array.isArray(s.base)
  ? { annual: [], special: [], templates: {}, temp: [], proposal: null, ...s }
  : null);
// 自分が出した・投票した臨時版の案。確定を待たず、本人の表示にはすぐ入れる(決定版は書き換えない)
const mineKey = (k) => 'timetableMine:' + k;
const rejectedKey = (k) => 'timetableRejected:' + k; // 拒否した案(この端末では出さない。表には入れない)
const removeMine = (k, date, json) => {
  rememberValue(mineKey(k), (peekLive(mineKey(k)) || []).filter((x) => !(x.date === date && x.json === json)));
};
const addMine = (k, date, json) => {
  const list = peekLive(mineKey(k)) || [];
  if (!list.some((x) => x.date === date && x.json === json)) rememberValue(mineKey(k), [...list, { date, json }]);
};
// 読み込みの進み: 真ん中の大きな円に%(12時から時計回りに伸びる)
function ProgressRing({ percent = 0, size }) {
  const p = Math.max(0, Math.min(100, Math.round(percent)));
  const r = 46;
  const len = 2 * Math.PI * r;
  return (
    <div style={{ position: 'relative', width: size, height: size }}>
      <svg viewBox="0 0 100 100" width={size} height={size} style={{ position: 'absolute', inset: 0 }}>
        <circle cx="50" cy="50" r={r} fill="none" stroke="var(--line)" strokeWidth="5" />
        <circle cx="50" cy="50" r={r} fill="none" stroke="var(--accent)" strokeWidth="5" strokeLinecap="round"
          strokeDasharray={len} strokeDashoffset={len * (1 - p / 100)} transform="rotate(-90 50 50)" style={{ transition: 'stroke-dashoffset 0.3s' }} />
      </svg>
      <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: '1.4em', color: 'var(--text-strong)' }}>{p}%</div>
    </div>
  );
}
// 画面が広い(タブレット・パソコン)ときは、表と予定を左右に並べる
const WIDE_QUERY = '(min-width: 768px)';
function useWide() {
  const [wide, setWide] = useState(() => window.matchMedia(WIDE_QUERY).matches);
  useEffect(() => {
    const m = window.matchMedia(WIDE_QUERY);
    const onChange = () => setWide(m.matches);
    m.addEventListener('change', onChange);
    return () => m.removeEventListener('change', onChange);
  }, []);
  return wide;
}
const nameOfCell = (v) => (typeof v === 'string' ? v : v?.name || '');
// 修正案と決定版の違い(変わったコマだけ)
function diffBlocks(base, next) {
  const out = [];
  if (!base || !next) return out;
  const heads = next[0] || [];
  next.slice(1).forEach((row, i) => {
    row.forEach((v, j) => {
      if (j === 0) return;
      const from = nameOfCell(base[i + 1]?.[j]);
      const to = nameOfCell(v);
      if (from !== to) out.push({ col: heads[j], period: row[0], from, to });
    });
  });
  return out;
}
const diffLabel = (d) => `${d.col}${t('calendar.period', { n: d.period })}: ${d.from || t('calendar.none')} → ${d.to || t('calendar.none')}`;
// 「12/3」の日付から、今年の Date
const dateFromMd = (md) => { const [m, d] = String(md).split(/[/-]/).slice(-2).map(Number); const n = new Date(); return new Date(n.getFullYear(), m - 1, d); };
// 初回の表で、まだ書き込めていない分(決定版の形)。書けたら消す
const pendingBaseKey = (k) => 'timetablePending:' + k;
// 修正案(提案版)を、見た印。違う案が出たら、また知らせる
const seenProposalKey = (k) => 'timetableSeenProposal:' + k;
// 自分が出した修正案(決定版の形)と、出したときの決定版。決定版が変わらない限り、この端末では自分の案を見せる
const mineBaseKey = (k) => 'timetableMineBase:' + k;
const sameBlock = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// 修正案の表(見出し＋1〜7限)
function ProposalGrid({ block, base }) {
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: '0.8em' }}>
        <thead>
          <tr>{block[0].map((h, i) => <th key={i} style={{ padding: '0.3em', color: 'var(--text-muted)', fontWeight: 600 }}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {block.slice(1).map((row, i) => (
            <tr key={i}>
              {row.map((c, j) => {
                const changed = j > 0 && base && nameOfCell(base[i + 1]?.[j]) !== nameOfCell(c);
                return (
                  <td key={j} style={{ padding: '0.3em', border: '1px solid var(--line)', color: changed ? 'var(--changed)' : 'var(--text-strong)', fontWeight: changed ? 700 : 400, background: changed ? 'var(--changed-bg)' : 'transparent', wordBreak: 'break-all', textAlign: 'center' }}>{c}</td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const DOT_STYLE = { position: 'absolute', right: 0, bottom: 0, minWidth: '0.9em', height: '0.9em', padding: '0 0.2em', borderRadius: '999px', background: 'var(--danger-bg)', color: 'var(--danger-fg)', fontSize: '0.6em', fontWeight: 800, lineHeight: '0.9em', textAlign: 'center', boxShadow: '0 0 0 2px var(--surface)' }; // 赤い丸(通知の印)
const HEADER_BUTTON = { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '1.571em', height: '1.571em', padding: 0, border: 'none', background: 'none', cursor: 'pointer', color: 'var(--text-strong)' }; // 右上の操作(大きさをそろえる)
const isConfirmed = (r) => String(r[4]).toLowerCase() === 'true';
const hasBlock = (base) => Boolean(base) && base.slice(1).some((r) => r.slice(1).some((c) => c));
const BANNER_STYLE = { display: 'flex', alignItems: 'center', gap: '0.8em', flexWrap: 'wrap', padding: '0.8em 1em', background: 'var(--warn-bg)', borderRadius: '0.6em', color: 'var(--warn-fg)', fontSize: '0.9em', lineHeight: '1.5em' };

const SP = { xs: 4, sm: 8, md: 12, base: 16, xl: 24 }; // Apple のスペーシング(px)
const RADIUS = { lg: 14, xl: 20, pill: 999 }; // Apple の角丸(px)。カードは lg、大きな面は xl
const ACCENT = 'var(--accent)'; // Apple の Action Blue。使うのは、選んだ曜日のタブだけ
const nowCircleStyle = { display: 'inline-flex', flexShrink: 0, alignItems: 'center', justifyContent: 'center', width: '2.8em', height: '2.8em', borderRadius: '50%', border: 'none', boxSizing: 'border-box', background: 'var(--ink)', color: 'var(--on-ink)', fontWeight: 600 }; // 今の時限の丸(ライトは黒丸に白文字、ダークは反転)

const minutesOf = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
// 今の時刻が入る限を、この日の時程テンプレート(items)から決める
const periodAt = (items, date) => {
  const m = date.getHours() * 60 + date.getMinutes();
  return items?.find((x) => x.start && m >= minutesOf(x.start) && m <= minutesOf(x.end))?.period ?? null;
};

const rootStyle = {
  position: 'fixed',
  inset: 0,
  margin: 0,
  padding: 0,
  background: 'var(--surface)',
  boxSizing: 'border-box',
  overflow: 'hidden',
  display: 'flex',
  flexDirection: 'column',
};

const cellStyle = {
  position: 'relative',
  borderRadius: RADIUS.lg,
  display: 'flex',
  flexDirection: 'column',
  justifyContent: 'space-between', // 上に授業名、下に教室と時間(Canva の見本)
  background: 'var(--surface-2, var(--surface))',
  minWidth: 0,
  overflow: 'hidden',
  padding: `${SP.base}px`,
  boxSizing: 'border-box',
  textAlign: 'left',
  minHeight: '4.2em',
  fontSize: '1em',
  color: 'var(--text-strong)',
  lineHeight: 1.25,
  border: 'none',
  WebkitTouchCallout: 'none', // 長押しで、メニューや文字選択を出さない
  userSelect: 'none',
};

// 空の枠は、面の白の上に何も描かない。枠線だけ残して、長押しできる場所を示す
const emptyCellStyle = { ...cellStyle, background: 'none' };

const nameStyle = {
  fontSize: '1.3em',
  fontWeight: 700,
  lineHeight: 1.2,
  overflowWrap: 'anywhere',
};

const bottomRowStyle = { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: `${SP.sm}px`, minWidth: 0 };
const roomStyle = { fontSize: '1.05em', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const timeStyle = { fontSize: '1em', fontWeight: 400, opacity: 0.9, marginLeft: 'auto', whiteSpace: 'nowrap' };

const dayTabStyle = {
  flex: 1,
  minHeight: '44px', // 指で押せる大きさ(Apple の基準)
  padding: 0,
  border: 'none',
  borderRadius: RADIUS.pill,
  background: 'none',
  color: 'var(--text-body)',
  fontFamily: 'inherit',
  fontSize: '1.15em',
  fontWeight: 600,
  cursor: 'pointer',
};
// 年間予定表の予定(B列)を、予定ごとの { title, detail } に分ける。改行で区切られた予定を分け、
// 時刻の範囲(08:50 - 09:20 など)があれば、時刻とその後ろの場所などを詳細行へ回す。
const NOTE_TIME_RE = /(\d{1,2})[:：](\d{2})\s*[-〜~–―]\s*(\d{1,2})[:：](\d{2})/;
const noteEventsOf = (note) => String(note).split(/\r?\n/).map((s) => s.trim()).filter(Boolean).map((line) => {
  const m = line.match(NOTE_TIME_RE);
  if (!m) return { title: line, detail: '' };
  const title = line.slice(0, m.index).replace(/[：:・/、,，\s]+$/, '');
  if (!title) return { title: line, detail: '' };
  const rest = line.slice(m.index + m[0].length).replace(/^[\s/・、,，:：-]+/, '');
  const range = `${m[1].padStart(2, '0')}:${m[2]} - ${m[3].padStart(2, '0')}:${m[4]}`;
  return { title, detail: rest ? `${range} / ${rest}` : range };
});
const NOTE_CARD_STYLE = { position: 'relative', overflow: 'hidden', borderRadius: `${RADIUS.lg}px`, background: 'var(--surface-2, var(--surface))', boxShadow: 'none', padding: '1.2em 1.1em 1.2em calc(1.1em + 6px)' }; // 予定ごとのカード(文字サイズに合わせて縦幅も変わる。左端にオレンジの色棒)
const NOTE_BAR_STYLE = { position: 'absolute', left: 0, top: 0, bottom: 0, width: 9, background: '#FF7A1A' }; // カード左端の色棒(カードの角丸で切り抜かれ、角の曲線まで色が届く)
const NOTE_TITLE_STYLE = { color: 'var(--text-strong)', fontWeight: 700, lineHeight: 1.5 }; // 予定の名前
const NOTE_DETAIL_STYLE = { color: 'var(--text-muted)', fontSize: '0.88em', lineHeight: 1.5, marginTop: '0.2em' }; // 時刻・場所の行
const dayTabSelectedStyle = { ...dayTabStyle, background: ACCENT, color: 'var(--on-accent)' };
const dayTabTodayStyle = { ...dayTabStyle, background: 'var(--line)', color: 'var(--text-strong)' }; // 今日の曜日(選ばれていないとき灰色)

const labelStyle = {
  color: 'var(--text-muted)',
  fontSize: '0.857em',
  fontWeight: 600,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
};

const selectStyle = {
  font: 'inherit',
  fontSize: '0.857em',
  padding: '0.429em 0.857em',
  borderRadius: '999px',
  border: '1px var(--line) solid',
  outline: 'none', // 選んだときに太い枠が出ないように
  background: 'var(--surface)',
  color: 'var(--text-strong)',
};

const hintStyle = { color: 'var(--text-faint)', fontSize: '0.786em', margin: 0, textAlign: 'center' };

const buttonStyle = {
  padding: '0.857em 1.143em',
  borderRadius: '999px',
  border: '1px var(--line) solid',
  background: 'var(--surface)',
  color: 'var(--text-strong)',
  font: 'inherit',
  fontWeight: 600,
  cursor: 'pointer',
  width: '100%',
  maxWidth: '20em',
};

// 読み取り中の処理を、画面の外で持つ(ページを離れて戻っても、読み取りの結果を受け取れるように)
const readingByKey = new Map(); // 授業表の鍵 → 読み取りの処理

// 写真を読んで、表にして、保存する。保存できたかを返す
async function readPhoto(file, key, onStatus) {
  const items = await recognizeWithPaddle(file, { fine: true }, onStatus);
  const grid = buildGridByLabels(items, subjectsFor(key));
  if (!grid) throw new Error(t('calendar.noHeading'));
  const next = tableFromOcr(grid);
  return { next, saved: saveTimetable(key, next) };
}

const SHEET_CLOSE = { width: '48px', height: '48px', border: 'none', background: 'transparent', borderRadius: '50%', color: 'var(--text-strong)', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' };
const modeButtonStyle = (on) => ({ width: '2.2em', height: '2.2em', border: 'none', borderRadius: '999px', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', background: on ? ACCENT : 'transparent', color: on ? 'var(--on-accent)' : 'var(--text-strong)' });

// 下から出るシート(投稿詳細と同じ作り)。後ろの画面は動かさない。× か後ろを押すと閉じる
function BottomSheet({ title, onClose, headerRight, footer, children }) {
  return (
    <>
      <div onClick={onClose} className="motion-fade" style={{ position: 'fixed', inset: 0, zIndex: 60, background: 'var(--overlay)' }} />
      <div className="motion-sheet" role="dialog" aria-modal="true" aria-label={title} style={{
        position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 61, display: 'flex', flexDirection: 'column', background: 'var(--surface)',
        height: 'calc(100% - max(2.2rem, env(safe-area-inset-top)))', borderRadius: '16px 16px 0 0', boxShadow: 'var(--shadow-sheet)', overflow: 'hidden',
      }}>
        <header style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: '8px', padding: '8px', borderBottom: '1px solid var(--line)' }}>
          <button type="button" onClick={onClose} aria-label={t('common.close')} style={SHEET_CLOSE}><Icon name="close" /></button>
          <div style={{ flex: 1, minWidth: 0, fontSize: '1.143em', fontWeight: 600, color: 'var(--text-strong)' }}>{title}</div>
          {headerRight}
        </header>
        <main style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '0.857em 1.143em 1.143em', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: '0.857em' }}>
          {children}
          {footer}
        </main>
      </div>
    </>
  );
}

export default function Calendar() {
  const navigate = useNavigate();
  const fontPx = useFontSize(); // 設定画面の文字の大きさ
  const [now, setNow] = useState(() => new Date());
  const wide = useWide();
  const todayIdx = (now.getDay() + 6) % 7; // 月=0 … 日=6(COLUMNS と同じ並び)
  const { identity } = useIdentity();
  const studentId = identity?.id;
  const remindOn = useNotifyPrefs(studentId ?? null).prefs.remindClass.on; // 授業前の知らせがオフなら、ベルに斜め線
  const profile = useProfile(studentId);
  const key = studentId ? timetableKeyOf(studentId, profile.courseLetter) : null;
  // 自分の未承認の案を RTDB の mine に写す。学校の通知が、この案も含めて授業の時刻を求めるため(変わったときだけ書く)
  const minePublished = useRef(null);
  useEffect(() => {
    if (!studentId || !key) return;
    const json = JSON.stringify(peekLive(mineKey(key)) || []);
    if (minePublished.current === json) return;
    minePublished.current = json;
    setMineMirror(studentId, json).catch(() => {});
  });
  // みんなに届く案(修正・臨時)の候補: 選択教科の群の名前と、選択教科ではない教科だけ(個人の選択は入れない)
  const sharedSubjects = [...Object.keys(electiveGroupsOf(gradeOf(studentId))), ...manualSubjectsFor(key, [])];
  // 前に読んだシートを端末に残し、次はそれを先に出す(読み込みが終わったら差し替える)
  const [sheetLoad, setSheetLoad] = useState(() => (key && normalizeSheet(peekLive(sheetCacheKey(key))) ? 'ready' : 'loading')); // 'loading' | 'ready' | 'failed'(失敗したら、端末の表を使う)
  const [failReason, setFailReason] = useState(''); // 読めなかった理由(原因を見分けるため、失敗の画面に出す)
  const [sheet, setSheet] = useState(() => (key ? normalizeSheet(peekLive(sheetCacheKey(key))) : null));
  const [tick, setTick] = useState(0); // 再読み込み
  const [reloading, setReloading] = useState(false); // 読み直し中(押したときに回す)
  const autoRetried = useRef(false); // 失敗したあと、自動で読み直したか(成功か手動で押すと、また1回使える)
  const [resetOpen, setResetOpen] = useState(false); // 更新ボタンを長押ししたときの「決定版に戻す」
  const reloadTimer = useRef(null);
  const longPressed = useRef(false);
  const [calView, setCalView] = useState('timetable'); // 表示: 授業表・年間予定表・月のカレンダー
  const [reloadFailed, setReloadFailed] = useState(false); // 読み直しに失敗した(表は前回のまま)
  const [discard, setDiscard] = useState(null); // 読み込んだ決定版が、未承認の自分の案を消すとき、その読み込み結果を置いておく
  const [warn, setWarn] = useState(null); // 送る前の確認: 通常の授業の修正 / 授業交換・臨時授業
  const [choiceOpen, setChoiceOpen] = useState(false);
  const [proposalOpen, setProposalOpen] = useState(false); // 修正案(提案版)の確認と投票
  const [proposalCount, setProposalCount] = useState(0);
  const [editDraft, setEditDraft] = useState(null); // 修正の下書き(決定版の表のコピー)。null なら閉じている
  const [editCol, setEditCol] = useState(1); // 編集中の曜日の列
  const [manual, setManual] = useState(null); // 手入力の下書き(曜日→限→{name})。null なら閉じている
  const [manualDay, setManualDay] = useState(MANUAL_DAYS[0]);
  const [editMenu, setEditMenu] = useState(false); // 鉛筆を押したときの「編集しますか？」
  useEffect(() => {
    if (!key) return undefined;
    let alive = true;
    const cached = normalizeSheet(peekLive(sheetCacheKey(key)));
    if (cached) { setSheet(cached); setSheetLoad('ready'); } else setSheetLoad('loading');
    setReloading(true);
    setReloadFailed(false);
    // 決定版だけを先に取って、表を早く出す(残りのタブは後から読む)。自分の案や待ちがあるときは、全体の結果に任せる
    fetchTimetableBlock(key).then((block) => {
      if (!alive || !hasBlock(block)) return;
      if (peekLive(pendingBaseKey(key)) || peekLive(mineBaseKey(key))) return;
      setSheet((s) => {
        if (!s || JSON.stringify(s.base) === JSON.stringify(block)) return s;
        const n = { ...s, base: block };
        rememberValue(sheetCacheKey(key), n);
        return n;
      });
      setSheetLoad('ready');
    }).catch(() => {});
    fetchTimetableSheets(key, tick > 0)
      .then(([base, annual, special, tpl, temp, proposal]) => {
        if (!alive) return;
        // 書き込みがまだ反映されていない初回の表は、読み直しの結果で消さない
        const pending = peekLive(pendingBaseKey(key));
        let shown = base;
        if (pending) {
          if (hasBlock(base)) rememberValue(pendingBaseKey(key), null); // シートに入った: 待ちは終わり
          else { shown = pending; sendFirstBase(key, pending); } // まだ空: 端末の表を使い、もう一度送る
        }
        const cutoff = new Date(); cutoff.setDate(cutoff.getDate() - 14);
        const recentTemp = temp.slice(1).filter((r) => {
          if (r[1] !== key) return false;
          let dates = [r[0]];
          try { dates = [r[0], ...(JSON.parse(r[2]).swap || []).flatMap(([a, b]) => [a.date, b.date])]; } catch { /* 読めない案は、日付だけで見る */ }
          return dates.some((d) => { const x = dateFromMd(d); if (x - cutoff > 180 * 86400000) x.setFullYear(x.getFullYear() - 1); return x >= cutoff; });
        });
        const next = { base: shown, annual, special, templates: parseTemplates(tpl), temp: recentTemp, proposal: hasBlock(proposal) ? proposal : null };
        // 自分の修正案が出ている間: 決定版が変わらなければ案を残す。案どおりになったら案を消す。ほかに変わったら、確認してから読み込む
        const mine = peekLive(mineBaseKey(key));
        if (mine && !sameBlock(base, mine.from)) {
          if (sameBlock(base, mine.block)) rememberValue(mineBaseKey(key), null);
          else { setDiscard(next); return; }
        }
        autoRetried.current = false;
        rememberValue(sheetCacheKey(key), next);
        setSheet(next);
        setSheetLoad('ready');
      })
      .catch((e) => {
        if (!alive) return;
        if (!autoRetried.current) { autoRetried.current = true; setTimeout(() => setTick((n) => n + 1), 2000); return; } // 1回だけ、少し待って自動で読み直す
        if (!cached) { setFailReason(String(e?.message || e)); setSheetLoad('failed'); }
        else setReloadFailed(true); // 前回の表は残す。失敗したことを知らせる(黙って止まって見えないように)
      })
      .finally(() => { if (alive) setReloading(false); });
    return () => { alive = false; };
  }, [key, tick]);
  const [slow, setSlow] = useState(false); // 読み込みが5秒を超えたら、待ってよいことを伝える
  useEffect(() => {
    setSlow(false);
    if (sheetLoad !== 'loading') return undefined;
    const id = setTimeout(() => setSlow(true), 5000);
    return () => clearTimeout(id);
  }, [sheetLoad]);

  const [table, setTable] = useState(() => (key ? loadTimetableAfterReset(key) : null)); // 最初から読み、入口の画面が一瞬出ないように
  const [busy, setBusy] = useState(false);
  const [voting, setVoting] = useState(false); // 投票を送っている間は、選択肢を押せないようにする
  const [status, setStatus] = useState('');
  const [percent, setPercent] = useState(null); // 文字認識の進み(%)。分からないときは null
  const showProgress = (text, pct = null) => { setStatus(text); setPercent(pct); };
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(null); // { day, period, value }
  const [day, setDay] = useState(() => (todayIdx < 5 ? COLUMNS[todayIdx] : '月')); // 表示している曜日(タブで切り替え)
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30000);
    return () => clearInterval(id);
  }, []);
  const uploadRef = useRef(null);
  const cameraRef = useRef(null);
  const pressTimer = useRef(null);

  // 前の画面で始めた読み取りが続いていれば、その結果が出るまで待つ
  useEffect(() => {
    setTable(key ? loadTimetable(key) : null);
    const reading = key && readingByKey.get(key);
    if (!reading) return;
    setBusy(true);
    showProgress(t('calendar.reading'));
    const done = () => {
      setBusy(false);
      setStatus('');
      setTable(loadTimetable(key));
    };
    reading.then(done, done);
  }, [key]);

  function onSelectTab(id) {
    if (id === 'home') navigate('/');
    else if (id === 'class') navigate('/class');
    else if (id === 'settings') navigate('/settings');
    // カレンダーは今いる画面
  }

  // 決定版の表がまだ空なら、今の表を決定版に書く(クラスの初回。GAS が空かを確かめる)
  function writeFirstBase(next) {
    if (hasBlock(sheet?.base) || !hasBlock(blockFromTable(next))) return;
    const block = blockFromTable(next);
    // 書き込みを待たずに、この端末で決定版として出す。送れなかった分は覚えておき、次に開いたとき再送する
    rememberValue(pendingBaseKey(key), block);
    const shown = normalizeSheet({ ...(sheet || {}), base: block });
    rememberValue(sheetCacheKey(key), shown);
    setSheet(shown);
    sendFirstBase(key, block);
  }

  // 初回の表を送る。成功したら待ちを消す。失敗したら待ちを残す(次に開いたとき、また送る)
  function sendFirstBase(k, block) {
    initBaseBlock(k, groupNamesOf(block, gradeOf(studentId))).then(
      () => rememberValue(pendingBaseKey(k), null),
      (e) => {
        // 別の端末が先に書いていた(表が既にある)なら、待ちは終わり。それ以外は次に開いたとき再送する
        if (/既に授業予定表/.test(String(e?.message || ''))) rememberValue(pendingBaseKey(k), null);
        else setError(t('calendar.savePending'));
      },
    );
  }

  function commit(next) {
    setTable(next);
    if (!saveTimetable(key, next)) setError(t('calendar.saveFailed'));
    writeFirstBase(next);
  }

  async function onPick(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = ''; // 同じ写真を続けて選べるように空にする
    if (!file || !key) return;
    setBusy(true);
    setError('');
    showProgress(t('calendar.reading'));
    const reading = readPhoto(file, key, showProgress).finally(() => readingByKey.delete(key));
    readingByKey.set(key, reading);
    try {
      const { next, saved } = await reading;
      setTable(next);
      if (!saved) setError(t('calendar.saveFailed'));
      writeFirstBase(next);
    } catch (err) {
      setError(err?.message || t('calendar.readFailed'));
    } finally {
      setBusy(false);
      setStatus('');
    }
  }

  function startEdit(day, period) {
    setEditing({ day, period, value: cellValue(table?.[day]?.[period]).name });
  }

  function finishEdit() {
    if (!editing) return;
    const { day, period, value } = editing;
    setEditing(null);
    const text = value.trim();
    const old = cellValue(table?.[day]?.[period]);
    if (text === old.name) return;
    const next = { ...table, [day]: { ...table[day], [period]: { name: text, room: old.room } } };
    commit(next);
  }

  // カードの長押しで、授業名を直す(タップでは何もしない)
  const cancelPress = () => clearTimeout(pressTimer.current);
  function pressProps(day, period) {
    return {
      onPointerDown: () => {
        cancelPress();
        pressTimer.current = setTimeout(() => startEdit(day, period), LONG_PRESS_MS);
      },
      onPointerUp: cancelPress,
      onPointerLeave: cancelPress,
      onPointerMove: cancelPress,
      onPointerCancel: cancelPress,
      onContextMenu: (e) => e.preventDefault(),
    };
  }

  // 学年・講座(組)がわからないときは、案内だけ出す
  // 授業交換の状態。Hook は、早期の return より前に置く(描画のたびに数が変わるとエラーになるため)
  const [swap, setSwap] = useState(null); // { names: 7行×5列, orig, pairs: [[a, b]], drag: 持ち上げている授業 }
  const pressRef = useRef(null);
  const gridRef = useRef(null); // 授業交換の表(動きを付けるため)
  const swapPrev = useRef({ names: null, rects: {} }); // 直前の並びと枠の位置(授業が動いたとき、元の枠から滑らせる)
  const swapStyle = (name) => {
    const th = name ? courseThemeOrNull(name) : null;
    if (th) return { background: shaded(th.gradient), color: th.textColor };
    return { background: name ? 'var(--surface-2, var(--surface))' : 'transparent', color: 'var(--text-strong)' };
  };
  // 授業が動いたら、元の枠の位置から新しい枠へ滑らせ、一瞬だけ縁を光らせる
  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid || !swap) { swapPrev.current = { names: null, rects: {} }; return; }
    const prev = swapPrev.current;
    const cells = [...grid.querySelectorAll('[data-cell]')];
    if (prev.names && prev.names !== swap.names) {
      const idsOf = (name) => Object.keys(prev.rects).filter((id) => { const [p, di] = id.split('-').map(Number); return prev.names[p - 1][di] === name; });
      cells.forEach((el) => {
        const [p, di] = el.dataset.cell.split('-').map(Number);
        const name = swap.names[p - 1][di];
        if (!name || prev.names[p - 1][di] === name) return;
        const from = idsOf(name).map((id) => { const [q, dj] = id.split('-').map(Number); return swap.names[q - 1][dj] !== name ? prev.rects[id] : null; }).find(Boolean);
        if (!from) return;
        const to = el.getBoundingClientRect();
        el.animate([
          { transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)`, boxShadow: '0 0 0 3px var(--accent)' },
          { transform: 'none', boxShadow: '0 0 0 0 transparent' },
        ], { duration: 380, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
      });
    }
    swapPrev.current = { names: swap.names, rects: Object.fromEntries(cells.map((el) => [el.dataset.cell, el.getBoundingClientRect()])) };
  });
  if (!key) {
    return (
      <div style={{ ...rootStyle, fontSize: `${fontPx}px` }}>
        <TitleHeader title={t('calendar.title')} />
        <main style={{ flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1.143em', boxSizing: 'border-box' }}>
          <p style={{ color: 'var(--text-muted)', fontSize: '0.857em', margin: 0, textAlign: 'center' }}>{t('calendar.unavailable')}</p>
        </main>
        <BottomNav active="calendar" onSelect={onSelectTab} />
      </div>
    );
  }

  // 手入力: 下から出るシート(入口の画面はそのまま)。曜日は 月〜金 と 特、教科は学年の一覧から選択教科を除き、選んだ選択教科を足したもの
  const manualSheet = manual && (() => {
    const dayRows = manual[manualDay] || {};
    const options = manualSubjectsFor(key, profile.electiveSubjects);
    const saveManual = () => {
      if (!MANUAL_DAYS.some((w) => PERIODS.some((p) => cellValue(manual[w]?.[p]).name))) { setError(t('calendar.manualEmpty')); return; }
      setManual(null);
      commit(manual);
    };
    return (
      <BottomSheet title={t('calendar.manual')} onClose={() => setManual(null)}
        footer={<button type="button" style={{ ...buttonStyle, alignSelf: 'center' }} onClick={saveManual}>{t('calendar.manualSave')}</button>}>
        <div role="tablist" style={{ display: 'flex', gap: '0.4em' }}>
          {MANUAL_DAYS.map((w) => (
            <button key={w} type="button" role="tab" aria-selected={w === manualDay} onClick={() => setManualDay(w)} style={{ flex: 1, padding: '0.5em 0', textAlign: 'center', border: 'none', borderRadius: '999px', background: w === manualDay ? ACCENT : 'var(--surface-2, var(--surface))', color: w === manualDay ? 'var(--on-accent)' : 'var(--text-strong)', fontWeight: 600, cursor: 'pointer' }}>{w}</button>
          ))}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5em' }}>
          {PERIODS.map((p) => (
            <label key={p} style={{ display: 'flex', alignItems: 'center', gap: '0.6em' }}>
              <span style={{ width: '2.5em', color: 'var(--text-muted)' }}>{t('calendar.period', { n: p })}</span>
              <select
                value={cellValue(dayRows[p]).name}
                onChange={(e) => setManual({ ...manual, [manualDay]: { ...dayRows, [p]: { name: e.target.value, room: '', elective: false } } })}
                style={{ flex: 1, minWidth: 0, padding: '0.5em 0.7em', borderRadius: '0.6em', border: '1px solid var(--line)', background: 'var(--surface)', color: 'var(--text-strong)', font: 'inherit' }}
              >
                <option value="">{t('calendar.none')}</option>
                {options.map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
          ))}
        </div>
        {error && <p style={{ color: 'var(--text-strong)', fontSize: '0.857em', margin: 0, textAlign: 'center' }}>{error}</p>}
      </BottomSheet>
    );
  })();

  // 授業表がまだ無いとき: 3つの入口だけを出す
  if (!table && sheetLoad === 'loading') {
    return (
      <div style={{ ...rootStyle, fontSize: `${fontPx}px` }}>
        <TitleHeader title={t('calendar.title')} />
        <main style={{ flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <p style={{ color: 'var(--text-muted)', fontSize: '0.857em', margin: 0 }}>{t('calendar.reading')}</p>
          {slow && <p style={{ color: 'var(--text-muted)', fontSize: '0.786em', margin: 0 }}>{t('calendar.readingSlow')}</p>}
        </main>
        <BottomNav active="calendar" onSelect={onSelectTab} />
      </div>
    );
  }

  const tableEmpty = Boolean(table) && WEEKDAYS.every((w) => Object.values(table[w] || {}).every((c) => !cellValue(c).name));
  // 表が空: この端末の表が空、または決定版が空(読めたのに枠が無い)なら、入口の画面に戻す
  if (tableEmpty || (sheetLoad === 'ready' ? !hasBlock(sheet?.base) : !table)) {
    return (
      <div style={{ ...rootStyle, fontSize: `${fontPx}px` }}>
        <TitleHeader title={t('calendar.title')} />
        <main style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '0.857em', padding: '1.143em', boxSizing: 'border-box' }}>
          {busy ? (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.857em' }}>
              <ProgressRing percent={percent ?? 0} size={fontPx * 8} />
              {status && <p style={{ color: 'var(--text-muted)', fontSize: '0.857em', margin: 0, textAlign: 'center' }}>{status}</p>}
            </div>
          ) : (<>
          {sheetLoad === 'ready' && <p style={{ color: 'var(--text-strong)', fontSize: '0.929em', margin: 0, textAlign: 'center', whiteSpace: 'pre-line' }}>{t('calendar.noTableYet')}</p>}
          {sheetLoad === 'failed' && <>
            <p style={{ color: 'var(--text-strong)', fontSize: '0.929em', margin: 0, textAlign: 'center' }}>{t('calendar.loadFailed')}</p>
            {failReason && <p style={{ color: 'var(--text-muted)', fontSize: '0.786em', margin: 0, textAlign: 'center' }}>{failReason}</p>}
            <button type="button" style={buttonStyle} onClick={() => setTick((n) => n + 1)}>{t('calendar.retry')}</button>
            <RelinkNote />
          </>}
          <button type="button" style={buttonStyle} disabled={busy} onClick={() => uploadRef.current?.click()}>{t('calendar.upload')}</button>
          <button type="button" style={buttonStyle} disabled={busy} onClick={() => { setError(''); setManual(emptyTable()); }}>{t('calendar.manual')}</button>
          <button type="button" style={buttonStyle} disabled={busy} onClick={() => cameraRef.current?.click()}>{t('calendar.camera')}</button>
          </>)}
          <input ref={uploadRef} type="file" accept="image/*,application/pdf" onChange={onPick} style={{ display: 'none' }} />
          <input ref={cameraRef} type="file" accept="image/*" capture="environment" onChange={onPick} style={{ display: 'none' }} />
          {status && !busy && <p style={{ color: 'var(--text-muted)', fontSize: '0.857em', margin: 0 }}>{status}</p>}
          {manualSheet}
          {error && !manual && <p style={{ color: 'var(--text-strong)', fontSize: '0.857em', margin: 0, textAlign: 'center' }}>{error}</p>}
          <p style={{ color: 'var(--text-faint)', fontSize: '0.786em', margin: 0, textAlign: 'center' }}>{t('calendar.localNote')}</p>
        </main>
        <BottomNav active="calendar" onSelect={onSelectTab} />
      </div>
    );
  }

  // 決定版の読み込みができたら、その日の時間割(年間予定表→特曜日→決定版)を使う
  const dayDate = dateOf(day);
  const note = sheetLoad === 'ready' && sheet ? annualNoteOf(sheet.annual, dayDate) : ''; // 年間予定表の予定(B列)
  const temp = sheet?.temp || [];
  const mine = (key && peekLive(mineKey(key))) || [];
  const rejected = (key && peekLive(rejectedKey(key))) || [];
  const mineBase = key ? peekLive(mineBaseKey(key)) : null;
  const viewBase = mineBase ? mineBase.block : sheet?.base; // 自分の修正案が出ていれば、それを見せる
  // 表に重ねる臨時の案: 確定したもの(全員)と、自分の未確定の案。同じ案は1回だけ入れる(2回入ると、交換が打ち消し合って元に戻る)
  const confirmedTemp = temp.filter(isConfirmed).map((r) => ({ date: r[0], json: r[2] }));
  // 群の名前(社会教科など)は、生徒の選んだ教科に置き換えて見せる
  const shownName = (n) => { const g = electiveGroupsOf(gradeOf(studentId))[n]; return g ? (g.subjects.find((x) => (profile.electiveSubjects || []).includes(x)) || n) : n; };
  const shownJson = (json) => { try { const c = JSON.parse(json); if (c.periods) c.periods = c.periods.map((x) => ({ ...x, title: shownName(x.title) })); return JSON.stringify(c); } catch { return json; } };
  const overlay = [...confirmedTemp, ...mine.filter((m) => !confirmedTemp.some((c) => mdOf(c.date) === mdOf(m.date) && c.json === m.json))].map((x) => ({ ...x, json: shownJson(x.json) }));
  const items = sheetLoad === 'ready' && sheet ? resolveDay({ date: dayDate, key, base: resolveElectiveBlock(viewBase, gradeOf(studentId), profile.electiveSubjects), annual: sheet.annual, special: sheet.special, templates: sheet.templates, temporary: overlay }) : null;
  const nowPeriod = day === COLUMNS[todayIdx] ? periodAt(items, now) : null; // 今の時間の授業(今日の列だけ)
  // 投票待ちの案(全部の日)。確定したもの・自分が出したもの・拒否したものは出さない
  // 投票の日(臨時の案の日と、授業交換の相手の日)。全部の日が過ぎた案は出さない(7日と9日の交換は、10日から出さない)
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const parsedTemp = temp.map((r) => { try { return JSON.parse(r[2]); } catch { return null; } }); // 案の JSON は描画ごとに1回だけ読む
  const isPastVote = (r, i) => [r[0], ...((parsedTemp[i]?.swap || []).flatMap(([a, b]) => [a.date, b.date]))].every((d) => dateFromMd(d) < todayStart);
  const confirmedDates = new Set(temp.filter(isConfirmed).map((c) => mdOf(c[0])));
  const ownVoteKeys = new Set([...mine, ...rejected].map((x) => mdOf(x.date) + '|' + x.json));
  const pendingVotes = temp.filter((r, i) => r[2] && !isPastVote(r, i) && !isConfirmed(r) && !confirmedDates.has(mdOf(r[0])) && !ownVoteKeys.has(mdOf(r[0]) + '|' + r[2]));
  // 臨時版の案の中身を「今の授業 → 変更後」で並べる
  const curNameAt = (md, period) => {
    if (!viewBase) return '';
    const items = resolveDay({ date: dateFromMd(md), key, base: resolveElectiveBlock(viewBase, gradeOf(studentId), profile.electiveSubjects), annual: sheet.annual, special: sheet.special, templates: sheet.templates, temporary: [] });
    return items.find((x) => x.period === period)?.name || '';
  };
  const changeLinesOf = (r) => {
    try {
      const c = JSON.parse(r[2]);
      const lines = (c.periods || []).map((x) => `${r[0]} ${t('calendar.period', { n: x.period })}: ${curNameAt(r[0], x.period) || t('calendar.none')} → ${shownName(x.title)}`);
      (c.swap || []).forEach(([a, b]) => lines.push(`${a.date} ${t('calendar.period', { n: a.period })} ${curNameAt(a.date, a.period)} ⇄ ${b.date} ${t('calendar.period', { n: b.period })} ${curNameAt(b.date, b.period)}`));
      return lines.length ? lines : [t('calendar.noContent')];
    } catch (e) {
      return [t('calendar.unreadable')];
    }
  };
  // 修正案があって、見た印と違うとき、バナーを出す
  const proposalPending = Boolean(sheet?.proposal && JSON.stringify(sheet.proposal) !== JSON.stringify(sheet.base) && JSON.stringify(sheet.proposal) !== JSON.stringify(peekLive(seenProposalKey(key))) && !(mineBase && sameBlock(sheet.proposal, mineBase.block)));
  const voteOpen = pendingVotes.length > 0;
  // 送った後の表示は、待たずに先に変える。返った件数と確定で、臨時版の表の写しだけを直す(全体の読み直しはしない)
  const putTemp = (temp) => { const next = { ...sheet, temp }; rememberValue(sheetCacheKey(key), next); setSheet(next); };
  async function choose(r) {
    setVoting(true);
    try {
      addMine(key, r[0], r[2]);
      const res = await voteTimetable({ date: r[0], key, candidate: JSON.parse(r[2]) });
      putTemp((sheet.temp || []).map((x) => {
        if (x[0] !== r[0] || x[1] !== key || !x[2]) return x;
        const c = JSON.stringify(JSON.parse(x[2]));
        return [x[0], x[1], x[2], res.counts?.[c] || 0, res.confirmed === c];
      }));
    } catch (e) {
      setError(e.message);
    } finally {
      setVoting(false);
      setChoiceOpen(false);
    }
  }

  // 今の授業表を消して、入口の画面(画像・手入力)からやり直す
  // 修正: 決定版の表を下書きに写し、直した表を提案版に出す(同じ案は GAS でまとめる)
  const openEdit = () => {
    if (!sheet?.base) { setError(t('calendar.noSheet')); return; }
    setEditMenu(true);
  };
  const startFix = () => {
    setEditMenu(false);
    setEditDraft((viewBase || sheet.base).map((r) => [...r]));
    setEditCol(1);
  };
  // 修正案に投票する。3票（固定）になったら、GAS が決定版に入れる。その場合は、この端末の表も入れ替える
  async function voteProposal() {
    const cand = sheet?.proposal;
    if (!cand) return;
    try {
      const res = await voteTimetable({ date: 'base', key, candidate: cand });
      const id = JSON.stringify(cand);
      setProposalCount(res.counts?.[id] || 0);
      if (res.confirmed === id) {
        const next = { ...sheet, base: cand };
        rememberValue(sheetCacheKey(key), next);
        setSheet(next);
        rememberValue(seenProposalKey(key), cand);
        setProposalOpen(false);
        setStatus(t('calendar.proposalDone'));
      }
    } catch (e) {
      setError(e.message);
    }
  }

  // 修正案の確認を閉じる。閉じたら、この案は見たものとして印を付ける
  function closeProposal() {
    if (sheet?.proposal) rememberValue(seenProposalKey(key), sheet.proposal);
    setProposalOpen(false);
  }

  const submitEdit = async () => {
    const draft = editDraft;
    setEditDraft(null);
    try {
      await proposeTimetable({ date: 'base', key, candidate: groupNamesOf(draft, gradeOf(studentId)) });
      rememberValue(mineBaseKey(key), { block: draft, from: sheet.base }); // 送れたものだけ、この端末で残す
    } catch (e) {
      setError(e.message);
    }
  };
  const mdOfDate = (d) => `${d.getMonth() + 1}/${d.getDate()}`;
  // 自分の未承認の案を消して、決定版を読み直す(更新ボタンの長押し)
  const resetToBase = () => {
    setResetOpen(false);
    [mineKey, rejectedKey, mineBaseKey, pendingBaseKey].forEach((f) => rememberValue(f(key), null));
    setDiscard(null);
    setTick((n) => n + 1);
  };
  const startSwap = () => {
    if (!sheet?.base) { setError(t('calendar.noSheet')); return; }
    setEditMenu(false);
    const temporary = overlay; // 本体の表と同じ
    const days = WEEKDAYS.map((w) => resolveDay({ date: dateOf(w), key, base: resolveElectiveBlock(viewBase, gradeOf(studentId), profile.electiveSubjects), annual: sheet.annual, special: sheet.special, templates: sheet.templates, temporary }));
    const names = PERIODS.map((p) => WEEKDAYS.map((_, di) => days[di].find((x) => x.period === p)?.name || ''));
    setSwap({ names, orig: names, pairs: [], drag: null, mode: 'swap', picking: null, changes: [] });
  };
  const pressStart = (e, p, di) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const rec = { x: e.clientX, y: e.clientY };
    const box = e.currentTarget.getBoundingClientRect(); // 持ち上げる札を、元の枠と同じ大きさにする
    rec.timer = setTimeout(() => setSwap((s) => ({ ...s, drag: { from: { p, di }, name: s.names[p - 1][di], x: rec.x, y: rec.y, w: box.width, h: box.height } })), 350);
    pressRef.current = rec;
  };
  const pressMove = (e) => {
    const rec = pressRef.current;
    if (!rec) return;
    if (swap?.drag) { setSwap((s) => ({ ...s, drag: { ...s.drag, x: e.clientX, y: e.clientY } })); return; }
    if (Math.hypot(e.clientX - rec.x, e.clientY - rec.y) > 8) { clearTimeout(rec.timer); pressRef.current = null; } // 動かしたら、ただのスクロール
  };
  const pressEnd = (e) => {
    clearTimeout(pressRef.current?.timer);
    pressRef.current = null;
    if (!swap?.drag) return;
    const from = swap.drag.from;
    const hit = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-cell]');
    const [p2, di2] = hit ? hit.dataset.cell.split('-').map(Number) : [];
    if (hit && (p2 !== from.p || di2 !== from.di)) {
      setSwap((s) => {
        const names = s.names.map((row) => [...row]);
        [names[from.p - 1][from.di], names[p2 - 1][di2]] = [names[p2 - 1][di2], names[from.p - 1][from.di]];
        const pair = [{ date: mdOfDate(dateOf(WEEKDAYS[from.di])), period: from.p }, { date: mdOfDate(dateOf(WEEKDAYS[di2])), period: p2 }];
        return { ...s, names, pairs: [...s.pairs, pair], drag: null };
      });
      return;
    }
    setSwap((s) => ({ ...s, drag: null }));
  };
  // shortcut: 入れ替えは、出した時点の表の順に、resolveDay が元の表から当てる(入れ替えが連なるとずれることがある)
  // 授業名を変える(臨時の授業): 枠ごとに覚えて、入れ替えとは別に出す
  const applySwapName = (p, di, title) => setSwap((s) => {
    const names = s.names.map((row) => [...row]);
    names[p - 1][di] = title;
    const date = mdOfDate(dateOf(WEEKDAYS[di]));
    return { ...s, names, changes: [...s.changes.filter((c) => !(c.date === date && c.period === p)), { date, period: p, title, color: null }] };
  });
  // 入れ替えは1つの案(swap)、授業名の変更は日ごとの案(periods)として、それぞれ出す
  const submitSwap = async () => {
    if (!swap?.pairs.length && !swap?.changes.length) return;
    const rows = [];
    if (swap.pairs.length) rows.push({ date: swap.pairs[0][0].date, candidate: { swap: swap.pairs } });
    const byDate = {};
    swap.changes.forEach((c) => { (byDate[c.date] ||= []).push({ period: c.period, title: groupNameOf(c.title, gradeOf(studentId)), color: c.color }); });
    Object.entries(byDate).forEach(([date, periods]) => rows.push({ date, candidate: { periods } }));
    setSwap(null);
    // 送る前に、この端末の表に入れる(送信の応答を待たない)。送れなかったら、元に戻す
    const before = sheet.temp || [];
    rows.forEach((r) => addMine(key, r.date, JSON.stringify(r.candidate)));
    putTemp([...before, ...rows.map((r) => [r.date, key, JSON.stringify(r.candidate), 0, false])]);
    try {
      for (const r of rows) await proposeTimetable({ date: r.date, key, candidate: r.candidate });
    } catch (e) {
      rows.forEach((r) => removeMine(key, r.date, JSON.stringify(r.candidate)));
      putTemp(before);
      setError(e.message);
    }
  };
  const setCell = (p, value) => setEditDraft((d) => d.map((row, i) => (i === p ? row.map((c, j) => (j === editCol ? value : c)) : row)));

  return (
    <div style={{ ...rootStyle, fontSize: `${fontPx}px` }}>
      <TitleHeader
        noLine
        title={t('calendar.title')}
        below={(
          // 表示の切り替え(授業表・年間予定表・月のカレンダー)。負の余白で、ヘッダーの間隔を詰める
          <div style={{ marginTop: '-0.357em', marginBottom: '0' }}>
          <select aria-label={t('calendar.viewLabel')} value={calView} onChange={(e) => setCalView(e.target.value)} style={selectStyle}>
            <option value="year">{t('calendar.viewYear')}</option>
            <option value="month">{t('calendar.viewMonth')}</option>
            <option value="timetable">{t('calendar.viewTimetable')}</option>
          </select>
          </div>
        )}
        right={(
          <div style={{ display: 'flex', alignItems: 'center', gap: '1.6em', flexShrink: 0 }}>
            <button type="button" aria-label={t('calendar.reload')} onPointerDown={() => { longPressed.current = false; reloadTimer.current = setTimeout(() => { longPressed.current = true; setResetOpen(true); }, 600); }} onPointerUp={() => clearTimeout(reloadTimer.current)} onPointerLeave={() => clearTimeout(reloadTimer.current)} onContextMenu={(e) => e.preventDefault()} onClick={() => { if (longPressed.current || reloading) return; autoRetried.current = false; setTick((x) => x + 1); }} style={{ ...HEADER_BUTTON, position: 'relative', WebkitTouchCallout: 'none' }}>
              <span style={{ display: 'inline-flex', transform: 'scaleX(-1)' }}>
                <span style={{ display: 'inline-flex', animation: reloading ? 'spin 0.9s linear infinite reverse' : 'none' }}>
                  <Icon name="refresh" size={fontPx * 1.9} strokeWidth={1.8} />
                </span>
              </span>
              {reloadFailed && <span aria-hidden style={{ ...DOT_STYLE, width: '0.6em', padding: 0 }} />}
            </button>
            <button type="button" aria-label={t('calendar.edit')} onClick={openEdit} style={HEADER_BUTTON}>
              <Icon name="edit" size={fontPx * 1.9} strokeWidth={1.8} />
            </button>
            <button type="button" aria-label={t('calendar.choiceTitle')} disabled={!voteOpen} onClick={() => setChoiceOpen(true)} style={{ ...HEADER_BUTTON, position: 'relative', opacity: voteOpen ? 1 : 0.35 }}>
              <Icon name="vote" size={fontPx * 1.9} strokeWidth={1.8} />
              {voteOpen && <span aria-hidden style={{ ...DOT_STYLE, width: '0.6em', padding: 0 }} />}
            </button>
            <button type="button" aria-label={t('notifyDetail.title')} onClick={() => navigate('/settings/notify-detail')} style={HEADER_BUTTON}>
              <img className="icon-ink" src={remindOn ? bellIcon : bellOffIcon} alt="" aria-hidden="true" draggable={false} style={{ height: `${fontPx * 1.571}px`, width: 'auto', display: 'block' }} />
            </button>
          </div>
        )}
      />

      <main
        style={{
          flex: '1 1 auto', // 画面の残りを使う(下のタブバーは画面の下に固定)
          minHeight: 0,
          overflow: 'hidden', // 予定表の画面は、スクロールさせない
          userSelect: 'none', // 文字を選べないように(長押しで青い選択が出ないように)
          WebkitUserSelect: 'none',
          WebkitTouchCallout: 'none',
          padding: '0 0 1.143em',
          paddingLeft: `max(${SP.xl}px, env(safe-area-inset-left, 0px))`,
          paddingRight: `max(${SP.xl}px, env(safe-area-inset-right, 0px))`,
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          gap: '0.857em',
        }}
      >
        {error && <p style={{ color: 'var(--text-strong)', fontSize: '0.857em', margin: 0 }}>{error}</p>}

        {proposalPending && (
          <div style={BANNER_STYLE}>
            <span style={{ flex: 1, minWidth: 0 }}>{t('calendar.proposalBanner')}</span>
            <button type="button" onClick={() => setProposalOpen(true)} style={{ padding: '0.5em 1em', border: 'none', borderRadius: '999px', background: 'var(--on-ink)', color: 'var(--ink)', fontWeight: 600, cursor: 'pointer' }}>{t('calendar.choiceButton')}</button>
          </div>
        )}
        <div style={{ display: 'flex', flexDirection: wide ? 'row' : 'column', alignItems: wide ? 'flex-start' : 'stretch', gap: '0.857em' }}>
        <div style={{ position: 'relative', flex: wide ? '1 1 0' : 'none', minWidth: 0 }}>
        {/* 授業表。上の曜日タブで日を選び、その日の1〜7限を縦に並べる。今の時間の授業は、未読のように枠で囲む。カードを長押しすると、授業名を直せる */}
        {calView === 'timetable' && <div style={{ flexShrink: 0, display: 'flex', flexDirection: 'column', fontSize: '10px', background: 'var(--surface-2, var(--surface))', borderRadius: `${RADIUS.xl}px`, padding: `${SP.md}px`, overflow: 'hidden' }}>
            <div role="tablist" style={{ display: 'flex', gap: `${SP.xs}px`, paddingBottom: `${SP.sm}px` }}>
            {COLUMNS.map((w) => {
              const off = !WEEKDAYS.includes(w) && !annualHas(sheet?.annual, dateOf(w)); // 土・日は、年間予定表に行が無いと選べない(表示はする)
              return (
              <button key={w} type="button" role="tab" aria-selected={w === day} disabled={off} onClick={() => setDay(w)} style={{ ...(w === day ? dayTabSelectedStyle : w === COLUMNS[todayIdx] ? dayTabTodayStyle : dayTabStyle), ...(off ? { opacity: 0.35, cursor: 'default' } : {}) }}>
                <DayHead w={w} />
              </button>
              );
            })}
          </div>

          <div aria-hidden style={{ height: 1, flexShrink: 0, background: 'var(--text-faint)' }} />
          <div style={{ paddingTop: `${SP.sm}px` }}>
          <div style={{ position: 'relative', display: 'grid', gridTemplateColumns: '2.6em 1fr', gridTemplateRows: 'repeat(7, minmax(0, 1fr))', height: `calc(7 * 5.2em + ${SP.sm * 6}px)`, columnGap: `${SP.sm * 2}px`, rowGap: `${SP.sm}px` }}>
          <div aria-hidden style={{ position: 'absolute', top: 0, bottom: 0, left: `calc(2.6em + ${SP.sm}px)`, width: 1, background: 'var(--text-faint)' }} />
            {PERIODS.map((p) => {
              const w = day;
              const item = items?.find((x) => x.period === p);
              const { name, room } = items ? { name: item?.name || '', room: '' } : cellValue(table?.[w]?.[p]);
              if (items && !name) return null; // 授業がない限は、限の表示も枠も出さない(年間予定表で消した限を含む)
              const theme = item?.color ? THEMES[item.color] : name ? courseThemeOrNull(name) : null; // 授業ごとの色(courseThemes.json、年間予定表の色)
              const isEditing = editing && editing.day === w && editing.period === p;
              const base = theme ? { ...cellStyle, background: shaded(theme.gradient), color: theme.textColor } : name ? cellStyle : emptyCellStyle;
              const hidden = p === 7 && !name; // 7限がない日は、行の中身を隠し、場所だけ空ける
              return (
                <React.Fragment key={p}>
                  <div style={{ ...labelStyle, boxSizing: 'border-box', fontSize: '1.05em', lineHeight: 1.2, visibility: hidden ? 'hidden' : 'visible' }}>
                    <span style={p === nowPeriod ? nowCircleStyle : undefined}>{t('calendar.period', { n: p })}</span>
                  </div>
                  {isEditing ? (
                    <input
                      autoFocus
                      value={editing.value}
                      onChange={(e) => setEditing({ ...editing, value: e.target.value })}
                      onBlur={finishEdit}
                      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                      style={{ ...cellStyle, font: 'inherit', fontSize: '1em', padding: `${SP.base}px`, minWidth: 0, flex: 1 }}
                    />
                  ) : (
                    <div role="button" tabIndex={0} aria-label={t('calendar.periodAria', { day: w, n: p })} {...(items ? {} : pressProps(w, p))} style={{ ...base, visibility: hidden ? 'hidden' : 'visible' }}>
                      {name && <span style={nameStyle}>{name}</span>}
                      {name && (
                        <div style={bottomRowStyle}>
                          <span style={roomStyle}>{room}</span>
                          <span style={timeStyle}>{items ? (item?.start ? `${item.start}〜${item.end}` : '') : rangeOf(p)}</span>
                        </div>
                      )}
                    </div>
                  )}
                </React.Fragment>
              );
            })}
          </div>
          </div>
        </div>}
        {calView !== 'timetable' && <CalendarPdfPane view={calView} studentId={studentId} />}
        </div>
        {note && calView === 'timetable' && (
          <section aria-label={t('calendar.annualTitle')} style={{ marginTop: 0, flex: wide ? '1 1 0' : 'none', minWidth: 0 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: SP.md }}>
              {noteEventsOf(note).map((ev, i) => (
                <div key={i} style={NOTE_CARD_STYLE}>
                  <div aria-hidden style={NOTE_BAR_STYLE} />
                  <div style={NOTE_TITLE_STYLE}>{ev.title}</div>
                  {ev.detail && <div style={NOTE_DETAIL_STYLE}>{ev.detail}</div>}
                </div>
              ))}
            </div>
          </section>
        )}
        </div>
      </main>

      {warn && (
        <ModalDialog zIndex={70} onClose={() => setWarn(null)} title={t('calendar.warnTitle')}
          description={t(warn.kind === 'base' ? 'calendar.warnBase' : 'calendar.warnTemp')}
          actions={(
            <>
              <DialogButton onClick={() => setWarn(null)}>{t('calendar.warnCancel')}</DialogButton>
              <DialogButton primary onClick={() => { const run = warn.run; setWarn(null); run(); }}>{t('calendar.warnOk')}</DialogButton>
            </>
          )} />
      )}
      {discard && (
        <ModalDialog zIndex={70} onClose={() => setDiscard(null)} title={t('calendar.discardTitle')}
          description={t('calendar.discardBody')}
          actions={(
            <>
              <DialogButton onClick={() => setDiscard(null)}>{t('calendar.discardCancel')}</DialogButton>
              <DialogButton primary onClick={() => { rememberValue(mineBaseKey(key), null); rememberValue(sheetCacheKey(key), discard); setSheet(discard); setDiscard(null); }}>{t('calendar.discardOk')}</DialogButton>
            </>
          )} />
      )}

      {proposalOpen && sheet?.proposal && (
        <ModalDialog zIndex={70} onClose={closeProposal} title={t('calendar.proposalTitle')}
          actions={<DialogButton onClick={closeProposal}>{t('calendar.choiceClose')}</DialogButton>}>
          <ProposalGrid block={sheet.proposal} base={sheet.base} />
          <div style={{ fontSize: '0.857em', margin: '0.6em 0', color: 'var(--text-strong)' }}>
            <div style={{ color: 'var(--text-muted)' }}>{t('calendar.diffTitle')}</div>
            {diffBlocks(sheet.base, sheet.proposal).length
              ? diffBlocks(sheet.base, sheet.proposal).map((d) => <div key={diffLabel(d)}>{diffLabel(d)}</div>)
              : <div>{t('calendar.diffNone')}</div>}
          </div>
          <p style={{ color: 'var(--text-muted)', fontSize: '0.857em', margin: '0.8em 0' }}>{t('calendar.proposalCount').replace('{n}', proposalCount)}</p>
          <DialogButton onClick={voteProposal}>{t('calendar.proposalVote')}</DialogButton>
        </ModalDialog>
      )}

      {resetOpen && (
        <ModalDialog zIndex={70} onClose={() => setResetOpen(false)} title={t('calendar.resetTitle')} description={t('calendar.resetBody')}
          actions={(<><DialogButton onClick={() => setResetOpen(false)}>{t('calendar.choiceClose')}</DialogButton><DialogButton primary onClick={resetToBase}>{t('calendar.resetOk')}</DialogButton></>)} />
      )}
      {choiceOpen && voteOpen && (
        <ModalDialog zIndex={70} onClose={() => setChoiceOpen(false)} title={t('calendar.choiceTitle')}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.2em' }}>
            {pendingVotes.map((r) => (
              <div key={r[2]} style={{ display: 'flex', flexDirection: 'column', gap: '0.6em' }}>
                {changeLinesOf(r).map((l) => <div key={l} style={{ fontWeight: 600, fontSize: '0.9em' }}>{l}</div>)}
                {r[5] && <div style={{ color: 'var(--text-muted)', fontSize: '0.857em' }}>{t('calendar.proposedBy').replace('{name}', String(r[5]).replace(/^\d{6}(?=\D)/, ''))}</div>}
                <div style={{ color: 'var(--text-muted)', fontSize: '0.857em' }}>{t('calendar.choiceCount').replace('{n}', r[3] || 0)}</div>
                <div style={{ display: 'flex', gap: '0.6em' }}>
                  <DialogButton disabled={voting} onClick={() => { rememberValue(rejectedKey(key), [...rejected, { date: r[0], json: r[2] }]); setChoiceOpen(false); }}>{t('calendar.choiceReject')}</DialogButton>
                  <DialogButton primary disabled={voting} onClick={() => choose(r)}>{t('calendar.choiceApprove')}</DialogButton>
                </div>
              </div>
            ))}
            {voting && <p style={{ color: 'var(--text-muted)', fontSize: '0.857em', margin: 0 }}>{t('calendar.sending')}</p>}
          </div>
        </ModalDialog>
      )}

      {editMenu && (
        <ModalDialog zIndex={70} onClose={() => setEditMenu(false)} title={t('calendar.editChoiceTitle')}
          actions={<DialogButton onClick={() => setEditMenu(false)}>{t('calendar.choiceClose')}</DialogButton>}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6em' }}>
            <button type="button" onClick={startFix} style={{ padding: '0.8em 1em', border: 'none', borderRadius: '0.9em', background: ACCENT, color: 'var(--on-accent)', fontWeight: 600, cursor: 'pointer' }}>{t('calendar.editFix')}</button>
            <button type="button" onClick={startSwap} style={{ padding: '0.8em 1em', border: 'none', borderRadius: '0.9em', background: 'var(--surface-2, var(--surface))', color: 'var(--text-strong)', fontWeight: 600, cursor: 'pointer' }}>{t('calendar.editSwap')}</button>
          </div>
        </ModalDialog>
      )}

      {editDraft && (
        <BottomSheet title={t('calendar.edit')} onClose={() => setEditDraft(null)}
          footer={<button type="button" style={{ ...buttonStyle, alignSelf: 'center' }} onClick={() => setWarn({ kind: 'base', run: submitEdit })}>{t('calendar.proposeSubmit')}</button>}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5em', marginBottom: '0.8em' }}>
            {editDraft[0].map((h, i) => (i > 0 && h ? (
              <button key={i} type="button" onClick={() => setEditCol(i)} style={{ padding: '0.4em 0.9em', border: 'none', borderRadius: '999px', background: i === editCol ? ACCENT : 'var(--surface-2, var(--surface))', color: i === editCol ? 'var(--on-accent)' : 'var(--text-strong)', fontWeight: 600, cursor: 'pointer' }}>{h}</button>
            ) : null))}
          </div>
          <div style={{ fontSize: '0.857em', marginBottom: '0.6em', color: 'var(--text-strong)' }}>
            <div style={{ color: 'var(--text-muted)' }}>{t('calendar.diffTitle')}</div>
            {diffBlocks(sheet?.base, editDraft).length
              ? diffBlocks(sheet?.base, editDraft).map((d) => <div key={diffLabel(d)}>{diffLabel(d)}</div>)
              : <div>{t('calendar.diffNone')}</div>}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5em' }}>
            {[1, 2, 3, 4, 5, 6, 7].map((p) => (
              <label key={p} style={{ display: 'flex', alignItems: 'center', gap: '0.6em' }}>
                <span style={{ width: '2.5em', color: 'var(--text-muted)' }}>{t('calendar.period', { n: p })}</span>
                <select value={editDraft[p][editCol] ?? ''} onChange={(e) => setCell(p, e.target.value)} style={{ flex: 1, minWidth: 0, padding: '0.5em 0.7em', borderRadius: '0.6em', border: '1px solid var(--line)', background: 'var(--surface)', color: 'var(--text-strong)', font: 'inherit' }}>
                  <option value="">{t('calendar.none')}</option>
                  {[...new Set([...sharedSubjects, editDraft[p][editCol] ?? ''])].filter(Boolean).map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
            ))}
          </div>
        </BottomSheet>
      )}

      {swap && (
        <BottomSheet title={t('calendar.editSwap')} onClose={() => setSwap(null)}
          headerRight={(
            <div style={{ display: 'flex', gap: '0.25em', padding: '0.2em', borderRadius: '999px', background: 'var(--surface-2, var(--surface))' }}>
              <button type="button" aria-label={t('calendar.modeSwap')} aria-pressed={swap.mode !== 'name'} onClick={() => setSwap({ ...swap, mode: 'swap', picking: null })} style={modeButtonStyle(swap.mode !== 'name')}><Icon name="swap" size={fontPx * 1.3} strokeWidth={1.8} /></button>
              <button type="button" aria-label={t('calendar.modeName')} aria-pressed={swap.mode === 'name'} onClick={() => setSwap({ ...swap, mode: 'name', drag: null })} style={modeButtonStyle(swap.mode === 'name')}><Icon name="edit" size={fontPx * 1.3} strokeWidth={1.8} /></button>
            </div>
          )}
          footer={<button type="button" style={{ ...buttonStyle, alignSelf: 'center' }} onClick={() => setWarn({ kind: 'temp', run: submitSwap })}>{t('calendar.swapSubmit')}</button>}>
          <p style={{ color: 'var(--text-muted)', fontSize: '0.857em', margin: 0 }}>{swap.mode === 'name' ? t('calendar.nameHint') : t('calendar.swapHint')}</p>
          <div ref={gridRef} style={{ display: 'grid', gridTemplateColumns: '2em repeat(5, 1fr)', gap: '0.3em', userSelect: 'none' }}>
            <div />
            {WEEKDAYS.map((w) => <div key={w} style={{ textAlign: 'center', fontWeight: 600 }}><DayHead w={w} /></div>)}
            {PERIODS.map((p) => (
              <React.Fragment key={p}>
                <div style={{ color: 'var(--text-muted)', alignSelf: 'center' }}>{p}</div>
                {WEEKDAYS.map((w, di) => {
                  const from = swap.drag?.from;
                  // 持ち上げている枠と、名前を選んでいる枠は、青い枠線で囲む
                  const hi = (from && from.p === p && from.di === di) || (swap.mode === 'name' && swap.picking && swap.picking.p === p && swap.picking.di === di);
                  return (
                    <div key={w} data-cell={`${p}-${di}`} onPointerDown={swap.mode === 'swap' ? (e) => pressStart(e, p, di) : undefined} onPointerMove={pressMove} onPointerUp={pressEnd} onPointerCancel={pressEnd} onClick={swap.mode === 'name' ? () => setSwap((x) => ({ ...x, picking: { p, di } })) : undefined}
                      style={{ minHeight: 'clamp(2.6em, 7vh, 3.4em)', borderRadius: '0.5em', ...swapStyle(swap.names[p - 1][di]), transition: 'background 0.2s', outline: hi ? '3px solid var(--accent, #1E6FD9)' : 'none', outlineOffset: hi ? '-3px' : '0', padding: '0.3em', fontSize: '0.8em', fontWeight: 600, display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', wordBreak: 'break-all', opacity: from && from.p === p && from.di === di ? 0.35 : 1, touchAction: 'none' }}>
                      {shortSubject(swap.names[p - 1][di])}
                    </div>
                  );
                })}
              </React.Fragment>
            ))}
          </div>
          {swap.mode === 'name' && swap.picking && (() => {
            const { p, di } = swap.picking;
            const cur = swap.names[p - 1][di];
            const opts = [...new Set([...sharedSubjects, cur].filter(Boolean))];
            return (
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.6em' }}>
                <span style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{WEEKDAYS[di]} {t('calendar.period', { n: p })}</span>
                <select value={cur} onChange={(e) => applySwapName(p, di, e.target.value)} style={{ flex: 1, minWidth: 0, padding: '0.5em 0.7em', borderRadius: '0.6em', border: '1px solid var(--line)', background: 'var(--surface)', color: 'var(--text-strong)', font: 'inherit' }}>
                  <option value="">{t('calendar.none')}</option>
                  {opts.map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
            );
          })()}
          {swap.drag && (
            <div style={{ position: 'fixed', left: swap.drag.x, top: swap.drag.y, transform: 'translate(-50%, -50%)', pointerEvents: 'none', width: swap.drag.w, height: swap.drag.h, boxSizing: 'border-box', borderRadius: '0.5em', ...swapStyle(swap.drag.name), padding: '0.3em', fontSize: '0.8em', fontWeight: 600, display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', wordBreak: 'break-all', zIndex: 90, boxShadow: '0 6px 18px rgba(0, 0, 0, 0.25)' }}>{shortSubject(swap.drag.name)}</div>
          )}
        </BottomSheet>
      )}

      <BottomNav active="calendar" onSelect={onSelectTab} />
    </div>
  );
}
