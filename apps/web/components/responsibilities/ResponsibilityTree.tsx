'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { graphqlQuery } from '@/lib/graphql';
import { TREE_RECORDS_QUERY, type TreeRecord, type TreeTarget, type TreeType } from '@/lib/responsibilities';

/**
 * Entity types and their entities, to drill into. A type opens to its entities,
 * read a page at a time. Choosing a row highlights it; the panel beside the tree
 * shows what is assigned there.
 */

const PAGE = 25;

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
  selected: TreeTarget | null;
  onSelect: (target: TreeTarget) => void;
}

export function ResponsibilityTree({ types, assignedOnly, searching, selected, onSelect }: ResponsibilityTreeProps) {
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

  function setOpen(code: string, open: boolean) {
    setOpened((all) => ({ ...all, [code]: open }));
    if (open && !openByDefault && !pagesRef.current[code]) void loadPage(code);
  }

  // Choosing an entity elsewhere on the page opens the type it sits in.
  const selectedEntityType = selected?.subjectType === 'ENTITY' ? selected.domainCode : null;
  const selectedEntityId = selected?.subjectType === 'ENTITY' ? selected.id : null;
  useEffect(() => {
    if (selectedEntityType) setOpen(selectedEntityType, true);
    // Only a new choice opens a type, so it can still be closed afterwards.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEntityType, selectedEntityId]);

  const isSelected = (subjectType: TreeTarget['subjectType'], id: string) => selected?.subjectType === subjectType && selected.id === id;

  function recordRow(code: string, typeName: string, record: TreeRecord, depth: number) {
    const active = isSelected('ENTITY', record.entityId);
    const mine = record.rows.some((row) => row.isMine);
    return (
      <li key={record.entityId} role="treeitem" aria-selected={active}>
        <div className={`resp-node${active ? ' is-selected' : ''}`} style={{ paddingLeft: 32 + depth * 18 }}>
          <button
            type="button"
            className="resp-pick"
            aria-current={active ? 'true' : undefined}
            onClick={() => onSelect({ subjectType: 'ENTITY', id: record.entityId, name: record.entityName, domainCode: code, typeName })}
          >
            <span className="resp-node-name">{record.entityName}</span>
            {record.rows.length > 0 && <span className="resp-tag">{record.rows.length} assigned</span>}
            {mine && <span className="resp-tag resp-tag-mine">You</span>}
          </button>
        </div>
      </li>
    );
  }

  return (
    <ul className="resp-tree" role="tree" aria-label="Entity types and entities">
      {types.map(({ domain, depth, showGroup, typeRows, records }) => {
        const code = domain.code.toUpperCase();
        const open = opened[code] ?? openByDefault;
        const page = pages[code];
        const listed = new Set(records.map((record) => record.entityId));
        const others = openByDefault || !page ? [] : page.records.filter((record) => !listed.has(record.entityId));
        const below = records.filter((record) => record.rows.length > 0).length;
        const active = isSelected('DOMAIN', code);
        const indent = { paddingLeft: 32 + depth * 18 };
        return (
          <li key={code} role="treeitem" aria-expanded={open} aria-selected={active}>
            {showGroup && domain.groupName && <div className="resp-group">{domain.groupName}</div>}
            <div className={`resp-node resp-node-type${active ? ' is-selected' : ''}`} style={{ paddingLeft: depth * 18 }}>
              <button type="button" className="resp-caret" onClick={() => setOpen(code, !open)} aria-label={`${open ? 'Close' : 'Open'} ${domain.name}`}>
                <span aria-hidden>{open ? '▾' : '▸'}</span>
              </button>
              <button
                type="button"
                className="resp-pick"
                aria-current={active ? 'true' : undefined}
                onClick={() => {
                  onSelect({ subjectType: 'DOMAIN', id: code, name: domain.name, domainCode: code, typeName: domain.name });
                  setOpen(code, true);
                }}
              >
                <span className="resp-node-name">{domain.name}</span>
                {page?.total != null && <span className="resp-scope">{page.total.toLocaleString()}</span>}
                {typeRows.length > 0 && <span className="resp-tag">{typeRows.length} assigned</span>}
                {typeRows.some((row) => row.isMine) && <span className="resp-tag resp-tag-mine">You</span>}
                {below > 0 && <span className="resp-scope">{below.toLocaleString()} assigned below</span>}
              </button>
            </div>
            {open && (
              <ul role="group">
                {records.map((record) => recordRow(code, domain.name, record, depth))}
                {others.map((record) => recordRow(code, domain.name, { ...record, rows: [] }, depth))}
                {!openByDefault && page?.error && (
                  <li className="resp-tree-note resp-error" role="alert" style={indent}>
                    {page.error} <button type="button" className="btn btn-sm" onClick={() => void loadPage(code)}>Try again</button>
                  </li>
                )}
                {!openByDefault && page?.loading && <li className="resp-tree-note" style={indent}>Loading…</li>}
                {!openByDefault && page && !page.loading && page.more && (
                  <li className="resp-tree-note" style={indent}>
                    <button type="button" className="btn btn-sm" onClick={() => void loadPage(code)}>Show more</button>
                  </li>
                )}
                {!openByDefault && page && !page.loading && !page.error && page.total === 0 && records.length === 0 && (
                  <li className="resp-tree-note" style={indent}>No entities of this type yet.</li>
                )}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}
