// アプリのバージョンと、アップデートの履歴(設定の「アプリのバージョン」から開く)。新しい版を上にそろえる。
import { useNavigate } from 'react-router-dom';
import Icon from '../../components/Icon';
import { currentFontSize } from '../../lib/ui/fontSize';
import { t } from '../../lib/ui/text';
import history from '../../data/versionHistory.json';

// 版の番号(1.10.0 など)を、数として比べる
const byNewest = (a, b) => {
  const pa = a.version.split('.').map(Number);
  const pb = b.version.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) if ((pb[i] || 0) !== (pa[i] || 0)) return (pb[i] || 0) - (pa[i] || 0);
  return 0;
};

const CARD = {
  background: 'var(--surface)',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'var(--hairline)',
  borderRadius: '14px',
  padding: '1em 1.1em',
  marginBottom: '0.9em',
};

export default function VersionHistory() {
  const navigate = useNavigate();
  const fontPx = currentFontSize();
  const versions = [...history].sort(byNewest);
  return (
    <div style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column', background: 'var(--surface)', boxSizing: 'border-box', overflow: 'hidden', fontSize: `${fontPx}px`, fontFamily: "'Noto Sans JP', -apple-system, BlinkMacSystemFont, 'Hiragino Sans', 'Noto Sans JP', sans-serif" }}>
      <header style={{ flexShrink: 0, display: 'flex', flexDirection: 'column', gap: '0.857em', paddingTop: 'calc(2em + env(safe-area-inset-top))', paddingBottom: '1.143em', background: 'var(--surface)' }}>
        <div style={{ padding: '0 1.714em', height: '34px', display: 'flex', alignItems: 'center', gap: '0.857em' }}>
          <button type="button" onClick={() => navigate('/settings')} aria-label={t('common.back')} style={{ width: '48px', height: '48px', margin: '0 -12px', border: 'none', background: 'transparent', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}>
            <Icon name="chevronRight" size="1.143em" color="var(--text-strong)" style={{ transform: 'scaleX(-1)' }} />
          </button>
          <div style={{ color: 'var(--text-strong)', fontSize: '1.571em', fontWeight: 700, letterSpacing: '-0.01em' }}>{t('settings.version')}</div>
        </div>
      </header>
      <main style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '0 1.143em 1.714em', boxSizing: 'border-box' }}>
        {versions.map((h, i) => (
          <section key={h.version} style={i === 0 ? { ...CARD, borderColor: 'var(--accent)' } : CARD}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.6em', marginBottom: '0.5em' }}>
              <h2 style={{ fontSize: '1.143em', fontWeight: 700, margin: 0, color: 'var(--text-strong)' }}>v{h.version}</h2>
              {i === 0 && (
                <span style={{ fontSize: '0.786em', fontWeight: 600, padding: '0.2em 0.7em', borderRadius: '999px', background: 'var(--accent)', color: 'var(--surface)' }}>{t('settings.latest')}</span>
              )}
            </div>
            <ul style={{ margin: 0, padding: 0, listStyle: 'none' }}>
              {h.notes.map((n, j) => (
                <li key={n} style={{ fontWeight: 400, lineHeight: 1.6, color: 'var(--text-body)', padding: '0.4em 0', borderTop: j === 0 ? 'none' : '1px solid var(--hairline)' }}>{n}</li>
              ))}
            </ul>
          </section>
        ))}
      </main>
    </div>
  );
}
