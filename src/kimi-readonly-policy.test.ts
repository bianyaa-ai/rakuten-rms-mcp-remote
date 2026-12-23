import { describe, expect, it, vi } from 'vitest';
import {
  assertReadonlyToolCall, dispatchReadonlyTool, filterReadonlyTools, isReadonlyTool,
} from './kimi-readonly-policy.js';

describe('KIMI read-only policy', () => {
  it('only advertises allowlisted tools', () => {
    expect(filterReadonlyTools([
      { name: 'rms_health' }, { name: 'rms_update_product' },
      { name: 'rms_get_inventory' }, { name: 'rms_get_order' },
      { name: 'rms_get_product_sales_quantity' },
    ])).toEqual([{ name: 'rms_health' }, { name: 'rms_get_inventory' }]);
  });

  it('permits an explicitly listed tool', async () => {
    const params = { name: 'rms_get_inventory', arguments: {} };
    const dispatch = vi.fn().mockResolvedValue('ok');
    await expect(dispatchReadonlyTool(params, dispatch)).resolves.toBe('ok');
    expect(dispatch).toHaveBeenCalledExactlyOnceWith(params);
  });

  it.each([
    { name: 'rms_update_product' }, { name: 'rms_update_inventory' },
    { name: 'rms_create_coupon' }, { name: 'rms_get_order' },
    { name: 'rms_get_product_sales_quantity' },
    { name: 'unknown' }, { name: 'RMS_HEALTH' }, { name: 'rms_health ' },
    {}, null, [], { name: 123 }, Object.create({ name: 'rms_health' }),
  ])('rejects unauthorized or malformed tool calls before dispatch', async (params) => {
    const dispatch = vi.fn();
    await expect(dispatchReadonlyTool(params, dispatch)).rejects.toThrow('Tool not permitted');
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('fails closed for lookalike and inherited names', () => {
    expect(isReadonlyTool('rms_get_customer')).toBe(false);
    expect(isReadonlyTool('rms_get_inventory_extra')).toBe(false);
    expect(() => assertReadonlyToolCall(Object.create({ name: 'rms_health' }))).toThrow();
  });
});
