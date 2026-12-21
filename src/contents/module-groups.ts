/**
 * The live Rakuten shop-page.layouts API accepts one WIDGET module per
 * CONTENTS layout. A second WIDGET module is rejected with BE0012.
 * Fail locally before making a write request when the page exceeds the
 * verified 10-widget module limit.
 */
export function groupWidgetIds(widgetIds: string[], minGroups = 1): string[][] {
  if (!Array.isArray(widgetIds) || widgetIds.length === 0) {
    throw new Error("widgetIdがありません");
  }
  if (minGroups !== 1) {
    throw new Error("楽天APIではコンテンツページ内のWIDGETモジュールは1つのみ指定できます");
  }
  if (widgetIds.length > 10) {
    throw new Error("楽天APIの実機検証で、WIDGETモジュールを複数配置するとBE0012で拒否されました。1ページ10パーツ以内に調整してください。");
  }
  return [widgetIds.slice()];
}
