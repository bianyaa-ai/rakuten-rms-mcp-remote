# ヤマト運輸 XML荷物検索

`rms_track_shipments` は既存の認証済み `/mcp` から利用する読み取り専用ツールです。対象は `yamato` です。1回のMCP呼び出しに1～100件を指定できます。送り状番号は12桁または4桁区切りのハイフン付きです。

以下はモック試験用の入力例です。

```json
{
  "shipments": [{"carrier": "yamato", "tracking_number": "0000-0000-0001"}],
  "include_history": false,
  "force_refresh": false
}
```

結果の `results` には入力順で結果を返します。同じ有効な番号は最初の1件に集約します。対応する送り状番号のない応答は `error.kind: "invalid_response"` です。入力エラーでは無効な値を出力しません。検索区分は常に `01`、届け先情報表示フラグは常に `0` です。返却フィールドは番号、配送状態、日時、取得元、エラーなどに限定します。履歴を要求した場合はステータスと日時のみが含まれます。

配達完了判定は宅急便データの商品種別 `01`、`03`、`08` に対応します。返品完了 (`83`) は配送会社上の返品ステータスです。店舗への返品到着や返金はRMS側で別途確認してください。引渡完了 (`95`)、未対応商品、未知のコード、取得失敗では `delivered` は `null` になります。時刻は日本時間で、元データのMMDDとHHMMに検索時点と90日間の取得範囲を使って年を補います。補った日時には `*_estimated: true` が付きます。値がない場合や日にち・時刻を特定できない場合は `null` です。

## 設定

既定で無効です。モック試験は `npm test -- tests/yamato-tracking.test.ts` で実行できます。ヤマトへの送信先は公式のHTTPSエンドポイントに固定しています。HTTP転送を追従せず、1回の呼び出しは15秒、読み取る応答は512 KiBを上限とします。認証失敗が返った場合、そのプロセスからの新規照会を停止します。設定を確認して修正した後に再起動します。

| 環境変数 | 設定内容 |
| --- | --- |
| `YAMATO_TRACKING_ENABLED` | 初期値 `false`。本番前の確認が済んだ後に `true` |
| `YAMATO_CUSTOMER_CODE` | 顧客コードのハイフンより前 |
| `YAMATO_CUSTOMER_BRANCH` | ハイフンより後の枝番。枝番がない場合は空欄 |
| `YAMATO_PASSWORD` | ヤマトビジネスメンバーズのログインパスワード |
| `YAMATO_CLIENT_IP` | 仕様書の要求XMLに入れる接続元端末のIPv4。実際の送信元との関係はヤマトに確認 |
| `YAMATO_SOAP_BINDING` | ヤマトが確認したSOAP名前空間、引数、応答形式を表すJSON |
| `YAMATO_TRACKING_SINGLE_PROCESS` | 同じ認証情報で照会するNode.jsプロセスが1つのときだけ `true` |

`YAMATO_SOAP_BINDING` のJSON形式は以下のとおりです。値はすべてテスト用です。実値はヤマトのWSDLまたは確認済みの送受信サンプルから設定してください。PDFのURNとメソッド名だけでは要素の実際の名前空間、引数名、応答ラッパー名、および `action` の要否を確定できません。パラメータはXML文字列として送信します。応答がSOAP Body直下の応答XMLの場合、`responsePath` は空配列です。ラッパー内の文字列の場合は、Body直下の要素から文字列要素までを順に指定します。

```json
{
  "namespace": "urn:synthetic-yamato-contract",
  "parameter": {"name": "requestString", "namespace": ""},
  "responsePath": [
    {"name": "TestResponse", "namespace": "urn:synthetic-yamato-contract"},
    {"name": "testResult", "namespace": ""}
  ]
}
```

実認証情報の入力と保存にはワークスペースの管理ルールを適用します。ローカルのマスク付き入力とWindows DPAPI CurrentUserを用い、承認済みの起動経路から実行プロセスに渡してください。上表は実行時の受け渡し項目であり、`.env.example` の認証欄は空欄にします。Railway側での安全な受け渡し方法は別途確認が必要です。

## 本番接続前の確認

- ヤマト運輸の法人担当者に社内返品管理での利用可否、現契約とマイページ登録での権限、個人発送の元払い・着払い返品を検索できる範囲を確認します。
- 同担当者にWSDLまたは送受信例、要求XMLの端末IPv4と実際の送信元IPの要件、Railwayからの接続可否、固定IPや複数の送信元IPの登録要否を確認します。Railwayの固定送信元IPはPro向け機能です。 [Railway Static Outbound IPs](https://docs.railway.com/networking/static-outbound-ips)
- 1プロセス内でセッションをまたいで直列化し、応答処理が完了してから次の要求まで5秒以上待ちます。タイムアウトやネットワークエラー時は失敗が確定した時点から計測します。複数プロセス・レプリカでは、共有の直列化と待機制御を導入するまで無効のままにします。切り替え時は旧プロセスを停止して処理を終え、少なくとも5秒空けてから新プロセスの照会を開始します。重複稼働するローリングデプロイやPRプレビューでは有効にしません。
- 本番有効化は、契約、通信形式、送信元、認証情報の取り扱い、稼働構成をレビューした後の別作業です。通常チャットでの動作確認は、反映されたMCPでツール一覧を更新し、利用が認められた番号で読み取り照会を行います。

キャッシュはプロセス内で最大1,000件です。配達完了は24時間、未登録は60分、その他の正常な配送状態は30分保持します。キャッシュ済みの結果は `cached: true` と元の `fetched_at` を返します。再照会が必要な場合は `force_refresh: true` を指定します。

出典は2025年6月23日発行のVer.1.33です。 [ヤマト運輸 XML荷物検索データ交換規約（法人企業版）](https://webinter-consistent2.kuronekoyamato.co.jp/consistent2web/XML-InterFace_for_Corporation.pdf)
