# 店舗別ポイント変倍（読み取り・計画検証）
実機で独自キャンペーンの2～20倍、開始毎時00:00、終了毎時59:59、月日・時選択（年なし）を確認。実際の登録・取消ボタン操作はしていない。
2026-12-23 楽天API窓口回答：店舗別ポイント変倍の公式APIなし。画面自動読み取りの可否はRMSコールセンター確認待ち。楽天公式ヘルプはRMS WEB API窓口を案内：https://webservice.faq.rakuten.net/hc/ja/articles/37599235125913
## ツール
- rms_point_health / rms_point_list_reservations / rms_point_get_detail
- rms_point_preview / rms_point_preview_batch: 入力と計画内重複のみ検証。実予約の重複とは別。
- rms_point_verify: 名称・倍率・月日時の部分照合。年未確認の場合、完全照合とは表示しない。
## 独立したWorker（初期状態は無効）
既存RPP Workerは無変更。専用のChrome起動・独立したポーリング・専用トークンを使用。RPPの停止・起動待ち不要。既存RMSアカウントとRailwayサービス、/dataを再利用。
公式の許可確認後のみ有効化。RailwayとPCにPOINT_READ_APPROVED=1（明示的な許可確認後のみ）、POINT_READ_ENABLED=1、POINT_SHOP、専用の32文字以上のランダムPOINT_BRIDGE_TOKENを設定し、PCにPOINT_BRIDGE_URL（既存HTTPS origin）を設定。トークンはチャットやログに出さない。PCの更新はnpm ci、npm run build後、node dist/store-point/windows-point-worker.js。既存RPPとは別に起動し、通常のRMS認証を行う。
保存先 /data/store-point/last-read.json。読み取り結果と時刻のみ。接続失敗・不一致は停止し、無制限再試行しない。
## 未対応
現在倍率の確定、実予約全件の年・期間確定、重複・受付条件照合、予約登録・変更・取消、終了・復帰確認。書込み経路なし。本番書込みは明示承認と楽天仕様・許可の確認後に実装・検証。

## 毎朝診断（オフライン、読み取り専用）
`rms_point_audit_snapshot` は取得済みの一覧・詳細・予定・商品名を監査する純粋な処理。楽天・ネットワークにアクセスしない。`observedAt` は証拠取得のJST日時、10分超または未来は不明。`completeOwnCampaigns` は自店舗独自キャンペーンの全件・対象範囲を確認した場合のみtrue。`confirmed` の年付き期間と登録/取消状態は明示的な画面証拠からのみ指定（推定禁止）。現行画面の年月日年欠落・状態クラス未解読なら指定せずunknown。公式未申込・商品別は別扱い。現在倍率はスナップショット時点のみ、独自キャンペーンなしでもP1とは断定しない。商品名冒頭の明示的な店舗P倍率のみ比較し、最大・エントリー等は不明。診断結果がunknownなら手動確認を促す。取得・診断は許可確認後に既存ツールと連携し、登録・変更・取消は禁止。
本番適用前：RMSコールセンターの読み取り許可、年と状態の実機証拠、Windows側の正規ログイン、読み取りだけの実機試験、既存機能の回帰試験を確認する。Workerのhealthはトークンの存在条件のみを表示し、RMS認証有効性は保証しない。
