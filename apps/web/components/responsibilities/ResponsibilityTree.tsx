'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { domainHref } from '@/lib/domain-routes';
import { graphqlQuery } from '@/lib/graphql';
import {
  coverageLabel,
  holderLabel,
  TREE_RECORDS_QUERY,
  type Responsibility,
  type TreeRecord,
  type TreeType,
} from '@/lib/responsibilities';

/**
 * Entity types and their entities, with who is assigned to each. A type opens to
 * its entities, read a page at a time. Assigning happens on the row itself.
 */

const PAGE = 25;

/** What an assignment form is open on. */
export interface TreeTarget {
  subjectType: 'ENTITY' | 'DOMAIN';
  /** The domain code of a type, or the id of an entity. */
  id: string;
  name: string;
}

interface Page {
  records: Array<{ entityId: string; entityName: string }>;
  total: number | null;
  after: string | null;
  more: boolean;
  loading: boolean;
  error: string;
}

const EMPTY_PAGE: Page = { records: [], total: null, after: null, more: false, loading: false, error: '' };

interface ResponsibilityTreeProps {
  types: TreeType[];
  /** One person's view: only what is assigned to them, all open, nothing read page by page. */
  assignedOnly: boolean;
  /** A search lists its matches instead of paging through each type. */
  searching: boolean;
  canManage: boolean;
  target: TreeTarget | null;
  onAssign: (target: TreeTarget) => void;
  onRemove: (row: Responsibility) => void;
  /** The assignment form, drawn under the row it is for. */
  form: ReactNode;
}

export function ResponsibilityTree({ types, assignedOnly, searching, canManage, target, onAssign, onRemove, form }: ResponsibilityTreeProps) {
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const [pages, setPages] = useState<Record<string, Page>>({});
  const pagesRef = useRef(pages);
  pagesRef.current = pages;

  const loadPage = useCallback(async (code: string) => {
    const current = pagesRef.current[code] || EMPTY_PAGE;
    if (current.loading) return;
    const loading = { ...current, loading: true, error: '' };
    pagesRef.current = { ...pagesRef.current, [code]: loading };
    setPages((all) => ({ ...all, [code]: loading }));
    const result = await graphqlQuery<
      {
        entities: {
          edges: Array<{ node: { id: string; entityName: string } }>;
          pageInfo: { hasNextPage: boolean; endCursor: string | null };
          totalCount: number;
        };
      },
      { domainCode: string; first: number; after: string | null }
    >(TREE_RECORDS_QUERY, { domainCode: code, first: PAGE, after: current.after }, 'network-only');
    const found = result.data?.entities;
    setPages((all) => ({
      ...all,
      [code]: found
        ? {
            records: [...current.records, ...found.edges.map((edge) => ({ entityId: edge.node.id, entityName: edge.node.entityName }))],
            total: found.totalCount,
            after: found.pageInfo.endCursor,
            more: found.pageInfo.hasNextPage,
            loading: false,
            error: '',
          }
        : { ...current, loading: false, error: result.error?.message || 'The entities could not be loaded.' },
    }));
  }, []);

  // A search or a person's view starts open; the full tree starts closed.
  const openByDefault = assignedOnly || searching;
  useEffect(() => setOpened({}), [openByDefault]);

  function toggle(code: string, open: boolean) {
    setOpened((all) => ({ ...all, [code]: !open }));
    if (!open && !openByDefault && !pagesRef.current[code]) void loadPage(code);
  }

  function chips(rows: Responsibility[]) {
    return rows.map((row) => (
      <span key={row.id} className="resp-chip">
        <span className="resp-chip-text">
          <span className="resp-chip-who">
            {holderLabel(row)}
            {row.isMine && ' (you)'}
            {row.isBackup && <span className="resp-tag">Backup</span>}
          </span>
          <span className="resp-scope">{coverageLabel(row)}</span>
          {row.note && <span className="resp-scope">{row.note}</span>}
        </span>
        {row.canManage && (
          <button type="button" className="resp-chip-remove" onClick={() => onRemove(row)} aria-label={`Remove ${holderLabel(row)}`} title="Remove">
            ×
          </button>
        )}
      </span>
    ));
  }

  function assignButton(next: TreeTarget) {
    if (!canManage) return null;
    return (
      <button type="button" className="btn btn-sm" onClick={() => onAssign(next)} aria-label={`Assign someone to ${next.name}`}>
        Assign
      </button>
    );
  }

  const isTarget = (subjectType: TreeTarget['subjectType'], id: string) => target?.subjectType === subjectType && target.id === id;

  function recordRow(code: string, record: TreeRecord, depth: number) {
    return (
      <li key={record.entityId} role="treeitem" aria-selected={false}>
        <div className="resp-node resp-node-record" style={{ paddingLeft: 36 + depth * 20 }}>
          <Link href={`${domainHref(code)}/${record.entityId}`} className="resp-node-name">{record.entityName}</Link>
          <span className="resp-chips">{chips(record.rows)}</span>
          {assignButton({ subjectType: 'ENTITY', id: record.entityId, name: record.entityName })}
        </div>
        {isTarget('ENTITY', record.entityId) && <div style={{ paddingLeft: 36 + depth * 20 }}>{form}</div>}
      </li>
    );
  }

  return (
    <ul className="resp-tree" role="tree" aria-label="Entity types and entities">
      {types.map(({ domain, depth, showGroup, typeRows, records }) => {
        const code = domain.code.toUpperCase();
        const open = opened[code] ?? openByDefault;
        const page = pages[code];
        const assigned = new Set(records.map((record) => record.entityId));
        const others = openByDefault || !page ? [] : page.records.filter((record) => !assigned.has(record.entityId));
        const assignedCount = records.filter((record) => record.rows.length > 0).length;
        return (
          <li key={code} role="treeitem" aria-expanded={open} aria-selected={false}>
            {showGroup && domain.groupName && <div className="resp-group">{domain.groupName}</div>}
            <div className="resp-node resp-node-type" style={{ paddingLeft: depth * 20 }}>
              <button type="button" className="resp-toggle" onClick={() => toggle(code, open)}>
                <span aria-hidden>{open ? '▾' : '▸'}</span>
                <span className="resp-node-name">{domain.name}</span>
                {page?.total != null && <span className="resp-scope">{page.total.toLocaleString()} {page.total === 1 ? 'entity' : 'entities'}</span>}
                {assignedCount > 0 && <span className="resp-scope">{assignedCount.toLocaleString()} assigned individually</span>}
              </button>
              <span className="resp-chips">{chips(typeRows)}</span>
              {assignButton({ subjectType: 'DOMAIN', id: code, name: `every ${domain.name}` })}
            </div>
            {isTarget('DOMAIN', code) && <div style={{ paddingLeft: depth * 20 }}>{form}</div>}
            {open && (
              <ul role="group">
                {records.map((record) => recordRow(code, record, depth))}
                {others.map((record) => recordRow(code, { ...record, rows: [] }, depth))}
                {!openByDefault && page?.error && (
                  <li className="resp-tree-note resp-error" role="alert" style={{ paddingLeft: 36 + depth * 20 }}>
                    {page.error} <button type="button" className="btn btn-sm" onClick={() => void loadPage(code)}>Try again</button>
                  </li>
                )}
                {!openByDefault && page?.loading && <li className="resp-tree-note" style={{ paddingLeft: 36 + depth * 20 }}>Loading…</li>}
                {!openByDefault && page && !page.loading && page.more && (
                  <li className="resp-tree-note" style={{ paddingLeft: 36 + depth * 20 }}>
                    <button type="button" className="btn btn-sm" onClick={() => void loadPage(code)}>Show more</button>
                  </li>
                )}
                {!openByDefault && page && !page.loading && !page.error && page.total === 0 && records.length === 0 && (
                  <li className="resp-tree-note" style={{ paddingLeft: 36 + depth * 20 }}>No entities of this type yet.</li>
                )}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}
