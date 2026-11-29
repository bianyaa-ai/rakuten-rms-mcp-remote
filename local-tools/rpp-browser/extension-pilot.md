# RPPのPlaywright Extension接続検証

各PCにMicrosoft公式Playwright ExtensionとNode.js 20以降を用意し、ローカルのstdio対応MCPクライアントで次を登録します。

```json
{"mcpServers":{"playwright":{"command":"npx","args":["@playwright/mcp@latest","--extension"]}}}
```

接続時はIWISSのRPPタブを選択します。RMSがシークレットでのみ開けるPCでは、拡張にシークレットでの実行を許可できるか確認し、そのタブが接続候補に出ることを最初に検証します。検証に成功したパッケージと拡張のバージョンを記録し、運用時はパッケージのバージョンを固定します。Playwright MCPは対象Chromeと同じPCで実行し、Cookie、認証情報、ブラウザ状態をエクスポートしません。

## 読み取りの受け入れ確認

1. 接続先がIWISS店舗のRPP画面であることを確認します。
2. 商品別・全期間・1か月以内の対象期間を選び、レポートを1件出力します。履歴で出力時刻、期間、完了状態を照合します。
3. 対象行を一度クリックし、ChromeでZIPの保存結果を確認します。保存ダイアログが表示されたら、その場で保存します。拡張側のイベント待ちがタイムアウトした場合は、再クリックする前に実ファイルを確認します。
4. 保存したZIPを既存CLIのマニフェストで指定し、`--analyze` で期間、行数、クリック数、広告費、ROASを照合します。専用Chromium方式も代替手段として使用できます。

ChatGPTのWeb版はstdioのローカルMCPへ直接接続できません。既存の楽天RMS MCPをそのまま使用し、必要に応じて保存したZIPまたは解析結果をChatGPTへ添付します。この検証では広告設定を変更しません。拡張での接続とZIP取得自体は実機確認待ちです。

- [Playwright公式接続ガイド](https://playwright.dev/mcp/configuration/browser-extension)
- [Chrome Web Store](https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm)
- [拡張モードでのダウンロード報告](https://github.com/microsoft/playwright-mcp/issues/1395)
- [ChatGPTのカスタムMCP接続](https://help.openai.com/ja-jp/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)
