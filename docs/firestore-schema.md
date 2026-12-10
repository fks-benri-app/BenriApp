# Firestore の項目の約束(いまの実装)

GAS(サービスアカウント)とアプリが、同じ Firestore を読み書きする。ここは、**いまコードに入っている構造**を書いたもの。
目標の構造(授業ごとの保存など)は `notification-spec.md` を見る。項目を足す・変えるときは、このファイルと `firestore.rules` を一緒に直す。

## 基本の約束

- アプリ(ブラウザ)が読めるのは、**本人の領域だけ**(`request.auth.uid == 生徒ID`)。
- アプリが書けるのは、下の「アプリが書ける項目」だけ。それ以外の書き込みは、すべてルールで拒否される。
- GAS はサービスアカウントなのでルールを通らない。GAS が書く項目は、このファイルが唯一の一覧になる。
- ここに無いパスは、すべて拒否される(`firestore.rules` の既定)。

## コレクションと項目

### `users/{生徒ID}`

| 項目 | 型 | 書く人 | 読む人(アプリ) | 意味 |
| --- | --- | --- | --- | --- |
| `schoolEmail` | 文字列 | GAS | `Class.jsx`(`liveStore` 経由) | 学校のメールアドレス |
| `name` | 文字列 | GAS | `account.js` | Google アカウントの表示名(先頭の6桁の数字は画面で外す) |
| `pushKey` | 文字列 | GAS(今も書く) | なし(送信には使わない) | 以前の OneSignal の External ID の名残。推測できない値 |
| `pushBroken` | 真偽 | GAS | `pushStatus.js`(`usePushBroken`) | 通知が届かない状態の印 |
| `notifyPrefs` | マップ | **アプリ** | `notifyPrefs.js` | 通知の設定(下記) |
| `timetableMine` | 文字列(JSON) | **アプリ** | `Calendar.jsx` | 本人の未承認の予定表の案(`[{date, json}]`)。学校の通知が時刻を求めるときに読む |

`notifyPrefs`
- `offCourses`: オフにした授業のID(配列)
- `remindAssignment`: `{ on, daysBefore }` 課題の期限の知らせ。`daysBefore` は 1・2・3
- `remindUnread`: `{ on, afterHours }` 未読の再通知。`afterHours` は 12・24・72

既定値は `NOTIFY_PREFS_DEFAULT`(GAS)と `DEFAULT_PREFS`(`notifyPrefs.js`)にある。**2つは同じ値に保つ**。

### `users/{生徒ID}/announcements/{投稿ID}`(個人ごとのお知らせ。個人宛ての投稿だけを GAS が書く)

| 項目 | 型 | 書く人 | 意味 |
| --- | --- | --- | --- |
| `category` / `courseName` / `title` / `description` / `link` / `teacher` / `postTitle` | 文字列 | GAS | 表示用の内容 |
| `body` / `rawBody` | 文字列 | GAS | 詳細画面用の全文 / Classroom の原文 |
| `dueDate` | 文字列 | GAS | 期限(表示用の文字) |
| `dueAt` | 時刻 | GAS | 期限(期限の知らせの検索用。解析できた課題だけ) |
| `attachments` | 文字列(JSON) | GAS | `[{type,title,url,thumb?}]` |
| `receivedAt` | 時刻 | GAS | 受け取った時刻(並び順に使う) |
| `deleted` | 真偽 | GAS | 先生が削除した投稿(画面では出さない) |
| `read` / `readAt` | 真偽 / 時刻 | GAS が `read:false` で作る(移行の分は `read:true`)。**アプリが既読にする** | 既読 |
| `reminded` / `unreadNotified` | 真偽 | GAS | 期限の知らせ / 未読の再通知を送った印 |
| `audienceMode` | 文字列 | GAS | 個人宛ての投稿にだけ付く印(`INDIVIDUAL_STUDENTS`)。アプリは、この印のある文書だけを個人宛てとして読む(移行前の写しと区別するため) |

- 個人宛て(`assigneeMode` が `INDIVIDUAL_STUDENTS`)の投稿だけを書く。全員宛ては授業の投稿(`courses/*/posts`)に書く。アプリは授業の投稿と合わせて読む。
- 古い投稿の移行(`gas/migrate-personal.gs`)は、`reminded:true`・`read:true` で書く。古い投稿で通知が鳴らないようにするため。既にある文書は上書きしない(`currentDocument.exists=false`)。

### `courses/{授業ID}/posts/{投稿ID}`(授業ごとの投稿。全員宛て)

- 書くのは GAS だけ。読めるのは、その授業に所属する本人(本人のクレーム `courses` に授業IDが入っているとき)。クレームは GAS が `users/{生徒ID}/courses` から書く(`syncCourseClaims_`)。ルールは exists() を使わない。
- 中身は表示用・本文・期限・添付など。既読は含めない(既読は Realtime Database の `state`)。
- `dueAt`(期限の知らせの検索用)と `expireAt`(掃除用)も入る。
- `courseId`(文字列): 授業のID(数字)。GAS が書く。
- 書くのは、送る役を取れた1人の GAS(`notifyShared_`)。アプリは、この文書を読む(`USE_COURSE_POSTS` が true)。
- 読めるのは、その授業の会員(`users/{生徒ID}/courses/{授業ID}` がある本人)。この所属の確認は、ルールで `exists()` を使う。課金の扱いは `docs/read-write-budget.md` を見る(見直し中)。

### `classroomUsers/{ClassroomユーザーID}`

- `studentId`(文字列): 対応する生徒ID。GAS が、本人の Classroom ユーザーID(`UserProfiles.get('me')`)と一緒に書く。個人宛ての投稿の送り先を決めるためだけに使う。
- アプリは読めない(ルールに無いので既定で拒否)。読み書きは GAS だけ。

### `users/{生徒ID}/readState/main`(廃止。2026-12-02)

既読は Realtime Database の `state` に移した(下の「Realtime Database」を見る)。GAS もアプリも、この文書を書かない。旧データが残っていても使わない。

### `courses/{授業ID}/members/{生徒ID}` / `courses/{授業ID}/posts/{投稿ID}`

- `members.joinedAt`: 授業のメンバー。GAS が書く。アプリは読めない。
- `posts`: 授業ごとの投稿。GAS が書き、アプリが読む(本文は `courses/{授業ID}/posts` を参照)。

### `posts/{投稿鍵}`(送信の排他ロック。目標では `claims` に改名する)

- `claimedBy` / `claimedAtMs`(送る役)、`sentAtMs` / `notified`(送った記録)、`expireAt`(古い記録の削除用)。
- GAS だけが読み書きする。アプリには出てこない。

## アプリが書ける項目(まとめ)

| 書く場所 | 項目 | 呼び出し元 |
| --- | --- | --- |
| `users/{id}` | `notifyPrefs` だけ | `updateUserDoc`(`firestoreLazy.js`)。同じ内容を RTDB の `prefs` にも写す |
| `users/{id}/fcmTokens/{ハッシュ}` | `token`・`updatedAt`(作成・更新・削除) | `saveFcmTokenRemote` / `deleteFcmTokenRemote` |

## GAS 側にだけある状態(Firestore の外)

- ユーザープロパティ: `fcmSyncAt`(購読の同期を最後に行った時刻)、授業ごとのメンバー登録の印(`memberCourse_{授業ID}`)など。
- スクリプトプロパティ: `FIREBASE_SERVICE_ACCOUNT`(サービスアカウントの JSON。**GitHub には置かない**)。

## Realtime Database(2026-12-02 時点)

データベースの場所は `src/config.js` の `databaseURL`(asia-southeast1)。ルールは `database.rules.json`(Firebase コンソールに貼る)。

| 場所 | 中身 | 書く人 | 読む人 |
| --- | --- | --- | --- |
| `courseSeq/{授業ID}` | 授業の投稿が保存された時刻(ミリ秒) | 送る役の GAS(`rtdbPut_`) | 本人(ログイン済み。自分の授業だけ読む) |
| `unread/{生徒ID}/{投稿の鍵}` | `{at, course, heading, title, url, notified}`。未読の再通知の材料 | 本人の GAS(メールを確かめたとき)、再通知の GAS(`notified`) | GAS(admin)。本人は既読のとき消す |
| `state/{生徒ID}/{投稿の鍵}` | 投稿の受け取った時刻。印がある = 既読 | アプリ(既読にしたとき) | 本人(7日以内だけ購読・取得) |
| `prefs/{生徒ID}` | 通知の設定の写し(normalizePrefs と同じ形) | アプリ(設定を保存したとき) | GAS(admin) |
| `members/{授業ID}/{生徒ID}` | 会員(`true`) | GAS(`ensureMember_`、`backfillRtdbMirror`) | GAS(admin)。クライアントは不可 |

- 投稿の鍵は `授業ID.種類.投稿ID`(授業 ID は数字。`parsePostLink_` と、アプリの `toAnnouncement` で同じ作り方)。RTDB のキーには `.` が使えないので、`encodeURIComponent` のあと `.` を `,`、`%` を `~` にする(`readKeyOf`、GAS の `unreadKey_`)。`%2E` にすると、RTDB が `.` に戻して書けない恐れがある。
- 読み書きはアプリが REST で行う(ID トークンを `?auth=` で付ける)。常時のつながりは張らない(Spark の同時接続数の上限のため)。
- `state` の掃除: GAS が毎日3時に、7日より古い印を消す(`pruneReadState`)。
- 通知の設定と会員は、初回だけ `backfillRtdbMirror()` で写す。
- ルール: `unread` と `state` と `prefs` は、本人だけが読み書きできる。`courseSeq` はログイン済みなら読める。`members` は誰も読み書きできない(GAS だけ)。

## 変更のときの手順

1. 項目を足す・変えるときは、**このファイル → `firestore.rules` / `database.rules.json` → GAS → アプリ**の順に直す。
2. アプリが新しく書く項目を作るときは、必ず `firestore.rules` と `database.rules.json` で「書ける項目」を絞る(`hasOnly` など)。
3. 読み取りは、`liveStore.js` の `watchUser` / `watchLive` を通す(購読を端末で1つにまとめるため)。RTDB は `src/lib/data/seq.js` を通す。
