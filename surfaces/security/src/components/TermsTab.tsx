'use client';

import { useMemo, useState } from 'react';
import type { AttrValue, SecurityBook } from '../lib/data';
import { onSecurity } from '../lib/binds';
import { fmtDay, fmtNum, words } from '../lib/format';
import { Bound, Derived } from './common';
import { countHow } from '../lib/how';
import { Line, Section } from './ui';

const ALL = '__all__';

/** How many attributes a section holds; right-click lists them. */
function Count({ name, attrs }: { name: string; attrs: AttrValue[] }) {
  return <Derived name={`Attributes in ${name}`} how={() => countHow(`Attributes in ${name}`, 'Attributes with a value on the security record at the As Of date, in this section of its template.', String(attrs.length), attrs.map((a) => ({ label: a.name, value: a.value })))}>{attrs.length}</Derived>;
}

/** A stored value as read: numbers tidied, dates spelled out, codes as words. */
function shown(a: AttrValue): string {
  const type = (a.dataType || '').toUpperCase();
  if (type === 'DATE' && /^\d{4}-\d{2}-\d{2}/.test(a.value)) return fmtDay(a.value);
  if (a.numeric != null && /NUM|DEC|INT|CURRENCY|PERCENT|FLOAT/.test(type)) return Math.abs(a.numeric) >= 1000 ? a.numeric.toLocaleString('en-US', { maximumFractionDigits: 2 }) : fmtNum(a.numeric, 4);
  if (/^(true|false)$/i.test(a.value)) return /^true$/i.test(a.value) ? 'Yes' : 'No';
  return words(a.value);
}

/**
 * Every attribute on the security's record, by its template's sections. The sections are picked
 * from the list beside the panel (more than a handful of peers), and the open one is in the URL.
 */
export function TermsTab({ book, section, onSection }: { book: SecurityBook; section: string | null; onSection: (s: string | null) => void }) {
  const [find, setFind] = useState('');
  const sections = useMemo(() => {
    const order: string[] = [];
    const by = new Map<string, AttrValue[]>();
    for (const a of book.attributes) {
      if (!by.has(a.section)) { by.set(a.section, []); order.push(a.section); }
      by.get(a.section)!.push(a);
    }
    return order.map((name) => ({ name, attrs: by.get(name)! }));
  }, [book.attributes]);
  const q = find.trim().toLowerCase();
  const open = q ? ALL : section && sections.some((s) => s.name === section) ? section : (sections[0]?.name ?? ALL);
  const list = open === ALL ? book.attributes : sections.find((s) => s.name === open)?.attrs ?? [];
  const visible = q ? list.filter((a) => a.name.toLowerCase().includes(q) || a.code.toLowerCase().includes(q) || a.value.toLowerCase().includes(q)) : list;
  const sec = book.security!;
  if (!book.attributes.length) return <div className="x-panel"><p className="x-empty">The security record has no values at the As Of date.</p></div>;
  return (
    <div className="x-panel">
      <div className="x-terms">
        <nav className="x-sections" aria-label="Sections of the template">
          <input type="search" placeholder="Find an attribute" aria-label="Find an attribute" value={find} onChange={(e) => setFind(e.target.value)} />
          {sections.map((s) => (
            <button key={s.name} type="button" className={open === s.name ? 'is-on' : undefined} aria-current={open === s.name ? 'true' : undefined} onClick={() => { setFind(''); onSection(s.name === sections[0]?.name ? null : s.name); }}>
              <span>{s.name}</span><Count name={s.name} attrs={s.attrs} />
            </button>
          ))}
          <button type="button" className={open === ALL && !q ? 'is-on' : undefined} onClick={() => { setFind(''); onSection(ALL); }}>
            <span>Every attribute</span><Count name="Every attribute" attrs={book.attributes} />
          </button>
        </nav>
        <Section title={q ? `Attributes matching “${find.trim()}”` : open === ALL ? 'Every attribute' : open} aside={book.security?.templateName ?? undefined}>
          {visible.length ? (
            <div className="x-attrs">
              {visible.map((a) => (
                <Line key={a.code} label={<span title={a.validFrom ? `${a.code} · from ${fmtDay(a.validFrom)}` : a.code}>{a.name}</span>}>
                  <Bound {...onSecurity(sec, a.code, a.name)} value={a.value}>{shown(a)}</Bound>
                </Line>
              ))}
            </div>
          ) : <p className="acct-muted">No attribute matches.</p>}
        </Section>
      </div>
    </div>
  );
}
