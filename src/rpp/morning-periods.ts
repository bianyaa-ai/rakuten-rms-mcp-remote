const DAY = 86_400_000;
const JST = 9 * 3_600_000;
export const MORNING_COLLECTION_TIME = "08:00";

export function morningPeriods(now = new Date()) {
  const jst = new Date(now.getTime() + JST);
  const date = (daysAgo: number) => new Date(jst.getTime() - daysAgo * DAY).toISOString().slice(0, 10);
  const end = date(1);
  return {
    yesterday: { start: end, end },
    last7Days: { start: date(7), end },
    monthToDate: jst.getUTCDate() === 1 ? null : { start: date(0).slice(0, 7) + "-01", end }
  };
}
