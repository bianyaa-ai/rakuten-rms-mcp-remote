# Windows RPP budget bridge (opt-in)
The worker connects outbound to the MCP host; RMS login and cookies remain on Windows. No incoming PC port.
Deploy only after reviewing tests. Configure host RPP_BUDGET_ENABLED=1, RPP_BUDGET_SHOP, RPP_BUDGET_MAX_YEN and a dedicated random RPP_BUDGET_BRIDGE_TOKEN (at least 32 characters, never commit). Single host replica required.
On Windows, in the updated repo: npm ci; npm run build. Set these environment variables in PowerShell:
- RPP_BRIDGE_URL: HTTPS origin of deployed MCP
- RPP_BUDGET_BRIDGE_TOKEN: same dedicated token, private
- RPP_BUDGET_SHOP: IWISS TOOLs 楽天市場店
- RPP_BUDGET_CAMPAIGN_ID: 365181
- RPP_BUDGET_MAX_YEN: agreed ceiling
Run: node dist/rpp/windows-budget-worker.js
Log in manually in the launched Chrome window, navigate to RPP campaign page, return to console and press Enter.
Initial read is printed. Leave PC and process running. No credentials are sent to the MCP host. The worker only polls for a single command and reports results.
Read-only by default; RPP_BUDGET_ALLOW_WRITE=1 additionally enables changes when an exact amount and explicit confirmation are supplied to MCP. Enable only after verifying the read and permission to automate. No automatic retry. A failed or timed-out command must be inspected in RMS before any repeat.

## ログオン起動の準備

更新した同一リポジトリでビルドする。既存の予算Workerを終了した後、同じWindowsユーザーで local-tools/rpp-browser/start-budget-worker.ps1 -SetBridgeToken を一度だけ実行し、既存の予算ブリッジトークンをマスク入力する。Windowsのユーザー別DPAPIで保護されたファイルはローカルの LocalAppData/IWISS-RPP に保存される。CSV取り込み専用トークンとは別の値を使う。

テスト起動は同スクリプトに -BridgeUrl、-Shop、-CampaignId、-MaxYen を渡す。画面では公式ログインを手動で済ませ、対象のキャンペーンタブを1枚だけ開く。Enter入力は不要。RMS画面の遷移でログインが要求された場合は同じ画面で再認証する。Workerはこの起動経路で読み取り専用となり、同じWindowsユーザーによるスクリプトの重複起動は抑止される。状態遷移は budget-worker.log とサーバーの最終ポーリングで確認できる。最終ポーリングはRailway側到達の記録であり、キャンペーン画面の表示と予算読み取りの成否は個別に確認する。

承認後のタスク登録では、Windowsタスクスケジューラで同じユーザーのログオン時に起動し、「ユーザーがログオンしているときのみ実行」を選ぶ。アクションには PowerShell の -NoProfile -WindowStyle Hidden -File と上記起動スクリプト、非機密の引数を指定する。Chromeは手動認証用に表示される。タスク設定は新しいインスタンスを起動しない設定とし、重複する従来の起動経路を停止する。手動動作確認時は Ctrl+C で終了し、ログオン起動時はタスクの終了とChromeの終了を確認してから再起動する。連続失敗時の扱いはローカルログで確認する。

予算WorkerとCSV履歴ヘルパーのブラウザープロファイルは別のまま。同じプロファイルを並行起動するとロック競合や他方のウィンドウ終了が起きるため、Cookieのコピーや外部送信は行わない。
