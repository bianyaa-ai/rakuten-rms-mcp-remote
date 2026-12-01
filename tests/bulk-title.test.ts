import { describe, expect, it } from 'vitest';
import { replacement } from '../src/bulk-title/jobs.js';
describe('bulk title replacement',()=>{
  it('replaces only an exact leading prefix',()=>{
    expect(replacement('[公式] IWISS 工具 [公式]','[公式]','【本日P5倍】')).toBe('【本日P5倍】 IWISS 工具 [公式]');
    expect(replacement('IWISS [公式] 工具','[公式]','【本日P5倍】')).toBeNull();
  });
  it('protects sale and coupon prefixes following the replaced prefix',()=>{
    for(const s of ['SALE','セール','10%OFF','クーポン','ポイント','P3倍']) expect(replacement('[公式] '+s+' 工具','[公式]','【本日P5倍】')).toBeNull();
  });
  it('rejects oversized titles and noops',()=>{
    expect(replacement('[公式]'+'あ'.repeat(127),'[公式]','【本日P5倍】')).toBeNull();
    expect(replacement('[公式] 工具','[公式]','[公式]')).toBeNull();
  });
});
