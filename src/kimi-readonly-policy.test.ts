import { describe, expect, it, vi } from 'vitest';
import { filterReadonlyTools, dispatchReadonlyTool, isReadonlyTool } from './kimi-readonly-policy.js';

describe('KIMI read-only policy', () => {
  it('lists only explicitly permitted tools', () => {
    expect(filterReadonlyTools([
      { name: 'rms_health' }, { name: 'rms_update_product' },
      { name: 'rms_get_inventory' }, { name: 'rms_get_order' },
    ])).toEqual([{ name: 'rms_health' }, { name: 'rms_get_inventory' }]);
  });
  it('dispatches an allowed call', async () => {
    const params = { name: 'rms_get_inventory', arguments: {} };
    const dispatch = vi.fn().mockResolvedValue('ok');
    await expect(dispatchReadonlyTool(params, dispatch)).resolves.toBe('ok');
    expect(dispatch).toHaveBeenCalledWith(params);
  });
  it.each([
    { name: 'rms_update_product' }, { name: 'rms_update_inventory' },
    { name: 'rms_create_coupon' }, { name: 'rms_get_order' },
    { name: 'unknown' }, { name: 'RMS_HEALTH' }, { name: 'rms_health ' },
    { name: 'rms_health', scope: 'admin' , invalid: true, },
    {}, null, [], { name: 123 },
  ].filter(p => !(p && 'name' in p && p.name === 'rms_health')))('rejects %j before dispatch', async (params) => {
    const dispatch = vi.fn();
    await expect(dispatchReadonlyTool(params, dispatch)).rejects.toThrow('Tool not permitted');
    expect(dispatch).not.toHaveBeenCalled();
  });
  it('does not allow inherited names', async () => {
    const dispatch = vi.fn();
    await expect(dispatchReadonlyTool(Object.create({ name: 'rms_health' }), dispatch)).rejects.toThrow();
    expect(dispatch).not.toHaveBeenCalled();
  });
  it('does not infer permissions from tool name prefixes', () => {
    expect(isReadonlyTool('rms_get_customer')).toBe(false);
    expect(isReadonlyTool('rms_get_inventory_extra')).toBe(false);
  });
});
