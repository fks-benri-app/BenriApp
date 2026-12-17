// お知らせの取得(liveStore 経由)と、既読の管理。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadFirestore, markAnnouncementReadRemote } from '../data/firestoreLazy';
import { watchLive, peekLive, rememberValue } from '../data/liveStore';
import { claimedCourseIds, CLAIMS_EVENT, refreshClaims, watchClaims } from '../data/claims';
import { clearUnread, fetchCourseSeq, fetchReadState, readKeyOf, setRead } from '../data/seq';
import { storage } from '../data/storage';
import { cleanTeacher, cleanText, courseKey, courseLabel, joinTitleAndBody, kindOf, shortCourse } from './filters';

const READ_KEY = 'readIds';
// 購読(リアルタイム)で持つのは新しい順の先頭だけ。古いものは「もっと見る」で、ページごとに1回だけ読む。
// 起動のたびに100件読まないようにするため(読み取り回数を抑える)。
const ANNOUNCEMENT_LIMIT = 50; // 全授業の新しい順。古いものは読まない(「もっと見る」は無し)

// 前回取得したお知らせは liveStore が覚えており、開いた瞬間に表示する(あとで最新に差し替える)。
// 端末にも保存する(新しい順に50件まで。本文の全文は保存しない)。
const CACHE_SAVE_MAX = 50;
const cacheKey = (studentId) => 'announcements:' + studentId;
// 授業ごとの最後の時刻(Realtime Database)を、前回見た値として覚える。自分の授業が変わっていなければ Firestore を読まない
const seqKey = (studentId) => 'seq:' + studentId;
// 変わったことの知らせが届かなかったときの保険。覚えた時刻からこの時間を過ぎたら、Firestore を読み直す
const SEQ_MAX_AGE_MS = 6 * 60 * 60 * 1000;

// 授業ごとの投稿(courses/{授業ID}/posts)を読む。false にすると、生徒ごとの announcements を読む(切り戻し用)。
// 既読は授業の投稿なら users/{ID}/readState/main に書く。生徒ごとの announcements の既読(GAS の未読通知が見る)も続けて書く。
const USE_COURSE_POSTS = true;
// 「where in」で指定できる授業IDの数の上限(Firestore の制限)
const COURSE_IDS_LIMIT = 30;
const coursesKey = (studentId) => 'courses:' + studentId;
// 授業の一覧が届く前にも出せるよう、最後に表示したお知らせを、授業IDに依らないキーで覚える
const lastFeedKey = (studentId) => 'lastFeed:' + studentId;
// 既読は RTDB(state)に置く。7日より古いお知らせは、既読として出す(未読の表示は7日以内だけ)
const READ_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
// Realtime Database は、起動時・一定時間ごと・画面に戻ったときだけ REST で読む(つながりを常時張らない)
const RTDB_POLL_MS = 5 * 60 * 1000;
function pollWhileVisible(run) {
  let alive = true;
  const go = () => { if (alive && !document.hidden) run(); };
  go();
  const timer = setInterval(go, RTDB_POLL_MS);
  document.addEventListener('visibilitychange', go);
  window.addEventListener('benri:push', go); // 通知が届いたら、5分を待たずに確かめる
  return () => { alive = false; clearInterval(timer); document.removeEventListener('visibilitychange', go); window.removeEventListener('benri:push', go); };
}

// 読む元を決める。授業ごとの場合は ids(本人が入っている授業ID)で絞る。
// key は覚えておく場所の名前、query(fs, db, after) は一覧の問い合わせ(after が無いと先頭から)
function sourceOf(studentId, ids) {
  if (!USE_COURSE_POSTS) {
    return {
      key: cacheKey(studentId),
      query: (fs, db, after) => fs.query(
        fs.collection(db, 'users', studentId, 'announcements'),
        fs.orderBy('receivedAt', 'desc'),
        ...(after ? [fs.startAfter(after)] : []),
        fs.limit(ANNOUNCEMENT_LIMIT)
      ),
    };
  }
  if (!ids.length) return { key: null, empty: true };
  return {
    key: 'posts:' + studentId + ':' + ids.join(','),
    query: (fs, db, after) => fs.query(
      fs.collectionGroup(db, 'posts'),
      fs.where('courseId', 'in', ids),
      fs.orderBy('receivedAt', 'desc'),
      ...(after ? [fs.startAfter(after)] : []),
      fs.limit(ANNOUNCEMENT_LIMIT)
    ),
  };
}

// 保存した形 → 画面の形。「今日・昨日」の表示は、読んだ時点の日付で作り直す
const reviveItems = (raw) => (Array.isArray(raw)
  ? raw.map((a) => (a.receivedAtMs ? { ...a, time: formatTime(new Date(a.receivedAtMs)) } : a))
  : []);
const itemsToStored = (items) => items.slice(0, CACHE_SAVE_MAX).map(({ body, rawBody, ...rest }) => rest);

// 既読を書けなかったもの(通知から起動した直後など)を、端末に覚えておく
const PENDING_READ_KEY = 'pendingReadIds';
function addPendingRead(ids) {
  try {
    const cur = JSON.parse(storage.get(PENDING_READ_KEY) || '[]');
    storage.set(PENDING_READ_KEY, JSON.stringify([...new Set([...cur, ...ids])].slice(-200)));
  } catch { /* 覚えられなくても続ける */ }
}
function takePendingRead() {
  try {
    const cur = JSON.parse(storage.get(PENDING_READ_KEY) || '[]');
    storage.set(PENDING_READ_KEY, '[]');
    return Array.isArray(cur) ? cur : [];
  } catch {
    return [];
  }
}

function loadReadIds() {
  try {
    return new Set(JSON.parse(storage.get(READ_KEY) || '[]'));
  } catch {
    return new Set();
  }
}

// タグ分けはタイトル・本文のキーワードで判定する(必要に応じて足す)
function classify(text) {
  if (/テスト|追試|考査|試験/.test(text)) return 'test';
  if (/とんぼ祭|トンボ祭|文化祭/.test(text)) return 'festival';
  return 'general';
}

function formatTime(date) {
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOfDay(new Date()) - startOfDay(date)) / 86400000);
  const hm = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  if (days === 0) return `今日 ${hm}`;
  if (days === 1) return `昨日 ${hm}`;
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

// Firestore のドキュメント → 画面(Class.jsx)が使う形
function toAnnouncement(doc) {
  const d = doc.data();
  const receivedAt = d.receivedAt?.toDate?.() ?? new Date();
  const body = joinTitleAndBody(cleanText(d.title), cleanText(d.description));
  const content = [body, d.dueDate ? `期限: ${d.dueDate}` : ''].filter(Boolean).join('\n');
  // 詳細画面用の全文(GAS が body を保存している投稿だけ。古い投稿は content で代用する)
  const fullBody = d.body ? joinTitleAndBody(cleanText(d.title), cleanText(d.body)) : '';
  let attachments = [];
  try {
    const a = JSON.parse(d.attachments || '[]');
    if (Array.isArray(a)) attachments = a.filter((x) => x && x.url); // [{type,title,url,thumb?}]
  } catch { /* 添付が壊れていても他は表示する */ }
  // 投稿の鍵(授業ID.種類.投稿ID)。通知の開き先と、未読の印の鍵に使う(GAS と同じ作り方)
  const linkM = typeof d.link === 'string' ? d.link.match(/\/c\/[^/]+\/(p|a|m|sa)\/([^/?#]+)/) : null;
  return {
    id: doc.id,
    postKey: linkM && d.courseId ? d.courseId + '.' + linkM[1] + '.' + linkM[2] : doc.id,
    subject: shortCourse(d.courseName) || d.category || '通知', // カードには授業名の最初の1語だけ
    teacher: cleanTeacher(d.teacher),
    courseKey: courseKey(d.courseName), // 教科名での絞り込み用(例: 公共)
    courseLabel: shortCourse(d.courseName), // ドロップダウンの表示名
    courseFull: courseLabel(d.courseName), // 検索用(授業名の全体)
    kind: kindOf(d.category), // 'announcement' | 'assignment' | 'material' | 'other'
    time: formatTime(receivedAt),
    receivedAtMs: receivedAt.getTime(),
    content,
    body: fullBody, // 全文(なければ空)
    rawBody: typeof d.rawBody === 'string' ? d.rawBody : '', // Classroom の原文(改行・空白そのまま。なければ空)
    postTitle: d.postTitle || '', // 課題・資料のタイトル(API の原文)
    title: cleanText(d.title),
    bodyOnly: cleanText(d.description),
    deleted: d.deleted === true, // 先生が削除した投稿
    due: d.dueDate || '', // 期限(なければ空)
    attachments, // [{type,title,url}](GAS が Classroom API から保存。なければ空)
    tag: classify(`${d.title || ''} ${d.description || ''}`),
    link: d.link || null,
  };
}

// 画面が使うのはこのフックだけ。
// 将来ログインを入れて保存先のパスが変わっても、ここだけ直せば画面は変わらない。
// @returns {{ status: 'loading'|'ready'|'error', items: Array, markRead: (id: string) => void, markAllRead: (ids: string[]) => void }}
export function useAnnouncements(studentId, { limitTo } = {}) {
  // 個人宛ての投稿(users/{自分}/announcements)。授業の投稿とは別に読み、一覧で合わせる
  const [personalItems, setPersonalItems] = useState(() => (studentId && USE_COURSE_POSTS ? peekLive('personal:' + studentId, reviveItems) || [] : []));
  useEffect(() => {
    if (!studentId || !USE_COURSE_POSTS) return undefined;
    return watchLive(
      'personal:' + studentId,
      ({ fs, db }) => fs.query(
        fs.collection(db, 'users', studentId, 'announcements'),
        fs.orderBy('receivedAt', 'desc'),
        fs.limit(ANNOUNCEMENT_LIMIT)
      ),
      { onValue: (items) => setPersonalItems(items), onError: () => {} },
      // 移行前の古い announcements(全員宛ての写し)を読まないよう、個人宛ての印がある文書だけを出す
      { derive: (snap) => snap.docs.filter((doc) => doc.data().audienceMode === 'INDIVIDUAL_STUDENTS').map(toAnnouncement).filter((a) => !a.deleted), toStored: itemsToStored }
    );
  }, [studentId]);
  // 本人の授業ID(授業ごとの投稿を読むときに使う)。まだ届いていなければ null
  const [courseIds, setCourseIds] = useState(() => (studentId && USE_COURSE_POSTS ? peekLive(coursesKey(studentId)) : null));
  // 別の端末で読んだ既読(RTDB の state。キーは readKeyOf の形)
  const [serverReads, setServerReads] = useState(() => new Set());
  // 権限(クレーム)にある授業だけを読む。GAS の反映より先に届いた授業は、反映されるまで外す(読むと権限エラーになるため)
  const [claimed, setClaimed] = useState(null);
  useEffect(() => {
    let alive = true;
    const load = () => claimedCourseIds().then((c) => { if (alive) setClaimed(c); });
    load();
    window.addEventListener(CLAIMS_EVENT, load);
    const off = watchClaims(load); // トークンが自然に更新されたときも、読み直す
    return () => { alive = false; window.removeEventListener(CLAIMS_EVENT, load); off(); };
  }, []);
  // 授業はあるのに権限がまだ届いていないとき、GAS が権限を付けるのを待って、トークンを取り直す(20秒おきに6回まで)
  const claimsMissing = courseIds !== null && claimed !== null && courseIds.some((c) => !claimed.includes(c));
  useEffect(() => {
    if (!claimsMissing) return undefined;
    let n = 0;
    const timer = setInterval(() => { if (++n > 6) clearInterval(timer); else refreshClaims(); }, 20000);
    return () => clearInterval(timer);
  }, [claimsMissing]);
  const shown = courseIds === null || claimed === null ? null : courseIds.filter((c) => claimed.includes(c));
  const idsKey = shown === null ? null : shown.slice(0, COURSE_IDS_LIMIT).join(',');
  const source = useMemo(() => {
    if (!studentId) return null;
    if (USE_COURSE_POSTS && idsKey === null) return null; // 授業IDがまだ届いていない
    return sourceOf(studentId, idsKey ? idsKey.split(',') : []);
  }, [studentId, idsKey]);

  const [state, setState] = useState(() => {
    const cached = studentId
      ? (source && !source.empty ? peekLive(source.key, reviveItems) : null) || peekLive(lastFeedKey(studentId), reviveItems)
      : null;
    return cached && cached.length ? { status: 'ready', items: cached } : { status: 'loading', items: [] };
  });
  const [readIds, setReadIds] = useState(loadReadIds);
  // Firestore の購読を始めてよいか。自分の授業の時刻が覚えたものと同じなら、端末の保存をそのまま出す(読み取りなし)
  const [attachDb, setAttachDb] = useState(() => {
    const saved = studentId && peekLive(seqKey(studentId));
    return !saved || Date.now() - saved.at > SEQ_MAX_AGE_MS;
  });
  const seqNow = useRef(null); // Realtime Database で届いた、授業ID → 時刻
  const readsNow = useRef(null); // 既読(RTDB の state)を読み直す関数
  const idsRef = useRef(null); // 本人の授業ID(カンマ区切り。idsKey と同じ)

  // 本人の授業ID(入っている授業)を購読する。授業に入ると GAS が users/{id}/courses に書く
  useEffect(() => {
    if (!studentId || !USE_COURSE_POSTS) return undefined;
    return watchLive(
      coursesKey(studentId),
      ({ fs, db }) => fs.collection(db, 'users', studentId, 'courses'),
      { onValue: (ids) => setCourseIds(ids) },
      { derive: (snap) => snap.docs.map((d) => d.id), toStored: (v) => v }
    );
  }, [studentId]);

  // 既読(RTDB の state)を購読する
  // 既読は、開いたときと、授業の時刻が変わったときだけ読む(5分ごとには読まない)
  useEffect(() => {
    if (!studentId) return undefined;
    readsNow.current = () => fetchReadState(studentId, Date.now() - READ_WINDOW_MS).then((obj) => setServerReads(new Set(Object.keys(obj)))).catch(() => {});
    readsNow.current();
    return () => { readsNow.current = null; };
  }, [studentId]);

  // 自分の授業のどれかの時刻が、覚えたものと違えば Firestore の購読を始める
  const checkSeq = useCallback(() => {
    if (!studentId || seqNow.current === null || idsRef.current === null) return;
    const ids = idsRef.current ? idsRef.current.split(',') : [];
    const saved = peekLive(seqKey(studentId));
    const savedSeq = (saved && saved.seq) || {};
    const changed = !saved || ids.some((c) => (seqNow.current[c] || 0) !== (savedSeq[c] || 0));
    if (changed || Date.now() - saved.at > SEQ_MAX_AGE_MS) setAttachDb(true);
  }, [studentId]);

  useEffect(() => {
    idsRef.current = idsKey;
    checkSeq();
  }, [idsKey, checkSeq]);

  useEffect(() => {
    if (!studentId || idsKey === null) return undefined;
    // 読めないときは、いつも通り Firestore を読む
    const ids = idsKey ? idsKey.split(',') : [];
    return pollWhileVisible(() => fetchCourseSeq(ids).then((all) => {
      const changed = seqNow.current !== null && JSON.stringify(all) !== JSON.stringify(seqNow.current);
      seqNow.current = all;
      checkSeq();
      if (changed && readsNow.current) readsNow.current();
    }).catch(() => setAttachDb(true)));
  }, [studentId, idsKey, checkSeq]);

  useEffect(() => {
    if (!studentId || !source) return undefined;
    // 授業の一覧がまだ無いときは、今の表示を消さない(空に戻すと、一覧が届いたあとに読み直しになる)
    if (source.empty) { setState((prev) => (prev.items.length ? prev : { status: 'ready', items: [] })); return undefined; }
    const cached = peekLive(source.key, reviveItems);
    setState((prev) => (prev.items.length || prev.status === 'ready' ? prev : cached ? { status: 'ready', items: cached } : { status: 'loading', items: [] }));
    // 変わっていなければ、端末の保存をそのまま出して読まない。端末に保存が無い授業(新しく入った授業など)は読む
    if (!attachDb && cached) return undefined;
    // 購読は端末で1つだけ。画面を開き直しても読み直さず、覚えてある値をすぐ出す。変わったところだけ届く
    return watchLive(
      source.key,
      ({ fs, db }) => source.query(fs, db, null),
      {
        onValue: (items) => {
          if (seqNow.current !== null && idsRef.current !== null) {
            const ids = idsRef.current ? idsRef.current.split(',') : [];
            const seq = Object.fromEntries(ids.filter((c) => seqNow.current[c] != null).map((c) => [c, seqNow.current[c]]));
            rememberValue(seqKey(studentId), { seq, at: Date.now() });
          }
          if (studentId) rememberValue(lastFeedKey(studentId), itemsToStored(items));
          setState({ status: 'ready', items });
        },
        onError: (error) => {
          console.error(error);
          // 前回の内容が表示できているなら、それを消さない(オフラインなど)
          setState((prev) => (prev.items.length ? prev : { status: 'error', items: [] }));
        },
      },
      { derive: (snap) => snap.docs.map(toAnnouncement).filter((a) => !a.deleted), toStored: itemsToStored }
    );
  }, [studentId, source, attachDb]);

  // 画面に出している一覧を、既読の書き込みから引けるように覚える
  const itemsRef = useRef([]);
  // 一覧の id(Firestore の文書 ID)か、投稿の鍵(postKey)で、お知らせを探す
  const findItem = (id) => itemsRef.current.find((a) => a.id === id || a.postKey === id);

  // 既読は端末にも、サーバーにも書く(サーバーが未読の再通知を判断するため)。
  // 生徒の情報や一覧がまだ無いとき(通知から起動した直後など)は、覚えておいて、読めたときに書く
  const syncRead = useCallback((ids) => {
    if (!ids.length) return;
    if (!studentId) { addPendingRead(ids); return; }
    const warn = (e) => console.warn('既読を保存できませんでした', e && e.code);
    if (!USE_COURSE_POSTS) {
      ids.forEach((id) => markAnnouncementReadRemote(studentId, id).catch(warn));
      return;
    }
    const waiting = [];
    ids.forEach((id) => {
      const item = findItem(id);
      if (!item) { waiting.push(id); return; } // 一覧にまだ無い(読み込み中)。読めたときに書く
      setReadIds((prev) => (prev.has(item.id) ? prev : new Set(prev).add(item.id))); // 通知から開いたときも、一覧で既読に出す
      setRead(studentId, item.postKey, item.receivedAtMs).catch(warn); // 既読の印(RTDB)
      clearUnread(studentId, item.postKey).catch(warn); // 未読の再通知の印を消す
    });
    if (waiting.length) addPendingRead(waiting);
  }, [studentId]);

  // 生徒の情報や一覧が揃ったら、待たせていた既読を書く
  useEffect(() => {
    if (!studentId) return;
    const pending = takePendingRead();
    if (pending.length) syncRead(pending);
  }, [studentId, state.items, syncRead]);

  const markRead = useCallback((id) => {
    const key = findItem(id)?.id || id; // 通知の ?open= は投稿の鍵(postKey)で来るので、一覧の id に直す
    setReadIds((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      storage.set(READ_KEY, JSON.stringify([...next].slice(-500)));
      return next;
    });
    syncRead([id]);
  }, [syncRead]);

  // 渡された id をまとめて既読にする(一斉既読)。状態の更新と保存は1回だけ
  const markAllRead = useCallback((ids) => {
    setReadIds((prev) => {
      const next = new Set(prev);
      let changed = false;
      ids.forEach((id) => { if (!next.has(id)) { next.add(id); changed = true; } });
      if (!changed) return prev;
      storage.set(READ_KEY, JSON.stringify([...next].slice(-500)));
      return next;
    });
    syncRead(ids);
  }, [syncRead]);

  // 授業の投稿と個人宛ての投稿を合わせる(同じ投稿が両方にあれば、授業の方を出す)
  const merged = useMemo(() => {
    if (!USE_COURSE_POSTS || !personalItems.length) return state.items;
    const seen = new Set(state.items.map((a) => a.postKey));
    const extra = personalItems.filter((a) => !seen.has(a.postKey));
    if (!extra.length) return state.items;
    return [...state.items, ...extra].sort((x, y) => y.receivedAtMs - x.receivedAtMs);
  }, [state.items, personalItems]);

  itemsRef.current = merged;

  const items = useMemo(
    () => (limitTo ? merged.slice(0, limitTo) : merged).map((a) => ({
      ...a,
      isUnread: !(readIds.has(a.id) || serverReads.has(readKeyOf(a.postKey)) || a.receivedAtMs < Date.now() - READ_WINDOW_MS),
    })),
    [merged, readIds, serverReads, limitTo]
  );

  return {
    status: state.status,
    items,
    markRead,
    markAllRead,
    readIds,
  };
}

// 一覧にまだ無いお知らせを、1件だけ直接読む(通知を押した直後など、キャッシュに入っていないとき)。
// postKey は投稿の鍵(授業ID.種類.投稿ID)。無ければ null。読み込みに失敗したときは例外を投げる。
export async function fetchAnnouncementById(studentId, postKey) {
  const m = String(postKey).match(/^([^.]+)\.(?:p|a|m|sa)\.([^.]+)$/);
  if (!m) return null;
  const { fs, db } = await loadFirestore();
  const snap = await fs.getDoc(fs.doc(db, 'courses', m[1], 'posts', m[2]));
  if (snap.exists()) return toAnnouncement(snap);
  // 個人宛ての投稿は授業の投稿に無い。本人の announcements から読む(文書IDは投稿の鍵)
  const own = await fs.getDoc(fs.doc(db, 'users', studentId, 'announcements', postKey));
  return own.exists() && own.data().audienceMode === 'INDIVIDUAL_STUDENTS' ? toAnnouncement(own) : null;
}
