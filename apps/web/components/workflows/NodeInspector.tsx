'use client';

import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { REVIEW_VIEWS } from '@tapestrai/graphql/src/lib/workflow-views';
import { CONDITION_OPS, isReadTool, nodeTypeDef, outcomesOf, upstreamOf, type WorkflowEdge, type WorkflowGraph, type WorkflowNode } from '@tapestrai/graphql/src/lib/workflow-graph';
import { ReviewerPicker } from '@/components/workflows/ReviewerPicker';
import { STAGE_SCREENS, stageScreen } from '@tapestrai/graphql/src/lib/workflow-screens';
import { EFFORTS, EFFORT_LABEL, WORKFLOW_MODELS, stepModel, workflowModel } from '@tapestrai/graphql/src/lib/workflow-models';
import { DEFAULT_PRICES, formatUsd, priceFor } from '@tapestrai/mcp-server/src/agent/pricing';
import { kindOf, parseObject, type ToolOption, type WorkflowProblem } from '@/lib/workflows';
import { graphqlQuery } from '@/lib/graphql';
import { RESPONSIBILITY_CHOICES_QUERY, type ResponsibilityChoices } from '@/lib/responsibilities';
import { AGENTS_QUERY, agentChoices, agentScopeLabel, type Agent } from '@/lib/agents';

/** The settings for the step or connection selected on the canvas. */

const label: CSSProperties = { fontSize: 11, fontWeight: 600, color: 'var(--ink-3)' };
const hint: CSSProperties = { fontSize: 11, color: 'var(--ink-4)', lineHeight: 1.4 };
const full: CSSProperties = { width: '100%', boxSizing: 'border-box' };

function Field({ name, help, children }: { name: string; help?: string; children: ReactNode }) {
  return (
    <label style={{ display: 'grid', gap: 4 }}>
      <span style={label}>{name}</span>
      {children}
      {help && <span style={hint}>{help}</span>}
    </label>
  );
}

/** A model's list rates per million tokens, as the picker shows them. */
function ratesOf(modelId: string): string {
  const price = priceFor(modelId, DEFAULT_PRICES);
  return `${formatUsd(price.inputPerMillion)} in, ${formatUsd(price.outputPerMillion)} out`;
}

/** The picker's value for a step: its provider, then the model it names, blank for the worker's default. */
function modelValue(config: Record<string, unknown>): string {
  const chosen = stepModel(config);
  return `${chosen.provider}|${chosen.model || ''}`;
}

/** What the chosen model is for and what it costs, under the picker. */
function modelHelp(config: Record<string, unknown>): string {
  const chosen = stepModel(config);
  const known = workflowModel(chosen.model);
  if (known) {
    const price = priceFor(known.id, DEFAULT_PRICES);
    const long = price.longPromptOver ? ` Above ${price.longPromptOver.toLocaleString('en-US')} prompt tokens: ${formatUsd(price.longInputPerMillion ?? price.inputPerMillion)} in, ${formatUsd(price.longOutputPerMillion ?? price.outputPerMillion)} out.` : '';
    return `${known.use} Per million tokens: ${ratesOf(known.id)}.${long}`;
  }
  if (chosen.model) return 'Choose a model from the list.';
  return chosen.provider === 'gemini'
    ? 'Runs on the model the worker uses for Gemini. Choose a model to fix what this step costs.'
    : 'Runs on the model set for the worker (WORKFLOW_AGENT_MODEL, or Claude Opus 5.5). Choose a model to fix what this step costs.';
}

const OP_LABEL: Record<string, string> = {
  truthy: 'has a value',
  empty: 'is empty',
  eq: 'equals',
  ne: 'does not equal',
  gt: 'is greater than',
  gte: 'is at least',
  lt: 'is less than',
  lte: 'is at most',
};

/** A JSON box that keeps what was typed until it parses, so a half-typed object is not thrown away. */
function JsonField({ value, onChange, rows = 5 }: { value: unknown; onChange(value: Record<string, unknown>): void; rows?: number }) {
  const [text, setText] = useState(() => JSON.stringify(value ?? {}, null, 2));
  const [error, setError] = useState('');
  const serialized = JSON.stringify(value ?? {});
  useEffect(() => {
    const parsed = parseObject(text, 'This');
    if (!parsed.ok || JSON.stringify(parsed.value) !== serialized) setText(JSON.stringify(JSON.parse(serialized), null, 2));
    // Only an outside change to the value resets the box.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serialized]);
  return (
    <>
      <textarea
        className="text-input"
        rows={rows}
        value={text}
        spellCheck={false}
        style={{ ...full, fontFamily: 'var(--font-mono, monospace)', fontSize: 12 }}
        onChange={(event) => {
          setText(event.target.value);
          const parsed = parseObject(event.target.value, 'The settings');
          setError(parsed.ok ? '' : parsed.message);
          if (parsed.ok) onChange(parsed.value);
        }}
      />
      {error && <span style={{ ...hint, color: 'var(--red)' }}>{error}</span>}
    </>
  );
}

function ToolChecklist({ options, chosen, onChange, empty }: { options: ToolOption[]; chosen: string[]; onChange(next: string[]): void; empty: string }) {
  const [filter, setFilter] = useState('');
  const shown = options.filter((tool) => !filter || tool.name.includes(filter.toLowerCase()) || tool.description.toLowerCase().includes(filter.toLowerCase()));
  const set = new Set(chosen);
  return (
    <div style={{ border: '1px solid var(--line)', borderRadius: 6 }}>
      <input className="text-input" placeholder="Filter tools" value={filter} onChange={(event) => setFilter(event.target.value)} style={{ ...full, border: 'none', borderBottom: '1px solid var(--line)', padding: '6px 8px', fontSize: 12 }} />
      <div style={{ maxHeight: 170, overflowY: 'auto', padding: '4px 8px' }}>
        {shown.length === 0 && <div style={hint}>{options.length === 0 ? empty : 'No tool matches.'}</div>}
        {shown.map((tool) => (
          <label key={tool.name} title={tool.description} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, padding: '2px 0', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={set.has(tool.name)}
              onChange={(event) => onChange(event.target.checked ? [...chosen, tool.name] : chosen.filter((name) => name !== tool.name))}
            />
            <span style={{ fontFamily: 'var(--font-mono, monospace)' }}>{tool.name}</span>
          </label>
        ))}
      </div>
      <div style={{ ...hint, padding: '4px 8px', borderTop: '1px solid var(--line)' }}>{chosen.length} chosen</div>
    </div>
  );
}

interface NodeProps {
  graph: WorkflowGraph;
  node: WorkflowNode;
  tools: ToolOption[];
  problems: WorkflowProblem[];
  readOnly: boolean;
  /** The workflow's client, for who a review can be assigned to. Null for a shared workflow. */
  clientId?: string | null;
  onChange(node: WorkflowNode): void;
  onDelete(): void;
}

export function NodeInspector({ graph, node, tools, problems, readOnly, clientId = null, onChange, onDelete }: NodeProps) {
  const def = nodeTypeDef(node.type);
  const kind = kindOf(node);
  const config = node.config;
  const set = (patch: Record<string, unknown>) => onChange({ ...node, config: { ...config, ...patch } });
  const upstream = useMemo(() => upstreamOf(graph, node.id), [graph, node.id]);
  const before = graph.nodes.filter((candidate) => upstream.has(candidate.id));
  const tool = tools.find((candidate) => candidate.name === config.tool);
  const readTools = tools.filter((candidate) => candidate.readOnly);
  const writeTools = tools.filter((candidate) => !candidate.readOnly);
  const list = (value: unknown) => (Array.isArray(value) ? value.map(String) : []);
  const [activities, setActivities] = useState<ResponsibilityChoices['activities']>([]);
  const isReview = node.type === 'review';
  const isAgent = node.type === 'agent';
  const chosenModel = stepModel(config);
  const takesEffort = workflowModel(chosenModel.model)?.effort ?? chosenModel.provider === 'claude';
  const [agents, setAgents] = useState<Agent[]>([]);

  // The named agents an agent step can run as.
  useEffect(() => {
    if (!isAgent) return;
    let cancelled = false;
    void graphqlQuery<{ agents: Agent[] }>(AGENTS_QUERY, { clientId: clientId || null }).then((result) => {
      if (!cancelled) setAgents(result.data?.agents || []);
    });
    return () => {
      cancelled = true;
    };
  }, [isAgent, clientId]);
  const runsAs = String(config.agent || '');
  const offered = useMemo(() => agentChoices(agents, clientId, runsAs), [agents, clientId, runsAs]);
  const chosenAgent = offered.find((agent) => agent.code === runsAs);

  // The activities a review can be routed by. Only a review step asks.
  useEffect(() => {
    if (!isReview) return;
    let cancelled = false;
    void graphqlQuery<{ responsibilityChoices: ResponsibilityChoices }>(RESPONSIBILITY_CHOICES_QUERY, { clientId: clientId || null }).then((result) => {
      if (!cancelled) setActivities(result.data?.responsibilityChoices.activities || []);
    });
    return () => {
      cancelled = true;
    };
  }, [isReview, clientId]);

  return (
    <fieldset disabled={readOnly} style={{ border: 'none', padding: 0, margin: 0, display: 'grid', gap: 12, minWidth: 0 }}>
      <div>
        <span style={{ fontSize: 10, fontWeight: 700, color: kind.color, background: kind.tint, padding: '1px 6px', borderRadius: 999 }}>{kind.label} step</span>
        <div style={{ fontWeight: 600, marginTop: 6 }}>{def?.label}</div>
        <div style={hint}>{def?.description}</div>
      </div>

      {problems.length > 0 && (
        <div role="alert" style={{ background: 'var(--badge-bad-bg)', color: 'var(--badge-bad-fg)', borderRadius: 6, padding: '6px 8px', fontSize: 12, display: 'grid', gap: 2 }}>
          {problems.map((problem) => (
            <div key={problem.message}>{problem.message}</div>
          ))}
        </div>
      )}

      <Field name="Name">
        <input className="text-input" style={full} value={node.label} onChange={(event) => onChange({ ...node, label: event.target.value })} />
      </Field>
      {node.type !== 'start' && node.type !== 'end' && (
        <div style={hint}>
          Later steps read this step&apos;s result as <code>{`{{steps.${node.id}.…}}`}</code>
        </div>
      )}

      {node.type === 'start' && (
        <>
          <div style={hint}>
            What a run is asked for when it starts. A workflow never names its records: the person starting a run chooses them, and the Select records step reads the choice.
          </div>
          <Field name="Type of record it runs on" help="A record type code, such as FUND or DEAL. Only records of this type are offered, and this workflow is offered on their pages. Leave blank for any type.">
            <input className="text-input" style={full} disabled={readOnly} value={String(config.appliesTo || '')} onChange={(event) => set({ appliesTo: event.target.value.trim().toUpperCase() })} />
          </Field>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
            <input type="checkbox" disabled={readOnly} checked={config.requiresRecords === true} onChange={(event) => set({ requiresRecords: event.target.checked })} />
            A run must have records chosen. It cannot run on everything.
          </label>
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13 }}>
            <input type="checkbox" style={{ marginTop: 3 }} disabled={readOnly} checked={config.runPerRecord === true} onChange={(event) => set({ runPerRecord: event.target.checked })} />
            <span>
              One run per record. A run started on several records starts a run for each of them, up to 500, and ends. Each has its own review. Records must be chosen.
            </span>
          </label>
          <Field name="Also ask for" help='Other values a run is asked for, as { "inputs": [{ "key": "periodEnd", "label": "Period end", "type": "date" }] }. type is text, date, or number. Steps read each as {{input.key}}.'>
            <JsonField value={{ inputs: Array.isArray(config.inputs) ? config.inputs : [] }} onChange={(value) => set({ inputs: Array.isArray(value.inputs) ? value.inputs : [] })} rows={4} />
          </Field>
        </>
      )}

      {node.type === 'tool' && (
        <>
          <Field name="Tool" help={tool?.description}>
            <select className="text-input" style={full} value={String(config.tool || '')} onChange={(event) => set({ tool: event.target.value })}>
              <option value="">Choose a tool</option>
              <optgroup label="Reads">
                {readTools.map((option) => (
                  <option key={option.name} value={option.name}>{option.name}</option>
                ))}
              </optgroup>
              <optgroup label="Changes data">
                {writeTools.map((option) => (
                  <option key={option.name} value={option.name}>{option.name}</option>
                ))}
              </optgroup>
            </select>
          </Field>
          <Field name="Settings" help={tool && tool.args.length > 0 ? `Accepts: ${tool.args.map((arg) => `${arg.name}${arg.required ? '*' : ''}`).join(', ')}. Use {{input.name}} or {{steps.id.field}} for values from the run.` : undefined}>
            <JsonField value={config.args} onChange={(args) => set({ args })} />
          </Field>
          {tool && !tool.readOnly && (
            <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12, background: 'var(--badge-warn-bg)', color: 'var(--badge-warn-fg)', padding: 8, borderRadius: 6 }}>
              <input type="checkbox" checked={config.allowWrite === true} onChange={(event) => set({ allowWrite: event.target.checked })} />
              <span>This step may change data. It runs without a review. The person who starts the run must be allowed to edit records.</span>
            </label>
          )}
        </>
      )}

      {node.type === 'parallel' && (
        <div style={hint}>
          Connect this step to the first step of each path. Every path starts, and each goes on by itself: one waiting for a person does not hold up the others. Bring the paths
          together with a Join, or let each end at End.
        </div>
      )}

      {node.type === 'join' && (
        <div style={hint}>
          Connect the last step of each path into this one. It goes on once no path that could still reach it is running, so a path a Condition sent elsewhere is not waited for.
        </div>
      )}

      {node.type === 'http' && (
        <>
          <Field name="Connection" help="The code of one of this client's HTTP connections, set up under Load data. Its base address and stored credential are used.">
            <input className="text-input" style={full} value={String(config.connection || '')} onChange={(event) => set({ connection: event.target.value.trim().toUpperCase() })} />
          </Field>
          <Field name="Method">
            <select className="text-input" style={full} value={String(config.method || 'POST')} onChange={(event) => set({ method: event.target.value })}>
              {['GET', 'POST', 'PUT', 'PATCH'].map((method) => (
                <option key={method} value={method}>{method}</option>
              ))}
            </select>
          </Field>
          <Field name="Path" help="Added to the connection's address, such as /queries. It cannot leave that address. Use {{input.key}} or {{steps.id.field}} for values from the run.">
            <input className="text-input" style={full} value={String(config.path || '')} onChange={(event) => set({ path: event.target.value })} />
          </Field>
          {String(config.method || 'POST') !== 'GET' && (
            <Field name="Body" help="Sent as JSON. Placeholders are filled from the run.">
              <JsonField value={config.body} onChange={(body) => set({ body })} rows={6} />
            </Field>
          )}
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12, background: 'var(--badge-warn-bg)', color: 'var(--badge-warn-fg)', padding: 8, borderRadius: 6 }}>
            <input type="checkbox" checked={config.allowSend === true} onChange={(event) => set({ allowSend: event.target.checked })} />
            <span>This step sends data outside the platform. Put it after a review when what is sent needs approving.</span>
          </label>
        </>
      )}

      {node.type === 'message' && (
        <>
          <Field name="Send by">
            <select className="text-input" style={full} value={String(config.channel || 'email')} onChange={(event) => set({ channel: event.target.value })}>
              <option value="email">Email</option>
              <option value="slack">Slack (this client's channel)</option>
            </select>
          </Field>
          {config.channel !== 'slack' && (
            <>
              <Field name="To" help="Email addresses, separated by commas, or a placeholder such as {{input.adminEmail}}. At most 50.">
                <input className="text-input" style={full} value={Array.isArray(config.to) ? config.to.join(', ') : String(config.to || '')} onChange={(event) => set({ to: event.target.value })} />
              </Field>
              <Field name="Subject">
                <input className="text-input" style={full} value={String(config.subject || '')} onChange={(event) => set({ subject: event.target.value })} />
              </Field>
            </>
          )}
          <Field name="Message" help="Placeholders are filled from the run, such as {{steps.reconcile.summary}}.">
            <textarea className="text-input" rows={7} style={{ ...full, fontSize: 12 }} value={String(config.body || '')} onChange={(event) => set({ body: event.target.value })} />
          </Field>
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12, background: 'var(--badge-warn-bg)', color: 'var(--badge-warn-fg)', padding: 8, borderRadius: 6 }}>
            <input type="checkbox" checked={config.allowSend === true} onChange={(event) => set({ allowSend: event.target.checked })} />
            <span>This step sends data outside the platform. Put it after a review when what is sent needs approving.</span>
          </label>
        </>
      )}

      {node.type === 'stage' && (
        <>
          <Field name="Screen" help={stageScreen(config.screen)?.description || 'What the person sees and works through. The run waits until they leave it.'}>
            <select
              className="text-input"
              style={full}
              value={String(config.screen || '')}
              onChange={(event) => {
                const next = stageScreen(event.target.value);
                // A new screen takes other values, so start its settings from its own list.
                set({ screen: event.target.value, args: Object.fromEntries((next?.args || []).map((arg) => [arg.key, ''])) });
              }}
            >
              <option value="">Choose a screen</option>
              {STAGE_SCREENS.map((screen) => <option key={screen.code} value={screen.code}>{screen.label}</option>)}
            </select>
          </Field>
          <Field name="Title">
            <input className="text-input" style={full} value={String(config.title || '')} onChange={(event) => set({ title: event.target.value })} />
          </Field>
          <Field name="What to do" help="Shown above the screen. Placeholders are filled from the run.">
            <textarea className="text-input" rows={3} style={{ ...full, fontSize: 12 }} value={String(config.instructions || '')} onChange={(event) => set({ instructions: event.target.value })} />
          </Field>
          {(stageScreen(config.screen)?.args || []).map((arg) => (
            <Field key={arg.key} name={arg.label} help={arg.help}>
              <input
                className="text-input"
                style={full}
                value={String((config.args && typeof config.args === 'object' ? (config.args as Record<string, unknown>)[arg.key] : '') ?? '')}
                onChange={(event) => set({ args: { ...(config.args && typeof config.args === 'object' ? (config.args as Record<string, unknown>) : {}), [arg.key]: event.target.value } })}
              />
            </Field>
          ))}
          <div style={{ display: 'grid', gap: 4 }}>
            <span style={label}>Who works it</span>
            <ReviewerPicker clientId={clientId} people={list(config.people)} roles={list(config.roles)} onChange={(next) => set({ people: next.people, roles: next.roles })} />
            <span style={hint}>Tick nobody for anyone who holds the review permission.</span>
          </div>
          <Field name="Hours to finish" help="Shown as due, then overdue. Leave blank for no due date.">
            <input className="text-input" style={full} inputMode="decimal" value={config.dueInHours === undefined || config.dueInHours === null ? '' : String(config.dueInHours)} onChange={(event) => {
              const text = event.target.value.trim();
              set({ dueInHours: text === '' ? null : Number.isFinite(Number(text)) ? Number(text) : text });
            }} />
          </Field>
          {stageScreen(config.screen) && (
            <div style={hint}>
              Connect each outcome: {stageScreen(config.screen)!.outcomes.join(', ')}. Later steps read what the person left as {'{{steps.this.result.key}}'}.
            </div>
          )}
        </>
      )}

      {node.type === 'form' && (
        <>
          <Field name="Title">
            <input className="text-input" style={full} value={String(config.title || '')} onChange={(event) => set({ title: event.target.value })} />
          </Field>
          <Field name="What to ask" help="Shown above the form. Placeholders are filled from the run.">
            <textarea className="text-input" rows={3} style={{ ...full, fontSize: 12 }} value={String(config.instructions || '')} onChange={(event) => set({ instructions: event.target.value })} />
          </Field>
          <Field
            name="Fields"
            help='As { "fields": [{ "key": "nav", "label": "NAV", "type": "number", "required": true }] }. type is text, longtext, number, date, choice (with "options"), yesno, or file (an upload; "documentType" names its document type and "links": [{ "entityId": "{{input.investorId}}" }] the records it is filed under). Later steps read the answers as {{steps.this.answers.key}}; a file answer is the list of documents uploaded.'
          >
            <JsonField value={{ fields: Array.isArray(config.fields) ? config.fields : [] }} onChange={(value) => set({ fields: Array.isArray(value.fields) ? value.fields : [] })} rows={8} />
          </Field>
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12 }}>
            <input type="checkbox" style={{ marginTop: 2 }} checked={config.external === true} onChange={(event) => set({ external: event.target.checked })} />
            <span>Send it to someone outside the firm, by a private link. The link works once and expires in 14 days.</span>
          </label>
          {config.external === true ? (
            <>
              <Field name="Their email" help="Or a placeholder such as {{input.adminEmail}}. The link is emailed when the worker can send email; otherwise it is kept in the run's history to pass on.">
                <input className="text-input" style={full} value={String(config.externalEmail || '')} onChange={(event) => set({ externalEmail: event.target.value })} />
              </Field>
              <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12 }}>
                <input type="checkbox" style={{ marginTop: 2 }} checked={config.signInRequired === true} onChange={(event) => set({ signInRequired: event.target.checked })} />
                <span><b>Sign-in required.</b> The link shows only the title until they type a code emailed to this address. Needed for a form that asks for files, such as identity documents.</span>
              </label>
            </>
          ) : (
            <div style={{ display: 'grid', gap: 4 }}>
              <span style={label}>Who fills it in</span>
              <ReviewerPicker clientId={clientId} people={list(config.people)} roles={list(config.roles)} onChange={(next) => set({ people: next.people, roles: next.roles })} />
              <span style={hint}>Tick nobody for anyone who holds the review permission.</span>
            </div>
          )}
          <Field name="Hours to answer" help="Shown as due, then overdue. Leave blank for no due date.">
            <input className="text-input" style={full} inputMode="decimal" value={config.dueInHours === undefined || config.dueInHours === null ? '' : String(config.dueInHours)} onChange={(event) => {
              const text = event.target.value.trim();
              set({ dueInHours: text === '' ? null : Number.isFinite(Number(text)) ? Number(text) : text });
            }} />
          </Field>
          <div style={hint}>Connect the step's submitted and declined outcomes, or one connection for both.</div>
        </>
      )}

      {node.type === 'agent' && (
        <>
          <Field name="Runs as" help="A named agent brings its charter and limits this step to its tools and domains. Manage them under Admin, Agents.">
            <select className="text-input" style={full} value={runsAs} onChange={(event) => set({ agent: event.target.value || null })}>
              <option value="">No named agent</option>
              {runsAs && !chosenAgent && <option value={runsAs}>{runsAs} (not found)</option>}
              {offered.map((agent) => (
                <option key={agent.id} value={agent.code}>{agent.name}{agent.isActive ? '' : ' (switched off)'}</option>
              ))}
            </select>
          </Field>
          {chosenAgent && (
            <span style={hint}>
              {chosenAgent.description ? `${chosenAgent.description} ` : ''}Limited to {agentScopeLabel(chosenAgent, isReadTool)}.
              {chosenAgent.toolNames.length > 0 && ' Tick no tools below to give it all of its own; tick some to narrow further.'}
            </span>
          )}
          <Field name="Instructions" help="What the agent should achieve and how to judge it. It sees the run's input and every earlier step's result.">
            <textarea className="text-input" rows={9} style={{ ...full, fontSize: 12, lineHeight: 1.45 }} value={String(config.instructions || '')} onChange={(event) => set({ instructions: event.target.value })} />
          </Field>
          <Field name="Tools it can read with">
            <ToolChecklist options={readTools} chosen={list(config.tools)} onChange={(next) => set({ tools: next })} empty="The tool list could not be loaded." />
          </Field>
          <Field name="Changes it can propose" help="The agent never makes these itself. Each one it proposes goes to a review step. Leave all unticked to allow any.">
            <ToolChecklist options={writeTools} chosen={list(config.proposable)} onChange={(next) => set({ proposable: next })} empty="The tool list could not be loaded." />
          </Field>
          <Field name="What it can show the reviewer" help="Views the agent can put beside its proposal, with the rows it relied on marked, so the reviewer checks its work against the same data.">
            <div style={{ display: 'grid', gap: 4 }}>
              {REVIEW_VIEWS.map((view) => {
                const chosen = list(config.showable);
                return (
                  <label key={view.code} title={view.description} style={{ display: 'flex', gap: 6, alignItems: 'flex-start', fontSize: 12, cursor: 'pointer' }}>
                    <input type="checkbox" checked={chosen.includes(view.code)} onChange={(event) => set({ showable: event.target.checked ? [...chosen, view.code] : chosen.filter((code) => code !== view.code) })} />
                    <span>
                      <b>{view.label}</b> <span style={{ color: 'var(--ink-3)' }}>{view.description}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          </Field>
          <Field name="Model" help={modelHelp(config)}>
            <select
              className="text-input"
              style={full}
              value={modelValue(config)}
              onChange={(event) => {
                const [provider, model = ''] = event.target.value.split('|');
                // A model that takes no effort setting does not keep one.
                set({ provider, model, ...(model && !workflowModel(model)?.effort ? { effort: '' } : {}) });
              }}
            >
              {chosenModel.model && !workflowModel(chosenModel.model) && <option value={modelValue(config)}>{chosenModel.model} (not a model this step can run on)</option>}
              <optgroup label="Claude">
                <option value="claude|">Worker default (Claude)</option>
                {WORKFLOW_MODELS.filter((model) => model.provider === 'claude').map((model) => (
                  <option key={model.id} value={`claude|${model.id}`}>{model.label} · {ratesOf(model.id)}</option>
                ))}
              </optgroup>
              <optgroup label="Gemini">
                <option value="gemini|">Worker default (Gemini)</option>
                {WORKFLOW_MODELS.filter((model) => model.provider === 'gemini').map((model) => (
                  <option key={model.id} value={`gemini|${model.id}`}>{model.label} · {ratesOf(model.id)}</option>
                ))}
              </optgroup>
            </select>
          </Field>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <Field name="Thinking effort" help={takesEffort ? 'Lower costs less and finishes sooner. Higher reads and checks more.' : 'This model has no effort setting.'}>
              <select className="text-input" style={full} disabled={!takesEffort} value={takesEffort ? chosenModel.effort || '' : ''} onChange={(event) => set({ effort: event.target.value })}>
                <option value="">Worker default</option>
                {EFFORTS.map((effort) => (
                  <option key={effort} value={effort}>{EFFORT_LABEL[effort]}</option>
                ))}
              </select>
            </Field>
            <Field name="Most tool rounds" help="Each round is one more model call.">
              <input className="text-input" type="number" min={1} max={60} style={full} value={Number(config.maxRounds) || 24} onChange={(event) => set({ maxRounds: Number(event.target.value) })} />
            </Field>
          </div>
        </>
      )}

      {node.type === 'review' && (
        <>
          <Field name="Reviews the proposal from" help="An agent step that runs before this one.">
            <select className="text-input" style={full} value={String(config.source || '')} onChange={(event) => set({ source: event.target.value })}>
              <option value="">Choose an agent step</option>
              {before.filter((candidate) => candidate.type === 'agent').map((candidate) => (
                <option key={candidate.id} value={candidate.id}>{candidate.label}</option>
              ))}
            </select>
          </Field>
          <Field name="Title shown to the reviewer">
            <input className="text-input" style={full} value={String(config.title || '')} onChange={(event) => set({ title: event.target.value })} />
          </Field>
          <Field name="Guidance for the reviewer">
            <textarea className="text-input" rows={3} style={{ ...full, fontSize: 12 }} value={String(config.instructions || '')} onChange={(event) => set({ instructions: event.target.value })} />
          </Field>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12 }}>
            <input type="checkbox" checked={config.skipWhenEmpty !== false} onChange={(event) => set({ skipWhenEmpty: event.target.checked })} />
            Skip the review when nothing was proposed
          </label>
          <div style={{ display: 'grid', gap: 4 }}>
            <span style={label}>Who reviews</span>
            <ReviewerPicker
              clientId={clientId}
              people={list(config.people)}
              roles={list(config.roles)}
              onChange={(next) => set({ people: next.people, roles: next.roles })}
            />
            <span style={hint}>
              {clientId
                ? 'Only these people, and people holding these roles, can decide it. Tick nobody for anyone who holds the review permission.'
                : 'A shared workflow can be assigned to roles only. Tick none for anyone who holds the review permission.'}
            </span>
          </div>
          {list(config.people).length === 0 && list(config.roles).length === 0 && (
            <>
              <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12 }}>
                <input type="checkbox" style={{ marginTop: 2 }} checked={config.routeToOwners !== false} onChange={(event) => set({ routeToOwners: event.target.checked })} />
                <span>With nobody ticked, give it to the people responsible for the records it changes. If nobody is responsible, anyone who holds the review permission can decide it.</span>
              </label>
              {config.routeToOwners !== false && (
                <Field name="Responsible for" help="Ask only the people responsible for this activity. Set who is responsible under Admin, Responsibilities.">
                  <select className="text-input" style={full} value={String(config.activity || '')} onChange={(event) => set({ activity: event.target.value || null })}>
                    <option value="">Any activity</option>
                    {activities.map((activity) => (
                      <option key={activity.code} value={activity.code}>{activity.name}</option>
                    ))}
                  </select>
                </Field>
              )}
            </>
          )}
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12 }}>
            <input type="checkbox" style={{ marginTop: 2 }} checked={config.separateReviewer !== false} onChange={(event) => set({ separateReviewer: event.target.checked })} />
            <span>The person who started the run cannot review it. For a scheduled run, that is whoever created the schedule.</span>
          </label>
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12 }}>
            <input type="checkbox" style={{ marginTop: 2 }} checked={config.allowAutonomy !== false} onChange={(event) => set({ allowAutonomy: event.target.checked })} />
            <span>
              Let an agent&rsquo;s earned autonomy approve this review. When the agent holds a grant (Admin, Agents) and every change is one it has earned, the review is
              approved in the grantor&rsquo;s name without waiting. Untick to keep every change with a person.
            </span>
          </label>
          <Field name="Hours to review" help="Shown as due, then overdue. When it passes, the reviewers are told once. Nothing is decided. Leave blank for no due date.">
            <input
              className="text-input"
              style={full}
              inputMode="decimal"
              value={config.dueInHours === undefined || config.dueInHours === null ? '' : String(config.dueInHours)}
              onChange={(event) => {
                const text = event.target.value.trim();
                set({ dueInHours: text === '' ? null : Number.isFinite(Number(text)) ? Number(text) : text });
              }}
            />
          </Field>
          <div style={{ display: 'grid', gap: 4 }}>
            <span style={label}>Also tell when overdue</span>
            <ReviewerPicker rolesOnly clientId={clientId} people={[]} roles={list(config.escalateRoles)} onChange={(next) => set({ escalateRoles: next.roles })} />
            <span style={hint}>People holding these roles are told once the review passes its due date, so they can chase it or reassign it.</span>
          </div>
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12 }}>
            <input type="checkbox" style={{ marginTop: 2 }} checked={config.reassignWhenOverdue === true} onChange={(event) => set({ reassignWhenOverdue: event.target.checked })} />
            <span>When it is overdue, hand it to those roles as well as telling them.</span>
          </label>
          <Field name="Approvals needed" help="How many different people must approve the same changes. Any one of them can reject. If someone changes what is approved, the count starts again.">
            <select className="text-input" style={full} value={String(config.approvals ?? 1)} onChange={(event) => set({ approvals: Number(event.target.value) })}>
              {[1, 2, 3, 4, 5].map((count) => (
                <option key={count} value={count}>{count === 1 ? 'One person' : `${count} people`}</option>
              ))}
            </select>
          </Field>
        </>
      )}

      {node.type === 'apply' && (
        <Field name="Applies what was approved in" help="Each approved change is made by the workflow service account and signed with the approver's name. The approver must be allowed to edit records.">
          <select className="text-input" style={full} value={String(config.review || '')} onChange={(event) => set({ review: event.target.value })}>
            <option value="">Choose a review step</option>
            {before.filter((candidate) => candidate.type === 'review').map((candidate) => (
              <option key={candidate.id} value={candidate.id}>{candidate.label}</option>
            ))}
          </select>
        </Field>
      )}

      {node.type === 'branch' && (
        <>
          <Field name="Value to test" help="For example steps.scan.totalCount or input.domainCode.">
            <input className="text-input" style={{ ...full, fontFamily: 'var(--font-mono, monospace)', fontSize: 12 }} value={String(config.path || '')} onChange={(event) => set({ path: event.target.value })} />
          </Field>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <Field name="Test">
              <select className="text-input" style={full} value={String(config.op || 'truthy')} onChange={(event) => set({ op: event.target.value })}>
                {CONDITION_OPS.map((op) => (
                  <option key={op} value={op}>{OP_LABEL[op]}</option>
                ))}
              </select>
            </Field>
            {config.op !== 'truthy' && config.op !== 'empty' && (
              <Field name="Against">
                <input className="text-input" style={full} value={config.value == null ? '' : String(config.value)} onChange={(event) => set({ value: event.target.value })} />
              </Field>
            )}
          </div>
        </>
      )}

      {!readOnly && node.type !== 'start' && (
        <button type="button" className="btn btn-sm" style={{ justifySelf: 'start', color: 'var(--red)' }} onClick={onDelete}>
          Delete step
        </button>
      )}
    </fieldset>
  );
}

interface EdgeProps {
  graph: WorkflowGraph;
  edge: WorkflowEdge;
  readOnly: boolean;
  onChange(edge: WorkflowEdge): void;
  onDelete(): void;
}

export function EdgeInspector({ graph, edge, readOnly, onChange, onDelete }: EdgeProps) {
  const from = graph.nodes.find((node) => node.id === edge.from);
  const to = graph.nodes.find((node) => node.id === edge.to);
  const outcomes = outcomesOf(from);
  return (
    <fieldset disabled={readOnly} style={{ border: 'none', padding: 0, margin: 0, display: 'grid', gap: 12 }}>
      <div>
        <div style={{ fontWeight: 600 }}>Connection</div>
        <div style={hint}>
          From “{from?.label}” to “{to?.label}”.
        </div>
      </div>
      {outcomes.length > 0 ? (
        <Field name="Followed when the outcome is">
          <select
            className="text-input"
            style={full}
            value={edge.when || ''}
            onChange={(event) => {
              const { when: _dropped, ...rest } = edge;
              onChange(event.target.value ? { ...rest, when: event.target.value } : rest);
            }}
          >
            <option value="">anything</option>
            {outcomes.map((outcome) => (
              <option key={outcome} value={outcome}>{outcome}</option>
            ))}
          </select>
        </Field>
      ) : (
        <div style={hint}>This step has one outcome, so this connection is always followed.</div>
      )}
      {!readOnly && (
        <button type="button" className="btn btn-sm" style={{ justifySelf: 'start', color: 'var(--red)' }} onClick={onDelete}>
          Delete connection
        </button>
      )}
    </fieldset>
  );
}
