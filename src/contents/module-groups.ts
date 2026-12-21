/**
 * Rakuten CONTENTS has one WIDGET module. Limits are per widget type
 * (TITLE, TEXT, LARGE_IMAGE, VIDEO, etc.), not a flat 10-widget page limit.
 * Type-specific schemas validate each widget before it is registered; Rakuten
 * enforces the aggregate per-type caps when the layout is written.
 */
export function groupWidgetIds(widgetIds: string[], minGroups = 1): string[][] {
  if (!Array.isArray(widgetIds) || widgetIds.length === 0) {
    throw new Error("widgetIdがありません");
  }
  if (minGroups !== 1) {
    throw new Error("楽天APIではコンテンツページ内のWIDGETモジュールは1つのみ指定できます");
  }
  return [widgetIds.slice()];
}
