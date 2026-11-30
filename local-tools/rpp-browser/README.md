# RPP local helper (read-only, local only)

Runs on the operator's own PC. **Not deployed to Railway** (the Dockerfile copies `src/` only) and not a root dependency.
Playwright is an optional local dependency of this directory only.

## Two ways to get the five files

1. **Offline manifest (no browser, works today).** Download the five files by hand, then:
   `npx tsx cli.ts --manifest ./manifest.json --out ./rpp-downloads`
   ```json
   { "reportPeriod": {"start": "2026-11-01", "end": "2026-11-28"},
     "files": { "item_report": "a.zip", "keyword_report": "b.zip", "item_settings": "c.zip",
                "keyword_settings": "d.zip", "exclusion_list": "e.zip" } }
   ```
   Paths are relative to the manifest and may not leave its folder. ZIP or bare CP932 CSV is accepted. Every file is checked
   (kind, headers, report period, row count); nothing is written unless all pass. The decoded UTF-8 CSVs are saved as
   `<kind>.csv` for `rpp_csv_analyze` / `rpp_settings_reconcile`. Any subset is allowed; missing kinds are listed.

2. **Download-history page (browser; the operator reports a successful item_report download on Windows, the other four files are not yet confirmed live).** No selector configuration. On
   `https://ad.rms.rakuten.co.jp/rpp/download` it finds, by rendered text only:
   - the one table whose headers are `ダウンロード日時 / ステータス / ダウンロード / メニュー / ダウンロード名 / 検索条件 (集計期間 / 開始 / 終了)`;
   - the store button (`<店舗名>様`) and no other store shown;
   - per file the single row with the exact メニュー + ダウンロード名, status `完了`, inside your time window, and for reports
     `全期間で表示` plus your exact start/end (settings rows must show `-`);
   - inside that row exactly one visible, enabled button/link whose accessible name is `ダウンロード`.

   Anything else (stale or duplicate rows, hidden/disabled/missing control, wrong store, login/MFA/captcha page, wrong page,
   unknown layout) stops **before any click**; a later failure stops with earlier verified files kept. No retries.
   ```
   npx tsx cli.ts --shop "<store name as shown>" --period 2026-11-01:2026-11-28 --max-age-minutes 120 \
     [--not-before 2026-11-29T09:00:00+09:00] [--not-after ...] [--kinds item_report,...] \
     [--inventory-only] --out ./rpp-downloads --i-confirm-terms-checked
   ```
   `--inventory-only` reads the page and lists candidates per file with the reason each was rejected; it clicks nothing.
   A time window (`--max-age-minutes` up to 4320, the page keeps records 72 hours, and/or `--not-before`) is required
   for every kind that has no exact timestamp (below). Timestamps on the page are assumed JST.

### Batch of several files: one browser, one login, exact history rows (Windows PowerShell)

Use this when the history has several rows for the same file (duplicates, different times). Per file you give the **exact
`ダウンロード日時` shown on the page** (JST, `YYYY-MM-DD HH:MM:SS`); only that row can be picked. It must still be 完了, within 72 hours,
the right store, and for reports the exact period. If any requested file is missing, duplicated or ambiguous, **nothing is clicked**.

- The browser is launched once, the operator is asked once, the files are downloaded one after another (each row is re-checked just before its click),
  and the browser is closed once. After the confirmation the page is not navigated again.
- `--navigation manual` (recommended): the tool never opens a page. Log in to RMS yourself, go through the main menu to RPP and the
  download history (`/rpp/download`), leave exactly that one tab open, then answer `y` once. The unique `/rpp/download` tab in the same
  browser window is used; none or several tabs stops the run. (A fresh direct entry to `/rpp/download` was observed to show an RMS `system_error`.)
- Use a **new `--out` directory every run**; the tool refuses to overwrite an existing `<kind>.csv` so old data is never mixed in.
- `--analyze` analyzes the two report types separately (item and keyword are never summed).
- Add `--i-confirm-terms-checked` only after you have verified that Rakuten's terms/permission allow this. It is never read from a file.

All five (edit `batch.example.json`, whose rows are the five observed 2026-11-29 JST rows; flags override the file):
```powershell
npx tsx cli.ts --config .\batch.example.json --i-confirm-terms-checked
```
Only the remaining four (item_report already saved), one line, new folder:
```powershell
npx tsx cli.ts --shop "IWISS TOOLs 楽天市場店" --period 2026-11-01:2026-11-28 --navigation manual --analyze --out rpp-2026-11-29-b --at "keyword_report=2026-11-29 21:37:48" --at "item_settings=2026-11-29 21:46:45" --at "keyword_settings=2026-11-29 09:30:31" --at "exclusion_list=2026-11-29 21:41:05" --i-confirm-terms-checked
```
`--kinds` defaults to the kinds that have `--at`. Add `--inventory-only` to list candidates without clicking. Records expire on the page after 72 hours
(the `keyword_settings` row of 2026-11-29 09:30:31 is gone after 2026-12-02 09:30 JST); then request the export again and use the new timestamp.

Setup for the browser mode: `npm install` here, `npx playwright-core install chromium`. A dedicated local profile is used; log in
yourself when prompted. No credentials, cookies or storage are read, printed or exported; no debugging port is opened; MFA/captcha are never bypassed.
Confirm Rakuten's terms and permission for automated access first (`--i-confirm-terms-checked`).

## Actual limitations

- The matching rules come from text the operator saw. The real element type of the download control, the DOM structure of the table
  (the header and body must be in one `table` / `role=table` / `role=grid`), and pagination are unverified; more than the visible page of history is not read.
- Which exact rows to trust is decided by your window and period; the downloaded file's own period is checked again afterwards.
- `workflow.ts` + `selectors.template.json` are the earlier selector-based variant (all selectors `null`); the CLI no longer uses them.

## オンデマンド操作の模擬検証

`report-job.ts` は模擬アダプターで、指定店舗・レポート種別・期間の出力を要求し、受付番号で再開します。
完了した同一出力だけをダウンロードし、ZIPまたはCSVを既存の取込処理で照合します。
解析に成功したUTF-8 CSVを保存します。実画面での自動生成部分は未接続です。

`upload-fixture.ts` はCP932の模擬ファイルを読み、プレビューした全行と一致した場合だけ模擬状態へ反映します。
期待値の照合、操作ログ、再送防止は既存の `rehearsal.ts` を通ります。
削除行の値はテスト用の仮定です。楽天のアップロード用ファイルとして使用しないでください。

### 手動で出力したレポートを取り込み、そのまま分析する

RMSのパフォーマンスレポートで「商品別」または「キーワード別」と「全期間で表示」を選び、集計期間を1ヶ月以内に設定して検索します。
検索後、対応する全件レポートのダウンロードを1回要求し、履歴で店舗、期間、出力時刻と完了状態を照合して保存します。
保存したCSV・ZIPをマニフェストに追加し、次を実行します。

```bash
node --import tsx cli.ts --manifest ./manifest.json --out ./rpp-downloads --analyze
```

UTF-8 CSVを保存し、レポート種別ごとにクリック数、広告費、平均CPC、12時間・720時間の売上とROASをJSONで返します。
720時間以内の売上は後から増えることがあります。商品別とキーワード別の集計は別々に評価します。
