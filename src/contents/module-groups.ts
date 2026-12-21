/**
 * Rakuten accepts at most 10 widgets in each CONTENTS WIDGET module.
 * Keep groups non-empty, preserve widget order, and retain enough groups
 * to reuse every existing WIDGET module during updates.
 */
export function groupWidgetIds(widgetIds: string[], minGroups = 1): string[][] {
  if (!Array.isArray(widgetIds) || widgetIds.length === 0) {
    throw new Error("widgetIdがありません");
  }
  if (!Number.isInteger(minGroups) || minGroups < 1) {
    throw new Error("既存WIDGETモジュール数が不正です");
  }
  const groupCount = Math.max(minGroups, Math.ceil(widgetIds.length / 10));
  if (groupCount > widgetIds.length) {
    throw new Error("既存WIDGETモジュール数に対してパーツ数が不足しています。既存モジュールを削除せずに更新できません。");
  }
  const groups: string[][] = [];
  const baseSize = Math.floor(widgetIds.length / groupCount);
  const remainder = widgetIds.length % groupCount;
  let offset = 0;
  for (let i = 0; i < groupCount; i++) {
    const size = baseSize + (i < remainder ? 1 : 0);
    groups.push(widgetIds.slice(offset, offset + size));
    offset += size;
  }
  if (groups.some(group => group.length < 1 || group.length > 10)) {
    throw new Error("WIDGETモジュールのパーツ数が不正です");
  }
  return groups;
}
