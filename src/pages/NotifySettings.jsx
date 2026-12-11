// 通知の設定画面。この端末のオン/オフと、授業ごとの設定。
import React, { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useIdentity } from '../auth/identity';
import Icon from '../components/Icon';
import Switch from '../components/Switch';
import Checkbox from '../components/Checkbox';
import { currentFontSize } from '../lib/ui/fontSize';
import { useAnnouncements } from '../lib/announce/announcements';
import { peekLive, rememberValue } from '../lib/data/liveStore';
import { DAY_OPTIONS, HOUR_OPTIONS, courseIdOf, saveNotifyPrefs, useNotifyPrefs, getDevicePushEnabled, setDevicePushEnabled, isPushDenied } from '../lib/push/notifications';
import { t } from '../lib/ui/text';

// 通知の詳細設定。ベル・設定の「クラスルーム通知」から開く
export default function NotifySettings() {
  const navigate = useNavigate();
  const location = useLocation();
  const backTo = (location.state && location.state.from) || '/settings';
  const { identity } = useIdentity();
  const studentId = identity ? identity.id : null;
  const fontPx = currentFontSize();
  const { prefs, loaded } = useNotifyPrefs(studentId);
  const { items } = useAnnouncements(studentId);
  const [deviceOn, setDeviceOn] = useState(null); // null = 読み込み中
  const [note, setNote] = useState('');
  // 押した直後に、すぐ切り替わるように一時的に持つ(保存が終わって読み直したら消す)
  const [offOverride, setOffOverride] = useState(null);
  useEffect(() => { setOffOverride(null); }, [prefs]);

  useEffect(() => {
    let alive = true;
    getDevicePushEnabled().then((v) => alive && setDeviceOn(v)).catch(() => alive && setDeviceOn(false));
    return () => { alive = false; };
  }, []);

  // お知らせに出てくる授業の一覧(授業ID → 表示名)。届いたことがない授業は出ない
  // 表示名は授業名の全体(例「２-CF② 公共」)。「公共」だけだと別クラスの同じ教科と見分けがつかないため。
  // 授業名は端末に覚えておく。お知らせは直近の数十件しか購読していないので、古い授業も一覧から消えないようにする
  const courseKey = studentId ? 'courseNames:' + studentId : null;
  const [knownCourses] = useState(() => (courseKey ? peekLive(courseKey) || [] : []));
  const courses = useMemo(() => {
    const map = new Map(knownCourses);
    items.forEach((a) => {
      const id = courseIdOf(a.link);
      if (id) map.set(id, a.courseFull || a.courseLabel || a.subject || t('notifySettings.courseFallback'));
    });
    if (courseKey && map.size) rememberValue(courseKey, Array.from(map));
    // 同じ名前の授業は、授業IDの形式(数字と base64)の違いで分かれて届くため、1行にまとめる
    const groups = new Map();
    map.forEach((name, id) => groups.set(name, [...(groups.get(name) || []), id]));
    return Array.from(groups, ([name, ids]) => ({ name, ids })).sort((x, y) => x.name.localeCompare(y.name, 'ja'));
  }, [items, knownCourses, courseKey]);

  async function toggleDevice() {
    if (deviceOn === null) return;
    setNote('');
    try {
      const on = await setDevicePushEnabled(studentId, !deviceOn);
      setDeviceOn(on);
      if (!on && !deviceOn && isPushDenied()) setNote(t('notifySettings.denied'));
    } catch {
      setNote(t('notifySettings.toggleFailed'));
    }
  }

  // 1行の授業は、まとめた授業IDすべてを同じ状態にする(GAS は授業IDで判定するため)
  async function toggleCourse(ids) {
    const current = offOverride || prefs.offCourses;
    const turnOff = !ids.every((id) => current.includes(id)); // いまオン(どれかがオフでない)なら、オフにする
    const offCourses = turnOff ? [...new Set([...current, ...ids])] : current.filter((x) => !ids.includes(x));
    setNote('');
    setOffOverride(offCourses);
    try {
      await saveNotifyPrefs(studentId, { ...prefs, offCourses });
    } catch (e) {
      console.error('通知設定の保存に失敗', e);
      setOffOverride(null);
      setNote(t('notifySettings.saveFailed', { code: e && e.code ? e.code : '不明なエラー' }));
    }
  }
  const offCourses = offOverride || prefs.offCourses;

  // リマインドの設定を1つ変えて保存する(ほかの設定は、そのまま残す)
  async function saveRemind(patch) {
    setNote('');
    try {
      await saveNotifyPrefs(studentId, { ...prefs, ...patch });
    } catch (e) {
      console.error('リマインドの設定の保存に失敗', e);
      setNote(t('notifySettings.saveFailed', { code: e && e.code ? e.code : '不明なエラー' }));
    }
  }

  const rowStyle = { padding: '0.857em 1.143em', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.857em' };
  const sectionTitle = { color: 'var(--text-muted)', fontSize: '0.929em', fontWeight: 600, padding: '0 0.286em', marginBottom: '0.571em' };
  const card = { background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: '1.143em' };
  const divider = { height: '1px', background: 'var(--line)' };
  const selectStyle = { padding: '0.4em 0.6em', borderRadius: '0.6em', border: '1px solid var(--line)', background: 'var(--surface)', color: 'var(--text-strong)', fontSize: '0.929em' };

  return (
    <div
      style={{
        position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column', background: 'var(--surface)',
        boxSizing: 'border-box', overflow: 'hidden', fontSize: `${fontPx}px`,
        userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none',
        fontFamily: "'Noto Sans JP', -apple-system, BlinkMacSystemFont, 'Hiragino Sans', 'Noto Sans JP', sans-serif",
      }}
    >
      <header style={{ flexShrink: 0, display: 'flex', flexDirection: 'column', gap: '0.857em', paddingTop: 'calc(2em + env(safe-area-inset-top))', paddingBottom: '1.143em', background: 'var(--surface)' }}>
        <div style={{ padding: '0 1.714em', height: '34px', display: 'flex', alignItems: 'center', gap: '0.857em' }}>
          <button
            type="button"
            onClick={() => navigate(backTo)}
            aria-label={t('common.back')}
            style={{ width: '48px', height: '48px', margin: '0 -12px 0 -12px', border: 'none', background: 'transparent', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', touchAction: 'manipulation', flexShrink: 0 }}
          >
            {/* 設定画面の矢印(Chevron)と同じ線の太さ・形を、向きだけ反転させる */}
            <Icon name="chevronRight" size="1.143em" color="var(--text-strong)" style={{ transform: 'scaleX(-1)' }} />
          </button>
          <div style={{ color: 'var(--text-strong)', fontSize: '1.571em', fontFamily: 'Noto Sans JP', fontWeight: 800 }}>{t('notifySettings.title')}</div>
        </div>
      </header>

      <main className="no-scrollbar" style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '0 1.714em 1.714em', boxSizing: 'border-box' }}>
        <div style={sectionTitle}>{t('notifySettings.device')}</div>
        <div style={card}>
          <div style={rowStyle}>
            <div>
              <div style={{ color: 'var(--text-strong)', fontWeight: 600 }}>{t('notifySettings.deviceToggle')}</div>
            </div>
            <Switch checked={!!deviceOn} disabled={deviceOn === null} onCheckedChange={toggleDevice} aria-label={t('notifySettings.deviceToggle')} />
          </div>
        </div>

        <div style={{ ...sectionTitle, marginTop: '1.714em' }}>{t('notifySettings.perCourse')}</div>
        <div style={card}>
          {courses.length === 0 ? (
            <div style={{ ...rowStyle, color: 'var(--text-muted)', fontSize: '0.929em', lineHeight: '1.6em' }}>
              {t('notifySettings.courseListNote')}
            </div>
          ) : (
            courses.map((c, i) => {
              const on = !c.ids.every((id) => offCourses.includes(id));
              return (
                <React.Fragment key={c.name}>
                  {i > 0 && <div style={divider} />}
                  <div style={{ ...rowStyle, opacity: deviceOn ? 1 : 0.45 }}>
                    <div style={{ color: 'var(--text-strong)', fontWeight: 600, minWidth: 0, overflowWrap: 'anywhere' }}>{c.name}</div>
                    <Checkbox checked={on} onCheckedChange={() => toggleCourse(c.ids)} disabled={!loaded || !deviceOn} aria-label={t('notifySettings.courseAria', { name: c.name })} />
                  </div>
                </React.Fragment>
              );
            })
          )}
        </div>

        <div style={{ ...sectionTitle, marginTop: '1.714em' }}>{t('notifySettings.remind')}</div>
        <div style={card}>
          <div style={rowStyle}>
            <div style={{ color: 'var(--text-strong)', fontWeight: 600, minWidth: 0 }}>
              {t('notifySettings.classRemind')}
              <div style={{ color: 'var(--text-muted)', fontSize: '0.857em', fontWeight: 400, marginTop: '0.2em' }}>{t('notifySettings.classNote')}</div>
            </div>
            <Switch checked={prefs.remindClass.on} disabled={!loaded} onCheckedChange={() => saveRemind({ remindClass: { on: !prefs.remindClass.on } })} aria-label={t('notifySettings.classRemind')} />
          </div>
          <div style={divider} />
          <button type="button" onClick={() => navigate('/settings/notify-detail', { state: { from: location.pathname } })} style={{ ...rowStyle, width: '100%', border: 'none', background: 'transparent', cursor: 'pointer', textAlign: 'left', font: 'inherit', color: 'var(--text-strong)', fontWeight: 600 }}>
            <span>{t('notifyDetail.title')}</span>
            <Icon name="chevronRight" size="1.143em" color="var(--text-muted)" />
          </button>
          <div style={divider} />
          <div style={rowStyle}>
            <div style={{ color: 'var(--text-strong)', fontWeight: 600, minWidth: 0 }}>
              {t('notifySettings.assignmentRemind')}
              <div style={{ color: 'var(--text-muted)', fontSize: '0.857em', fontWeight: 400, marginTop: '0.2em' }}>{t('notifySettings.assignmentNote')}</div>
            </div>
            <Switch checked={prefs.remindAssignment.on} disabled={!loaded} onCheckedChange={() => saveRemind({ remindAssignment: { ...prefs.remindAssignment, on: !prefs.remindAssignment.on } })} aria-label={t('notifySettings.assignmentRemind')} />
          </div>
          {prefs.remindAssignment.on && (
            <>
              <div style={divider} />
              <div style={rowStyle}>
                <div style={{ color: 'var(--text-body)' }}>{t('notifySettings.daysBefore')}</div>
                <select
                  value={prefs.remindAssignment.daysBefore}
                  disabled={!loaded}
                  onChange={(e) => saveRemind({ remindAssignment: { ...prefs.remindAssignment, daysBefore: Number(e.target.value) } })}
                  style={selectStyle}
                >
                  {DAY_OPTIONS.map((d) => <option key={d} value={d}>{t('notifySettings.dayBefore', { n: d })}</option>)}
                </select>
              </div>
            </>
          )}
          <div style={divider} />
          <div style={rowStyle}>
            <div style={{ color: 'var(--text-strong)', fontWeight: 600, minWidth: 0 }}>
              {t('notifySettings.unreadRemind')}
              <div style={{ color: 'var(--text-muted)', fontSize: '0.857em', fontWeight: 400, marginTop: '0.2em' }}>{t('notifySettings.unreadNote')}</div>
            </div>
            <Switch checked={prefs.remindUnread.on} disabled={!loaded} onCheckedChange={() => saveRemind({ remindUnread: { ...prefs.remindUnread, on: !prefs.remindUnread.on } })} aria-label={t('notifySettings.unreadRemind')} />
          </div>
          {prefs.remindUnread.on && (
            <>
              <div style={divider} />
              <div style={rowStyle}>
                <div style={{ color: 'var(--text-body)' }}>{t('notifySettings.afterReceive')}</div>
                <select
                  value={prefs.remindUnread.afterHours}
                  disabled={!loaded}
                  onChange={(e) => saveRemind({ remindUnread: { ...prefs.remindUnread, afterHours: Number(e.target.value) } })}
                  style={selectStyle}
                >
                  {HOUR_OPTIONS.map((h) => <option key={h} value={h}>{h === 72 ? t('notifySettings.after3Days') : h === 24 ? t('notifySettings.after1Day') : t('notifySettings.afterHours', { n: h })}</option>)}
                </select>
              </div>
            </>
          )}
        </div>

        <p style={{ color: 'var(--text-muted)', fontSize: '0.857em', lineHeight: '1.6em', margin: '1em 0.286em 0' }}>
          {t('notifySettings.courseOffNote')}
        </p>
        {note && <div role="status" style={{ marginTop: '1em', color: 'var(--text-strong)', fontSize: '0.929em', textAlign: 'center' }}>{note}</div>}
      </main>
    </div>
  );
}
