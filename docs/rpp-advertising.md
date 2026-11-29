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

## 4. 推奨する次の一手

1. RMS にログインし WEB API サービスの API 一覧で RPP / 広告関連の有無を確認（URL とエンドポイント名を記録）。
2. 無い場合は、RMS の RPP 画面から出力した実 CSV（個人情報の無いサンプル）で列名を確認し、既定の `columnMap` を追加。
3. API がある場合のみ、読み取り系（レポート取得）から追加し、書き込みは別 PR で承認フロー付きにする。
