/** Types for scripts/ascii-worker.mjs, which keeps the deployed Worker script one byte per character. */
export function escapeWide(text: string, braces?: boolean): string;
export function escapeSource(source: string): { source: string; escaped: number; left: number[]; error?: unknown };
