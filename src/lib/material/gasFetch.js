// GAS を JSONP(script タグ)で呼ぶ。CORS を避けるため。資料の取得と、在籍の授業の記録で使う。
import { CONFIG, isGasConfigured } from '../../config';
import { auth } from '../data/firebase';

const TIMEOUT_MS = 60000;
let seq = 0;

export function gasJsonp(params) {
  return new Promise((resolve, reject) => {
    if (!isGasConfigured()) { reject(new Error('GAS が未設定です')); return; }
    // GAS 側で本人確認に使う ID トークンを付ける(外部サイトが被害者のセッションで呼べないように)
    const user = auth.currentUser;
    if (!user) { reject(new Error('ログインしていません')); return; }
    user.getIdToken().then((idToken) => {
    params = { ...params, idToken };
    const cb = `benriGas${Date.now().toString(36)}${seq++}`;
    const script = document.createElement('script');
    const timer = setTimeout(() => { cleanup(); reject(new Error('取得がタイムアウトしました')); }, TIMEOUT_MS);
    function cleanup() {
      clearTimeout(timer);
      delete window[cb];
      script.remove();
    }
    window[cb] = (res) => { cleanup(); resolve(res); };
    script.onerror = () => { cleanup(); reject(new Error('GAS に届きませんでした')); };
    script.src = `${CONFIG.GAS_URL}?${new URLSearchParams({ ...params, callback: cb })}`;
    document.head.appendChild(script);
    }).catch(reject);
  });
}

export async function fetchMaterialFromGas(fileId) {
  const res = await gasJsonp({ fileId });
  if (!res || res.error) throw new Error(res?.error || '取得できませんでした');
  return {
    name: res.name,
    mimeType: res.mimeType,
    blob: base64ToBlob(res.base64, res.mimeType),
    thumb: res.thumb ? base64ToBlob(res.thumb.base64, res.thumb.mimeType) : null,
  };
}

// HTML や SVG の資料をそのまま開くと、アプリと同じ出所でスクリプトが動いてしまう。
// 安全な形式だけそのままにし、それ以外は開いても実行されない形(ダウンロード扱い)に落とす
const SAFE_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'text/plain']);

function base64ToBlob(b64, type) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const safeType = SAFE_TYPES.has((type || '').toLowerCase()) ? type : 'application/octet-stream';
  return new Blob([bytes], { type: safeType });
}
