// 画面の切り替え(ルーティング)。ログインの有無と、通知から開いたときの行き先をここで決める。
import { lazy, Suspense, useEffect, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useIdentity } from './auth/identity';
import { markStartRedirectUsed, startsFromNotification } from './lib/announce/bootOpen';
import { loadFirestore } from './lib/data/firestoreLazy';
import { prefetchOcrParts } from './lib/timetable/paddleOcr';
import { listenForegroundMessages } from './lib/push/fcm';
import { useNotifyPrefs } from './lib/push/notifications';

// 連携画面と設定画面は、開いたときに読み込む(最初の表示に必要な JS を減らす)
const LinkPage = lazy(() => import('./pages/LinkPage'));
const Settings = lazy(() => import('./pages/Settings'));
// 時間割の読み取りのテスト画面(開発中。開いたときだけ読み込む)
const OcrTest = lazy(() => import('./pages/dev/OcrTest'));
// 通知(FCM)の試験画面(開発中。開いたときだけ読み込む)
const FcmTest = lazy(() => import('./pages/dev/FcmTest'));
// お知らせ画面も、開いたときに読み込む(ホームの起動では読まない)
const Class = lazy(() => import('./pages/Class'));
const Calendar = lazy(() => import('./pages/Calendar'));
const CalendarPreview = lazy(() => import('./pages/CalendarPreview')); // 見た目の比較用(本番の /calendar とは別)
// 通知の詳細設定は、ベルから開く大事な画面。オフラインでも開けるよう、遅延読み込みにしない
// (遅延読み込みだと、読み込んだことがない部品がオフラインで取れず、真っ白になる)
// ホームは起動直後に使うので、遅延読み込みにしない(切り替え時の白い点滅を防ぐ)
import Home from './pages/Home';
import NotifySettings from './pages/NotifySettings';
import NotifyDetail from './pages/NotifyDetail';
import ComingSoon from './pages/ComingSoon';
import VersionHistory from './pages/settings/VersionHistory';
import { t } from './lib/ui/text';

// 公開の準備中。true の間は、ホーム(/)と予定表(/calendar)を「準備中」にする(元の画面は /dev/home・/dev/calendar から開ける)
const COMING_SOON = true;

// ログイン済み(連携済み)の人だけが入れるページを包む
function RequireIdentity({ children }) {
  const { identity } = useIdentity();
  return identity ? children : <Navigate to="/" replace />;
}

// 準備中は、開いたときに授業へ送る(ホームは出さない)。ログインしていない人には、連携画面を出す
function ComingSoonHome() {
  const { identity } = useIdentity();
  if (!identity) return <LinkPage />;
  return <Navigate to="/class" replace />;
}

// 「/」の画面。通知から起動した最初の1回だけ、お知らせ画面へ送る。
// 送るときは、お知らせ画面に必要な読み込み(Firestore と画面の JS)を先に始めて、詳細が出るまでの時間を短くする
function HomeRoute() {
  const { identity } = useIdentity();
  const [fromNotification] = useState(() => (identity ? startsFromNotification() : false));
  useEffect(() => {
    if (!fromNotification) return;
    markStartRedirectUsed();
    loadFirestore().catch(() => {});
    import('./pages/Class').catch(() => {});
  }, [fromNotification]);
  if (!identity) return <LinkPage />;
  return fromNotification ? <Navigate to="/class" replace /> : <Home />;
}

// 通知の設定の写し(RTDB)を、開くたびに Firestore と揃える。GAS の未読の再通知は、この写しを読むため
function NotifyPrefsMirror({ studentId }) {
  useNotifyPrefs(studentId);
  return null;
}

export default function App() {
  const { ready, identity } = useIdentity();
  // FCM の前面通知(許可済みのときだけ)。ログインに関係なく、開いている間は一度だけ購読する
  useEffect(() => {
    let off = () => {};
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      listenForegroundMessages().then((f) => { off = f; }).catch(() => {});
    }
    return () => off();
  }, []);
  // 起動の少しあとに、ほかの画面の JS と Firestore を先に読んでおく(画面の切り替えで白い画面を出さないため)。
  // 読んだものは Service Worker のキャッシュにも入り、次に起動したときは端末から瞬時に読める
  useEffect(() => {
    const warm = () => {
      import('./pages/Class').catch(() => {});
      import('./pages/Settings').catch(() => {});
      import('./pages/LinkPage').catch(() => {});
      import('./pages/NotifySettings').catch(() => {});
      loadFirestore().catch(() => {});
      // 授業表の OCR の部品は、読むだけ取っておく(省データモードの端末では読まない)
      if (!navigator.connection?.saveData) prefetchOcrParts();
    };
    const id = setTimeout(warm, 1500);
    return () => clearTimeout(id);
  }, []);
  // ログイン状態の確認が終わるまでは何も出さない(連携画面が一瞬ちらつくのを防ぐ)
  if (!ready) return null;
  return (
    <Suspense fallback={null}>
    {identity && <NotifyPrefsMirror studentId={identity.id} />}
    <Routes>
      <Route path="/" element={COMING_SOON ? <ComingSoonHome /> : <HomeRoute />} />
      <Route path="/dev/home" element={<HomeRoute />} />
      <Route path="/link" element={<LinkPage />} />
      <Route
        path="/class"
        element={
          <RequireIdentity>
            <Class />
          </RequireIdentity>
        }
      />
      <Route
        path="/settings/notify"
        element={
          <RequireIdentity>
            <NotifySettings />
          </RequireIdentity>
        }
      />
      <Route
        path="/settings/notify-detail"
        element={
          <RequireIdentity>
            <NotifyDetail />
          </RequireIdentity>
        }
      />
      <Route
        path="/settings/version"
        element={
          <RequireIdentity>
            <VersionHistory />
          </RequireIdentity>
        }
      />
      <Route
        path="/settings"
        element={
          <RequireIdentity>
            <Settings />
          </RequireIdentity>
        }
      />
      <Route path="/calendar" element={COMING_SOON ? <ComingSoon title={t('calendar.title')} active="calendar" /> : <Calendar />} />
      <Route path="/dev/calendar" element={<Calendar />} />
      <Route path="/calendar-preview" element={<CalendarPreview />} />
      <Route path="/ocr-test" element={<OcrTest />} />
      <Route path="/fcm-test" element={<FcmTest />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </Suspense>
  );
}
