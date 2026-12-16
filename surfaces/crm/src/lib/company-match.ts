import type { CrmRecord } from './data';

/** Mailbox providers: an address at one says nothing about the person's company. */
export const FREE_MAIL = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'ymail.com', 'aol.com',
  'icloud.com', 'me.com', 'mac.com', 'proton.me', 'protonmail.com', 'gmx.com', 'gmx.net', 'zoho.com', 'mail.com', 'fastmail.com', 'pm.me',
  'yahoo.co.uk', 'hotmail.co.uk', 'outlook.co.uk', 'btinternet.com', 'comcast.net', 'verizon.net', 'att.net', 'sbcglobal.net', 'qq.com', '163.com',
]);

/** The host of a website or the domain of an email address, lower case, without www. */
export function domainFrom(value: string | null | undefined): string {
  let s = String(value ?? '').trim().toLowerCase();
  if (!s) return '';
  if (s.includes('@')) s = s.split('@').pop() || '';
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^www\./, '').split(/[/?#:\s]/)[0] || '';
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s) ? s : '';
}

export const isFreeMail = (domain: string) => FREE_MAIL.has(domain);

/** The domain an email address says about a company, or '' for a mailbox provider. */
export function companyDomainOf(email: string | null | undefined): string {
  const d = domainFrom(email);
  return d && !isFreeMail(d) ? d : '';
}

/** Every domain a company is known by: its Email Domains and the host of its Website. */
export function domainsOfCompany(c: CrmRecord): string[] {
  const listed = String(c.values.COMPANY_EMAIL_DOMAINS || '').split(/[,;\s]+/).map(domainFrom).filter(Boolean);
  const site = domainFrom(c.values.COMPANY_WEBSITE);
  return [...new Set(site ? [...listed, site] : listed)];
}

/** The company whose domains include this one (a subdomain such as mail.acme.com counts as acme.com). */
export function matchCompany(companies: CrmRecord[], domain: string): CrmRecord | null {
  if (!domain || isFreeMail(domain)) return null;
  const parts = domain.split('.');
  const suffixes = parts.slice(0, -1).map((_, i) => parts.slice(i).join('.'));
  for (const s of suffixes) {
    const hit = companies.find((c) => domainsOfCompany(c).includes(s));
    if (hit) return hit;
  }
  return null;
}

/** A first guess at a company name from a domain: acme-capital.com becomes Acme Capital. */
export function nameFromDomain(domain: string): string {
  const label = domain.split('.')[0] || '';
  return label.split(/[-_]/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}
