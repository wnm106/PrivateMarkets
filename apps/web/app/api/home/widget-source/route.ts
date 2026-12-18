import { NextRequest, NextResponse } from 'next/server';
import { callerSession, serviceClient } from '@/lib/assistant-connections-server';
import { loadExternalServers } from '@tapestrai/mcp-server/src/external/load';
import { callTool, openSession } from '@tapestrai/mcp-server/src/external/client';
import { assertPublicHost } from '@tapestrai/mcp-server/src/external/url-guard';
import { pinnedFetch } from '@tapestrai/mcp-server/src/external/pinned-fetch';
import { checkWidgetSpec, rowsFor, sourceAllowed, sourceLabel, outsideSourceOf, websiteAddress } from '@tapestrai/graphql/src/lib/home-widget-designs';
import { fromJson, headlines, toolJson, type OutsideRead } from '@tapestrai/graphql/src/lib/home-widget-reads';

export const dynamic = 'force-dynamic';

/**
 * Reads the outside source of one designed home widget (docs/HOME_WIDGETS.md, "Widgets you design"):
 * a public website, or a read-only tool on one of the client's assistant connections.
 *
 * The design is read as the caller, so they only reach designs they may read, and it is read only
 * while the say-so recorded on it covers what it names. A connector's credential is read with the
 * service role after those checks, and a tool the client marked as changing data, or that the server
 * marks destructive, is never called. A page is fetched only from a public address, without cookies,
 * at most 1 MB, and what comes back is handed to the page as text.
 */

const TIMEOUT_MS = 8000;
const MAX_BYTES = 1_000_000;
const KEEP_MS = 10 * 60 * 1000;
const kept = new Map<string, { at: number; read: OutsideRead }>();

async function readBody(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      break;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))));
}

async function fetchPublic(address: string): Promise<{ body: string; type: string; url: string }> {
  let current = address;
  for (let hop = 0; hop < 4; hop += 1) {
    const url = websiteAddress(current);
    if (!url) throw new Error('The address must be public https.');
    const addresses = await assertPublicHost(url.toString());
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await pinnedFetch(
        url.toString(),
        { method: 'GET', redirect: 'manual', signal: controller.signal, headers: { accept: 'application/json, application/rss+xml, application/atom+xml, text/html;q=0.9, */*;q=0.5', 'user-agent': 'Tapestrai home widget' } },
        addresses,
      );
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location) {
        current = new URL(location, url).toString();
        continue;
      }
      if (!response.ok) throw new Error(`${url.hostname} answered ${response.status}.`);
      return { body: await readBody(response), type: response.headers.get('content-type') || '', url: url.toString() };
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('The address redirects too many times.');
}

export async function POST(request: NextRequest) {
  const session = await callerSession();
  if (!session) return NextResponse.json({ error: 'Sign in to read this widget.' }, { status: 401 });
  if (!session.clientId) return NextResponse.json({ error: 'Choose one client first.' }, { status: 400 });
  const body = await request.json().catch(() => ({}));
  const id = typeof body?.id === 'string' ? body.id : '';
  const size = body?.size === 'S' || body?.size === 'L' ? body.size : 'M';

  const { data, error } = await session.supabase.rpc('home_widget_designs');
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const row = ((data as Record<string, any>[] | null) || []).find((item) => item.id === id);
  if (!row) return NextResponse.json({ error: 'There is no widget of yours with that id.' }, { status: 404 });
  const { spec, problems } = checkWidgetSpec(row.spec);
  if (!spec) return NextResponse.json({ error: `The widget design is not valid: ${problems.join('; ')}` }, { status: 400 });
  const outside = outsideSourceOf(spec);
  if (!outside) return NextResponse.json({ error: 'This widget reads nothing from outside Tapestrai.' }, { status: 400 });
  if (!sourceAllowed(spec, row.allowed_sources)) {
    return NextResponse.json({ error: `Allow this widget to read ${sourceLabel(outside)} first.`, needsAllow: true }, { status: 403 });
  }

  const key = `${id}|${row.updated_at}|${size}`;
  const hit = kept.get(key);
  if (hit && Date.now() - hit.at < KEEP_MS) return NextResponse.json(hit.read);

  const limit = rowsFor(spec, size);
  const read: OutsideRead = { source: sourceLabel(outside), readAt: new Date().toISOString() };
  try {
    if (spec.data.source === 'website') {
      const page = await fetchPublic(spec.data.url);
      const looksJson = /json/i.test(page.type) || /^\s*[[{]/.test(page.body);
      if (looksJson) {
        let json: unknown;
        try {
          json = JSON.parse(page.body);
        } catch {
          throw new Error('The address did not answer with JSON that could be read.');
        }
        Object.assign(read, fromJson(json, spec.data, limit));
      } else {
        const found = headlines(page.body, page.url, limit);
        read.title = found.title;
        read.rows = found.rows;
        if (!found.rows.length) read.problem = 'No headlines were found at that address.';
      }
    } else if (spec.data.source === 'connector') {
      const data = spec.data;
      const servers = await loadExternalServers(serviceClient(), session.clientId);
      const server = servers.find((item) => item.serverCode === data.server);
      if (!server) throw new Error(`The ${data.server} connection is not active for this client.`);
      const tool = server.tools.find((item) => item.name === data.tool);
      if (!server.enabledTools.includes(data.tool) || !tool) throw new Error(`${data.tool} is not turned on for the ${data.server} connection.`);
      if (server.writeTools.includes(data.tool) || tool.destructive === true) throw new Error(`${data.tool} changes data, so a widget may not call it.`);
      const mcp = await openSession(server);
      try {
        const result = await callTool(mcp, server.serverName, data.tool, (data.args || {}) as Record<string, unknown>);
        if (result.isError) throw new Error(result.text || `${data.tool} answered with an error.`);
        const json = toolJson(result);
        if (json === undefined) {
          read.rows = result.text ? [{ label: result.text.slice(0, 400) }] : [];
        } else {
          Object.assign(read, fromJson(json, data, limit));
        }
      } finally {
        await mcp.close().catch(() => undefined);
      }
    }
  } catch (failure) {
    read.problem = failure instanceof Error ? failure.message : 'The source could not be read.';
  }
  if (!read.problem) kept.set(key, { at: Date.now(), read });
  return NextResponse.json(read);
}
