import { readBrowserAccessToken } from '@/lib/auth-token';

/**
 * host.post for a mounted surface: POST JSON to one of the platform's own /api/ routes as the
 * signed-in user. Only /api/ paths are allowed, so a surface cannot send the session elsewhere.
 */
export async function surfacePost<TData>(path: string, body: unknown, options?: { signal?: AbortSignal }): Promise<TData> {
  if (!/^\/api\/[A-Za-z0-9/_-]+$/.test(path) || path.includes('..')) throw new Error('A surface can post only to the platform\'s /api/ routes.');
  const token = readBrowserAccessToken();
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body ?? {}),
    signal: options?.signal,
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof json?.error === 'string' ? json.error : `The request failed (${response.status}).`);
  return json as TData;
}
