# RPP 月予算（ブラウザ経由）

既存のRMS API・CSV機能とは独立した2つのMCPツール。初期状態は無効。
- rms_get_rpp_budget: 現在の月予算（円）読み取り
- rms_set_rpp_budget: expectedBudget（変更前）, targetBudget（変更後の絶対額）, confirmUpdate=true（利用者が明示承認済みの場合のみ）

楽天の許可および実画面での検証後に限り、Railwayの環境変数を設定する。
RPP_BUDGET_SHOP は画面上の正確な店舗名、RPP_BUDGET_INPUT_LABEL と RPP_BUDGET_SAVE_LABEL は実画面で確認した単一のアクセシブルラベル。
RPP_BUDGET_MAX_YEN は運用者が承認した予算上限。RPP_BUDGET_ENABLED=1 で有効化。
RPP_BUDGET_STORAGE_STATE_PATH は認証済みPlaywright storageState JSONへのパス。認証状態は秘密情報のためGitHubやチャットに添付しない。
既存PCでの認証状態を専用の秘密取り扱い手段で配置する必要がある。認証が失効した場合は通常のログインを行う。MFA回避なし。
予算変更前後を再読取し、他の可視フォーム値も比較する。別の確認画面・ダイアログが出る場合は実画面検証が必要。保存後の不明状態は再試行せず、RMSで確認する。
本番実機検証前に予算変更を実行しない。実際の変更額は別途ユーザーから指示を受ける。
