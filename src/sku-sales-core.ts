export type SaleLine = { manage_number: string; sku_manage_number: string | null; quantity: number; amount: number };
export type SaleTotal = SaleLine & { orders: number };
export type Period = { start_date: string; end_date: string };
export function splitPeriod(p: Period): Period[] {
  const valid = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10) === s;
  if (!valid(p.start_date) || !valid(p.end_date) || p.start_date > p.end_date) throw new Error('Invalid period');
  const result: Period[] = [];
  for (let t = Date.parse(p.start_date); t <= Date.parse(p.end_date); t += 7*86400000) {
    result.push({start_date:new Date(t).toISOString().slice(0,10),end_date:new Date(Math.min(t+6*86400000,Date.parse(p.end_date))).toISOString().slice(0,10)});
  }
  return result;
}
export function aggregateLines(orders: Iterable<readonly SaleLine[]>): SaleTotal[] {
  const totals = new Map<string,SaleTotal>();
  for (const lines of orders) {
    const seen = new Set<string>();
    for (const line of lines) {
      if (!line.manage_number || !Number.isSafeInteger(line.quantity) || line.quantity < 0 || !Number.isSafeInteger(line.amount) || line.amount < 0) throw new Error('Invalid sale line');
      const key = JSON.stringify([line.manage_number,line.sku_manage_number]);
      const total = totals.get(key) ?? {...line,quantity:0,amount:0,orders:0};
      total.quantity += line.quantity; total.amount += line.amount;
      if (!Number.isSafeInteger(total.quantity) || !Number.isSafeInteger(total.amount)) throw new Error('Integer overflow');
      if (!seen.has(key)) total.orders++;
      seen.add(key); totals.set(key,total);
    }
  }
  return [...totals.values()];
}
export function comparePeriods(periods: readonly SaleTotal[][]) {
  const rows = new Map<string,{manage_number:string;sku_manage_number:string|null;periods: {quantity:number;amount:number;orders:number}[]}>();
  periods.forEach((items,i) => items.forEach(item => {
    const key = JSON.stringify([item.manage_number,item.sku_manage_number]);
    const row = rows.get(key) ?? {manage_number:item.manage_number,sku_manage_number:item.sku_manage_number,periods:periods.map(()=>({quantity:0,amount:0,orders:0}))};
    row.periods[i]={quantity:item.quantity,amount:item.amount,orders:item.orders}; rows.set(key,row);
  }));
  return [...rows.values()];
}
export function csvCell(value: string|number|null): string {
  let s = value === null ? '' : String(value);
  if (typeof value === 'string' && /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g,'""') + '"';
}
export function exportSalesCsv(rows: readonly SaleTotal[]): string {
  return '\uFEFF' + ['manage_number,sku_manage_number,sku_status,quantity,amount,orders', ...rows.map(r=>[r.manage_number,r.sku_manage_number,r.sku_manage_number===null?'unresolved':'resolved',r.quantity,r.amount,r.orders].map(csvCell).join(','))].join('\r\n');
}
