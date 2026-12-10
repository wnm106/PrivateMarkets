/**
 * Capital call and distribution notices (docs/FUND_ACCOUNTING.md, section 5): one page per owner
 * an event touches, told from the event as the owners' records hold it. Pure: the figures are
 * capitalStory's (capital.ts), so a notice can never say other than the records do.
 */
import type { CapitalStory } from './capital';

type NoticeEvent = CapitalStory['events'][number];
const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch] as string));
const money = (amount: number) => (amount < 0 ? `(${Math.abs(amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })})` : amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

/** The rows of one owner's notice, label then amount or text, in the order they print. */
export function noticeRows(event: NoticeEvent, line: NonNullable<NoticeEvent['notice']>[number]): Array<[string, string]> {
  const call = event.kind === 'CALL';
  const total = (event.notice || []).reduce((sum, row) => sum + row.amount, 0);
  return [
    [call ? 'Amount called from you' : 'Amount distributed to you', money(line.amount)],
    [call ? 'Total called from all owners' : 'Total distributed to all owners', money(total)],
    ['Your share of the total', total ? `${((line.amount / total) * 100).toFixed(4).replace(/\.?0+$/, '')}%` : ''],
    ...(event.dueDate ? [[call ? 'Payment due' : 'Payment date', String(event.dueDate)] as [string, string]] : []),
    ...(event.what ? [['For', event.what] as [string, string]] : []),
    ['Your commitment', money(line.commitment)],
    ['Unfunded commitment before this notice', money(line.unfundedBefore)],
    ['Unfunded commitment after this notice', money(line.unfundedAfter)],
    [call ? 'Capital called from you to date' : 'Distributed to you to date', money(call ? line.calledToDate : line.distributedToDate)],
  ];
}

/** Every owner's notice for one call or distribution as a print view, a page each. Empty when the event carries none. */
export function capitalNoticeHtml(event: NoticeEvent, fund: string): string {
  if (!event.notice?.length) return '';
  const title = event.kind === 'CALL' ? 'Capital call notice' : 'Distribution notice';
  const pages = event.notice.map((line) => `<section><header><h1>${escapeHtml(fund)}</h1><h2>${title}</h2><p>${escapeHtml(event.date)}</p></header><p class="to">To: ${escapeHtml(line.owner)} (${escapeHtml(line.interest)})</p><table><tbody>${noticeRows(event, line).map(([label, value], index) => `<tr class="${index === 0 ? 'total' : ''}"><td>${escapeHtml(label)}</td><td class="num">${escapeHtml(value)}</td></tr>`).join('')}</tbody></table><p class="note">Figures are from the fund's record of its owners as of this notice. Payment instructions are sent separately.</p></section>`).join('');
  const css = 'body{font:12px/1.5 Helvetica,Arial,sans-serif;color:#111;margin:32px}section{page-break-after:always}section:last-child{page-break-after:auto}h1{font-size:16px;margin:0}h2{font-size:14px;margin:2px 0}header{text-align:center;margin-bottom:18px}header p{margin:2px 0;color:#444}.to{font-weight:600;margin:18px 0 10px}table{width:100%;border-collapse:collapse}td{padding:5px 6px;border-bottom:1px solid #ddd}.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}tr.total td{font-weight:600;border-bottom:1px solid #111}.note{margin-top:16px;color:#444}@page{margin:18mm}';
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(fund)} · ${title} ${escapeHtml(event.date)}</title><style>${css}</style></head><body>${pages}</body></html>`;
}

const cell = (value: string | number) => (typeof value === 'number' ? value.toFixed(2) : `"${String(value).replace(/"/g, '""')}"`);

/** The same notices as one CSV, a row per owner, for a mail merge or the administrator. */
export function capitalNoticeCsv(event: NoticeEvent, fund: string): string {
  if (!event.notice?.length) return '';
  const head = ['Fund', 'Notice', 'Day', 'Due', 'For', 'Interest', 'Owner', 'Amount', 'Commitment', 'Unfunded before', 'Unfunded after', 'Called to date', 'Distributed to date'];
  const rows = event.notice.map((line) => [fund, event.kind === 'CALL' ? 'Capital call' : 'Distribution', event.date, String(event.dueDate || ''), event.what || '', line.interest, line.owner, line.amount, line.commitment, line.unfundedBefore, line.unfundedAfter, line.calledToDate, line.distributedToDate]);
  return [head, ...rows].map((row) => row.map(cell).join(',')).join('\n');
}
