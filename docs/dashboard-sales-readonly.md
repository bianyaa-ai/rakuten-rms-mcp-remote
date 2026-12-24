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


## 追加実装: 既存売上レポートの検査・生成（未接続）
src/dashboard-sales-producer.ts とCLIを追加。既存rms_daily_salesの集計済みMarkdownを入力に使う。ただし、元ツールの応答だけでは完全性が不明なため、独立した承認済み集計元による日別件数の確認が必須。coverageComplete は取得元の申告であり、それ単独で完全性を保証しない。件数照合・レポート内の売上総額/件数/平均の整合検査、対象期間・取得日時の照合を実施する。ゼロの日は独立した日別件数で0が確認できた場合のみ補完。税込/送料/値引き/返品の売上定義はRMS照合前。既存定義に合わせてtotalPrice合算・注文日JST・ステータス100〜700を想定するが、Markdownだけではこれを実証できない。
入力JSONは source=rms_daily_sales, shop=IWISS TOOLS, timezone=Asia/Tokyo, definitionId=rms-daily-totalprice-v1（案）, coverageComplete=true, periodStart/periodEnd, fetchedAt（元の取得時刻）, coverage=[{date,orders},...], markdown（元のレポート本文）。coverageは全対象日を含む。個人情報・注文番号は入力しない。reportとcoverageは同じ店舗・期間・定義・取得時点で確認すること。実際の生成元は未確定。会社許可済みの入力ファイルを管理者が指定し、定義照合後にのみ有効化する。
DASHBOARD_SALES_PRODUCER_ENABLED=true / DASHBOARD_SALES_PRODUCER_INPUT_PATH（会社承認済みの絶対パス） / DASHBOARD_SALES_SNAPSHOT_PATH / DASHBOARD_SALES_DEFINITION_ID。初期無効。依存導入済み環境で npm run build 後 node dist/dashboard-sales-producer-cli.js を1回実行する構成。自動起動・外部通信・スケジューラ・RMS API直接呼出は追加していない。既存の承認済み集計生成プロセスに組み込む想定。保存先の権限管理と永続性は別途確認。実データ、設定、デプロイ変更なし。
Linux Node22.16.0、TypeScript5.8.3 strictで新規モジュール3ファイルをコンパイル、Node実行39/39合格（前回19＋変換/保存20）。node --test tests/dashboard-sales.node.mjs tests/dashboard-sales-producer.node.mjs。全体ビルド・Express統合・会社実売上・Windows実機・外部費用・取得元の権限は未確認。取得元の確定と費用/データ許可がないため有効化しない。


### 既存分析ブランチの再利用候補
feature/analytics-v3 は main に対して16コミット先行・78コミット遅れ（今回照合時）。既存の collectDay は注文日・状態100〜700・totalPriceの集計、検索ページ件数・注文詳細一致・再検索、SQLite shop_day の件数/日付/取得日時を実装している。analytics_get_daily_sales は日付別集計と欠損日を返すが、ブランチ未統合で稼働状況未確認、collectDay は当日・将来日を拒否する。現行Windows契約（当月全日と当日、60分鮮度）にはそのまま接続できない。閉じた日の集計元の有力候補として保留。既存ブランチは編集・マージせず、会社管理者が実稼働、取得権限、個人情報範囲、保存先、費用、訂正/キャンセル反映周期を確認してから差分利用を検討する。受注詳細を不要に再取得する新処理は追加しない。


## 既存分析DBとの直接読み取り連携（試作）
専用定義 rms-analytics-closed-v1 を追加。既存 feature/analytics-v3 のスキーマ1（shop_day / sync_log）を再利用する。承認済み絶対パスの rakuten.sqlite を readOnly / query_only / trusted_schema=OFF で開き、売上日・注文数・total・searched・excluded・source_at と成功ログの有無だけを照会する。注文情報・SKU・クーポン詳細を読み取らない。DB改変・RMS通信なし。件数不一致・欠損・未完了ログ・不正時刻・不正金額・シンボリックリンク・スキーマ違いを拒否。対象はJST当月1日〜前日（1日は前月末のみ）。各日のsourceAtはその日が終了した後の取得日時。fetchedAtはその最大値（再読込時刻にしない）。当日売上は含めない。旧日のキャンセル訂正は元の分析DBの更新に従う。既存60分鮮度の当日含むファイル経路は維持。閉日経路は現在の前日までの完全性と取得元時刻で判定し、1時間以上前の正常閉日データを単純に失敗扱いしない。閉日経路を汎用ファイル発行関数から生成することは禁止。
追加設定名 DASHBOARD_SALES_ANALYTICS_SHOP（IWISS TOOLS）と DASHBOARD_SALES_ANALYTICS_DB_PATH（会社管理者が検証した絶対パス）。既存DASHBOARD_SALES_ENABLED、専用認証、DASHBOARD_SALES_DEFINITION_IDが必要。既定無効。DBに店舗IDがないため設定だけで店舗の実在を証明しない。会社管理者が店舗・DB配置・同期完了・更新/訂正周期・アクセス権・費用と数値定義を確認する。Node22のnode:sqliteが必要、動的ロード。既存分析ブランチを変更・マージしない。分析DBの稼働/実データ/同期は未確認。Windows側は閉日定義とsourceAtへの対応が別途必要。
架空SQLite実ファイルで実行。Node22.16.0 / TypeScript5.8.3で対象4モジュールをstrictコンパイル。Nodeテスト56/56合格（従来39＋17、読み取り前後のDBバイト一致、欠損、権限・データ不正、月境界、認証付きハンドラー等）。Express全体/実RMS/Windows未検証。追加課金・本番設定・同期実行・デプロイなし。

## 2026-12-24 Windows隔離検証と反映条件

確認時点の Railway は main 940807dbf08b のデプロイ成功、/data マウントあり、サービスの cron 未設定。分析・売上専用の変数名なし。GitHub の同コミットで確認したデプロイ状態は Railway のみ。Vercel の実稼働や外部ジョブの有無は未確定。ボリューム内の実ファイル・実数は未閲覧。
feature/analytics-v3 c03264175912 は main 比 16 ahead / 78 behind。分析登録・同期に個別の有効化が必要で、日別同期は明示実行。稼働中 main にこの生成処理はない。既存ブランチの一括統合は禁止。既存の同期元があれば重複取得せず利用する。

- 今回は日別の最後の sales ログを追記順で判定。不正時刻・未来・後続失敗で古い成功を採用しない。現行分析コードは成功時の記録のみで、未記録の失敗は判別できない。
- Windows / Node 26.13.1 / TypeScript 5.9.3 で npm ci、npm run typecheck、npm run build 成功。ビルド後 node --test tests/dashboard-sales*.node.mjs で60/60。架空SQLite、実Expressのループバックで専用とMCPの相互拒否を確認。既存各ブリッジの本番認証は未検証。
- npm test は627/633。変更対象外の tests/bulk-title.test.ts 単独でも6件失敗。src/bulk-title/jobs.ts のディレクトリ fsync が Windows で EPERM。永続化保証は変更しない。反映前に Linux / Node 22 で全件再検証する。

### 本番前の確認と復旧
1. 管理者が既存の /data/analytics/rakuten.sqlite の有無、対象店舗、読み取り権限、同期担当と費用を確認。承認後のみ読み取り専用で schema v1、shop_day と sync_log の対象期間・欠損・最終成功時刻を検証。DBの新規作成・コピーや手動同期は行わない。生成元がなければ既存 adapter/store の移植可否を別途審査。
2. JST注文日、状態100〜700の totalPrice 合計、800/900除外は分析コード上の定義。税・送料・クーポン・ポイント・返品訂正はRMS日別確定値と別系列で比較。月初、明示ゼロ、訂正日も照合し差が解消するまで停止。
3. 全テストと承認後にレビュー済み差分のみを反映。既定無効でデプロイし、専用認証と読取元の承認後に有効化。各ブリッジとの相互拒否、欠損時503、前回値保持を再確認。障害時は承認済み運用担当が専用経路を無効化し、必要なら直前の正常デプロイへ戻す。DB・共有認証は変更しない。

## 2026-12-24 既存分析コードを利用した同期と保守

- Railway production の自動化一覧は空。サービスの cron も未設定。/data のマウントと稼働 main は確認済み。Windows のアプリケーション制御が Railway CLI を拒否し、接続済み管理ツールにはボリューム内ファイルの参照機能がないため、DBの有無、集計期間、同期状況は未確認。外部ジョブがないことまでは確認できない。
- 会社側で既存のアクセス手段がある担当者向けに scripts/inspect-analytics-volume.mjs を用意。隔離した既存の管理セッションから Node 22 以上で実行し、有無、日付範囲、日数、最終成功時刻だけを確認する。DBをコピーしない。WAL形式は保留。鍵・顧客情報・注文・金額は出力しない。
- feature/analytics-v3 の adapter と Store を c03264175912 から再利用。MCPツールの登録や分析ブランチの一括マージは行わず、売上専用APIは従来どおり検証済みの日別集計を読み取る。既存DBが実稼働していれば既存の同期を使う。
- 生成元がない場合に備え、明示的な1回実行コマンドを追加した。ビルド後の node dist/dashboard-sales-sync-cli.js は既定無効。承認後に既存の正規ファイル /data/analytics/rakuten.sqlite、スキーマv1、店舗の帰属、RMSアクセス権限、DASHBOARD_SALES_SYNC_ENABLED と既存の分析DB設定がそろった場合だけ実行できる。既存DBがなければ停止する。初期化と保存領域の割当は管理者確認の対象。
- 1回につきJSTの閉日1日まで収集し、前日が欠損なら優先。成功済み日はスキップし、欠損日のみ補完する。試行時刻をDBに保存し、手動実行と再起動を含め最短60分間隔。ディレクトリロックは同じボリュームを使うこのコマンドに限り有効。既存生成元や別プロセスとの併用は避ける。途中停止でロックが残った場合は、処理終了とDB状態を運用担当が確認してから取り除く。過去日の訂正は既存生成元・承認済みの別手順で行う。補完量と実行タイミングは楽天の制限と費用確認後に決める。
- 定期実行を承認する場合は、別サーバーを作らず、既存のストレージと同じ実行環境から単一のジョブとして起動する。承認済み共有ストレージへのアクセス手段がなければ有効化しない。Windows側は起動中だけ60分ごとに専用APIを確認する。同期ジョブ停止時はジョブ呼び出しを先に停止し、運用担当が専用経路を無効化する。旧版の復旧は直前の正常デプロイを用い、SQLiteファイルと共有認証を保全する。

### 実数照合の条件と方法

楽天の[出店プランと費用](https://www.rakuten.co.jp/ec/plan/)および[R-Karteの売上分析](https://www.rakuten.co.jp/ec/environment/service/analysis/)を確認。個別のAPI契約、増分料金、店舗ごとのAPI権限・取得制限、認証後のAPI仕様は確認できていない。会社運用担当が[店舗向けRMS WEB SERVICE](https://webservice.rms.rakuten.co.jp/)にある利用設定・仕様と店舗契約を照合し、費用なしと会社の許可範囲を確認した段階でのみ実売上を取得する。

同一店舗・同一JST閉日・同一締め時点で、RMSの確定日別売上と、受注APIの状態100〜700の totalPrice 合計を別系列で突き合わせる。前日値を照合してから、月初から前日までの日別を比較し、欠損がない月だけ累計差を確認する。現行APIは月初に前月末のみを返す。税込・送料・ショップ負担と楽天負担の割引・ポイント・キャンセル・返品の差異を楽天の公式仕様と確定レポート上で確認する。実数と資格情報は会社承認済みの領域に留める。

### Linuxの検証結果
同期実装コミット 49f88afd3bf6 を GitHub Actions の標準 Ubuntu ランナーと Node 22 で検証。依存関係の導入、型検査、ビルド、売上関連62件、既存回帰633件がすべて成功。Windowsで失敗した6件を含む商品名予約11件も合格。[実行記録](https://github.com/bianyaa-ai/rakuten-rms-mcp-remote/actions/runs/51515605697)

### RMSアプリとの対応と会社内照合

IWISS TOOLs 楽天市場店はRMS WEB SERVICE申込済み。楽天公式のサービス一覧では無料と案内。店舗担当者が Contents-MCP の rpay.order.searchOrder と rpay.order.getOrder が利用中であることを確認した。本番MCPの contents_health と Railway の変数名から、会社サーバーに楽天API用の2変数が設定済みであることを確認。稼働ソースではコンテンツと受注で共用される。認証情報の設定元となるRMSアプリ名は、変数名とヘルスチェックからは確認できない。会社の既存の資格情報台帳または反映記録で、対象サービス・本番環境・店舗・RMSアプリの対応を確認する。結果としてアプリ名と一致・不一致だけを共有し、値・末尾・画面キャプチャは共有しない。台帳確認が済むまでは受注APIによる実売上取得を保留する。

公式 getOrder 仕様では受注管理の総合計（税込）は totalPrice から couponAllTotalPrice を引き、deliveryPrice・paymentCharge・additionalFeeOccurAmountToUser を加算する。既存分析は totalPrice を合算する。R-Karte の売上定義と確定時点を確認してから照合する。定義が違う場合は両系列を保持する。
[公式 searchOrder](https://webservice.rms.rakuten.co.jp/merchant-portal/view/ja/common/1-1_service_index/rakutenpayorderapi/searchorder) · [公式 getOrder](https://webservice.rms.rakuten.co.jp/merchant-portal/view/ja/common/1-1_service_index/rakutenpayorderapi/getorder)

承認済みの会社端末で、同一店舗・JST・同一締め時点の集計だけを用意する。それぞれのJSONは shop を IWISS TOOLS、timezone を Asia/Tokyo、source を RMS側は rms-final、分析側は rms-analytics-closed-v1 とし、rows は date と整数円の revenue のみに正規化する。金額の出所、集計定義、締め時点は会社内の検証記録に残す。月初から比較日までを渡し、売上が確認できなかった日には行を作らない。node scripts/compare-dashboard-sales.mjs RMS側.json 分析側.json YYYY-MM-DD は最終日と日別差額、両者の期間累計を表示する。差額は分析側からRMS側を引いた値。未取得日は null で扱い、欠損のある系列の累計と差額も未取得とする。出力はローカルで確認し、認証情報や注文データを入力しない。

### 初期化・訂正の準備

- 既存接続では本番設定の有無と /data のマウントまで確認できる。DBの実在・期間・最終同期と、設定元RMSアプリの対応は未確定。未確認のDBを空DB扱いせず、実データ取得と本番初期化は保留。
- DBがないことを確認して承認を受けた場合に限り、既存ボリュームで node dist/dashboard-sales-sync-cli.js --initialize を一度実行。同期の有効化設定と正規の店舗・パス指定が必要。空ディレクトリだけを受け付け、既存ファイルがあれば停止。楽天への接続なし。メタデータ確認スクリプトでスキーマと対象パスを確認してから、承認済みの同期手順に従う。
- 通常同期は欠損日を優先。承認済みの訂正日は node dist/dashboard-sales-sync-cli.js --correct YYYY-MM-DD を使用。直近60閉日のうち1日を再取得し、通常同期と同じ排他・60分間隔制限を適用。完全性を検証してから集計を置き換える。返品・減額がRMSの状態や金額に反映される時点は実数で確認する。訂正日の自動選定や本番の定期実行は未設定。
- 復旧時は同期呼び出しと専用APIを停止し、会社側の正常版に戻す。初期化中断・残留ロックは既存処理の終了と保存先の実体を確認して扱う。SQLiteを先に保全し、復元による上書きは運用承認後。ローカルでは型検査・ビルド、架空の全額キャンセルによる訂正、障害時の集計保持、初期化コマンドの既定無効を確認。

### 依存関係の監査

2026-12-24、npm audit --omit=dev の指摘10件（Critical 1件を含む）を、既存バージョン範囲のロックファイル更新で解消し、再監査は0件。開発時のみの依存関係にはVitest系の3件が残る。修正候補はメジャー更新を伴うため、この変更では強制更新を行っていない。

### 限定接続テストとR-Karte照合（2026-12-24）

- 既存の楽天MCPの日別集計を1回取得し、R-Karteの日別売上と売上件数をJST 12月1日から23日まで比較。両経路に全日分の行があり、日別件数は全日一致。R-Karteの日別売上の合計は店舗カルテの期間累計と一致。社内SQLiteの独立照合は未実施。対象期間にゼロ日・欠損日はなく、区別は合成データの検証による。
- MCPの totalPrice 合算から店舗負担クーポンのみを控除する式は期間全体では不一致。楽天負担クーポン・ポイントは既存レポートから独立して確認できず、残差の内訳は未確定。送料は今回の集計では全日ゼロのため、送料ありの場合の扱いを実証できない。キャンセル・返品の遡及差は実数で未確認。既存表示式は変更せず、確定値として取り込まない。実金額、個別の日別表、資格情報はGitに保存しない。
- 接続済みRailwayの本番では売上専用設定の変数名が見つからず、承認済みの別の接続先と専用資格情報も未確認。実売上の取得は既存MCP、専用認証の検証は隔離環境の架空データと分けて実施。次は会社の承認済み集計から不足内訳を確認し、確定した集計を用いる専用HTTPS経路を承認済みの検証環境へ用意する。Windowsは専用認証の相互拒否確認後にDPAPIで設定し、手動更新とキャッシュ保持を確認してから本番定期化を判断する。

### R-Karteの日次店舗CSV

公式画面と列定義を確認。ダウンロード画面の個人情報注意表示を踏まえ、会社側で集計専用原本と保存先を確認するまで実ファイル取得は保留。承認済みの無人取得経路は未確認。既存の日別照合表を楽天負担クーポン列と比較する。受注APIの再取得は行わない。

- 会社の既存領域に、入力CSVと出力JSONの保存先を用意する。Git・外部同期の対象外。DASHBOARD_SALES_DEFINITION_ID は rms-rkarte-closed-v1、DASHBOARD_SALES_SNAPSHOT_PATH は例として /data/dashboard-sales/r-karte.json。受注DBは使用しない。
- 直近60閉日（JST前日まで）の店舗データCSVを取得。UTF-8またはShift_JIS、想定列は日付（日付・年月日・日）、売上金額、売上件数。会社側で実際のファイル形式を確認後、node dist/dashboard-sales-rkarte-cli.js <CSVパス> <取得日時ISO8601> を実行。コピー・再取込の時刻で元の取得日時を付け替えない。欠損・重複・空欄・古い版は拒否。明示ゼロを保持し、60日分を排他・原子的に更新する。APIは当月の閉日分のみを返す。
- CSVの指定フォルダー保存を起点にする場合は、承認済みのファイル監視やジョブから、コピー完了後と元の取得時刻が確認できたファイルをこのコマンドに渡す。監視や定期実行は未登録。
- 承認後に専用トークンのダイジェストと有効化を設定し、専用HTTPS GETと既存MCPで相互拒否を確認。Windows側は同じ定義とDPAPIの専用資格情報を使用。障害時は専用経路を停止し、前回正常の集計と旧版を保全する。
