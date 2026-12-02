// 公開の準備中に、ホームと授業の画面の代わりに出す案内。
import { t } from '../lib/ui/text';

export default function ComingSoon() {
  return (
    <main style={{ minHeight: '100dvh', display: 'grid', placeItems: 'center', padding: '2em max(16px, env(safe-area-inset-left, 0px))', textAlign: 'center', background: 'var(--bg)', color: 'var(--text-strong)' }}>
      <div>
        <h1 style={{ fontSize: '1.4em', margin: '0 0 0.6em' }}>{t('comingSoon.title')}</h1>
        <p style={{ margin: 0, color: 'var(--text-muted)', lineHeight: 1.7 }}>{t('comingSoon.body')}</p>
      </div>
    </main>
  );
}
