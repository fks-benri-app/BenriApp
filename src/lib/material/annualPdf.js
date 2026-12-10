// 年間予定表の PDF を、端末の Cache Storage に残す。ほかのページを見ているときに先に取っておく。
import { fetchSheetTab } from '../timetable/timetableSheet';
import { fetchMaterialFromGas } from './gasFetch';
import { fileIdOf } from './sync';

const CACHE = 'annual-pdf';
const keyOf = (id) => `/annual-pdf/${id}`;

// 年間予定表の PDF のリンク(予定表のシートの A1)。無ければ null
export async function annualPdfOf() {
  const rows = await fetchSheetTab('年間予定表', 'A1:A1');
  const url = String(rows?.[0]?.[0] || '').trim();
  if (!/^https?:\/\//.test(url)) return null;
  const pdf = { type: 'drive', title: '年間予定表.pdf', url };
  const fileId = fileIdOf(pdf);
  return fileId ? { pdf, fileId } : null;
}

// 端末に残っている PDF(無ければ null)
export async function cachedAnnualBlob(fileId) {
  try {
    const hit = await (await caches.open(CACHE)).match(keyOf(fileId));
    return hit ? hit.blob() : null;
  } catch {
    return null;
  }
}

// 年間予定表を取って残す。残っていれば何もしない。古い PDF は消す
let done = false; // この画面の読み込みで一度済めば、ページを開き直しても取りに行かない
export async function prefetchAnnualPdf() {
  if (done || !navigator.onLine || !('caches' in window)) return;
  const got = await annualPdfOf();
  if (!got) return;
  const cache = await caches.open(CACHE);
  for (const req of await cache.keys()) {
    if (new URL(req.url).pathname !== keyOf(got.fileId)) await cache.delete(req);
  }
  if (!(await cache.match(keyOf(got.fileId)))) {
    const f = await fetchMaterialFromGas(got.fileId);
    await cache.put(keyOf(got.fileId), new Response(f.blob, { headers: { 'Content-Type': f.blob.type || 'application/pdf' } }));
  }
  done = true;
}
