'use client';

/**
 * The pieces every onboarding flow is built from (docs/ONBOARDING.md), and New loan in Accounting too:
 *
 * - RecordFields: a new record's name, code and template, its required fields up front, and the rest of
 *   its template under More fields, grouped by the template's sections.
 * - RelatedRecord: a record this one is linked to, picked from those on file or set up new on the spot.
 * - RowsSection: rows of records made with this one (a deal's tranches, a fund's commitments).
 *
 * Which fields are required and which wait under More fields is worked out by nodeLayout, from the catalog.
 */
import { useState, type ReactNode } from 'react';
import { Derived } from '@/components/detail/DerivedValue';
import { AttributeValueInput } from '@/components/forms/AttributeValueInput';
import { EntityReferencePicker } from '@/components/forms/EntityReferencePicker';
import { blankRecord, type FormRecord } from '@/lib/onboarding-form';
import { pluralLabel, type FlowNode } from '@tapestrai/graphql/src/lib/onboarding/flows';
import { codeFromName, nodeLayout, type LaidOutField, type OnboardingCatalog } from '@tapestrai/graphql/src/lib/onboarding/plan';

/** A typed-in value: right-click says where it goes. */
function Typed({ name, how, children }: { name: string; how: string; children: ReactNode }) {
  return <Derived name={name} how={() => ({ title: name, value: 'Typed in here', formula: how })}>{children}</Derived>;
}

/** Read-only text that answers right-click with how it is worked out. */
export function Told({ name, value, formula }: { name: string; value: string | number | null | undefined; formula: string }) {
  const text = value == null || value === '' ? '—' : String(value);
  return <Derived name={name} how={() => ({ title: name, value: text, formula })}>{text}</Derived>;
}

function FieldInput({ field, record, label, valuesFrom, value, onChange, onFile }: { field: LaidOutField; record: string; label: string; valuesFrom: string; value: string; onChange: (value: string) => void; onFile?: boolean }) {
  const how = onFile
    ? `${field.name} (${field.code}) on the ${label.toLowerCase()} ${record || ''}: its value on file at your As Of and Known dates. A changed value is saved from the Manual source, holding from ${valuesFrom}; clearing a box leaves the value on file as it is.${field.mustFill && !value ? ' Required: left to finish.' : ''}${field.description ? ` ${field.description}` : ''}`
    : `Saved as ${field.name} (${field.code}) on the new ${label.toLowerCase()} ${record || ''}, from the Manual source, holding from ${valuesFrom}.${field.mustFill ? ' Required: left blank, it is listed to finish later.' : ''}${field.description ? ` ${field.description}` : ''}`;
  const missing = field.mustFill && !value.trim() && field.dataType.toUpperCase() !== 'BOOLEAN';
  return (
    <label className={`sup-field onb-field${missing && onFile ? ' is-missing' : ''}`}>
      <span>{field.name}{field.mustFill && <b className="onb-req" aria-label="required"> *</b>}</span>
      <Typed name={`${label}: ${field.name}`} how={how}>
        {field.dataType.toUpperCase() === 'BOOLEAN' ? (
          // A yes/no field is picked, not typed; left blank, a required one is saved as No.
          <select className="text-input" value={value} aria-label={`${label} ${field.name}`} onChange={(event) => onChange(event.target.value)}>
            <option value="">{field.mustFill ? 'No (blank)' : 'Select...'}</option>
            <option value="true">Yes</option>
            <option value="false">No</option>
          </select>
        ) : (
          <AttributeValueInput attributeCode={field.code} dataType={field.dataType} value={value} onChange={onChange} ariaLabel={`${label} ${field.name}`} className="text-input" />
        )}
      </Typed>
    </label>
  );
}

/** A new record's identity and fields: required up front, the rest of its template under More fields. */
export function RecordFields({ node, catalog, record, onChange, valuesFrom, namePlaceholder, hideName, exclude, upFrontHidden }: {
  node: FlowNode;
  catalog: OnboardingCatalog | null;
  record: FormRecord;
  onChange: (next: FormRecord) => void;
  valuesFrom: string;
  namePlaceholder?: string;
  /** The caller names the record itself (New loan's facility name). */
  hideName?: boolean;
  /** Fields the caller asks for itself. */
  exclude?: string[];
  /** Show only More fields: the caller asks for the record's key terms itself (New loan's facility). */
  upFrontHidden?: boolean;
}) {
  const [more, setMore] = useState(false);
  const domain = catalog?.domains[node.domain];
  const layout = nodeLayout(node, domain, record.template || null);
  const skip = new Set(exclude || []);
  const upFront = upFrontHidden ? [] : layout.upFront.filter((field) => !skip.has(field.code));
  const moved = upFrontHidden ? [{ section: 'Key fields', fields: layout.upFront }] : [];
  const groups = [...moved, ...layout.more].map((group) => ({ ...group, fields: group.fields.filter((field) => !skip.has(field.code)) })).filter((group) => group.fields.length);
  const moreCount = groups.reduce((sum, group) => sum + group.fields.length, 0);
  const filledMore = groups.reduce((sum, group) => sum + group.fields.filter((field) => (record.attributes[field.code] || '').trim()).length, 0);
  const set = (code: string, value: string) => onChange({ ...record, attributes: { ...record.attributes, [code]: value } });
  const label = node.label;
  if (!catalog) return <p className="resp-note">Loading the {label.toLowerCase()} fields…</p>;
  if (!domain) return <p className="resp-note">{label} records are not set up for this client.</p>;
  const field = (row: LaidOutField) => <FieldInput key={row.code} field={row} record={record.name} label={label} valuesFrom={valuesFrom} value={record.attributes[row.code] || ''} onChange={(value) => set(row.code, value)} onFile={Boolean(record.id)} />;
  return (
    <div className="onb-fields">
      {record.id && !hideName && (
        <dl className="onb-facts onb-made">
          <dt>Name</dt><dd><Told name={`${label}: Name`} value={record.name || 'On file'} formula={`The ${label.toLowerCase()} this onboarding made, as on file. Rename it on its own page.`} /></dd>
          <dt>Code</dt><dd><Told name={`${label}: Code`} value={record.code || 'On file'} formula="The code it was created with." /></dd>
        </dl>
      )}
      {!record.id && !hideName && (
        <div className="onb-grid">
          <label className="sup-field onb-field onb-wide">
            <span>Name{!node.defaultName && <b className="onb-req" aria-label="required"> *</b>}</span>
            <Typed name={`${label}: Name`} how={`The new ${label.toLowerCase()}'s name.${node.defaultName ? ' Blank names it from the records around it.' : ''}`}>
              <input className="text-input" type="text" value={record.name} placeholder={namePlaceholder || (node.defaultName ? 'Named for you when blank' : '')} aria-label={`${label} name`} onChange={(event) => onChange({ ...record, name: event.target.value })} />
            </Typed>
          </label>
          <label className="sup-field onb-field">
            <span>Code</span>
            <Typed name={`${label}: Code`} how="The record's code, unique for the client. Blank makes one from the type and the name, numbered if it is taken.">
              <input className="text-input" type="text" value={record.code} placeholder={record.name ? codeFromName(node.domain, record.name) : 'Made from the name'} aria-label={`${label} code`} onChange={(event) => onChange({ ...record, code: event.target.value })} />
            </Typed>
          </label>
          {domain.templates.length > 1 && (
            <label className="sup-field onb-field">
              <span>Template</span>
              <Typed name={`${label}: Template`} how="Which fields the record carries and which are required. The type's standard template unless another is chosen.">
                <select className="text-input" value={layout.template?.code || ''} aria-label={`${label} template`} onChange={(event) => onChange({ ...record, template: event.target.value })}>
                  {domain.templates.map((row) => <option key={row.code} value={row.code}>{row.name}</option>)}
                </select>
              </Typed>
            </label>
          )}
        </div>
      )}
      {upFront.length > 0 && <div className="onb-grid">{upFront.map(field)}</div>}
      {moreCount > 0 && (
        <div className="onb-more">
          <button type="button" className="onb-more-toggle" aria-expanded={more} onClick={() => setMore(!more)}>
            {more ? '▾' : '▸'} {upFrontHidden ? `More ${label.toLowerCase()} fields` : 'More fields'} <Told name={`${label}: More fields`} value={filledMore ? `${filledMore} of ${moreCount} filled` : moreCount} formula={`The rest of the ${layout.template?.name || 'template'}'s fields: none is required. Worked-out and read-only fields are left out.`} />
          </button>
          {more && groups.map((group) => (
            <div key={group.section} className="onb-more-group">
              <div className="onb-more-head">{group.section}</div>
              <div className="onb-grid">{group.fields.map(field)}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** The records under a record: single related ones as boxes, rows as their own sections. */
function Under({ node, catalog, record, onChange, valuesFrom, inherited }: { node: FlowNode; catalog: OnboardingCatalog | null; record: FormRecord; onChange: (next: FormRecord) => void; valuesFrom: string; inherited?: Record<string, string> }) {
  const singles = (node.children || []).filter((child) => !child.many);
  if (!singles.length) return null;
  return (
    <div className="onb-related-list">
      {singles.map((child) => (
        <RelatedRecord
          key={child.key}
          node={child}
          catalog={catalog}
          record={record.children[child.key]?.[0] || blankRecord(child)}
          onChange={(next) => onChange({ ...record, children: { ...record.children, [child.key]: [next] } })}
          valuesFrom={valuesFrom}
          inherited={inherited}
        />
      ))}
    </div>
  );
}

/** A record this one is linked to: one on file, or a new one with its own required fields. */
export function RelatedRecord({ node, catalog, record, onChange, valuesFrom, inherited }: {
  node: FlowNode;
  catalog: OnboardingCatalog | null;
  record: FormRecord;
  onChange: (next: FormRecord) => void;
  valuesFrom: string;
  /** What a new record here is linked to without asking, such as a new tranche security's issuer. */
  inherited?: Record<string, string>;
}) {
  const domainName = catalog?.domains[node.domain]?.name || node.label;
  const note = inherited?.[node.key];
  if (record.id) {
    // Made by this onboarding earlier: its fields are filled in here, it is not picked again.
    return (
      <div className="onb-related">
        <div className="onb-related-head">
          <span className="onb-related-label">{node.label}{node.optional ? <em className="onb-optional"> optional</em> : <b className="onb-req" aria-label="required"> *</b>}</span>
          <span className="acct-pill">Made earlier</span>
        </div>
        <RecordFields node={node} catalog={catalog} record={record} onChange={onChange} valuesFrom={valuesFrom} />
        <Under node={node} catalog={catalog} record={record} onChange={onChange} valuesFrom={valuesFrom} inherited={inherited} />
      </div>
    );
  }
  return (
    <div className="onb-related">
      <div className="onb-related-head">
        <span className="onb-related-label">{node.label}{node.optional ? <em className="onb-optional"> optional</em> : <b className="onb-req" aria-label="required"> *</b>}</span>
        <div className="onb-switch" role="radiogroup" aria-label={`${node.label}: on file or new`}>
          <button type="button" role="radio" aria-checked={record.mode === 'PICK'} className={record.mode === 'PICK' ? 'on' : ''} onClick={() => onChange({ ...record, mode: 'PICK' })}>On file</button>
          <button type="button" role="radio" aria-checked={record.mode === 'NEW'} className={record.mode === 'NEW' ? 'on' : ''} onClick={() => onChange({ ...record, mode: 'NEW' })}>New</button>
        </div>
      </div>
      <p className="onb-help">{node.help}</p>
      {record.mode === 'PICK' ? (
        <label className="sup-field onb-field onb-wide">
          <span>{domainName} on file</span>
          <Typed name={`${node.label}: on file`} how={`A ${domainName.toLowerCase()} already on file, searched by name. It is linked to, not changed.`}>
            <EntityReferencePicker domainCode={node.domain} value={record.existingId} onChange={(value) => onChange({ ...record, existingId: value })} ariaLabel={`${node.label} on file`} placeholder={`Search ${domainName.toLowerCase()} by name`} className="text-input" />
          </Typed>
        </label>
      ) : (
        <>
          {note && <p className="onb-help">{note}</p>}
          <RecordFields node={node} catalog={catalog} record={record} onChange={onChange} valuesFrom={valuesFrom} />
          <Under node={node} catalog={catalog} record={record} onChange={onChange} valuesFrom={valuesFrom} inherited={inherited} />
        </>
      )}
    </div>
  );
}

/** A new record with the single records it links to, as one box: the flow's root, or a row. */
export function NewRecord({ node, catalog, record, onChange, valuesFrom, inherited }: { node: FlowNode; catalog: OnboardingCatalog | null; record: FormRecord; onChange: (next: FormRecord) => void; valuesFrom: string; inherited?: Record<string, string> }) {
  return (
    <>
      <RecordFields node={node} catalog={catalog} record={record} onChange={onChange} valuesFrom={valuesFrom} />
      <Under node={node} catalog={catalog} record={record} onChange={onChange} valuesFrom={valuesFrom} inherited={inherited} />
    </>
  );
}

/** Rows made with the record: each a card with its own fields and related records. */
export function RowsSection({ node, catalog, rows, onChange, valuesFrom, inherited }: { node: FlowNode; catalog: OnboardingCatalog | null; rows: FormRecord[]; onChange: (rows: FormRecord[]) => void; valuesFrom: string; inherited?: Record<string, string> }) {
  const heading = pluralLabel(node.label);
  const plural = heading.toLowerCase();
  return (
    <section className="acct-section">
      <h4>{heading}<span className="acct-aside"><Told name={heading} value={rows.length} formula={`The ${plural} made with this record. ${node.help}`} /></span></h4>
      <p className="onb-help">{node.help}</p>
      {rows.length === 0 && <p className="resp-note">No {plural} yet. Choose Add a {node.label.toLowerCase()} if there are any.</p>}
      {rows.map((row, index) => (
        <div key={row.key} className="onb-row">
          <div className="onb-row-head">
            <span>{node.label} {index + 1}{row.name ? `: ${row.name}` : ''}</span>
            {row.id
              ? <span className="acct-pill">Made earlier</span>
              : <button type="button" className="btn btn-sm" onClick={() => onChange(rows.filter((item) => item.key !== row.key))}>Remove</button>}
          </div>
          <NewRecord node={node} catalog={catalog} record={row} onChange={(next) => onChange(rows.map((item) => (item.key === row.key ? next : item)))} valuesFrom={valuesFrom} inherited={inherited} />
        </div>
      ))}
      <div className="acct-actions">
        <button type="button" className="btn btn-sm" onClick={() => onChange([...rows, blankRecord(node, rows.length)])}>Add a {node.label.toLowerCase()}</button>
      </div>
    </section>
  );
}
