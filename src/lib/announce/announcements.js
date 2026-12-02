// お知らせの取得(liveStore 経由)と、既読の管理。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadFirestore, markAnnouncementReadRemote } from '../data/firestoreLazy';
import { watchLive, peekLive, rememberValue } from '../data/liveStore';
import { claimedCourseIds, CLAIMS_EVENT } from '../data/claims';
import { clearUnread, fetchCourseSeq, fetchReadState, readKeyOf, setRead } from '../data/seq';
import { storage } from '../data/storage';
import { cleanTeacher, cleanText, courseKey, courseLabel, joinTitleAndBody, kindOf, shortCourse } from './filters';

const READ_KEY = 'readIds';
// 購読(リアルタイム)で持つのは新しい順の先頭だけ。古いものは「もっと見る」で、ページごとに1回だけ読む。
// 起動のたびに100件読まないようにするため(読み取り回数を抑える)。
const ANNOUNCEMENT_LIMIT = 30;

// 前回取得したお知らせは liveStore が覚えており、開いた瞬間に表示する(あとで最新に差し替える)。
// 端末にも保存する(新しい順に30件まで。本文の全文は保存しない)。
const CACHE_SAVE_MAX = 30;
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
  return () => { alive = false; clearInterval(timer); document.removeEventListener('visibilitychange', go); };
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

// 古いページ(「もっと見る」で読んだもの)を、生徒ごとに、この画面のセッションの間だけ覚えておく。
// 購読の先頭(head)は、購読が届くたびに更新する。cursor は次のページの開始位置(読んだ最後の文書)。
const olderStore = new Map(); // 読む元の key → { head, cursor, items, hasMore, loading }
// 「もっと見る」で読んだ古いページは端末にも残す(リロードしても読み直さないため。新しい順に OLDER_SAVE_MAX 件まで)
const OLDER_SAVE_MAX = 90;
const olderKey = (key) => 'older:' + key;
function olderFor(key) {
  let o = olderStore.get(key);
  if (!o) {
    const saved = peekLive(olderKey(key));
    o = saved
      ? { head: null, cursor: null, cursorMs: saved.cursorMs, items: reviveItems(saved.items), hasMore: saved.hasMore, loading: false }
      : { head: null, cursor: null, cursorMs: null, items: [], hasMore: true, loading: false };
    olderStore.set(key, o);
  }
  return o;
}
// 古いページを端末に保存する。先頭(新しい方)から残すので、残した最後の時刻から続けて読める
function saveOlder(key, o) {
  const kept = o.items.slice(0, OLDER_SAVE_MAX);
  const last = kept[kept.length - 1];
  rememberValue(olderKey(key), {
    items: itemsToStored(kept),
    hasMore: o.hasMore || kept.length < o.items.length,
    cursorMs: last ? last.receivedAtMs : null,
  });
}

// 保存した形 → 画面の形。「今日・昨日」の表示は、読んだ時点の日付で作り直す
const reviveItems = (raw) => (Array.isArray(raw)
  ? raw.map((a) => (a.receivedAtMs ? { ...a, time: formatTime(new Date(a.receivedAtMs)) } : a))
  : []);
const itemsToStored = (items) => items.slice(0, CACHE_SAVE_MAX).map(({ body, rawBody, ...rest }) => rest);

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
    return () => { alive = false; window.removeEventListener(CLAIMS_EVENT, load); };
  }, []);
  const shown = courseIds === null || claimed === null ? null : courseIds.filter((c) => claimed.includes(c));
  const idsKey = shown === null ? null : shown.slice(0, COURSE_IDS_LIMIT).join(',');
  const source = useMemo(() => {
    if (!studentId) return null;
    if (USE_COURSE_POSTS && idsKey === null) return null; // 授業IDがまだ届いていない
    return sourceOf(studentId, idsKey ? idsKey.split(',') : []);
  }, [studentId, idsKey]);

  const [state, setState] = useState(() => {
    const cached = source && !source.empty ? peekLive(source.key, reviveItems) : null;
    return cached ? { status: 'ready', items: cached } : { status: 'loading', items: [] };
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
  const [older, setOlder] = useState(() => {
    const o = source && !source.empty ? olderFor(source.key) : null;
    return { items: o ? o.items : [], hasMore: o ? o.hasMore : false, loading: false };
  });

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
    if (source.empty) { setState({ status: 'ready', items: [] }); return undefined; }
    const o = olderFor(source.key);
    setOlder({ items: o.items, hasMore: o.hasMore, loading: o.loading });
    const cached = peekLive(source.key, reviveItems);
    setState((prev) => (prev.items.length || prev.status === 'ready' ? prev : cached ? { status: 'ready', items: cached } : { status: 'loading', items: [] }));
    // 変わっていなければ、端末の保存をそのまま出して読まない。端末に保存が無い授業(新しく入った授業など)は読む
    if (!attachDb && cached) return undefined;
    // 購読は端末で1つだけ。画面を開き直しても読み直さず、覚えてある値をすぐ出す。変わったところだけ届く
    return watchLive(
      source.key,
      ({ fs, db }) => source.query(fs, db, null),
      {
        // 購読の先頭の最後の文書を覚える(「もっと見る」の開始位置に使う)。上限より少なければ、もう古いものは無い
        onSnap: (snap) => {
          const o2 = olderFor(source.key);
          o2.head = snap.docs[snap.docs.length - 1] || null;
          if (!o2.cursor) o2.hasMore = snap.size >= ANNOUNCEMENT_LIMIT;
        },
        onValue: (items) => {
          if (seqNow.current !== null && idsRef.current !== null) {
            const ids = idsRef.current ? idsRef.current.split(',') : [];
            const seq = Object.fromEntries(ids.filter((c) => seqNow.current[c] != null).map((c) => [c, seqNow.current[c]]));
            rememberValue(seqKey(studentId), { seq, at: Date.now() });
          }
          // 先頭の文書が届く前(端末の保存から出したとき)は、「もっと見る」の開始位置が無い。表示中の最後の時刻で代える
          const o2 = olderFor(source.key);
          if (!o2.head && !o2.cursorMs && items.length) o2.cursorMs = items[items.length - 1].receivedAtMs;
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

  // 既読は端末にも、Firestore にも書く(サーバーが未読の再通知を判断するため)
  const syncRead = useCallback((ids) => {
    if (!studentId || !ids.length) return;
    const warn = (e) => console.warn('既読を保存できませんでした', e && e.code);
    if (!USE_COURSE_POSTS) {
      ids.forEach((id) => markAnnouncementReadRemote(studentId, id).catch(warn));
      return;
    }
    ids.forEach((id) => {
      const item = itemsRef.current.find((a) => a.id === id);
      if (!item) return;
      setRead(studentId, item.postKey, item.receivedAtMs).catch(warn); // 既読の印(RTDB)
      clearUnread(studentId, item.postKey).catch(warn); // 未読の再通知の印を消す
    });
  }, [studentId]);

  const markRead = useCallback((id) => {
    setReadIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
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

  // 古いページを1つ読み足す。読んだ分は olderStore に残すので、画面を開き直しても読み直さない
  const loadMore = useCallback(async () => {
    if (!studentId || !source || source.empty) return;
    const o = olderFor(source.key);
    if (o.loading || !o.hasMore) return;
    o.loading = true;
    let failed = null;
    setOlder((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const { fs, db } = await loadFirestore();
      // 端末の保存から出した一覧は、購読がまだ先頭を覚えていないことがある。そのときは先頭の位置を1回だけ読む
      if (!o.cursor && !o.cursorMs && !o.head) {
        const first = await fs.getDocs(source.query(fs, db, null));
        o.head = first.docs[first.docs.length - 1] || null;
        if (!o.head) { o.hasMore = false; return; }
      }
      // 続きの位置: この画面で読んだ最後の文書 → 端末に残した最後の時刻 → 先頭ページの最後
      const after = o.cursor || (o.cursorMs ? fs.Timestamp.fromMillis(o.cursorMs) : o.head);
      const snap = await fs.getDocs(source.query(fs, db, after));
      const all = snap.docs.map(toAnnouncement);
      o.items = [...o.items, ...all.filter((a) => !a.deleted)];
      if (snap.docs.length) {
        o.cursor = snap.docs[snap.docs.length - 1];
        o.cursorMs = all[all.length - 1].receivedAtMs;
      }
      o.hasMore = snap.size >= ANNOUNCEMENT_LIMIT;
      saveOlder(source.key, o);
    } catch (e) {
      console.error(e);
      failed = String(e?.code || e?.message || e); // 画面にも出す(端末でコンソールを見なくても分かるように)
    } finally {
      o.loading = false;
      setOlder({ items: o.items, hasMore: o.hasMore, loading: false, error: failed });
    }
  }, [studentId, source]);

  // 購読の先頭と、読み足した古いページをつなぐ。同じお知らせは先頭の方(新しい版)を使う
  const merged = useMemo(() => {
    if (!older.items.length) return state.items;
    const seen = new Set(state.items.map((a) => a.id));
    const extra = [];
    older.items.forEach((a) => {
      if (!seen.has(a.id)) { seen.add(a.id); extra.push(a); }
    });
    return state.items.concat(extra);
  }, [state.items, older.items]);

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
    hasMore: older.hasMore,
    loadingMore: older.loading,
    loadError: older.error || null,
    loadMore,
  };
}

// 一覧にまだ無いお知らせを、1件だけ直接読む(通知を押した直後など、キャッシュに入っていないとき)。
// postKey は投稿の鍵(授業ID.種類.投稿ID)。無ければ null。読み込みに失敗したときは例外を投げる。
export async function fetchAnnouncementById(studentId, postKey) {
  const m = String(postKey).match(/^([^.]+)\.(?:p|a|m|sa)\.([^.]+)$/);
  if (!m) return null;
  const { fs, db } = await loadFirestore();
  const snap = await fs.getDoc(fs.doc(db, 'courses', m[1], 'posts', m[2]));
  return snap.exists() ? toAnnouncement(snap) : null;
}
