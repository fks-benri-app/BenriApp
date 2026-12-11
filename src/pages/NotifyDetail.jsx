// 通知の詳細設定。次の授業の10分前の知らせを、時間割の授業(教科)ごとにオン/オフする。予定表のベルから開く。
import React, { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useIdentity } from '../auth/identity';
import Icon from '../components/Icon';
import Checkbox from '../components/Checkbox';
import Switch from '../components/Switch';
import { currentFontSize } from '../lib/ui/fontSize';
import { gradeOf, useProfile } from '../lib/profile/profile';
import { saveNotifyPrefs, useNotifyPrefs } from '../lib/push/notifications';
import { peekLive, rememberValue } from '../lib/data/liveStore';
import { fetchTimetableBlock } from '../lib/timetable/timetableSheet';
import { resolveElectiveBlock, timetableKeyOf } from '../lib/timetable/ownTimetable';
import { t } from '../lib/ui/text';

// 決定版の表(見出し＋1〜7限)から、授業の名前を重ならないように取る
const blockKey = (key) => `notifyBlock:${key}`;

const subjectsOfBlock = (block) => [...new Set(block.slice(1).flatMap((row) => row.slice(1)).map((c) => String(c ?? '').trim()).filter(Boolean))];

const sectionTitle = { color: 'var(--text-muted)', fontSize: '0.929em', fontWeight: 600, padding: '0 0.286em', marginBottom: '0.571em' };
const card = { background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: '1.143em' };
const rowStyle = { padding: '0.857em 1.143em', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.857em' };
const divider = { height: '1px', background: 'var(--line)' };
const noteStyle = { color: 'var(--text-muted)', fontSize: '0.857em', padding: '0 0.286em', marginTop: '0.571em' };

export default function NotifyDetail() {
  const navigate = useNavigate();
  const location = useLocation();
  const backTo = (location.state && location.state.from) || '/calendar'; // 開いた画面に戻る(予定表・通知の設定)
  const { identity } = useIdentity();
  const studentId = identity ? identity.id : null;
  const fontPx = currentFontSize();
  const profile = useProfile(studentId);
  const { prefs, loaded } = useNotifyPrefs(studentId);
  const key = studentId ? timetableKeyOf(studentId, profile.courseLetter) : null;
  const [block, setBlock] = useState(null); // 決定版の表。端末に残したものを先に出し、新しいもので置き換える
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!key) return undefined;
    let alive = true;
    const cached = peekLive(blockKey(key));
    if (cached) setBlock(cached);
    fetchTimetableBlock(key)
      .then((b) => { if (alive) { rememberValue(blockKey(key), b); setBlock(b); } })
      .catch(() => { if (alive && !cached) setFailed(true); });
    return () => { alive = false; };
  }, [key]);

  const subjects = block ? subjectsOfBlock(resolveElectiveBlock(block, gradeOf(studentId), profile.electiveSubjects)) : null;

  const off = prefs.remindClassOff || [];
  const toggle = (name) => {
    const next = off.includes(name) ? off.filter((x) => x !== name) : [...off, name];
    saveNotifyPrefs(studentId, { ...prefs, remindClassOff: next }).catch(() => {});
  };

  return (
    <div
      style={{
        position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column', background: 'var(--surface)',
        boxSizing: 'border-box', overflow: 'hidden', fontSize: `${fontPx}px`,
        fontFamily: "'Noto Sans JP', -apple-system, BlinkMacSystemFont, 'Hiragino Sans', 'Noto Sans JP', sans-serif",
      }}
    >
      <header style={{ flexShrink: 0, display: 'flex', flexDirection: 'column', gap: '0.857em', paddingTop: 'calc(2em + env(safe-area-inset-top))', paddingBottom: '1.143em', background: 'var(--surface)' }}>
        <div style={{ padding: '0 1.714em', height: '34px', display: 'flex', alignItems: 'center', gap: '0.857em' }}>
          <button
            type="button"
            onClick={() => navigate(backTo)}
            aria-label={t('common.back')}
            style={{ width: '48px', height: '48px', margin: '0 -12px 0 -12px', border: 'none', background: 'transparent', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}
          >
            <Icon name="chevronRight" size="1.143em" color="var(--text-strong)" style={{ transform: 'scaleX(-1)' }} />
          </button>
          <div style={{ color: 'var(--text-strong)', fontSize: '1.571em', fontFamily: 'Noto Sans JP', fontWeight: 800 }}>{t('notifyDetail.title')}</div>
        </div>
      </header>

      <main className="no-scrollbar" style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '0 1.714em 1.714em', boxSizing: 'border-box' }}>
        <div style={card}>
          <div style={rowStyle}>
            <div style={{ color: 'var(--text-strong)', fontWeight: 600, minWidth: 0 }}>{t('notifySettings.classRemind')}</div>
            <Switch checked={prefs.remindClass.on} disabled={!loaded} onCheckedChange={() => saveNotifyPrefs(studentId, { ...prefs, remindClass: { on: !prefs.remindClass.on } }).catch(() => {})} aria-label={t('notifySettings.classRemind')} />
          </div>
        </div>
        <div style={{ ...sectionTitle, marginTop: '1.714em' }}>{t('notifyDetail.classNotice')}</div>
        <div style={card}>
          {failed && <div style={{ ...rowStyle, color: 'var(--text-muted)' }}>{t('notifyDetail.failed')}</div>}
          {!failed && subjects === null && <div style={{ ...rowStyle, color: 'var(--text-muted)' }}>{t('notifyDetail.loading')}</div>}
          {!failed && subjects && subjects.length === 0 && <div style={{ ...rowStyle, color: 'var(--text-muted)' }}>{t('notifyDetail.empty')}</div>}
          {!failed && subjects && subjects.map((name, i) => (
            <React.Fragment key={name}>
              {i > 0 && <div style={divider} />}
              <div style={{ ...rowStyle, opacity: prefs.remindClass.on ? 1 : 0.45 }}>
                <div style={{ color: 'var(--text-strong)', fontWeight: 600, minWidth: 0, overflowWrap: 'anywhere' }}>{name}</div>
                <Checkbox checked={!off.includes(name)} disabled={!loaded || !prefs.remindClass.on} onCheckedChange={() => toggle(name)} aria-label={name} />
              </div>
            </React.Fragment>
          ))}
        </div>
        <p style={noteStyle}>{t('notifyDetail.note')}</p>
      </main>
    </div>
  );
}
