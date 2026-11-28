import type { McpServer } from '@modelcontextprotocol/server';

/**
 * Existing RMS tools (from rakuten-rms-mcp) that cancel orders or delete data.
 * The core package has no per-call approval input for them, so the host keeps
 * them blocked until an operator enables each one by exact name in
 * RMS_ENABLE_DANGEROUS_TOOLS. This is separate from, and does not affect, the
 * Contents / R-Cabinet write tools.
 */
const DANGEROUS_EXACT = new Set(['rms_cancel_order', 'rms_cancel_order_after_shipping']);
const DANGEROUS_PREFIX = 'rms_delete_';

export const DANGEROUS_ENV = 'RMS_ENABLE_DANGEROUS_TOOLS';

export function isDangerousRmsTool(name: string): boolean {
  return DANGEROUS_EXACT.has(name) || name.startsWith(DANGEROUS_PREFIX);
}

/** Exact tool names enabled by the operator. No wildcards: one name per tool. */
export function enabledDangerousTools(env: NodeJS.ProcessEnv = process.env): Set<string> {
  return new Set(
    (env[DANGEROUS_ENV] ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

type Registered = { update(u: { callback: (...a: unknown[]) => unknown }): void; handler: (...a: unknown[]) => unknown };

/**
 * Wraps every dangerous tool already registered on the server. A blocked call
 * returns a tool error before the original handler runs, so no Rakuten
 * request is made. The env var is read per call.
 */
export function guardDangerousTools(server: McpServer): string[] {
  const registry = (server as unknown as { _registeredTools: Record<string, Registered> })._registeredTools;
  const guarded: string[] = [];
  for (const [name, tool] of Object.entries(registry)) {
    if (!isDangerousRmsTool(name)) continue;
    const original = tool.handler;
    tool.update({
      callback: (...args: unknown[]) => {
        if (!enabledDangerousTools().has(name)) {
          return {
            isError: true,
            content: [
              {
                type: 'text' as const,
                text:
                  `${name} は注文キャンセル/削除を行う危険な操作のため、既定でブロックされています。` +
                  `個別承認機構がないため、運用者が ${DANGEROUS_ENV} にツール名を明示した場合のみ実行できます。楽天APIは呼び出されていません。`,
              },
            ],
          };
        }
        return original(...args);
      },
    });
    guarded.push(name);
  }
  return guarded;
}
