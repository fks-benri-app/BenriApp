// 公開の準備中の画面。タイトルとタブのバーは出して、ほかの画面へ行けるようにする。
import { useNavigate } from 'react-router-dom';
import BottomNav from '../components/BottomNav';
import { TitleHeader } from '../components/ClassBackdrop';
import { t } from '../lib/ui/text';
import { useFontSize } from '../lib/ui/fontSize';

export default function ComingSoon({ title, active }) {
  const navigate = useNavigate();
  const fontPx = useFontSize(); // 設定画面の文字の大きさ(ホームや予定表と同じ)
  const onSelect = (id) => {
    if (id === 'home') navigate('/');
    else if (id === 'class') navigate('/class');
    else if (id === 'settings') navigate('/settings');
    else if (id === 'calendar') navigate('/calendar');
  };
  return (
    <div style={{ minHeight: '100dvh', display: 'flex', flexDirection: 'column', background: 'var(--bg)', color: 'var(--text-strong)', fontSize: `${fontPx}px` }}>
      <TitleHeader title={title} />
      <main style={{ flex: 1, display: 'grid', placeItems: 'center', padding: '1.143em max(16px, env(safe-area-inset-left, 0px))', textAlign: 'center' }}>
        <div>
          <p style={{ margin: '0 0 0.6em', fontSize: '1.2em' }}>{t('comingSoon.title')}</p>
          <p style={{ margin: 0, color: 'var(--text-muted)', lineHeight: 1.7 }}>{t('comingSoon.body')}</p>
        </div>
      </main>
      <BottomNav active={active} onSelect={onSelect} />
    </div>
  );
}
