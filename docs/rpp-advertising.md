# RPP 広告サポート（フェーズ1: 読み取り専用分析）

ブランチ: `feature/rpp-advertising`。このフェーズでは **楽天への書き込みも、RPP 向けの楽天API呼び出しも一切ありません**。

## 1. 公式API 対応表

調査方法と限界: RMS WEB SERVICE の API 仕様ページ
(`https://webservice.rms.rakuten.co.jp/merchant-portal/`、`/merchant-portal/api-list`) は
RMS ログインが必要で、未ログインでは「認証エラー」ページにリダイレクトされ内容を確認できませんでした。
公開されている楽天ウェブサービス ヘルプ
(<https://webservice.faq.rakuten.net/hc/ja/articles/25589968289689>、
<https://webservice.faq.rakuten.net/hc/ja/articles/37599235125913>) は、
楽天ウェブサービスの公開APIはアフィリエイト向けで受注・在庫等のAPIは無く、店舗向けAPI（RMS WEB SERVICE）は
RMS メインメニュー > 店舗様向け情報・サービス > WEB APIサービス から案内される、と説明しているのみで、
**RPP 広告に関する記述は見つかりませんでした**（同ヘルプ内の「RPP」「広告」検索は 0 件）。
したがって下表の「公式公開API」は、**確認できた範囲では存在を示す根拠なし = 未確認** です。
「無い」と断定するものでもありません。RMS ログイン後の API 一覧での確認が必要です。

**公式FAQによる確認（ユーザー提供・独立再確認なし）**: RMS WEB SERVICE 加盟店向けFAQ Q-6 / Q-7
（<https://webservice.rms.rakuten.co.jp/merchant-portal/view/ja/merchant-portal/inquiry_list#q-1-6>）の
スクリーンショットをユーザーが提供し、**RMS WEB SERVICE は広告（RPP）および R-Karte のAPIを提供していない**と
記載されていることを確認済みです。このページはRMSログインが必要なため、こちらで独立に再確認したものではなく、
ユーザー確認に基づく記載です。これにより、下表の「公式公開API」は RPP について「提供なし（FAQ記載・ユーザー確認）」を
前提とします。RPP の取得・変更は画面/CSVが唯一の公式経路で、**APIは実装しません**。

| 機能 | a) 公式公開API（第三者連携） | b) RMS 画面 / CSV のみ | c) このリポジトリに既存 |
|---|---|---|---|
| キャンペーン予算の参照・変更 | 未確認（エンドポイント名不明） | RMS 画面（RPP）で設定 | なし |
| キャンペーン/商品/キーワード別レポート | 未確認 | RMS の RPP 画面から CSV 出力（出力可否・列名は未確認） | なし。**CSV 貼り付け分析 `rpp_csv_analyze` を追加** |
| CPC（入札単価）の参照・変更 | 未確認 | RMS 画面で設定 | なし |
| 商品アクセス / CVR | 未確認 | RPP レポート CSV（列は未確認） | 広告単位は無し。`rms_*` の売上系は広告別ではない |
| 広告 ON/OFF | 未確認 | RMS 画面で設定 | なし |

既存コードが使う公式 RMS API（RPP 以外・参考）: `/es/2.0/order/*`、`/es/2.0/purchaseItem/*`、`/es/2.0/items/*`、
`/es/2.1/inventories/*`、`/es/1.0/inquirymng-api`、`/es/1.0/shop-page/*`（コンテンツ）、R-Cabinet。いずれも RPP とは無関係です。

**RPP 用エンドポイント名は推測・創作していません。** 非公開（画面が内部で使う）エンドポイントのスクレイピングや
リバースエンジニアリングも行いません。

## 2. 実装済み（読み取り専用・ローカル計算のみ）

| ツール | 内容 |
|---|---|
| `rpp_capabilities` | 上記の対応状況、CSV標準列、未実装の書き込みツール一覧を返す |
| `rpp_csv_analyze` | ユーザーが渡した RPP レポート CSV 本文を `campaign`/`item`/`keyword` 単位で集計。CTR・平均CPC・CVR・ROAS・商品アクセスあたりCVR、フラグ（`NO_CONVERSION_WASTE` / `LOW_ROAS` / `SCALE_CANDIDATE`）を返す |
| `rpp_settings_reconcile` | 現在の設定CSV3種の突き合わせ・除外状態・過去実績との結合（3b参照） |
| `rpp_change_preview` | 変更案の現在値照合・重複/競合検出・下書き行（アップロードファイルなし。3b参照） |
| `rpp_change_csv_draft` | **未検証**の候補CSV（n/u/d）を操作種別ごとに生成。曖昧な操作があれば全体をfail closed（3d参照） |

- どちらも `readOnlyHint: true`、`openWorldHint: false`。`fetch` を使わず、環境変数の認証情報も読みません。
- 既存の取り込みパターン: このリポジトリにファイル取り込み機構はなく、ローカル検証ツール（`contents_widget_validate` 等）が
  入力をその場で受け取って計算する方式です。同じ方式で CSV 本文を `csvText` 引数で受けます（上限 2,000,000 文字 / 20,000 行）。
- フラグは人が判断するための候補で、入札や ON/OFF を変更しません。

### CSV スキーマ（このリポジトリの標準列。楽天の出力ヘッダーではない）

楽天の RPP CSV の実際のヘッダー名は未確認のため、推測していません。`columnMap` で「標準名 → CSV のヘッダー名」を指定します。

`columnMap` の仕様:

- 省略可能。省略すると、標準名と同じ英語ヘッダー（`keyword,clicks,cost,...`）の CSV として読みます。
- 10 個の標準名はすべて任意で、**変えたい列だけ**指定できます（部分指定）。指定しなかったキーは標準名と同じ列名を探します。
- 標準名以外のキーはエラー（`tools/call` が引数検証で拒否）。値は前後の空白を除いた 1〜200 文字の文字列で、空文字・数値・配列は拒否します。
- 必須列（`groupBy` で選んだ列、`clicks`、`cost`）が CSV に見つからない場合は、探した列名と指定すべき `columnMap` の形をエラーに含めて返します。

最小の呼び出し例（キーワード別、必要なキーだけ）:

```json
{
  "name": "rpp_csv_analyze",
  "arguments": {
    "csvText": "検索ワード,クリック,費用,注文,売上\nshoes,30,\"¥3,000\",2,\"¥15,000\"",
    "groupBy": "keyword",
    "targetRoasPercent": 400,
    "columnMap": {
      "keyword": "検索ワード", "clicks": "クリック", "cost": "費用",
      "orders": "注文", "sales": "売上"
    }
  }
}
```

英語の標準ヘッダー（`keyword,clicks,cost,orders,sales`）の CSV なら `columnMap` は不要です。

| 標準名 | 必須 | 意味 |
|---|---|---|
| `campaign` / `item` / `keyword` | `groupBy` で選んだ1つ | 集計キー |
| `clicks` | 必須 | クリック数 |
| `cost` | 必須 | 広告費（円） |
| `impressions` | 任意 | 表示回数（CTR 用） |
| `orders` | 任意 | 注文（CV）数 |
| `sales` | 任意 | 売上（円）。ROAS = sales / cost |
| `itemViews` | 任意 | 商品ページアクセス（`orders/itemViews` を算出） |
| `cpcBid` | 任意 | 入札単価。グループ内の最大値を表示 |

数値は `¥1,234`、`1,234`、全角数字、`12.5%` を受理。`-` と空欄は未提供（null）で、0 とは扱いません。
CVR = orders / clicks（0〜1）。ROAS%は sales / cost × 100。目標ROAS（`targetRoasPercent`）を渡さない場合 `LOW_ROAS`/`SCALE_CANDIDATE` は判定しません。

## 2b. RMS 出力の RPP レポート CSV（標準形式）の自動検出

ユーザーが提供した実レポートのスキーマ（個人の店舗データではなく、列名とダミー値のみ）に基づきます。
**公式 API ではなく、RMS 画面から出力した CSV の形式**です。実ファイルは ZIP 内の CP932 CSV で、
**Unicode への変換は呼び出し側（クライアント）が行い、本文を `csvText` に渡します**（ツールはバイト列・ZIP・ファイル参照を受け取りません）。

- **前置き行**: 先頭の「実行日時」「（空行）」「検索条件」「集計単位: 商品別 / キーワード」「集計期間: …」「■■■…（行ごと削除）」はそのまま付けて渡せます。
  パース済みの行から「`クリック数(合計)` と `実績額(合計)` を含む行」をヘッダーとして検出し、それより上を前置きとして読みます（行番号の決め打ちはしません）。
  汎用CSV（1行目がヘッダー）はこれまでどおり使えます。`format`: `auto`（既定。検出できれば標準形式）/ `generic`（強制）/ `rpp_native`（標準形式を必須）。
- **対応列**: コントロールカラム, 日付, 商品ページURL, 商品管理番号, 商品名, CTR(%), クリック数/実績額/CPC実績（合計・新規・既存）,
  売上金額・売上件数・CVR・ROAS・注文獲得単価（合計12時間／合計720時間）。商品別は＋`入札単価`・`商品CPC`、キーワード別は＋`キーワード`・`一括キーワード運用機能`・`目安CPC`・`キーワードCPC`。
  `コントロールカラム` は解釈せず、値を `report.controlColumnValues` に記録するだけです。
- **集計単位 `groupBy`**: `item`（商品別・キーワード別レポート）、`keyword`（同一キーワードを商品横断で集計）、`item_keyword`（商品×キーワードの組ごと。商品ごとのキーワード判断用）、
  `campaign`（汎用CSVのみ）。商品別レポートで keyword 系を指定するとエラーです。キーワード別レポートを `item` で集計した場合は、キーワード経由の成績のみである旨を警告します。
- **売上集計窓 `attributionWindow`**: `"720"`（既定・結果の `attribution` に明記）/ `"12"` / `"both"`（720時間を主、12時間を `secondaryWindow` に併記）。
  12時間と720時間は同じ注文を含み得るため合算しません。フラグ（`NO_CONVERSION_WASTE` / `LOW_ROAS` / `SCALE_CANDIDATE`）は主窓のみで判定します。
- **期間の出典**: `report` に実行日時・集計単位・集計期間（前置き）・日付列の値（`dataPeriods`）・`periodGranularity`（`period` = 期間集計で日別ではない / `daily`）を返します。
  前置きと日付列が食い違えば `PERIOD_MISMATCH` 警告。
- **値の扱い**: 空欄は 0 ではなく null（未提供）。一部の行だけ空の指標は `partialMetrics` に挙げ、そこから算出する CVR/ROAS・該当フラグは出しません（空欄を0にしない）。
  `impressions` 列がないため集計 CTR は null です（行ごとの CTR(%) の加重平均は復元できない）。CTR(%) は1行だけのグループに限り `reportedCtrPercent` として転記します。
  CVR・ROAS・平均CPC は、行の割合列を足さずに、クリック数・実績額・売上・件数の合計から再計算します。
- **CPC の区別（推定しない）**: `configuredCpc`（商品CPC/キーワードCPC。現在の設定値）、`suggestedCpc`（目安CPC。提示値）、`bidUnitPrice`（入札単価。意味未確認）、
  `avgCpc`（実績額/クリック数。観測値）は別のフィールドです。実サンプルでは商品CPC・キーワードCPCは全行空欄で、その場合は
  `rowsBlank` として返し、他のどの値からも設定CPCを推測・補完しません。入札変更用のCSVも生成しません。
- **二重計上の防止**: 次はいずれも `ok:false` で集計しません。同一キー（日付・商品〔・キーワード〕）の重複行、同じCSV内に前置き行やヘッダーが再出現する連結レポート、
  前置きの集計単位と列構成の不一致、日付列の期間の重なり。合計行らしい行（商品管理番号が「合計」等）は除外して `skippedRows` に残します。
  `合計 ≠ 新規＋既存` は `TOTAL_SPLIT_MISMATCH` 警告です。
- **商品別とキーワード別は足さない**: 商品別レポートにはキーワード経由の成績が含まれるため、1回の呼び出しで返す `totals` はそのCSVだけの値です（`totals.scope` に明記）。
- 文字化け（U+FFFD）を含む場合は `ENCODING_SUSPECT` 警告。`columnMap` は標準形式では使われません（`COLUMNMAP_IGNORED` 警告）。

呼び出し例（キーワード別レポートを商品×キーワードで、720時間と12時間を併記）:

```json
{
  "name": "rpp_csv_analyze",
  "arguments": {
    "csvText": "<前置き6行を含むキーワード別レポートをUnicodeに変換した本文>",
    "groupBy": "item_keyword",
    "attributionWindow": "both",
    "targetRoasPercent": 400
  }
}
```

## 3. 未実装（理由つき）

| 項目 | 理由 |
|---|---|
| RPP レポートの API 取得 | 公式API未確認。確認できるまで実装しない |
| 予算変更 `rpp_set_campaign_budget` | 公式API未確認（書き込み） |
| CPC 変更 `rpp_set_cpc_bid` | 公式API未確認（書き込み） |
| 広告 ON/OFF `rpp_set_item_enabled` | 公式API未確認（書き込み） |
| 公式API経由でのCPC設定値の取得 | 公式API未確認。CSVの商品CPC/キーワードCPCは実サンプルで全行空欄のため、現在の設定CPCは不明 |
| ZIP/CP932 の直接受け取り | ツールは Unicode テキストのみ。デコードは呼び出し側 |

上記3つの書き込みツールは **登録されていません**（テストで `tools/list` に存在しないことを確認）。
将来実装する場合の必須条件: 公式ドキュメントの URL とエンドポイント名を確認 / `confirm*` 承認入力 / 事前プレビュー /
結果不明時の自動再送禁止（`patches/` の再試行ポリシーに従い許可リストに入れない）/ 実行後の読み取り確認。

## 3b. 現在設定の突き合わせと変更プレビュー（読み取り専用）

ツール: `rpp_settings_reconcile` / `rpp_change_preview`。入力は RMS からダウンロードした現在の設定CSV3種
（CP932→Unicode 変換は呼び出し側。ヘッダーは完全一致で検証）:

| ファイル | ヘッダー |
|---|---|
| 商品設定 | `コントロールカラム,商品管理番号,商品名,価格,商品URL,商品CPC,除外登録済み商品` |
| 手動キーワード設定 | `コントロールカラム,商品管理番号,商品名,価格,商品URL,商品CPC,キーワード,キーワードCPC,目安CPC` |
| 除外リスト | `コントロールカラム,商品管理番号` |

意味づけ:
- **設定値の根拠は現在設定CSVのみ**。レポートの入札単価・観測CPC・目安CPCは設定値として使いません。
- 商品管理番号・キーワードは**完全一致**（大文字小文字・前後空白を区別）。前後空白のあるIDは警告。
- CPC空欄は `not_registered_or_default`（値なし）。**0ではなく、既定値とも断定しません**。数値以外は `invalid`。
- コントロールカラムは空欄が正常。値があれば警告のみで解釈しません。
- 除外状態は `除外登録済み商品`（Yes/No）と除外リストの両方で判定: 一致で `excluded`/`not_excluded`、食い違いは `conflict`、
  フラグ空欄・不正は `unknown`。
- 重複・食い違うID（商品、商品×キーワード）は `ambiguous` とし、結合・変更の対象外にします。
- 任意の商品別/キーワード別レポート（標準形式）と結合: 一致は `matched`、レポートに行が無ければ `no_report_row`
  （**成績0ではない**）。レポートのみ/設定のみの行は `HISTORICAL_ONLY_*` / `CURRENT_ONLY_*` として区別。
  商品別とキーワード別の値は**合算しません**。
- 指摘コード: `EXCLUSION_LIST_VS_FLAG_MISMATCH` / `EXCLUDED_ITEM_HAS_CPC` / `DUPLICATE_ID` / `CONFLICTING_DUPLICATE_ID` /
  `ITEM_CPC_MISMATCH_BETWEEN_FILES` / `CONFLICTING_ITEM_CPC_IN_KEYWORD_FILE` / `KEYWORD_ITEM_NOT_IN_ITEM_SETTINGS` /
  `EXCLUSION_ID_NOT_IN_ITEM_SETTINGS` ほか。

`rpp_change_preview` の操作（各操作は現在値の想定値が必須。現在CSVと違えば `STALE_EXPECTED_VALUE` でブロック）:
`set_item_cpc` / `clear_item_cpc` / `set_keyword_cpc` / `clear_keyword_cpc` / `add_manual_keyword` /
`remove_manual_keyword` / `register_exclusion` / `remove_exclusion`。
- 存在しない商品・キーワード行は暗黙に作成・削除しません（行の作成は `add_manual_keyword` を明示）。
- 同一対象への複数操作は `DUPLICATE_OPERATION` / `CONFLICTING_OPERATIONS` で全てブロック。変更なしは `noop`。
- 除外の登録/解除は、CPC空欄化・キーワード行削除とは別操作です。
- CPCの範囲検査は呼び出し側が `cpcBounds` を明示した場合のみ。観測値（商品CPC 20〜24、キーワードCPC 40〜71）は
  公式の制約ではなく、上限・下限として使いません。
- **アップロード用ファイルは生成しません**（`uploadFile: null`）。`n`/`u`/`d` 等の制御値は第三者情報で公式未確認のため出力せず、
  構造化した下書き行（`controlColumn: null`、全操作が有効な場合のみ）と、`missingTemplateConfirmation`（公式アップロードCSVサンプル/
  画面手順、公式のCPC範囲、空欄の意味、キーワード行の追加削除、除外の表現）を返します。

## 3c. ブラウザ自動化の方針とチェックリスト

公式APIが無いため、書き込みを自動化するなら通常の認証済みブラウザUI経由になります。**このリポジトリには実装も依存関係もセレクタもありません。**

ローカル用の読み取り専用プロトタイプは 3e。書き込み自動化は未実装。

構成案: 運用者のローカルPCでブラウザを起動 → 運用者自身が RMS にログイン → ローカルのエージェントが
このMCPのプレビュー結果（下書き行）を読み、承認された変更だけを画面操作で適用 → 画面を再読込して読み戻し確認。

前提チェックリスト（満たすまで実ブラウザ操作をしない）:
- ログインは運用者がローカルで行う。**認証情報・Cookie・セッションを Railway やリポジトリに送らない・保存しない**。
- MFA/認証チャレンジを回避しない。チャレンジが出たら停止し運用者に戻す。
- 楽天の利用規約・権限（自動操作の可否）を事前に確認する。
- 店舗・セッション・認証状態が想定と違う場合は fail closed（何も変更せず停止）。
- 操作は上限件数・対象範囲で制限し、1回の実行で触る商品・キーワードを事前に固定する。
- 書き込み前に明示的な承認（対象・現在値・提案値の一覧）を得る。
- 書き込み後は画面/ダウンロードCSVで読み戻し、提案値と一致しなければ停止して報告。自動再試行しない。

## 3d. 候補CSV `rpp_change_csv_draft`（未検証）

`rpp_change_preview` と同じ入力（現在CSV3種＋明示的な操作）から**検証をやり直して**候補CSV文字列を返します（ユーザー提供のプレビューは信用しません）。
列と制御値は楽天の[商品・キーワード設定マニュアル](https://navi-manual.faq.rakuten.net/promotion/000037907)と[除外商品マニュアル](https://navi-manual.faq.rakuten.net/promotion/000039061)に記載されています。生成した候補CSVの受理・反映は未検証です。
出典: <https://rakurip.com/ec/rakuten-rpp-shouhin-cpc/>、<https://proteinum.co.jp/blog/rakuten-rppsetting/>、<https://rakurip.com/ec/rpp-shinshohin-jogai/>。

| CSV | ヘッダー | 生成する操作 |
|---|---|---|
| 商品CPC | `コントロールカラム,商品管理番号,商品CPC` | `set_item_cpc`（現在値が登録済み → `u`） |
| キーワード | `コントロールカラム,商品管理番号,キーワード,キーワードCPC` | `set_keyword_cpc`（現在値が登録済み → `u`）、`add_manual_keyword`（CPCあり → `n`） |
| 除外 | `コントロールカラム,商品管理番号` | `register_exclusion` → `n`、`remove_exclusion` → `d` |

fail closed（1つでもあれば**CSVを1つも生成せず**、全操作の処置と理由を返す。黙って落とさない）:
キーワード削除、商品CPC削除（キーワード設定が連動削除される可能性）、`clear_keyword_cpc`、現在CPCが空欄の更新（`n`か`u`か不明）、
CPC空欄の行の追加、プレビューでブロックされる操作（想定値の不一致、重複・競合、不明なID等）、`cpcBounds` の min と max の
片方でも欠けたCPC変更（範囲は呼び出し側の明示であり公式の上限・下限ではない）。
セルは数式・制御文字（先頭が `= + - @`、改行、タブ等）を拒否し、CSVエスケープは自己検査（再パースで一致確認）。
文字コード: Node標準のCP932デコーダから逆引き表を作ってCP932へ変換し、往復一致を検証して `cp932Base64` を返します（依存追加なし）。
CP932で表せない文字（例: 波ダッシュ U+301C、絵文字）は拒否。デコーダが無い環境ではUTF-8のみを返し、制限を明記します。
改行はCRLF（これも未検証）。

## 3e. ローカル補助（読み取り専用、`local-tools/rpp-browser/`）

運用者のPCで実行する補助です。**Railwayにはデプロイされず**（Dockerfileは `src/` のみコピー）、ルートの依存にもChromiumは入りません
（Playwrightは同ディレクトリの任意依存）。詳細な使い方は `local-tools/rpp-browser/README.md`。

入手方法は2つ（どちらも検証は共通: ZIP展開・CP932復号・種類/ヘッダー/集計期間/行数）:

1. **オフライン・マニフェスト**（今すぐ使える）: 手動でダウンロードした5ファイルを `manifest.json` に列挙すると、全件検証したうえで
   Unicode CSV として保存します（1件でも不合格なら何も保存しません。相対パスのみ、ディレクトリ外は拒否）。
2. **ダウンロード履歴ページ**（ブラウザ、**ライブ未実施**）: `https://ad.rms.rakuten.co.jp/rpp/download` の表示テキストだけで、
   列見出し8列を持つ唯一のテーブル、店舗ボタン（`<店舗名>様`）、メニュー＋ダウンロード名が完全一致し、ステータス `完了`、指定の時間窓内
   （`maxAgeMinutes` 最大4320分 または `notBefore` が必須。ページの保存期間は72時間）、レポートは `全期間で表示` と指定の開始/終了が一致する
   唯一の行を探し、その行内で accessible name が `ダウンロード` の表示中・有効なボタン/リンクが1つだけの場合にのみ1回クリックします。
   古い行・重複・非表示/無効/不在のコントロール・別店舗・認証画面・想定外のレイアウトは**クリック前に**停止します。
   `--inventory-only` は候補と不採用理由を一覧するだけでクリックしません。再試行はしません。

現在の制限（実画面では未確認）: ダウンロード操作の実際の要素種別、テーブルのDOM構造（見出しと本文が同じ table/role=table/role=grid にあること）、
ページ送り（表示分のみ）、時刻はJSTと仮定。実行前に楽天の利用規約・権限の確認と、運用者のローカルでの対話ログインが必要です。
書き込み（広告設定の更新）の自動化は未実装で、3cのチェックリストが前提です。

## 4. 推奨する次の一手

1. RPP 向けAPIは無い前提（FAQ Q-6/Q-7、ユーザー確認）。API一覧に広告項目が追加されていないかだけ定期的に確認。
2. 公式のアップロード用CSVサンプルまたは画面上の手順を入手し、`missingTemplateConfirmation` を解消する（それまでアップロードCSVは生成しない）。
3. 実CSV（個人情報の無いサンプル）で列名を確認し、必要なら、RMS の RPP 画面から出力した実 CSV（個人情報の無いサンプル）で列名を確認し、既定の `columnMap` を追加。
4. 書き込み自動化は 3c のチェックリストを満たしてから、別PRで承認フロー付きにする。


## オンデマンド期間比較

`rpp_report_compare` に同じレポート種別のUTF-8 CSVを、今回分と前回分として渡します。期間は重ならない同日数で、レポートの前置きと明細の日付が一致している必要があります。比較する2本は、RMSで同じ検索・出力条件を指定してください。

- クリック、費用、売上、件数、平均CPC、CVR、ROASの今回値・前回値・差分を返します。片方に行が無い商品・キーワードは欠測として扱います。
- 楽天の720時間売上帰属を考慮し、集計最終日の終了から720時間経過後に出力されたことを確認できるまで、当該期間を暫定と表示します。今回分が暫定の場合は無転換・低ROAS・拡大候補フラグを保留します。
- 商品別とキーワード別は別々に実行します。CSVは添付ZIPの取り込みと同じ `local-tools/rpp-browser` のマニフェスト経由で変換できます。


### 設定の反映確認

`rpp_verify_readback` に対象店舗で反映後に取得した全件設定CSV3種と期待値を渡します。
商品CPC、キーワードCPC、キーワード行の有無（削除確認）、除外リストの登録・解除を照合し、対象ごとに一致、不一致、判定不能を返します。
CPCの値と空欄を区別し、CPCの行欠落・重複や設定値の矛盾は判定不能として扱います。
