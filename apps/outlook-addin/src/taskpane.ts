import { browserStore, ExcelAuth, SESSION_KEY, SignedOutError } from '../../excel-addin/src/lib/auth';
import { GraphQLClient } from '../../excel-addin/src/lib/graphql';
import { signInWithDialog } from '../../excel-addin/src/office/sign-in';
import {
  cardActivity, cardFacts, day, paneSections, STALE_LABEL, STALE_TONE, tabFacts,
  type EmailContext, type EmailRecord, type Fact,
} from './lib/insight';
import type { PaneTab } from '@tapestrai/graphql/src/lib/pane-summary';
import {
  addressesOf, addressOutcome, defaultAttachments, displayName, MAX_ATTACHMENT_BYTES, publishInput,
  type MessageRead, type PublishChoices, type TaggedRecord,
} from './lib/message';
import { attachmentBase64, currentMessage, readMessage } from './office/mail';

/**
 * The Outlook pane (docs/CRM.md, "Outlook add-in"). For the open email it shows whether it is
 * already in the CRM, everyone on it and how the CRM knows them, and a card for every record it
 * touches: people and companies with the CRM's staleness, KPIs and latest activity, and any other
 * record (a deal, a fund) read from its own surface on demand. The email can be tagged to any
 * record, before or after it is published. Signing in is the Excel add-in's.
 */

const SEARCH = `query Search($query: String!, $limit: Int, $domainCode: String) { searchEntities(query: $query, limit: $limit, domainCode: $domainCode) { id entityName domainCode domainName } }`;
const PUBLISH = `mutation Publish($input: JSON!) { crmPublishEmail(input: $input) }`;
const TAG = `mutation Tag($id: ID!, $add: [ID!], $remove: [ID!]) { crmTagInteraction(id: $id, add: $add, remove: $remove) }`;

/** The search filter's record types: a deal is the usual reason to tag by hand. */
const KINDS: Array<{ code: string | null; label: string }> = [
  { code: null, label: 'All' }, { code: 'DEAL', label: 'Deals' }, { code: 'FUND', label: 'Funds' },
  { code: 'COMPANY', label: 'Companies' }, { code: 'CONTACT', label: 'People' },
];

const auth = new ExcelAuth(browserStore());
const graphql = new GraphQLClient(`${window.location.origin}/api/graphql`, auth);

interface RecordRead { loading: boolean; error?: string; surface?: string; note?: string; tabs?: Array<{ label: string; facts: Fact[] }> }

interface State {
  item: Office.MessageRead | null;
  message: MessageRead | null;
  context: EmailContext | null;
  choices: PublishChoices;
  results: Array<{ id: string; entityName: string; domainCode: string; domainName: string }>;
  kind: string | null;
  query: string;
  open: Set<string>;
  reads: Map<string, RecordRead>;
  busy: string | null;
  error: string | null;
  done: { created: boolean; staged: number; files: number; problems: string[] } | null;
}

const state: State = {
  item: null, message: null, context: null, results: [], kind: null, query: '', open: new Set(), reads: new Map(), busy: null, error: null, done: null,
  choices: { leftOff: new Set(), tags: [], private: false, attachments: new Set() },
};

type Child = Node | string | null | false | undefined;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { className?: string } = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node, props);
  for (const child of children) if (child) node.append(child);
  return node;
}

function root(): HTMLElement {
  return document.getElementById('app') as HTMLElement;
}

function fail(error: unknown): void {
  state.busy = null;
  state.error = error instanceof SignedOutError ? null : error instanceof Error ? error.message : String(error);
  render();
}

/** A POST to one of the web app's Outlook routes, as the signed-in person. */
async function post<T>(path: string, body: unknown): Promise<T> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const token = await auth.getAccessToken(attempt > 0);
    if (!token) throw new SignedOutError();
    let response: Response;
    try {
      response = await fetch(`${window.location.origin}${path}`, {
        method: 'POST', credentials: 'omit',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
    } catch {
      throw new Error('Tapestrai could not be reached.');
    }
    if (response.status === 401 && attempt === 0) continue;
    const data = await response.json().catch(() => null) as (T & { error?: string }) | null;
    if (!response.ok || !data) throw new Error(data?.error || `Tapestrai returned ${response.status}.`);
    return data;
  }
  throw new SignedOutError('Your Tapestrai sign-in has ended. Sign in again.');
}

async function loadContext(): Promise<void> {
  if (!state.message || !auth.session()) return;
  state.context = await post<EmailContext>('/api/outlook/context', {
    internetMessageId: state.message.internetMessageId,
    addresses: addressesOf(state.message),
  });
}

let loadSeq = 0;

async function load(): Promise<void> {
  // Moving quickly between emails: only the latest one's answer is drawn.
  const seq = ++loadSeq;
  state.item = currentMessage();
  Object.assign(state, { done: null, error: null, context: null, results: [], query: '', open: new Set() });
  if (!state.item) { state.message = null; render(); return; }
  state.busy = 'Reading the email…';
  render();
  try {
    const message = await readMessage(state.item);
    if (seq !== loadSeq) return;
    state.message = message;
    state.choices = { leftOff: new Set(), tags: [], private: false, attachments: defaultAttachments(state.message.attachments) };
    if (auth.session()) {
      state.busy = 'Looking it up in Tapestrai…';
      render();
      await loadContext();
      if (seq !== loadSeq) return;
    }
    state.busy = null;
    render();
  } catch (error) {
    if (seq === loadSeq) fail(error);
  }
}

let searchTimer: number | undefined;
function search(): void {
  window.clearTimeout(searchTimer);
  const text = state.query.trim();
  if (text.length < 2) { state.results = []; render(true); return; }
  searchTimer = window.setTimeout(async () => {
    try {
      const data = await graphql.request<{ searchEntities: State['results'] }>(SEARCH, { query: text, limit: 8, domainCode: state.kind });
      const have = new Set([...state.choices.tags.map((t) => t.id), ...(state.context?.records || []).filter((r) => r.tagged).map((r) => r.id)]);
      state.results = (data.searchEntities || []).filter((r) => !have.has(r.id));
      render(true);
    } catch (error) {
      fail(error);
    }
  }, 250);
}

/** Tag the synced email to a record, or untag it, straight away. */
async function retag(add: string[], remove: string[]): Promise<void> {
  const synced = state.context?.synced;
  if (!synced) return;
  state.busy = add.length ? 'Tagging…' : 'Untagging…';
  render();
  try {
    await graphql.request(TAG, { id: synced.id, add, remove });
    await loadContext();
    state.busy = null;
    render();
  } catch (error) {
    fail(error);
  }
}

function pick(result: State['results'][number]): void {
  state.results = [];
  state.query = '';
  if (state.context?.synced) { void retag([result.id], []); return; }
  state.choices.tags.push({ id: result.id, name: result.entityName, domain: result.domainName } as TaggedRecord);
  render();
}

async function publish(): Promise<void> {
  const { item, message } = state;
  if (!item || !message) return;
  state.error = null;
  try {
    const attachments: Array<{ name: string; contentType: string | null; base64: string }> = [];
    const chosen = message.attachments.filter((a) => state.choices.attachments.has(a.id));
    for (const [i, a] of chosen.entries()) {
      state.busy = `Reading ${a.name} (${i + 1} of ${chosen.length})…`;
      render();
      attachments.push({ name: a.name, contentType: a.contentType, base64: await attachmentBase64(item, a.id) });
    }
    state.busy = 'Publishing…';
    render();
    // Publishing again keeps the records tagged since.
    const kept = (state.context?.records || []).filter((r) => r.tagged).map((r) => ({ id: r.id, name: r.name, domain: r.domainName }));
    const choices = { ...state.choices, tags: [...state.choices.tags, ...kept] };
    const data = await graphql.request<{ crmPublishEmail: { created: boolean; staged: number; files: unknown[]; problems: string[] } }>(PUBLISH, {
      input: { ...publishInput(message, choices), attachments },
    });
    const r = data.crmPublishEmail;
    state.done = { created: r.created, staged: r.staged || 0, files: (r.files || []).length, problems: r.problems || [] };
    state.choices.tags = [];
    await loadContext();
    state.busy = null;
    render();
  } catch (error) {
    fail(error);
  }
}

async function readRecord(record: EmailRecord): Promise<void> {
  state.reads.set(record.id, { loading: true });
  render();
  try {
    const read = await post<{ found?: boolean; surface?: string; note?: string; tabs?: Record<string, { label: string; data: unknown }>; pane?: PaneTab[] }>('/api/outlook/record', {
      entityId: record.id, asOfDate: state.context?.asOf,
    });
    // The surface's pane summary: its important tabs first, each with the figures picked for it. A
    // server without one sends only the tabs, read at their first figures as before.
    const tabs = read.pane
      ? paneSections(read.pane, 4)
      : Object.values(read.tabs || {}).map((tab) => ({ label: tab.label, facts: tabFacts(tab.data, 8) })).filter((tab) => tab.facts.length);
    // read_surface's note is written for the assistant; the pane says it plainly.
    state.reads.set(record.id, { loading: false, surface: read.surface, note: read.found === false ? `Tapestrai has no page summary for a ${record.domainName.toLowerCase()} record yet. Open it in Tapestrai to see its values and links.` : undefined, tabs });
  } catch (error) {
    state.reads.set(record.id, { loading: false, error: error instanceof Error ? error.message : String(error) });
  }
  render();
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

function header(): HTMLElement {
  const session = auth.session();
  return el('div', {},
    el('h1', { textContent: 'Tapestrai CRM' }),
    el('div', { className: 'who' },
      el('span', { textContent: session ? `${session.email} · ${session.clientName}` : 'Not signed in' }),
      el('button', { className: 'link', textContent: 'Refresh', title: 'Read the selected email again', onclick: () => { void load(); } }),
      session ? el('button', { className: 'link', textContent: 'Sign out', onclick: () => { void auth.signOut().then(() => render()); } }) : null));
}

function signInView(): HTMLElement {
  return el('section', {}, el('h2', { textContent: 'Sign in' }), el('div', { className: 'body' },
    el('p', { textContent: 'Sign in with your Tapestrai account and choose the client your emails go to.' }),
    el('button', {
      className: 'primary', textContent: 'Sign in',
      onclick: async () => {
        const r = await signInWithDialog(auth, 'outlook');
        if (!r.ok) { state.error = r.message; render(); return; }
        await load();
      },
    })));
}

function link(href: string, text: string): HTMLAnchorElement {
  return el('a', { href: `${window.location.origin}${href}`, target: '_blank', rel: 'noopener', textContent: text });
}

function syncView(context: EmailContext): HTMLElement {
  const synced = context.synced;
  if (!synced) {
    return el('div', { className: 'banner' }, el('span', { className: 'tag new', textContent: 'Not in the CRM' }), ' Publish it to tag it to the people and records below.');
  }
  const tagged = context.records.filter((r) => r.why.includes('Tagged') || r.why.includes('On the email')).length;
  const files = synced.attachments?.length || 0;
  return el('div', { className: 'banner synced' },
    el('span', { className: 'tag known', textContent: 'Synced' }),
    ` Published ${day(synced.createdAt)}${synced.updatedAt && synced.updatedAt !== synced.createdAt ? `, updated ${day(synced.updatedAt)}` : ''}. Tagged to ${tagged} record${tagged === 1 ? '' : 's'}${files ? `, ${files} file${files === 1 ? '' : 's'} kept` : ''}${synced.private ? '. Private' : ''}. `,
    link(`/s/crm?tab=activity`, 'Open the CRM'));
}

function factList(facts: Fact[]): HTMLElement {
  return el('dl', { className: 'facts' }, ...facts.flatMap((fact) => [el('dt', { textContent: fact.label }), el('dd', { textContent: fact.value })]));
}

function crmCardBody(card: Record<string, unknown>): HTMLElement {
  const activity = cardActivity(card);
  const people = card.kind === 'company' ? ((card.people || []) as Array<Record<string, unknown>>).slice(0, 4) : [];
  return el('div', {},
    factList(cardFacts(card)),
    people.length ? el('div', { className: 'sub' }, el('h3', { textContent: 'People there' }),
      ...people.map((p) => el('p', { className: 'line', textContent: `${p.name}${p.title ? `, ${p.title}` : ''} · ${p.lastTouch ? `last ${day(p.lastTouch)}` : 'never touched'}` }))) : null,
    el('div', { className: 'sub' }, el('h3', { textContent: 'Latest activity' }),
      ...(activity.length ? activity.map((a) => el('p', { className: 'line', textContent: `${a.when} · ${a.kind} · ${a.subject}${a.with ? ` (${a.with})` : ''}` })) : [el('p', { className: 'line muted', textContent: 'Nothing recorded yet.' })])));
}

function recordReadBody(record: EmailRecord): HTMLElement {
  // Reads are kept for this pane session: the same deal on the next email opens at once.
  const read = state.reads.get(record.id);
  if (!read) return el('button', { className: 'secondary small', textContent: 'Show details from Tapestrai', onclick: () => { void readRecord(record); } });
  if (read.loading) return el('p', { className: 'line muted', textContent: `Reading the ${record.domainName.toLowerCase()} from Tapestrai, as its page shows it. This can take a few seconds…` });
  if (read.error) return el('p', { className: 'error', textContent: read.error });
  if (!read.tabs?.length) return el('p', { className: 'line muted', textContent: read.note || 'Nothing more to show here: open it in Tapestrai.' });
  return el('div', {}, read.surface ? el('p', { className: 'line muted', textContent: `From the ${read.surface}` }) : null,
    ...read.tabs.slice(0, 4).map((tab) => el('div', { className: 'sub' }, el('h3', { textContent: tab.label }), factList(tab.facts))));
}

function toggleRecord(record: EmailRecord): void {
  if (state.open.has(record.id)) { state.open.delete(record.id); render(); return; }
  state.open.add(record.id);
  // A record with no CRM card is read from Tapestry as soon as it is opened.
  if (!record.card && !state.reads.has(record.id)) { void readRecord(record); return; }
  render();
}

function recordView(record: EmailRecord): HTMLElement {
  const isOpen = state.open.has(record.id);
  const card = record.card;
  const status = card ? String(card.status || '') : '';
  const canUntag = record.tagged && Boolean(state.context?.synced) && state.context?.canWrite;
  const head = el('button', {
    type: 'button', className: 'rec-head', ariaExpanded: String(isOpen),
    onclick: () => toggleRecord(record),
  },
  el('span', { className: 'caret', textContent: isOpen ? '▾' : '▸' }),
  el('span', { className: 'rec-name', textContent: record.name }),
  status ? el('span', { className: `tag ${STALE_TONE[status] || 'plain'}`, textContent: STALE_LABEL[status] || status }) : null);
  return el('div', { className: 'rec' },
    el('div', { className: 'rec-top' }, head,
      el('span', { className: 'rec-acts' }, link(record.href, 'Open in Tapestrai'),
        canUntag ? el('button', { className: 'link', textContent: 'Untag', onclick: () => { void retag([], [record.id]); } }) : null)),
    el('p', { className: 'why', textContent: record.why.join(' · ') }),
    isOpen ? el('div', { className: 'rec-body' }, card ? crmCardBody(card) : recordReadBody(record)) : null);
}

function plural(name: string): string { return /y$/i.test(name) ? `${name.slice(0, -1)}ies` : `${name}s`; }

/** The order the types are listed in; any other type follows alphabetically. */
const GROUP_ORDER = ['Deal', 'Fund', 'Company', 'Contact', 'Person'];

function recordsView(context: EmailContext): HTMLElement {
  const groups = new Map<string, EmailRecord[]>();
  for (const record of context.records) groups.set(record.domainName, [...(groups.get(record.domainName) || []), record]);
  const rank = (name: string) => { const i = GROUP_ORDER.indexOf(name); return i < 0 ? GROUP_ORDER.length : i; };
  const names = [...groups.keys()].sort((x, y) => rank(x) - rank(y) || x.localeCompare(y));
  return el('section', {}, el('h2', { textContent: `In Tapestrai (${context.records.length})` }),
    el('div', { className: 'body' }, ...(names.length
      ? names.map((name) => el('div', { className: 'group' },
        el('h3', { className: 'group-head', textContent: `${(groups.get(name) || []).length === 1 ? name : plural(name)} (${(groups.get(name) || []).length})` }),
        ...(groups.get(name) || []).map(recordView)))
      : [el('p', { className: 'line muted', textContent: 'Nobody on this email is in the CRM yet, and it is tagged to nothing.' })])));
}

/** The people on an email already published: who they are now, staged or in the CRM. */
function peopleOnEmailView(message: MessageRead, context: EmailContext): HTMLElement {
  const rows = context.addresses.map((m) => {
    const outcome = addressOutcome(m);
    const name = displayName(message, m);
    return el('div', { className: 'person solo' },
      el('span', {}, el('span', { className: 'name', textContent: name }), el('span', { className: `tag ${outcome.tone}`, textContent: outcome.label })),
      el('span', { className: 'meta', textContent: `${name === m.address ? '' : `${m.address} · `}${outcome.note}` }));
  });
  return el('section', {}, el('h2', { textContent: `People on this email (${context.addresses.length})` }),
    el('div', { className: 'body' }, ...rows,
      el('p', { className: 'note', textContent: 'Staged people are waiting for review in the CRM\'s Staged contacts.' })));
}

function peopleView(message: MessageRead, context: EmailContext): HTMLElement {
  const rows = context.addresses.map((m) => {
    const outcome = addressOutcome(m);
    const box = el('input', { type: 'checkbox', checked: !state.choices.leftOff.has(m.address), title: 'Record this address on the email' });
    box.addEventListener('change', () => { if (box.checked) state.choices.leftOff.delete(m.address); else state.choices.leftOff.add(m.address); render(); });
    const name = displayName(message, m);
    return el('label', { className: 'person' }, box,
      el('span', {}, el('span', { className: 'name', textContent: name }), el('span', { className: `tag ${outcome.tone}`, textContent: outcome.label })),
      el('span', { className: 'meta', textContent: `${name === m.address ? '' : `${m.address} · `}${state.choices.leftOff.has(m.address) ? 'Left off this email.' : outcome.note}` }));
  });
  return el('section', {}, el('h2', { textContent: `Addresses on this email (${context.addresses.length})` }),
    el('div', { className: 'body' }, ...rows, el('p', { className: 'note', textContent: 'Untick an address to leave it off: it is not recorded, tagged or staged.' })));
}

function tagsView(): HTMLElement {
  const synced = Boolean(state.context?.synced);
  const input = el('input', { type: 'search', placeholder: 'Search a deal, fund, company or person…', ariaLabel: 'Tag to a record', value: state.query });
  input.addEventListener('input', () => { state.query = input.value; search(); });
  const kinds = el('div', { className: 'kinds', role: 'group', ariaLabel: 'Record type' }, ...KINDS.map((k) => el('button', {
    type: 'button', className: state.kind === k.code ? 'kind on' : 'kind', textContent: k.label,
    onclick: () => { state.kind = k.code; render(); search(); },
  })));
  const results = el('div', { className: 'results' }, ...state.results.map((r) => el('button', {
    type: 'button', textContent: `${r.entityName} · ${r.domainName}`, onclick: () => pick(r),
  })));
  const chips = el('div', { className: 'chips' }, ...state.choices.tags.map((t) => el('span', { className: 'chip' }, `${t.name} · ${t.domain}`,
    el('button', { type: 'button', textContent: '×', ariaLabel: `Remove ${t.name}`, onclick: () => { state.choices.tags = state.choices.tags.filter((x) => x.id !== t.id); render(); } }))));
  return el('section', { id: 'tags' }, el('h2', { textContent: 'Tag to a deal or other record' }), el('div', { className: 'body' }, kinds, input, results, chips,
    el('p', { className: 'note', textContent: synced
      ? 'Choosing a record tags this email to it now. Untag it from its entry above.'
      : 'For a deal, fund or anyone not on the email. The people on it and their companies are tagged already.' })));
}

function filesView(message: MessageRead): HTMLElement | null {
  if (!message.attachments.length) return null;
  return el('section', {}, el('h2', { textContent: `Files (${message.attachments.length})` }), el('div', { className: 'body' },
    ...message.attachments.map((a) => {
      const tooBig = a.size > MAX_ATTACHMENT_BYTES;
      const box = el('input', { type: 'checkbox', checked: state.choices.attachments.has(a.id), disabled: tooBig });
      box.addEventListener('change', () => { if (box.checked) state.choices.attachments.add(a.id); else state.choices.attachments.delete(a.id); });
      const size = a.size >= 1048576 ? `${(a.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(a.size / 1024))} KB`;
      return el('label', { className: 'check' }, box, el('span', { textContent: `${a.name} · ${size}${tooBig ? ' · over 25 MB, not kept' : a.inline ? ' · in the body' : ''}` }));
    }),
    el('p', { className: 'note', textContent: 'Kept with the email, and filed in Documents against every tagged record unless the email is private.' })));
}

function render(keepFocus = false): void {
  const searching = keepFocus && (document.activeElement as HTMLInputElement | null)?.type === 'search';
  const app = root();
  app.replaceChildren(header());
  if (state.error) app.append(el('p', { className: 'status error', role: 'alert', textContent: state.error }));
  if (!auth.session()) { app.append(signInView()); return; }
  if (!state.item) { app.append(el('p', { className: 'status', textContent: 'Open an email to see it in Tapestrai.' })); return; }
  const { message, context } = state;
  if (!message || !context) { app.append(el('p', { className: 'status', textContent: state.busy || 'Reading the email…' })); return; }
  app.append(
    el('p', { className: 'subject', textContent: message.subject || '(no subject)' }),
    el('p', { className: 'note', textContent: 'This is the email the pane was opened on. After selecting another email, open Tapestrai CRM from Apps again.' }),
    syncView(context));
  if (state.done) {
    const d = state.done;
    app.append(el('p', { className: 'ok', textContent: `${d.created ? 'Published' : 'Updated'}${d.files ? `, with ${d.files} file${d.files === 1 ? '' : 's'}` : ''}.${d.staged ? ` ${d.staged} new address${d.staged === 1 ? ' is' : 'es are'} waiting in Staged contacts.` : ''}` }),
      ...d.problems.map((p) => el('p', { className: 'error', textContent: p })));
  }
  app.append(recordsView(context));
  if (context.synced && !state.open.has('__republish')) app.append(peopleOnEmailView(message, context));
  if (context.canWrite) app.append(tagsView());
  if (!context.synced || state.open.has('__republish')) {
    app.append(peopleView(message, context));
    const files = filesView(message);
    if (files) app.append(files);
    const priv = el('input', { type: 'checkbox', checked: state.choices.private });
    priv.addEventListener('change', () => { state.choices.private = priv.checked; });
    app.append(el('label', { className: 'check' }, priv, el('span', { textContent: 'Private: only I can see the body and files. Everyone still sees that it happened.' })));
  }
  if (context.canWrite) {
    app.append(el('div', { className: 'actions' },
      context.synced && !state.open.has('__republish')
        ? el('button', { className: 'secondary', textContent: 'Publish again…', title: 'Choose addresses, files and Private again, then publish over the saved copy', onclick: () => { state.open.add('__republish'); render(); } })
        : el('button', { className: 'primary', textContent: state.busy || (context.synced ? 'Publish again' : 'Publish'), disabled: Boolean(state.busy), onclick: () => { void publish(); } }),
      state.busy && context.synced && !state.open.has('__republish') ? el('span', { className: 'line muted', textContent: state.busy }) : null));
  } else {
    app.append(el('p', { className: 'note', textContent: 'You can read the CRM in this client but not add to it.' }));
  }
  if (searching) {
    const again = app.querySelector<HTMLInputElement>('input[type=search]');
    if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
  }
}

Office.onReady(() => {
  // Another Outlook window signed in or out.
  window.addEventListener('storage', (event) => { if (event.key === SESSION_KEY) { auth.notifyExternalChange(); void load(); } });
  auth.onChange(() => render());
  // The pane stays open as the person moves between emails.
  try {
    Office.context.mailbox.addHandlerAsync(Office.EventType.ItemChanged, () => { void load(); });
  } catch {
    /* pinning is not supported here */
  }
  // Outlook does not always send ItemChanged (an unpinned pane, some Outlook builds), so
  // the pane also checks which email is selected and when it is shown again.
  const checkSelected = () => {
    const now = currentMessage();
    const nowId = now ? (now.itemId || now.internetMessageId || null) : null;
    const shownId = state.item ? (state.item.itemId || state.item.internetMessageId || null) : null;
    if (nowId !== shownId && !state.busy) void load();
  };
  window.setInterval(checkSelected, 1500);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkSelected(); });
  window.addEventListener('focus', checkSelected);
  void load();
}).catch((error: unknown) => {
  root().replaceChildren(el('p', { className: 'status error', textContent: `Outlook could not start Tapestrai: ${error instanceof Error ? error.message : String(error)}` }));
});
