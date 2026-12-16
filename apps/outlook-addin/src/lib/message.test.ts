import { describe, expect, it } from 'vitest';
import { addressesOf, addressOutcome, defaultAttachments, displayName, htmlToText, MAX_ATTACHMENT_BYTES, publishInput, type AddressMatch, type MessageRead } from './message';

const message: MessageRead = {
  internetMessageId: '<abc@example.com>',
  conversationId: 'conv-1',
  subject: 'Re: term sheet',
  sentAt: '2026-12-12T10:00:00.000Z',
  from: { address: 'Tom@Ashgrove.example', name: 'Tom Abernathy' },
  to: [{ address: 'dana@meridian.example', name: 'Dana Ruiz' }, { address: 'tom@ashgrove.example', name: 'Tom' }],
  cc: [{ address: 'new.person@ashgrove.example', name: 'new.person@ashgrove.example' }],
  bodyHtml: '<html><head><style>p{}</style></head><body><p>Hello&nbsp;there</p><p>Figures &amp; notes<br>attached</p></body></html>',
  attachments: [
    { id: 'a1', name: 'figures.xlsx', contentType: 'application/vnd.ms-excel', size: 2048, inline: false },
    { id: 'a2', name: 'logo.png', contentType: 'image/png', size: 900, inline: true },
    { id: 'a3', name: 'huge.zip', contentType: 'application/zip', size: MAX_ATTACHMENT_BYTES + 1, inline: false },
  ],
};

const match = (over: Partial<AddressMatch>): AddressMatch => ({
  address: 'x@y.example', contactId: null, contactName: null, companyId: null, companyName: null, internal: false, staged: false, dismissed: false, ...over,
});

describe('outlook message', () => {
  it('lists every address once, lower case, from first', () => {
    expect(addressesOf(message)).toEqual(['tom@ashgrove.example', 'dana@meridian.example', 'new.person@ashgrove.example']);
  });

  it('names an address by the CRM, then the email, never by a name that is the address', () => {
    expect(displayName(message, match({ address: 'tom@ashgrove.example', contactName: 'Tomas Abernathy' }))).toBe('Tomas Abernathy');
    expect(displayName(message, match({ address: 'dana@meridian.example' }))).toBe('Dana Ruiz');
    expect(displayName(message, match({ address: 'new.person@ashgrove.example' }))).toBe('new.person@ashgrove.example');
  });

  it('says how each address is treated', () => {
    expect(addressOutcome(match({ internal: true })).label).toBe('Ours');
    expect(addressOutcome(match({ contactId: 'c1', companyName: 'Ashgrove' })).note).toContain('Ashgrove');
    expect(addressOutcome(match({ staged: true })).label).toBe('Staged');
    expect(addressOutcome(match({ dismissed: true })).label).toBe('Dismissed');
    expect(addressOutcome(match({ companyName: 'Ashgrove' })).label).toBe('New');
  });

  it('keeps real files within the limit by default', () => {
    expect([...defaultAttachments(message.attachments)]).toEqual(['a1']);
  });

  it('turns the body into text', () => {
    expect(htmlToText(message.bodyHtml)).toBe('Hello there\nFigures & notes\nattached');
  });

  it('builds the publish input, leaving off unticked addresses', () => {
    const input = publishInput(message, { leftOff: new Set(['new.person@ashgrove.example']), tags: [{ id: 'd1', name: 'Deal', domain: 'Deal' }, { id: 'd1', name: 'Deal', domain: 'Deal' }], private: true, attachments: new Set() });
    expect(input.from).toEqual({ address: 'tom@ashgrove.example', name: 'Tom Abernathy' });
    expect(input.to.map((m) => m.address)).toEqual(['dana@meridian.example', 'tom@ashgrove.example']);
    expect(input.cc).toEqual([]);
    expect(input.tags).toEqual(['d1']);
    expect(input.private).toBe(true);
    expect(input.internetMessageId).toBe('<abc@example.com>');
  });
});
