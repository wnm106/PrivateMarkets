'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ColDef, ICellRendererParams } from 'ag-grid-community';
import { AppGrid } from '@/components/grid/AppGrid';
import { CLIENT_WARM_LIST_QUERY, SET_CLIENT_WARM_MUTATION, graphqlClient } from '@/lib/graphql';

interface ClientOption {
  id: string;
  clientName: string;
}

export interface WarmRow {
  question: string;
  label: string;
  shownOn: string | null;
  note: string | null;
  canWarm: boolean;
  sharedWarm: boolean;
  clientWarm: boolean | null;
  warm: boolean;
  chosenAt: string | null;
  askedLastWeek: number;
}

type Choice = 'shared' | 'on' | 'off';

/** What the This client box shows for a row. */
export function choiceOf(row: Pick<WarmRow, 'clientWarm'>): Choice {
  return row.clientWarm == null ? 'shared' : row.clientWarm ? 'on' : 'off';
}

/** What a choice saves: null follows the shared default. */
export function warmOfChoice(choice: Choice): boolean | null {
  return choice === 'shared' ? null : choice === 'on';
}

/**
 * Client Management > Kept ready: which heavy answers are kept ready in the background for one
 * client's people. Each row is a kept answer (kept.questions); the shared default comes from the
 * seed, and the client's own choice (kept.client_warm) wins over it. Only what the client's people
 * opened in the last 7 days is warmed, under their own access.
 */
export function ClientKeptReady({
  clients,
  selectedClientId,
  onSelectClient,
  onError,
  canChoose,
}: {
  clients: ClientOption[];
  selectedClientId: string;
  onSelectClient: (id: string) => void;
  onError: (message: string | null) => void;
  canChoose: boolean;
}) {
  const [rows, setRows] = useState<WarmRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);

  const load = useCallback(async (clientId: string) => {
    if (!clientId) return;
    setLoading(true);
    const result = await graphqlClient.query(CLIENT_WARM_LIST_QUERY, { clientId }, { requestPolicy: 'network-only' }).toPromise();
    setLoading(false);
    if (result.error) {
      onError(result.error.message);
      setRows([]);
      return;
    }
    setRows(result.data?.clientWarmList ?? []);
  }, [onError]);

  useEffect(() => { void load(selectedClientId); }, [load, selectedClientId]);

  const choose = useCallback(async (row: WarmRow, choice: Choice) => {
    setSaving(row.question);
    const result = await graphqlClient.mutation(SET_CLIENT_WARM_MUTATION, {
      clientId: selectedClientId,
      question: row.question,
      warm: warmOfChoice(choice),
    }).toPromise();
    setSaving(null);
    const payload = result.data?.setClientWarm;
    if (result.error || !payload?.success) {
      onError(result.error?.message ?? payload?.errors?.[0]?.message ?? 'Could not save.');
      return;
    }
    onError(null);
    void load(selectedClientId);
  }, [load, onError, selectedClientId]);

  const columns = useMemo<ColDef<WarmRow>[]>(() => [
    { headerName: 'Page', field: 'label', minWidth: 220, flex: 1 },
    { headerName: 'Shown on', field: 'shownOn', minWidth: 220, flex: 1 },
    { headerName: 'Shared default', colId: 'sharedWarm', valueGetter: (p) => (!p.data ? '' : !p.data.canWarm ? 'Kept when opened' : p.data.sharedWarm ? 'Kept ready' : 'Not kept ready'), minWidth: 160 },
    {
      headerName: 'This client',
      colId: 'clientWarm',
      minWidth: 220,
      valueGetter: (p) => (p.data ? choiceOf(p.data) : ''),
      cellRenderer: (p: ICellRendererParams<WarmRow>) => {
        const row = p.data;
        if (!row) return null;
        if (!row.canWarm) return <span className="text-gray-500">Kept when opened</span>;
        return (
          <select
            aria-label={`Keep ${row.label} ready for this client`}
            value={choiceOf(row)}
            disabled={!canChoose || saving === row.question}
            onChange={(event) => void choose(row, event.target.value as Choice)}
            className="px-2 py-1 border rounded text-[13px]"
          >
            <option value="shared">Follow shared ({row.sharedWarm ? 'kept ready' : 'not kept ready'})</option>
            <option value="on">Keep ready</option>
            <option value="off">Do not keep ready</option>
          </select>
        );
      },
    },
    { headerName: 'In force', colId: 'warm', valueGetter: (p) => (!p.data ? '' : p.data.warm ? 'Kept ready' : p.data.canWarm ? 'Not kept ready' : 'Kept when opened'), minWidth: 150 },
    { headerName: 'Asks, last 7 days', field: 'askedLastWeek', type: 'numericColumn', minWidth: 150 },
    { headerName: 'Note', field: 'note', minWidth: 260, flex: 1 },
  ], [canChoose, choose, saving]);

  return (
    <div className="space-y-4">
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="kept-ready-client">Client</label>
        <select id="kept-ready-client" value={selectedClientId} onChange={(event) => onSelectClient(event.target.value)} className="px-3 py-2 border rounded">
          {clients.map((client) => <option key={client.id} value={client.id}>{client.clientName}</option>)}
        </select>
      </div>
      <section className="bg-white rounded-lg shadow p-4 space-y-3">
        <h3 className="font-semibold">Kept ready</h3>
        <p className="text-sm text-gray-600">
          Heavy pages whose answers are kept and worked out again in the background, so they open at once. Only what this
          client&apos;s people opened in the last 7 days is kept ready, each under that person&apos;s own access.
          {canChoose ? ' This client follows the shared default unless you choose otherwise.' : ' Only a tenant admin can change these.'}
        </p>
        <AppGrid<WarmRow>
          rows={rows}
          columns={columns}
          getRowId={(row) => row.question}
          loading={loading}
          emptyMessage="No kept answers"
          rowGroupPanelShow="never"
        />
      </section>
    </div>
  );
}
