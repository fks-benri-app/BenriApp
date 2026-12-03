// アプリのバージョンと、アップデートの履歴(設定の「アプリのバージョン」から開く)。
import { useNavigate } from 'react-router-dom';
import Icon from '../../components/Icon';
import { currentFontSize } from '../../lib/ui/fontSize';
import { t } from '../../lib/ui/text';
import history from '../../data/versionHistory.json';

export default function VersionHistory() {
  const navigate = useNavigate();
  const fontPx = currentFontSize();
  return (
    <div style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column', background: 'var(--surface)', boxSizing: 'border-box', overflow: 'hidden', fontSize: `${fontPx}px`, fontFamily: "'Noto Sans JP', -apple-system, BlinkMacSystemFont, 'Hiragino Sans', 'Noto Sans JP', sans-serif" }}>
      <header style={{ flexShrink: 0, display: 'flex', flexDirection: 'column', gap: '0.857em', paddingTop: 'calc(2em + env(safe-area-inset-top))', paddingBottom: '1.143em', background: 'var(--surface)' }}>
        <div style={{ padding: '0 1.714em', height: '34px', display: 'flex', alignItems: 'center', gap: '0.857em' }}>
          <button type="button" onClick={() => navigate('/settings')} aria-label={t('common.back')} style={{ width: '48px', height: '48px', margin: '0 -12px', border: 'none', background: 'transparent', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}>
            <Icon name="chevronRight" size="1.143em" color="var(--text-strong)" style={{ transform: 'scaleX(-1)' }} />
          </button>
          <div style={{ color: 'var(--text-strong)', fontSize: '1.571em', fontWeight: 800 }}>{t('settings.version')}</div>
        </div>
      </header>
      <main style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '0 1.714em 1.714em', boxSizing: 'border-box' }}>
        {history.map((h) => (
          <section key={h.version} style={{ marginBottom: '1.4em' }}>
            <h2 style={{ fontSize: '1.05em', margin: '0 0 0.4em', color: 'var(--text-strong)' }}>v{h.version}</h2>
            <ul style={{ margin: 0, paddingLeft: '1.2em', lineHeight: 1.8, color: 'var(--text-strong)' }}>
              {h.notes.map((n) => <li key={n}>{n}</li>)}
            </ul>
          </section>
        ))}
      </main>
    </div>
  );
}
