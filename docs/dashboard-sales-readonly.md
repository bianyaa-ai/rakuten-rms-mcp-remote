# 中村ECダッシュボード売上専用経路（作業ブランチ・未運用）
2026-12-24。会社リポジトリの作業ブランチでの開発のみ承認。main、既存環境変数、公開サービス、実データ、デプロイは変更しない。

## 実装
- src/dashboard-sales.ts: GET /dashboard/sales 専用。環境変数で明示的に有効化するまで503。専用トークンのSHA-256で照合。既存MCP・ポイント・広告・スナップショット用の既知の静的認証キーとの一致は拒否。共有MCP認証経路の変更なし。期限内で完全な集計だけを返し、15秒プロセス内キャッシュ・同時読込共有。出力は集計項目のみ。RMS APIへの通信なし。
- publishDashboardSalesAggregate: 会社内で承認済みの集計生成処理から呼び出す補助関数。入力検証・許可項目のみ保存・同一ディレクトリの一時ファイル・排他ロック・原子的rename・古い値の拒否。不正な既存ファイルや孤立ロックは管理者確認まで停止。ロックは同一保存先内の協調プロセス向けで、分散ロックではない。集計の完全性を提供元が保証する必要があり、入力のcompleteフラグだけで証明しない。ファイル保存先の権限・永続性の確認が必要。
- src/app.ts: 既存ブリッジの直前に専用経路を追加。その他の経路やMCP認証は変更しない。
- vercel.json: この開発ブランチ名だけの自動デプロイ除外。mainには影響しない。別サービスや実際のホスティングの設定・デプロイ履歴は未確認。PRも作らない。

## 接続設定（値は承認後に管理者が設定）
DASHBOARD_SALES_ENABLED=true / DASHBOARD_SALES_TOKEN_SHA256 / DASHBOARD_SALES_DEFINITION_ID / DASHBOARD_SALES_SNAPSHOT_PATH（会社承認済みの絶対パス）。既定無効。専用トークンは nds1_ + 暗号学的乱数32バイトのbase64url。既存認証と共用禁止。実値はGitHub・チャット・ログに載せない。Windows側は同一ユーザーのDPAPI。実統合環境で専用トークンがMCPと各既存ブリッジで拒否され、逆方向も拒否されることを検証する。HTTPS、認証失効・更新、保存先の権限も要確認。

## 集計契約・未解決事項
既存のrms_daily_salesは固定上流コア af5dbfc31cd2aa4cbf9b970b9de80e9501fc360b の注文日（dateType=1）、状態100〜700、totalPrice合算。税・送料・クーポンは別項目。税込・送料・値引き・返品等の具体的定義は実数照合前。既存SDKが注文詳細を取得し、APIのエラーと空の結果を完全に区別できない箇所があるため、今回のAPIから直接呼ばない。集計生成元と完全性・個人情報の取り扱い・費用/制限を確認するまで未接続。新規契約・追加課金なし。会社承認済みの集計済みデータだけを取り扱う。
入力は source=rakuten-rms, shop=IWISS TOOLS, timezone=Asia/Tokyo, definitionId, fetchedAt, complete=true, rows(date/revenue/orders)。JST当月1日〜当日、月初は前月末を含む。60分以内（初期仕様）。0円は取得元が確認した明示的ゼロのみ。金額・件数は非負の安全な整数。成功時刻は集計元の時刻のまま。

## 検証
Linux Node22.16.0 / TypeScript5.8.3、該当モジュール単独のstrictコンパイル成功、Nodeテスト19/19合格（実ループバックHTTP、認証、入力検証、キャッシュ、保存と排他）。再現は依存導入済みの隔離環境で npm run build 後 node --test tests/dashboard-sales.node.mjs。Expressアプリ全体のビルド・既存Vitest・実際の認証相互拒否・実売上・Windowsは未検証。サーバー側の集計生成プロセスが未確定なので実運用不可。自動デプロイや有料CIを実行する前に承認確認。
