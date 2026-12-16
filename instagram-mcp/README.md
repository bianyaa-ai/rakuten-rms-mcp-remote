# IWISS Instagram MCP

独立したInstagram専用MCP。親リポジトリの楽天MCP本体とは分離しており、既存サービスに影響しません。

## 機能
- Facebook Login / Instagram Graph API (Facebook Page linked professional account)
- DM conversations / messages read (Metaの仕様上、会話ごとに直近20件の制限あり)
- DM text reply
- image/video publishing
- Railway永続ボリューム上の予約投稿キュー
- Meta Webhook受信・署名検証
- 投稿履歴・予約取消

## Required Railway variables
- META_PAGE_ACCESS_TOKEN (Page access token; MESSAGING task)
- META_PAGE_ID
- META_IG_USER_ID (17841408519553576)
- META_APP_SECRET
- META_WEBHOOK_VERIFY_TOKEN (任意の十分長いランダム文字列)
- MCP_BEARER_TOKEN (任意の十分長いランダム文字列)
- GRAPH_API_VERSION (例: v27.0; Meta Appで利用可能なバージョンを確認して設定)
- DATA_DIR=/data
- PORT=8080

Meta permissions:
- instagram_basic
- instagram_manage_messages
- pages_manage_metadata
- pages_messaging
- pages_read_engagement (Page discovery / related read use cases)
- instagram_content_publish (Graph API version / product permission name must be confirmed in App Dashboard)

Meta側でアプリを作成し、Facebook Login、Instagram Graph API / Messenger API for Instagram、Webhookを設定。DMを外部ユーザーから取得するにはApp Review/Advanced Access、Business Verification等が必要になる場合があります。

## Deploy
Railway service root directory: `/instagram-mcp`
Build: Dockerfile
Volume mount: `/data`
Health: `/health`
MCP: `/mcp`
Webhook: `/webhooks/instagram`

本番公開前にMeta App ID / Secret / Page tokenを安全にRailway Variablesへ登録し、Webhook callback URLをMeta App Dashboardに設定すること。
