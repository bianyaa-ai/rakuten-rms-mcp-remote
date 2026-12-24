# rakuten-rms-mcp-remote

[`rakuten-rms-mcp`](https://github.com/moneyan9/rakuten-rms-mcp) の **Remote MCP ホスト**です。

- Transport: **Streamable HTTP**（`/mcp`）
- Auth: **OAuth 2.1 + PKCE**（共有パスコード）および任意の **静的 Bearer**
- RMS ツール実装はコアパッケージを依存として利用（このリポに RMS ロジックは置きません）
- **R-Contents / R-Cabinet ツール**（`src/contents/`）を同じ `McpServer`・同じ `/mcp`・同じ OAuth 認証で公開（下記「Contents ツール」）

Claude.ai / ChatGPT などの「URL を貼る」系クライアント向けです。Cursor のローカル stdio はコア側を使ってください。

---

## 必要条件

- Node.js 20+
- RMS の `serviceSecret` / `licenseKey`
- 次のどちらか（または両方）
  - `RMS_MCP_OAUTH_PASSCODE` … OAuth 認可画面の共有パスコード
  - `RMS_MCP_API_KEY` … `Authorization: Bearer …` を直接書けるクライアント用

---

## セットアップ

```bash
git clone https://github.com/moneyan9/rakuten-rms-mcp-remote.git
cd rakuten-rms-mcp-remote
cp .env.example .env   # 値を編集
npm install
npm run build
npm start
```

ローカルではコア未公開でも動くように、必要なら `package.json` の依存を一時的に:

```json
"rakuten-rms-mcp": "file:../rakuten-rms-mcp"
```

に差し替えて `npm install` してください。

---

## エンドポイント

| Path | 説明 |
|------|------|
| `GET /health` | 存活確認 |
| `GET /.well-known/oauth-authorization-server` | OAuth AS メタデータ |
| `GET /.well-known/oauth-protected-resource` | Protected Resource メタデータ |
| `GET /.well-known/oauth-protected-resource/mcp` | 同上（RFC 9728 path-aware） |
| `POST /oauth/register` | Dynamic Client Registration |
| `GET/POST /oauth/authorize` | パスコード入力 → auth code |
| `POST /oauth/token` | code → access token（PKCE） |
| `ALL /mcp` | MCP Streamable HTTP（**Bearer 必須**・SDK `requireBearerAuth`） |

---

## Contents ツール（R-Contents / R-Cabinet）

`rakuten-contents-mcp` を統合したものです。別サーバ・別認証エンドポイントはなく、`/mcp` の Bearer 認証（OAuth 2.1 / 静的 Bearer）をそのまま使います。Contents 専用の Auth0 / JWT 検証や `AUTH0_ALLOWED_USER` は不要です。楽天 API 認証は既存の `RMS_SERVICE_SECRET` / `RMS_LICENSE_KEY` を共用します。

| ツール | 種別 |
|--------|------|
| `contents_health` | 読み取り（楽天 API は呼ばない） |
| `cabinet_list_folders` / `cabinet_list_files` | 読み取り |
| `contents_list` | 読み取り |
| `contents_widget_validate` | 読み取り（**ローカル検証専用**・楽天 API は呼ばない。下記参照） |
| `contents_update_preview` | 読み取り（ローカル事前確認） |
| `cabinet_upload_image` | **書き込み** |
| `contents_widget_create` | **書き込み** |
| `contents_create` | **書き込み** |
| `contents_update` | **書き込み** |

### WIDGETモジュールとパーツ種別ごとの上限

楽天RMSのコンテンツページは、HEADER / WIDGET / FOOTER の構成で、WIDGETモジュールは1つです。パーツ数はページ全体一律10件ではなく、RMS編集画面に表示される種類ごとの上限で管理します（例：TITLE 25、TEXT 10、LARGE_IMAGE 15、VIDEO 5、SHOP_NOTICE 1）。

- widgetIdは表示順のまま1つのWIDGETモジュールに配置します。
- 各パーツは個別スキーマとRMS画面の種類別上限を確認します。
- 2つ目のWIDGETモジュールはBE0012で拒否されるため作成しません。
- 既存WIDGETモジュールのdetails.widgetsが省略された空ページも、既存パーツ0件として安全に更新できます。

### お知らせ（SHOP_NOTICE）

`contents_widget_validate` / `contents_widget_create` はテキスト形式のお知らせに対応します。

```json
{"widget":{"type":"SHOP_NOTICE","body":[{"caption":"Q1. 対応サイズは？","format":"TEXT","text":"A. 工具の適合表を確認してください。"}]}}
```

RMSのレイアウト取得結果で確認した形式です。暫定的なMCP独自の上限は1〜3件、caption 50文字、text 1000文字（楽天公式の最大値ではありません）。HTML等の形式には対応しません。ページ内のお知らせは1パーツにまとめてください。実登録には別途 `confirmCreate: true` と明示承認が必要です。楽天へのPOST実証は未実施です。

### 認証と書き込みの安全策

- 認証済み（`/mcp` の共有 Bearer 認証: OAuth 2.1 発行のアクセストークン、または設定済みの静的 Bearer API キー）のクライアントは、Contents / R-Cabinet の書き込みツールと、通常の RMS ツール（商品価格・在庫・クーポンなど）を **既定で利用可能** です。書き込みを無効にするグローバルな環境変数（`RMS_CONTENTS_ENABLE_WRITE` / `RMS_MCP_ENABLE_WRITE`）はありません。認証は変更していません。
- 書き込みは操作ごとの安全策で守ります: 明示承認入力（`confirmUpload` / `confirmCreate` / `confirmUpdate`）、厳格なスキーマ検証、重複防止、非公開ページ固定、ウィジェット登録は承認後に楽天へ POST をちょうど 1 回だけ送信（事前の Dry-Run 通信なし）、`expectedRevisionId` 照合、画像アップロードの重複排除（上書きなし）、結果不明時の自動リトライ禁止、作成・更新後の読み取り確認。承認入力が無い呼び出しは楽天へリクエストせずに拒否されます。
- 注文キャンセル・削除系の既存 RMS ツールだけは別扱いです。下記「危険な RMS 操作の個別許可」を参照してください。Contents / R-Cabinet の書き込みとは独立しており、互いに影響しません。

### 危険な RMS 操作の個別許可

`rakuten-rms-mcp` 由来の次のツールは、パッケージ側に承認入力がないため **初期状態ではブロック** されます。

- `rms_cancel_order`
- `rms_cancel_order_after_shipping`
- `rms_delete_*`（現在は `rms_delete_coupon` / `rms_delete_product` / `rms_delete_variant_inventory`）

ブロックされたツールも `tools/list` には表示されますが、呼び出すとツールエラーを返し、**楽天 API へは一切通信しません**。

運用者が環境変数 `RMS_ENABLE_DANGEROUS_TOOLS` に **ツール名を完全一致で、カンマ区切り** で列挙したツールだけが実行可能になります。

```
RMS_ENABLE_DANGEROUS_TOOLS=rms_cancel_order,rms_delete_coupon
```

- 1 ツールずつ許可します。`rms_delete_*` のようなワイルドカードや `true` / `*` は無効で、ブロックされたままです。
- 値は呼び出しごとに読まれます。名前を外すと再びブロックされます。
- 通常の RMS 書き込み（`rms_update_price`、`rms_update_inventory`、クーポン更新など）と、Contents / R-Cabinet の書き込みはこの設定の影響を受けません。
- 自動再試行については下記「自動再試行ポリシー」を参照してください。書き込みは一切自動再送されません。

**`contents_widget_validate` と `contents_widget_create` の違い:** `contents_widget_validate` はローカル検証専用です。Zod スキーマと業務チェックで入力を検証し、正規化したパーツを `localValidationOnly=true` / `rakutenApiCalled=false` / `registered=false` として返します。楽天 API は呼ばず（`fetch` なし・`X-Dry-Run` なし）、楽天側の検証結果ではありません。パーツは登録されません。`contents_widget_create` は実際の登録です。`confirmCreate=true` かつローカル検証成功の場合のみ、楽天パーツ API へ POST をちょうど 1 回送ります。事前の Dry-Run や検証用リクエストは送らず、失敗・結果不明の場合も自動再送はしません（`X-Dry-Run` ヘッダーが楽天で有効かは未確認のため使用していません）。

### 自動再試行ポリシー（rakuten-rms-mcp へのパッチ）

上流の `rakuten-rms-mcp` の `RmsClient` は、HTTP メソッドを問わず 429 / 500 / 502 / 503 / 504 と通信エラーで最大 5 回再試行します。書き込みの結果が不明なまま再送すると、二重実行（二重のクーポン発行、在庫の相対加算など）になり得ます。このホストは `patch-package` で、インストールされたコアの `dist/client/rms-client.js` に次の方針を適用しています。

| 種別 | 再試行 |
|---|---|
| すべての `GET` | する（最大 5 回、1s・2s・4s・8s の指数バックオフ） |
| 明示的に許可した「読み取り専用 POST」 | する（同上） |
| 書き込み（`POST` / `PUT` / `PATCH` / `DELETE`）、および未分類のもの | **しない**（常に 1 回のみ送信） |

読み取り専用 POST の許可リスト（`pathname` の完全一致・末尾 `/` は無視）: `/es/2.0/order/` 配下の `searchOrder` / `getOrder` / `getSubStatusList` / `getPayment` / `getResultUpdateOrderShippingAsync` / `simulateCouponAmount`、`/es/2.0/purchaseItem/` 配下の `searchOrderItem` / `getOrderItem`、`/es/2.0/items/bulk-get`、`/es/2.1/inventories/bulk-get`。POST を一律に書き込みとも、PUT を一律に安全とも見なしていません。許可リストにないものは新しいエンドポイントでも再試行されません。

書き込みが 429 / 5xx / 通信エラーで失敗した場合は、再送せず「結果が不明であり、手動で再実行する前に RMS 側の状態を確認すること」を明記したエラーを返します（HTTP 400 など結果が確定している失敗は従来のエラーのまま）。Contents / R-Cabinet の書き込みは独自実装のため従来どおり自動再送しません。

パッチが適用されていないコアは書き込みを再試行するため、ホストは起動時（最初の MCP サーバー生成時）にパッチの有無を検査し、無ければ起動を拒否します。

### コアパッケージのピン留めとパッチの更新手順

- `package.json` は `rakuten-rms-mcp` を `github:moneyan9/rakuten-rms-mcp#af5dbfc31cd2aa4cbf9b970b9de80e9501fc360b`（`#main` ではなく固定コミット）に固定しています。`package-lock.json` も同じコミットを指します。
- パッチは `patches/rakuten-rms-mcp+0.1.0.patch` で、`npm install` / `npm ci` の `postinstall`（`patch-package`）で適用されます。Dockerfile は `npm ci` の前に `patches/` をコピーします。`--ignore-scripts` でインストールした場合は `npx patch-package` を実行してください。
- コアを更新するとき: ① 上流の差分（特に `src/client/rms-client.ts` と各 API の呼び出し）を確認 → ② `package.json` の SHA と `npm install` でロックを更新 → ③ `npx patch-package --error-on-fail` が適用できるか確認（失敗したら `node_modules/rakuten-rms-mcp/dist/client/rms-client.js` を編集し直して `npx patch-package rakuten-rms-mcp` で再生成）→ ④ 新しい POST エンドポイントが読み取り専用か確認し、そうでなければ許可リストに入れない → ⑤ `npm test`（`tests/retry-policy.test.ts`）を通す。
- 詳細は `patches/README.md` を参照。

---

## RPP 広告ツール（フェーズ1・読み取り専用）

`rpp_capabilities` と `rpp_csv_analyze`（ユーザー提供の RPP レポート CSV をローカル集計。楽天APIは呼びません）。RMS 出力の商品別/キーワード別レポート（前置き付き・CP932→Unicode 変換済みテキスト）を自動検出し、売上集計窓（既定720時間/12時間/両方）と商品×キーワード（`item_keyword`）集計に対応します。
`rpp_settings_reconcile`（現在の設定CSV3種の突き合わせ・除外状態・過去実績との結合）と `rpp_change_preview`（変更案の現在値照合・重複/競合検出・下書き行。アップロード用ファイルとn/u/dは公式未確認のため生成しません）と `rpp_change_csv_draft`（**未検証**の候補CSV。曖昧な操作は全体をfail closed）も読み取り専用です。`local-tools/rpp-browser/` はローカル専用のダウンロード補助（Railwayにはデプロイされず、ライブ未確認）です。
RMS WEB SERVICE は広告・R-Karte APIを提供していません（公式FAQ Q-6/Q-7、ユーザー確認）。RPP の予算・CPC・ON/OFF の書き込みツールは **未実装** です。API対応表、CSVスキーマ、未実装の理由は
[`docs/rpp-advertising.md`](docs/rpp-advertising.md) を参照してください。

---

## ChatGPT / Claude への接続

1. このサーバを HTTPS で公開（Railway / Render / Fly など）
2. `ALLOWED_HOSTS` に公開ホスト名を入れる（例: `my-app.up.railway.app`）
3. ChatGPT: Developer Mode → カスタムコネクタに `https://…/mcp` を追加（OAuth）
4. Claude.ai: Connectors → カスタムコネクタに同様に追加
5. 認可画面で `RMS_MCP_OAUTH_PASSCODE` を入力

ヘッダを書けるクライアント（一部の MCP クライアント）向け:

```json
{
  "mcpServers": {
    "rakuten-rms": {
      "url": "https://YOUR_HOST/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_RMS_MCP_API_KEY"
      }
    }
  }
}
```

---

## 環境変数

| 変数 | 必須 | 説明 |
|------|------|------|
| `RMS_SERVICE_SECRET` | はい | RMS serviceSecret |
| `RMS_LICENSE_KEY` | はい | RMS licenseKey |
| `RMS_SHOP_ID` | 任意 | 問い合わせ返信時 |
| `PORT` | 任意 | デフォルト `8000` |
| `ALLOWED_HOSTS` | 推奨 | カンマ区切りホスト名（公開時必須級） |
| `RMS_MCP_OAUTH_PASSCODE` | OAuth 時 | 共有パスコード |
| `RMS_MCP_API_KEY` | 任意 | 静的 Bearer |
| `RMS_MCP_OAUTH_STORE_PATH` | 任意 | トークン永続化パス |
| `RMS_ENABLE_DANGEROUS_TOOLS` | 任意 | 許可する危険な RMS ツール名（カンマ区切り・完全一致）。未設定なら注文キャンセル/削除系はすべてブロック |

**注意:** 現状は **1 プロセス = 1 店舗の RMS 鍵**（サーバ env）です。個人事業主ごとの鍵分離はまだありません。

---

## Vercel

Express アプリとしてデプロイします（`src/app.ts` の default export）。

1. このリポを Vercel に Import（または `npx vercel`）
2. Environment Variables に少なくとも次を設定
   - `RMS_SERVICE_SECRET` / `RMS_LICENSE_KEY`
   - `RMS_MCP_OAUTH_PASSCODE`（自分で決めた共有パスコード）
3. Deploy 後の MCP URL: `https://<project>.vercel.app/mcp`
4. ChatGPT カスタムコネクタにその URL を追加し、認可画面でパスコードを入力

`ALLOWED_HOSTS` は任意（未設定でも `VERCEL_URL` 系を自動許可）。カスタムドメイン利用時は本番ホスト名を追加してください。

OAuth トークンはサーバレス上では原則 `/tmp`（インスタンス内）。コールドスタートで消えることがあるので、再認可が必要になる場合があります。

---

## 開発

```bash
npm run typecheck
npm test
npm run build
```

---

## License

MIT

## ヤマト運輸の配送追跡

読み取り専用の `rms_track_shipments` で、ヤマト運輸の送り状番号から配送状況と配達完了日時を照会できます。既定では無効です。[環境変数、モックテスト、本番接続前の確認](docs/yamato-tracking.md)を参照してください。
