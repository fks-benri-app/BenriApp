// 設定画面。アカウント・通知・ダークモード・フィードバック。
import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useIdentity } from '../auth/identity';
import Icon from '../components/Icon';
import BottomNav from '../components/BottomNav';
import { currentFontSize, setFontSize, FONT_SIZE_MIN, FONT_SIZE_MAX, FONT_SIZE_DEFAULT } from '../lib/ui/fontSize';
import { isDarkMode, toggleDarkMode } from '../lib/ui/darkMode';
import { useAccountName } from '../lib/data/account';
import pkg from '../../package.json';
import Switch from '../components/Switch';
import { peekLive, rememberValue } from '../lib/data/liveStore';
import { useNotifyPrefs, isPushOffByUser } from '../lib/push/notifications';
import { useProfile, loadAvatar } from '../lib/profile/profile';
import ProfileDialog from './settings/ProfileDialog';
import { t } from '../lib/ui/text';
import ModalDialog, { DialogButton } from '../components/ModalDialog';
import { diagnoseDelivery } from '../lib/announce/diagnose';
import { deleteMyAccount } from '../lib/account/deleteAccount';

// フィードバックのフォームのURL。ここに入れると押せるようになる(空の間は灰色で押せない)
const FEEDBACK_FORM_URL = 'https://forms.gle/pmiB1KdWofSkPgrd8';

const GREY = 'var(--text-faint)';

// 生徒ID(6桁)から学年・組・番号を読み取る。例: 250710 → 2025年入学の7組10番 → 今年度は2年7組10番
// 年度は4月に切り替わる。学年が 1〜3 の範囲に入らないときは表示しない
function classOf(id) {
  if (!/^\d{6}$/.test(id)) return null;
  const entry = 2000 + Number(id.slice(0, 2));
  const now = new Date();
  const year = now.getMonth() + 1 >= 4 ? now.getFullYear() : now.getFullYear() - 1;
  const grade = year - entry + 1;
  if (grade < 1 || grade > 3) return null;
  return t('settings.classFormat', { g: grade, n: Number(id.slice(2, 4)), m: Number(id.slice(4, 6)) });
}

const Chevron = ({ dim }) => (
  <Icon name="chevronRight" size="1.143em" color={dim ? GREY : 'var(--text-muted)'} />
);

function Section({ title, children }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.571em' }}>
      <div style={{ color: 'var(--text-muted)', fontSize: '0.929em', fontWeight: 600, padding: '0 0.286em' }}>{title}</div>
      <div
        style={{
          padding: '0.286em 0',
          background: 'var(--surface)',
          borderRadius: '1.143em',
          outline: '1px var(--line) solid',
          outlineOffset: '-1px',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {children}
      </div>
    </div>
  );
}

const Divider = () => <div style={{ height: '1px', background: 'var(--line)' }} />;

// disabled の行は、文字も見た目も灰色にして、押せないことを示す
function Row({ label, value, onClick, disabled, chevron = true }) {
  const active = !disabled && !!onClick;
  return (
    <div
      onClick={active ? onClick : undefined}
      aria-disabled={disabled || undefined}
      style={{
        padding: '0.857em 1.143em',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: '0.857em',
        cursor: active ? 'pointer' : 'default',
        touchAction: 'manipulation',
        userSelect: 'none',
        WebkitUserSelect: 'none',
      }}
    >
      <div style={{ color: disabled ? GREY : 'var(--text-strong)', fontSize: '1.071em', fontWeight: 600 }}>{label}</div>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4em', color: disabled ? GREY : 'var(--text-muted)', fontSize: '1.071em' }}>
        {value}
        {onClick && chevron && <Chevron dim={disabled} />}
      </span>
    </div>
  );
}


function OutlineButton({ children, color, bg, border, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        width: '100%',
        height: '3.429em',
        background: bg,
        border: border ? `1px ${border} solid` : 'none',
        borderRadius: '0.857em',
        color,
        fontFamily: 'inherit',
        fontSize: '1.071em',
        fontWeight: 700,
        cursor: 'pointer',
        touchAction: 'manipulation',
      }}
    >
      {children}
    </button>
  );
}

export default function Settings() {
  const navigate = useNavigate();
  const { identity, signOut } = useIdentity();
  const [note, setNote] = useState('');
  const [delOpen, setDelOpen] = useState(false);
  const [delBusy, setDelBusy] = useState(false);
  const [delError, setDelError] = useState('');
  // Class.jsx と同じ基準の文字サイズを使う。変更するとこの画面にもすぐ反映される
  const [fontPx, setFontPx] = useState(currentFontSize);
  const fontOptions = Array.from({ length: FONT_SIZE_MAX - FONT_SIZE_MIN + 1 }, (_, i) => FONT_SIZE_MIN + i);
  const studentClass = identity ? classOf(identity.id) : null;
  const profile = useProfile(identity ? identity.id : null);
  const [avatar, setAvatar] = useState(() => (identity ? loadAvatar(identity.id) : ''));
  const [profileOpen, setProfileOpen] = useState(false);
  const accountName = useAccountName(identity ? identity.id : null);
  const [dark, setDark] = useState(isDarkMode);
  const [showId, setShowId] = useState(() => !!peekLive('showPostId')); // 投稿の詳細に、投稿のIDを出す(調べるための設定)
  const toggleShowId = () => { const v = !showId; setShowId(v); rememberValue('showPostId', v); };
  const [diag, setDiag] = useState('');
  const runDiag = () => { setDiag(t('settings.diagRunning')); diagnoseDelivery(identity.id).then(setDiag); };
  const notifyPrefs = useNotifyPrefs(identity ? identity.id : null).prefs;

  // 下のバー: ホーム・お知らせへ移動。カレンダーはまだ画面がないので何もしない
  function onSelectTab(id) {
    if (id === 'home') navigate('/');
    else if (id === 'class') navigate('/class');
    else if (id === 'calendar') navigate('/calendar');
  }

  function openFeedback() {
    window.open(FEEDBACK_FORM_URL, '_blank', 'noopener');
  }

  async function onDeleteAccount() {
    setDelBusy(true);
    setDelError('');
    try {
      await deleteMyAccount();
      await signOut(); // 端末の保存も消す
      navigate('/link');
    } catch (e) {
      setDelError(String(e.message || e));
      setDelBusy(false);
    }
  }
  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        margin: 0,
        padding: 0,
        background: 'var(--surface)',
        display: 'flex',
        flexDirection: 'column',
        boxSizing: 'border-box',
        overflow: 'hidden',
        fontSize: `${fontPx}px`,
        userSelect: 'none',
        WebkitUserSelect: 'none',
        WebkitTapHighlightColor: 'transparent',
        WebkitTouchCallout: 'none',
      }}
    >

      {/* ヘッダー(Class.jsx と同じ形式) */}
      <header
        style={{
          flexShrink: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: '0.857em',
          paddingTop: 'calc(2em + env(safe-area-inset-top))',
          paddingBottom: '1.143em',
          background: 'var(--surface)',
          width: '100%',
        }}
      >
        <div style={{ padding: '0 1.714em', height: '34px', display: 'flex', alignItems: 'center' }}>
          <div style={{ color: 'var(--text-strong)', fontSize: '1.871em', fontFamily: 'Noto Sans JP', fontWeight: '800', userSelect: 'none' }}>
            {t('settings.title')}
          </div>
        </div>
      </header>

      {/* 本体 */}
      <main
        className="no-scrollbar"
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          overscrollBehavior: 'contain',
          WebkitOverflowScrolling: 'touch',
          padding: '0 1.714em 1.143em',
          boxSizing: 'border-box',
        }}
      >
        <div style={{ width: '100%', maxWidth: '500px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '1.143em' }}>
          {/* アカウント */}
          <div
            onClick={() => setProfileOpen(true)}
            style={{
              cursor: 'pointer',
              padding: '0.857em 1.429em',
              background: 'var(--surface)',
              borderRadius: '1.143em',
              outline: '1px var(--line) solid',
              outlineOffset: '-1px',
              display: 'flex',
              alignItems: 'center',
              gap: '1.143em',
            }}
          >
            <div
              style={{
                width: '4em',
                height: '4em',
                borderRadius: '50%',
                overflow: 'hidden',
                background: 'var(--surface-2)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              {avatar ? <img src={avatar} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : <Icon name="account" size="1.8em" color={GREY} />}
            </div>
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '0.286em' }}>
              <div style={{ color: 'var(--text-strong)', fontSize: '1.286em', fontFamily: 'Noto Sans JP', fontWeight: 700 }}>
                {accountName || t('settings.account')}
              </div>
              <div style={{ color: 'var(--text-muted)', fontSize: '0.929em' }}>
                {studentClass ? studentClass : t('settings.studentIdLabel', { id: identity ? identity.id : '-' })}
                {profile.courseLetter ? t('settings.courseSuffix', { letter: profile.courseLetter }) : ''}
              </div>
            </div>
            <Chevron />
          </div>

          <Section title={t('common.notifySettings')}>
            <Row label={t('settings.notify')} value={isPushOffByUser() ? 'オフ' : notifyPrefs.offCourses.length ? `${notifyPrefs.offCourses.length}件の授業がオフ` : 'すべてオン'} onClick={() => navigate('/settings/notify', { state: { from: '/settings' } })} />
            <Divider />
            <Row label={t('settings.beforeClass')} value={notifyPrefs.remindClass.on ? 'すべてオン' : 'オフ'} onClick={() => navigate('/settings/notify-detail', { state: { from: '/settings' } })} />
          </Section>

          <Section title={t('settings.display')}>
            <Row label={t('settings.darkMode')} chevron={false} onClick={() => setDark(toggleDarkMode())} value={<Switch checked={dark} onCheckedChange={() => setDark(toggleDarkMode())} aria-label={t('settings.darkMode')} />} />
            <Divider />
            <Row label={t('settings.showPostId')} chevron={false} onClick={toggleShowId} value={<Switch checked={showId} onCheckedChange={toggleShowId} aria-label={t('settings.showPostId')} />} />
            {showId && identity && <Row label={t('settings.diag')} chevron={false} onClick={runDiag} />}
            {showId && diag && <Row label={t('settings.diagCopy')} chevron={false} onClick={() => navigator.clipboard.writeText(diag)} />}
            {showId && diag && <pre style={{ userSelect: 'text', WebkitUserSelect: 'text', whiteSpace: 'pre-wrap', fontSize: 12, padding: '0 16px' }}>{diag}</pre>}
            <Divider />
            <div
              style={{
                padding: '0.857em 1.143em',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '0.857em',
              }}
            >
              <div style={{ color: 'var(--text-strong)', fontSize: '1.071em', fontWeight: 600 }}>{t('settings.fontSize')}</div>
              <div style={{ position: 'relative', display: 'inline-flex' }}>
                <select
                  aria-label={t('settings.fontSize')}
                  value={fontPx}
                  onChange={(e) => {
                    const px = Number(e.target.value);
                    setFontSize(px);
                    setFontPx(px);
                  }}
                  style={{
                    height: '2.286em',
                    padding: '0 1.714em 0 0.857em',
                    border: '1px solid var(--line)',
                    borderRadius: '0.714em',
                    backgroundColor: 'var(--surface)',
                    color: 'var(--text-strong)',
                    fontSize: '1em',
                    fontFamily: 'inherit',
                    fontWeight: 600,
                    WebkitAppearance: 'none',
                    appearance: 'none',
                    outline: 'none',
                    cursor: 'pointer',
                    touchAction: 'manipulation',
                  }}
                >
                  {fontOptions.map((px) => (
                    <option key={px} value={px} style={{ color: 'var(--text-strong)', background: 'var(--surface)' }}>
                      {px === FONT_SIZE_DEFAULT ? `${px}px${t('settings.defaultMark')}` : `${px}px`}
                    </option>
                  ))}
                </select>
                <Icon name="chevronDown" size="0.9em" color="var(--text-muted)" style={{ position: 'absolute', right: '0.6em', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} />
              </div>
            </div>
          </Section>

          <Section title={t('settings.support')}>
            <Row label={t('settings.feedback')} disabled={!FEEDBACK_FORM_URL} onClick={FEEDBACK_FORM_URL ? openFeedback : undefined} />
            <Divider />
            <Row label={t('settings.version')} value={`v${pkg.version}`} onClick={() => navigate('/settings/version')} />
          </Section>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.857em' }}>
            <OutlineButton color="var(--text-strong)" bg="var(--surface)" border="var(--line)" onClick={() => navigate('/link?relink=1')}>
              {t('settings.relink')}
            </OutlineButton>
            <OutlineButton color="var(--danger-fg)" bg="var(--danger-bg)" border={null} onClick={() => setDelOpen(true)}>
              {t('settings.deleteAccount')}
            </OutlineButton>
            {note && (
              <div role="status" style={{ color: 'var(--text-muted)', fontSize: '0.929em', textAlign: 'center' }}>
                {note}
              </div>
            )}
          </div>
        </div>
      {delOpen && (
        <ModalDialog
          onClose={() => { if (!delBusy) setDelOpen(false); }}
          title={t('settings.deleteConfirmTitle')}
          description={t('settings.deleteConfirmBody')}
          actions={<>
            <button type="button" onClick={onDeleteAccount} disabled={delBusy} style={{ padding: '0.714em 1.143em', border: 'none', background: 'transparent', color: 'var(--danger-bg)', fontFamily: 'inherit', fontSize: '1em', fontWeight: 600, cursor: delBusy ? 'default' : 'pointer' }}>
              {delBusy ? t('settings.deleting') : t('settings.deleteButton')}
            </button>
            <DialogButton primary onClick={() => setDelOpen(false)} disabled={delBusy}>{t('common.cancel')}</DialogButton>
          </>}
        >
          {delError && <div style={{ color: 'var(--text-muted)', fontSize: '0.929em' }}>{t('settings.deleteFailed')} {delError}</div>}
        </ModalDialog>
      )}
      </main>

      {/* 下のバー(Class.jsx と同じ形式) */}
      {profileOpen && identity && (
        <ProfileDialog
          studentId={identity.id}
          profile={profile}
          avatar={avatar}
          onAvatarChange={setAvatar}
          onClose={() => setProfileOpen(false)}
        />
      )}
      <BottomNav active="settings" onSelect={onSelectTab} />
    </div>
  );
}
