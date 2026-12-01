import { loadCovenantOptions, reviewCovenantSetup, setUpCovenants } from '@tapestrai/graphql/src/lib/covenant-setup-store';
import { ToolRegistry } from '../lib/tool-registry';
import { ToolDefinition } from '../lib/types';

/**
 * Setting up a deal's covenants. A covenant record on its own cannot be tested,
 * so there is one tool that makes the whole thing: the record, its deal, its
 * level and first test, the lines of its calculation, and the stored result.
 */

const getCovenantOptions: ToolDefinition = {
  name: 'get_covenant_options',
  description:
    "What is needed before setting up covenants on a deal: the covenants it already has, the library definitions (each with the lines of its calculation), the borrower statement lines a calculation can read, and how many quarters of statements are on file. Call it before set_up_covenants.",
  category: 'domain-read',
  inputSchema: {
    type: 'object',
    properties: {
      dealId: { type: 'string', description: 'The deal record id, from search_entities.' },
    },
    required: ['dealId'],
  },
  execute: async (args, supabase) => loadCovenantOptions(supabase, String(args.dealId || '')),
};

const setUpCovenantsTool: ToolDefinition = {
  name: 'set_up_covenants',
  description:
    "Set up financial covenants on a deal, each complete with its calculation. Use this for every request to add, create or set up a covenant; never create_entity. Put EVERY covenant the person asked for, or that the agreement they pointed to sets, in this one call, so they confirm them together. Each covenant needs its calculation: either `lines`, read from the credit agreement's definition (use the document tools to find it, and cite the clause on each line), or `definitionId` of a library definition from get_covenant_options when the person chose one. If you have neither, ask the person before calling; do not pick a definition silently. The platform calculates the covenant from the borrower's statements, so never give a calculated or current value. A figure from the borrower's compliance certificate goes in `certificate`. Levels that change over time go in stepDowns on one covenant.",
  category: 'domain-write',
  inputSchema: {
    type: 'object',
    properties: {
      dealId: { type: 'string', description: 'The deal record id.' },
      covenants: {
        type: 'array',
        description: 'Every covenant to set up, one entry each.',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Name as the agreement calls it, such as Maximum total leverage.' },
            metric: { type: 'string', enum: ['NET_LEVERAGE', 'TOTAL_LEVERAGE', 'INTEREST_COVERAGE', 'FIXED_CHARGE_COVERAGE', 'LIQUIDITY'] },
            direction: { type: 'string', enum: ['MAX', 'MIN'], description: 'Leave out for the usual direction: leverage is a maximum, coverage and liquidity are minimums.' },
            level: { type: 'number', description: 'The level at the first test: a multiple such as 3.5, or whole dollars for liquidity.' },
            stepDowns: {
              type: 'array',
              description: 'Later levels.',
              items: { type: 'object', properties: { from: { type: 'string', description: 'First date the level applies, YYYY-MM-DD.' }, level: { type: 'number' } }, required: ['from', 'level'] },
            },
            firstTest: { type: 'string', description: 'Quarter end of the first test, YYYY-MM-DD.' },
            definitionId: { type: 'string', description: 'A library definition to copy. Leave out when giving lines.' },
            lines: {
              type: 'array',
              description: "The lines of the deal's own definition. A ratio needs numerator and denominator lines; liquidity has numerator lines only.",
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string', description: 'What the agreement calls this line.' },
                  side: { type: 'string', enum: ['NUMERATOR', 'DENOMINATOR'] },
                  statementLine: { type: 'string', description: 'A statementLine code from get_covenant_options.' },
                  sign: { type: 'string', enum: ['ADD', 'SUBTRACT'] },
                  period: { type: 'string', enum: ['LTM', 'QUARTER', 'ANNUALIZED', 'POINT'], description: 'LTM is the last four quarters; POINT is the balance at the test date, for debt and cash.' },
                  capType: { type: 'string', enum: ['NONE', 'AMOUNT', 'PCT_OF_BASE'] },
                  capValue: { type: 'number', description: 'Dollars for AMOUNT; a percent such as 15 for PCT_OF_BASE.' },
                  clause: { type: 'string', description: 'Where the agreement says so.' },
                },
                required: ['side', 'statementLine', 'period'],
              },
            },
            source: { type: 'string', description: 'In plain words, where the level and definition come from, such as Credit Agreement section 7.11.' },
            certificate: {
              type: 'object',
              description: "What the borrower's compliance certificate says, if one was given.",
              properties: { testDate: { type: 'string', description: 'Quarter end it tests, YYYY-MM-DD.' }, value: { type: 'number' } },
              required: ['testDate', 'value'],
            },
            replaces: {
              type: 'string',
              description: "The covenant on the deal this one restates (its covenantId), active or not, such as when the borrower's certificate gives a different limit or definition. The old covenant is made inactive and keeps its history.",
            },
          },
          required: ['name', 'metric', 'level', 'firstTest'],
        },
      },
    },
    required: ['dealId', 'covenants'],
  },
  review: async (args, supabase) => reviewCovenantSetup(supabase, { dealId: String(args.dealId || ''), covenants: args.covenants }),
  execute: async (args, supabase) => setUpCovenants(supabase, { dealId: String(args.dealId || ''), covenants: args.covenants }),
};

export function registerCovenantTools(registry: ToolRegistry) {
  registry.registerTool(getCovenantOptions);
  registry.registerTool(setUpCovenantsTool);
}
