// 予定表の読み込みに失敗したとき、再連携の案内と「再連携する」ボタンを出す。
import { useNavigate } from 'react-router-dom';
import { t } from '../lib/ui/text';

export default function RelinkNote() {
  const navigate = useNavigate();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.6em', margin: '1em 0', textAlign: 'center' }}>
      <p style={{ color: 'var(--text-muted)', margin: 0 }}>{t('calendar.relinkNote')}</p>
      <button type="button" onClick={() => navigate('/link?relink=1')} style={{ padding: '0.5em 1.2em', border: '1px solid var(--line)', borderRadius: '999px', background: 'var(--surface)', color: 'var(--text-strong)', fontFamily: 'inherit', fontSize: '0.9em', cursor: 'pointer' }}>{t('calendar.relinkButton')}</button>
    </div>
  );
}
