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

### Fresh exports: you request them by hand, the tool finds the new rows (no timestamps to type)

**Live result (operator report, 2026-11-30 JST):** `--fresh-exports` on Windows recorded a baseline of 11 history rows; the five exports were requested by hand exactly once
(item report 14:32:05, keyword report 14:35:13, item settings 14:37:00, keyword settings 14:37:02, exclusion list 14:37:12); one session downloaded all five CSVs and analyzed the
reports (folder `rpp-2026-11-30-fresh`). This is the operator's observation, not something the tool or the agent verified independently.

**R-Login start page.** In `--fresh-exports`, `--inspect-report-form` and manual-navigation batch runs, the browser opens the official R-Login page
(`https://glogin.rms.rakuten.co.jp/`) once at launch, only after `--i-confirm-terms-checked` and after the run's validation passed. Nothing is filled in, RPP is not entered directly,
and the page is not opened again after you confirm. Invalid runs, `--inventory-only` and `--navigation direct` do not open it; `--no-open-login` keeps the blank start page.

Opt-in `--fresh-exports`. **The tool never opens, fills or submits a report-generation form** (Rakuten's permission for automated generation is not
established and the form's DOM is not known). You request each export yourself through the normal RMS screens; the tool only reads the history.

1. Log in yourself, open the download history (`/rpp/download`, the only tab), answer `y` once. The history rows that exist now are recorded as the baseline
   (including rows still pending; a pending baseline row that completes later is still an old row).
2. In RMS, request the exports one at a time (`--period` is the report period you pick there). When all are 完了, return to the same history tab,
   reload it, and answer `y` a second time. There is no second login and no navigation by the tool.
3. For each kind exactly ONE row must be new (not in the baseline), 完了, the exact period (settings kinds: no period), and inside the run window
   (baseline time minus 5 min up to the second confirmation plus 5 min; at most `--max-run-minutes`, default 120, max 180). Anything else stops with
   **no click**: none or several new rows, a new row not ready yet, wrong store or period, a visible enabled next-page control (possible pagination),
   a row dated in the future (clock mismatch), an identical row that was already in the baseline. There is no "latest row" fallback, no polling, no retry.
   If a row is not ready, wait, then recover with `--at "kind=YYYY-MM-DD HH:MM:SS"` (batch mode above).
4. Downloads are sequential, each row is re-checked just before its click against the same baseline, and a failure stops the run and keeps earlier files.

`--fresh-exports` cannot be combined with `--at`, timestamps in a config, `--max-age-minutes/--not-before/--not-after`, `--navigation direct` or `--inventory-only`.
Row identity is timestamp + menu + name + period columns (no status). Timestamps are assumed JST.

All five, explicit period, new folder:
```powershell
npx tsx cli.ts --fresh-exports --shop "IWISS TOOLs 楽天市場店" --period 2026-11-01:2026-11-29 --analyze --out rpp-2026-11-30-fresh --i-confirm-terms-checked
```
Subset: add `--kinds item_report,keyword_report`.

### Mock-only five-export sequence (`export-sequence.ts`, not wired to any browser)

A pure planner plus rehearsal that fixes, with the exact visible labels from the operator's screenshots, what a future automation would have to check before any submit:
`/rpp/reports` with 集計単位 商品別 or キーワード別, 集計期間 全期間で表示 with both date boxes, 全てを選択, この条件で検索, then 全商品レポートダウンロード / 全キーワードレポートダウンロード;
`/rpp/items`: 登録済み商品全件ダウンロード, 手動登録済みキーワード全件ダウンロード; `/rpp/exclude`: 全除外商品ダウンロード. Before each submit it verifies the page, the exact store, that each control exists exactly once and is visible and enabled,
and reads the form back; it stops on anything unknown, ambiguous or unclear and never repeats a submit. It runs only against a test mock (`mockOnly`); **there is no live implementation and none will be added** until
the `--inspect-report-form` output and Rakuten's permission for automated generation exist. Still unknown: real selectors and roles, the date-box format, what 全てを選択 and the 12時間/720時間 options select, and whether the settings downloads also open the history.

### Read-only form inspection (`--inspect-report-form`)

Collects **sanitized static evidence only** about the screens `/rpp/reports` (and optionally `/rpp/items`, `/rpp/exclude`) so that a later, separate change could be
designed from real UI facts: control tag, type, role, a label, visible/enabled, and the option labels of drop-downs. Never collected: input values, option values,
link targets, HTML, cookies, storage, tokens, URLs with a query; password/hidden/file inputs are skipped; emails and digit runs of 6+ are redacted.
The tool clicks and types nothing and does not navigate: open each page yourself (one tab per page), answer `y` per page. Store is verified exactly first.
Prompts are in plain Japanese: `【1/3】` レポート → `【2/3】` 商品・キーワード設定 → `【3/3】` 除外商品, same browser, one tab per screen, `y` + Enter each time.
Output: `form-reports.json`, `form-items.json`, `form-exclude.json` in the new `--out` folder (never overwritten). Review the files before sharing them. Not verified against the live page.
```powershell
npx tsx cli.ts --inspect-report-form --inspect-pages reports,items,exclude --shop "IWISS TOOLs 楽天市場店" --out rpp-form-2026-11-30 --i-confirm-terms-checked
```

Setup for the browser mode: `npm install` here, `npx playwright-core install chromium`. A dedicated local profile is used; log in
yourself when prompted. No credentials, cookies or storage are read, printed or exported; no debugging port is opened; MFA/captcha are never bypassed.
Confirm Rakuten's terms and permission for automated access first (`--i-confirm-terms-checked`).

## Actual limitations

- Fresh-exports and the form inspector are **not verified live**. Automatic report generation is **not implemented**: it needs Rakuten's permission for automated
  generation and the real, authenticated DOM of the report form (the `--inspect-report-form` output is the missing evidence).
- Pagination is only detected through a visible enabled next-page control; history rows expire after 72 hours; times are assumed JST.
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

### クラウド保存（開発・検証段階）

5種の履歴ダウンロードがすべて成功し、対象期間と履歴日時が確認できた場合、
同じ出力先に `capture-manifest.json` が生成されます（アップロードは行いません）。
既存の検証済みUTF-8 CSVを利用するため再取得は不要です。部分取得・履歴一覧だけ・オフラインマニフェストからは自動生成しません。

```powershell
npx tsx snapshot-upload.ts --dry-run ./rpp-2026-11-30-fresh/capture-manifest.json
```

本番反映と専用アップロードトークンの設定が完了した場合のみ、同じコマンドの
`--send` で保存します。トークンは環境変数 `RPP_SNAPSHOT_INGEST_TOKEN` に安全に設定し、
ファイルやチャットには記載しないでください。RMS広告設定は変更しません。
送信失敗時には結果を確認するまで自動再送しません。
