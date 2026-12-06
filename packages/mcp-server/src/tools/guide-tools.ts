import { guideAsText, guideById, guideForPath, guideIndex, searchGuides, BASICS_GUIDE } from '@tapestrai/graphql/src/lib/app-guide';
import type { ToolRegistry } from '../lib/tool-registry';
import type { ToolDefinition } from '../lib/types';

/**
 * The app's training guide, the same words the Guide panel shows the person. The page on
 * screen already has its guide in the assistant's prompt; this reads any other page's.
 */
const getAppGuide: ToolDefinition = {
  name: 'get_app_guide',
  description:
    "Read the app's training guide: what a page is for, the steps for its common tasks, naming the controls as the screen labels them, and the terms it uses. Call it when the user asks how to do something, where something is, or what a term or control means, and the guide for the page on screen does not cover it. Pass `topic` (the user's words) to find the pages that cover it, `path` for one page (such as /s/fund-rec or /imports), or nothing for a one-line index of every page. Answer from the guide; do not describe controls it does not name.",
  category: 'domain-read',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      topic: { type: 'string', description: 'What the user wants to do or understand, in their words, such as "undo a load" or "what is headroom".' },
      path: { type: 'string', description: 'A page path, such as /merge or /deals/<id>/allocation.' },
      id: { type: 'string', description: 'A guide id from the index.' },
      currentPath: { type: 'string', description: 'The page the user is on. Filled in for you; its guide ranks first for a topic it covers.' },
    },
  },
  execute: async (args) => {
    const id = typeof args.id === 'string' ? args.id.trim() : '';
    const path = typeof args.path === 'string' ? args.path.trim() : '';
    const topic = typeof args.topic === 'string' ? args.topic.trim() : '';
    const currentPath = typeof args.currentPath === 'string' ? args.currentPath.trim() : '';
    const one = id ? guideById(id) : path ? guideForPath(path) : null;
    if (one) return { found: true, guides: [{ id: one.id, guide: guideAsText(one) }] };
    if (topic) {
      const hits = searchGuides(topic, 3, currentPath);
      if (hits.length) return { found: true, guides: hits.map((guide) => ({ id: guide.id, guide: guideAsText(guide) })) };
    }
    return {
      found: false,
      note: id || path || topic
        ? 'No guide covers that. Say the guide does not cover it rather than guessing at controls, and offer what the index below does cover.'
        : 'The index of every page guide. Call again with an id for one.',
      index: guideIndex(),
      basics: guideAsText(BASICS_GUIDE),
    };
  },
};

/** One named agent as the assistant reads it: what it does and what it may touch. */
function agentBrief(row: Record<string, any>) {
  const list = (value: unknown) => (Array.isArray(value) ? value.map(String) : []);
  const charter = typeof row.charter === 'string' ? row.charter : '';
  return {
    name: row.agent_name || row.agent_code,
    whatItDoes: row.description || null,
    charter: charter.length > 600 ? `${charter.slice(0, 600)}...` : charter,
    kindsOfWork: list(row.activity_names).length ? list(row.activity_names) : list(row.activity_codes),
    domains: list(row.domain_codes),
    tools: list(row.tool_names),
    active: row.is_active !== false,
    shared: row.is_shared === true || !row.client_id,
  };
}

/**
 * The named agents a workflow step can run as (the Agents page), so the assistant can say
 * what each does. Each agent documents itself: its "What it does" sentence and its charter.
 */
const listAgents: ToolDefinition = {
  name: 'list_agents',
  description:
    "List the named agents that workflow agent steps run as: for each, what it does, its charter (how it works and what it must not do), the kinds of work it takes, the domains it may propose changes in, and its tools. Call it when the user asks what an agent does, which agent handles something, or what agents there are. Pass `query` to keep only agents whose name or description mention it. Agents only propose; a person approves every change.",
  category: 'domain-read',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Words from the name of the agent or what it does, such as "cash".' },
    },
  },
  execute: async (args, supabase) => {
    const { data, error } = await supabase.rpc('agents_list', { p_client_id: null });
    if (error) return { error: error.message };
    const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
    const agents = ((data as Record<string, any>[] | null) || [])
      .map(agentBrief)
      .filter((agent) => !query || `${agent.name} ${agent.whatItDoes || ''} ${agent.charter}`.toLowerCase().includes(query));
    return {
      agents: agents.slice(0, 40),
      ...(agents.length > 40 ? { note: `${agents.length} agents match; the first 40 are listed. Narrow the query.` } : {}),
      ...(agents.some((agent) => !agent.whatItDoes) ? { undocumented: 'An agent without whatItDoes has not been described yet; say so and point to its charter.' } : {}),
    };
  },
};

export function registerGuideTools(registry: ToolRegistry) {
  registry.registerTool(getAppGuide);
  registry.registerTool(listAgents);
}
