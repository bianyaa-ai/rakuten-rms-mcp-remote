# RPP取得と転送の検証手順

## Windows

1. 検証ブランチでリポジトリ直下と local-tools/rpp-browser のロック済み依存関係を用意し、既存手順で Playwright の Chromium を用意する。
2. RMSの利用規約と、対象店舗の履歴の機械取得・Railwayへの転送の許可範囲を確認する。RMSへの認証は公式の画面で担当者が行う。取り込み専用トークンは既存の安全な入力・配布手順を使い、実行プロセスの RPP_SNAPSHOT_INGEST_TOKEN に渡す。コマンド引数、履歴、平文ファイルに記録しない。
3. local-tools/rpp-browser で npm start に下記の引数を渡す。履歴画面を開き、指示に従って5種類をRMSで生成し、すべて完了した履歴を確認する。

```powershell
npm start -- --fresh-exports --shop "IWISS TOOLs 楽天市場店" --period-preset month-to-date --upload-snapshot --i-confirm-terms-checked
```

前月は previous-month、任意期間は --period YYYY-MM-DD:YYYY-MM-DD を使う。月初1日の当月プリセットは対象日がないため停止する。履歴の日付を確定できる場合は、既存の --at を5種類すべて指定する方法も利用できる。生成画面の操作は手動で行う。ブラウザーは既存のRPP履歴ヘルパーの専用プロファイルを使用し、予算Workerのブラウザーとは別プロセスで動作する。

アップロードモードでは検証済みCSVをメモリーに保持し、5種類そろってから一括送信する。失敗時は理由と日時を控え、MCPの取得状況を確認する。応答が途切れた場合は、生成を繰り返す前に保存済みの期間と出力日時を確認する。同じ履歴のファイルはサーバーの既存重複検知が働く。PC停止中は新規取得ができず、保存済みデータはMCPから参照できる。

予算Workerを更新する場合はビルド後、従来と同じログイン手順で一つ起動する。一時的なポーリング失敗は最大5回再接続する。認証拒否や結果の応答失敗で停止した場合は、設定とRMS画面を確認する。自動起動と定期実行は初回確認後の別作業とする。

## Railway

既存サービス rakuten-rms-mcp-remote の /data に容量500 MBのボリュームが接続されている。承認後、サービスが1レプリカで動作し、RPP_SNAPSHOT_ENABLED=1、RPP_SNAPSHOT_SHOP がRMS画面の確認済み店舗名、RPP_SNAPSHOT_INGEST_TOKEN がWindows側と一致していることを管理画面で確認する。既存の予算連携トークンとは別の取り込み専用トークンを使う。

保存先は /data/rpp/snapshots。既存の上限である32件または64 MiBに達すると新規取り込みは停止する。実運用を始める前にバックアップと保持方針を決める。確認済みの実データを1セット送信し、rpp_data_status と完全一致期間の rpp_get_summary で店舗・期間・取得時刻・件数を照合する。
