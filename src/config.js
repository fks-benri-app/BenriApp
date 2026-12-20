// ここだけ書き換えれば環境が変わっても対応できるように、設定値は全部ここに集める。
export const CONFIG = {
  // 学校のメールのドメイン(お知らせ本文から、宛先の行を取り除くときに使う)
  SCHOOL_EMAIL_DOMAIN: 'g.nagano-c.ed.jp',

  // GAS ウェブアプリのデプロイURL
  GAS_URL: 'https://script.google.com/a/macros/g.nagano-c.ed.jp/s/AKfycbwrd_6ENel5PrSCeV8CzNZh1d200460-b_7O5Vb7o7Z8aZMe2bYDhkGSOIRDQ7rR6gm/exec',

  // 予定表の読み取りの専用 GAS(匿名で公開。ログインの証明を確かめる)。未設定のときは GAS_URL を使う
  TIMETABLE_API_URL: 'https://script.google.com/macros/s/AKfycbxmb6PBbGnHu7vD2njzv1jnDPpsyUKsT8USCT56Q_rNPrinoGcJwNQHl_JTaFA0hwb1Rw/exec',

  // FCM の Web プッシュ証明書の公開鍵(VAPID)。公開してよい値(秘密鍵は入れない)
  FCM_VAPID_KEY: 'BAUSuPlKLzlxdUyaGuMn2OdG-ceMqRkmtfgI3iDQwUheqrBPNfCITcjRnJJbEfGFlQSmaon3Kwj-4C_BRd74QKY',
};

export function isGasConfigured() {
  return !CONFIG.GAS_URL.includes('【');
}

export function timetableApiUrl() {
  return CONFIG.TIMETABLE_API_URL.includes('【') ? CONFIG.GAS_URL : CONFIG.TIMETABLE_API_URL;
}

export function buildGasLoginUrl() {
  return (
    'https://accounts.google.com/AccountChooser?continue=' +
    encodeURIComponent(CONFIG.GAS_URL)
  );
}

// ここで必ず export const firebaseConfig としてエクスポートします
export const firebaseConfig = {
  apiKey: "AIzaSyB6FxgxqrCvcGQavTVJ05PIDN4wqXXWv18",
  authDomain: "fks-benri-application.firebaseapp.com",
  projectId: "fks-benri-application",
  databaseURL: "https://fks-benri-application-default-rtdb.asia-southeast1.firebasedatabase.app",
  storageBucket: "fks-benri-application.firebasestorage.app",
  messagingSenderId: "468419846692",
  appId: "1:468419846692:web:7cadd33d2f98268cceeeb1",
  measurementId: "G-7BDKG7QBBK"
};
