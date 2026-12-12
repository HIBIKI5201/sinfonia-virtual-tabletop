# Sinfonia Virtual Tabletop

『クトゥルフ神話TRPG』第7版のオンラインセッション用テーブルです。GM1人とPL最大5人が、ブラウザだけで遊べます。Cloudflare Workers と Durable Objects の上で動きます。

シナリオ本文はネタバレになるため、このリポジトリには入っていません。代わりに動作確認用の短いサンプルが入っています。

## できること

- **同時予約と一括解決** 全員が行動を予約し、締め切り後にDEX順などで解決します。締め切りまで他人の予約内容は見えません。
- **秘匿** 秘匿行動・秘匿移動・個別公開の資料は、権限のない人の通信にそもそも含めません。
- **第7版の判定** 成功度、ボーナス・ペナルティダイス、幸運消費、プッシュロール、正気度、対抗ロール、装甲、貫通に対応します。
- **チェイス** 移動アクション、障害物、護衛対象の搬送、追手の自動行動を処理します。
- **演出** シーン切替、カットイン、同期したBGM・環境音・メトロノーム・SEを使えます。音はすべてブラウザ内で合成するので、音源ファイルはありません。
- **いあキャラ取り込み** 「ココフォリア駒出力」を貼り付けるとシートになります。
- **再接続** 状態はサーバーに保存され、リロードや切断のあとも続きから再開します。

## 遊び方

1. GMがルームIDを決め、GMキーで入室します。この時点でルームができます。
2. PLに `https://<公開URL>/?room=<ルームID>` を送ります。
3. PLは表示名と自分の合言葉を決めて入室します。別の端末から戻るときも同じ組み合わせを使います。

画像は、PLが自分の立ち絵を、GMが背景・資料・全員の立ち絵を差し替えられます。

## 手元で動かす

Node.js 22.12 以上が必要です。

```sh
npm install
cp .dev.vars.example .dev.vars   # GM_KEY を好きな値に変える
npm run dev
```

| コマンド | 内容 |
| --- | --- |
| `npm test` | ルール処理のテスト |
| `npm run typecheck` | 型チェック |
| `npm run simulate` | 開発サーバーに6人で接続し、通しプレイ・秘匿・再接続を検査 |
| `npm run check:leak` | 非公開シナリオの文字列が公開対象に混ざっていないか検査 |

## シナリオ

[`scenario/sample.json`](scenario/sample.json) と同じ形式で `scenario/private.json` を作ると、そちらが優先して使われます。型は [`src/shared/scenario.ts`](src/shared/scenario.ts) にあります。`scenario/private*` は Git の管理対象外です。

```sh
npm run scenario:push   # 圧縮して GitHub Secret「SCENARIO_B64」に登録（要 gh）
```

Secret は登録後に読み出せません。`scenario/private.json` は別の場所にもバックアップしてください。

## 自動デプロイ

`main` に push すると、GitHub Actions が型チェック・テスト・ビルド・混入検査をしてから Cloudflare に公開します。プルリクエストでは検査だけを行います。

リポジトリの Settings → Secrets and variables → Actions に、次の4つを登録します。

| Secret | 内容 |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Cloudflare の「Edit Cloudflare Workers」テンプレートで作ったAPIトークン |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare のアカウントID |
| `SCENARIO_B64` | `npm run scenario:push` が登録 |
| `GM_KEY` | GM用の入室キー。知っている人はシナリオ全文を読めるので、長いランダムな値にする |

Cloudflare の2つが未登録の間は、デプロイを省略して検査だけを行います。登録後は Actions の「Deploy」→「Run workflow」で公開できます。

## 構成

```
src/shared/   型・第7版の計算・いあキャラの解析
src/worker/   サーバー。判定と状態管理（game.ts）、閲覧者ごとの絞り込み（projection.ts）
src/client/   React の画面、音の合成
scenario/     シナリオデータ
```

---

本ツールは非公式のファンメイドです。『クトゥルフ神話TRPG』の権利は Chaosium Inc. および株式会社KADOKAWAに帰属します。
