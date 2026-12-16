/**
 * The job types the worker can run. The worker registers one handler per code,
 * and the API refuses a schedule for a code that is not listed here.
 *
 * scope says who a job belongs to:
 *   PLATFORM  not per client. Scheduled without a client, by a tenant admin.
 *   CLIENT    always for one client.
 *   ANY       either.
 */

export type JobScope = 'PLATFORM' | 'CLIENT' | 'ANY';

export interface JobTypeDef {
  code: string;
  label: string;
  description: string;
  scope: JobScope;
  /** Shown in the schedule form as the starting payload. */
  payloadExample: Record<string, unknown>;
  /**
   * False for a job the worker queues itself. It stays out of the schedule
   * form. Omitted means a person can put it on a cron.
   */
  schedulable?: boolean;
}

export const JOB_TYPES: readonly JobTypeDef[] = [
  {
    code: 'calc.process',
    label: 'Process calculated attributes',
    description: 'Works through the queue of calculated attributes waiting to be refreshed.',
    scope: 'PLATFORM',
    payloadExample: { limit: 500 },
  },
  {
    code: 'compliance.evaluate',
    label: 'Evaluate compliance rules',
    description:
      'Scores compliance rules as of the run date. Leave ruleCodes out to score every active rule the client can use (shared rules plus its own). targets narrows the run to some entity types (domainCode) and, where given, some of their records (entityIds); a type named with no ids scores every record of it. Runs as the person who queued it, in their client.',
    scope: 'CLIENT',
    payloadExample: { ruleCodes: [], targets: [] },
  },
  {
    code: 'compliance.watch',
    label: 'Compliance watch',
    description:
      'Keeps compliance results fresh. Looks for values and links written since it last looked on anything a compliance rule reads (its numerator, denominator, group, limits, conditions and measure lines, followed along each relationship path to the fund or other record the rule scores), marks the results those changes reach as stale for the dates they affect, and, once changes settle, queues one Evaluate compliance rules run per rule and date for exactly those records. A change to a rule itself marks all its results stale. Runs every minute for every client, from a platform schedule the compliance watch seed creates.',
    scope: 'PLATFORM',
    payloadExample: {},
  },
  {
    code: 'dq.scan',
    label: 'Data quality scan',
    description:
      "Records the data quality dashboard's headline figures: availability, failing checks, and what changed since the day before. Runs as the person who created the schedule, who must belong to this client only.",
    scope: 'CLIENT',
    payloadExample: { domainCode: '' },
  },
  {
    code: 'stale.scan',
    label: 'Stale data scan',
    description:
      'Counts values that have not been received for olderThanDays and lists the oldest. Runs as the person who created the schedule, who must belong to this client only.',
    scope: 'CLIENT',
    payloadExample: { olderThanDays: 30 },
  },
  {
    code: 'accounting.process',
    label: 'Run the books',
    description:
      'Runs the investment ledger for every book this client accounts for (Accounting > Coverage), or one book and basis: records events from position cash flows, computes journals and tax lots, and books any change to a locked day as a prior-day adjustment. Schedule it daily, before the day lock.',
    scope: 'CLIENT',
    payloadExample: { bookId: '', basis: '' },
  },
  {
    code: 'accounting.watch',
    label: 'Accounting watch',
    description:
      'Looks for values written since it last looked on the records that feed a book the engine keeps (positions, their cash flows and securities, credit facilities and their draws), and queues one Run the books for each book they feed, so a paydown or a draw reaches the books and the position figures within a minute or two. Runs every minute for every client, from a platform schedule the accounting seed creates.',
    scope: 'PLATFORM',
    payloadExample: {},
  },
  {
    code: 'accounting.as_known',
    label: 'Work out the books as known at a time',
    description:
      'Works out one book on one basis from what was on record at an earlier time (values, links, coverage, locks, posted entries and manual events as known then), beside the live books, and changes nothing live. Queued when the Accounting page or the assistant reads the books with a past Known date; runs more than seven days old are dropped.',
    scope: 'CLIENT',
    payloadExample: { bookId: '', basis: 'GAAP', knowledge: '2026-11-30T23:59:00Z' },
    schedulable: false,
  },
  {
    code: 'loader.run',
    label: 'Run a data loader',
    description: 'Data loaders were replaced by feeds, so this job fails with that message. Use a feed instead.',
    scope: 'CLIENT',
    payloadExample: { loaderId: '' },
  },
  {
    code: 'feed.poll',
    label: 'Poll a feed',
    description: 'Looks for the feed\'s files and loads each new one through its saved map. Set up from Admin, Feeds.',
    scope: 'CLIENT',
    payloadExample: { feedId: '' },
  },
  {
    code: 'feed.check',
    label: 'Late file check',
    description: 'Fails when a feed has not received the file it expects by its deadline, and names the feeds that are late.',
    scope: 'CLIENT',
    payloadExample: {},
  },
  {
    code: 'connection.check',
    label: 'Check a connection',
    description: 'Confirms a feed connection can be reached with its stored credential.',
    scope: 'CLIENT',
    payloadExample: { connectionId: '' },
  },
  {
    code: 'assistant.sweep',
    label: 'Assistant summaries',
    description:
      'Looks for people whose summary is due, and for urgent changes still waiting. Created when someone turns the assistant on. One per client is enough.',
    scope: 'CLIENT',
    payloadExample: {},
  },
  {
    code: 'assistant.brief',
    label: 'Assistant brief',
    description: 'Writes one person a summary of what they follow. Queued by the assistant sweep, or when they ask for a summary now.',
    scope: 'CLIENT',
    payloadExample: {},
    schedulable: false,
  },
  {
    code: 'assistant.watch',
    label: 'Assistant watch',
    description: 'Writes one person an immediate note about a change they asked to hear about right away.',
    scope: 'CLIENT',
    payloadExample: {},
    schedulable: false,
  },
  {
    code: 'workflow.start',
    label: 'Start a workflow',
    description:
      'Starts a run of a published workflow. workflowCode names it; input is what the run starts with. The run belongs to the person who created the schedule, who must be allowed to run workflows. See docs/WORKFLOWS.md.',
    scope: 'CLIENT',
    payloadExample: { workflowCode: '', input: {} },
  },
  {
    code: 'narrative.run',
    label: 'Write a narrative',
    description:
      "Writes one narrative for one record and keeps the run with the record. Run again on the record's Narrative tab queues one for the person who pressed it, at the As Of date they chose; a schedule queues one at its asOf rule. payload: narrativeId, entityId, and asOf (today, month_end or quarter_end: the last that has ended). Written by the client's workflow service account for the person who asked or made the schedule, who must still be able to see the record. Usually set up from the record's Narrative tab. See docs/NARRATIVES.md.",
    scope: 'CLIENT',
    payloadExample: { narrativeId: '', entityId: '', asOf: 'today' },
  },
  {
    code: 'workflow.reviews_due',
    label: 'Overdue workflow reviews',
    description:
      'Tells the reviewers, and any role the step escalates to, once a workflow review passes its due date. Also sends again any review note that was not delivered. Runs every 15 minutes for every client, from a platform schedule the migration creates.',
    scope: 'PLATFORM',
    payloadExample: {},
  },
  {
    code: 'support.watch',
    label: 'Support requests waiting for the agent',
    description:
      'Looks for support requests with a new request or a client reply the support agent has not read, and queues one support.triage run for each, in the request\'s own client. Requests handed to the support team, closed, or failing repeatedly are left out. Runs every minute for every client, from a platform schedule the migration creates. See docs/SUPPORT_AGENT.md.',
    scope: 'PLATFORM',
    payloadExample: {},
  },
  {
    code: 'support.triage',
    label: 'Triage a support request',
    description:
      'One pass of the support agent over one request: it reads as the client\'s read-only support agent account, then replies with instructions, asks the person a question, hands the request to the support team, or logs a bug or enhancement for engineering. Queued by the support watch. See docs/SUPPORT_AGENT.md.',
    scope: 'CLIENT',
    payloadExample: { requestId: '' },
    schedulable: false,
  },
  {
    code: 'support.engineer',
    label: 'Support bugs and enhancements for engineering',
    description:
      'Files each bug or enhancement the support agent logged as a GitHub issue that starts the engineering agent, and follows the pull requests it opens. Needs SUPPORT_GITHUB_REPO and SUPPORT_GITHUB_TOKEN; without them it does nothing. Runs every five minutes from a platform schedule the migration creates. See docs/SUPPORT_AGENT.md.',
    scope: 'PLATFORM',
    payloadExample: {},
  },
  {
    code: 'workflow.triggers',
    label: 'Workflow triggers',
    description:
      'Starts a workflow run for each trigger whose feed events or new data quality failures have arrived, one run for everything new since it last fired. Queued when a feed or scan event is written, and every 5 minutes from a platform schedule the migration creates.',
    scope: 'PLATFORM',
    payloadExample: {},
  },
  {
    code: 'notify.deliver',
    label: 'Send a notice',
    description:
      'Sends one review notice by email and to Slack, on the channels the client turned on. Queued with each notice. Email needs SMTP_USER and SMTP_PASSWORD, or RESEND_API_KEY and NOTIFY_EMAIL_FROM, on the worker.',
    scope: 'CLIENT',
    payloadExample: { eventId: '' },
    schedulable: false,
  },
  {
    code: 'workflow.portal_code',
    label: 'Email a form sign-in code',
    description:
      'Emails a one-time sign-in code to the person outside the firm a workflow form was sent to, when the form requires sign-in and they asked for a code. Only the code\'s hash is stored. Queued by the portal. Needs SMTP_USER and SMTP_PASSWORD, or RESEND_API_KEY and NOTIFY_EMAIL_FROM, on the worker.',
    scope: 'CLIENT',
    payloadExample: { formId: '' },
    schedulable: false,
  },
  {
    code: 'email.screen',
    label: 'Screen an email',
    description:
      'Checks one email sent to an email connection: the sender is allowed, DKIM passes for the sender\'s domain, and the attachments are types the connection takes. Accepted attachments are polled by the connection\'s feeds. Queued when an email arrives or is released. See docs/FEEDS.md.',
    scope: 'CLIENT',
    payloadExample: { messageId: '' },
    schedulable: false,
  },
  {
    code: 'document.process',
    label: 'Read a document',
    description:
      'Reads one stored document into tagged sections and chunks, then embeds them for search. Queued when a document is added or read again. Search by meaning needs VOYAGE_API_KEY on the worker. See docs/DOCUMENTS.md.',
    scope: 'CLIENT',
    payloadExample: { documentId: '' },
    schedulable: false,
  },
  {
    code: 'workflow.advance',
    label: 'Advance a workflow run',
    description: 'Moves one workflow run forward until it finishes, fails, or waits for a person. Queued when a run starts and when a review is decided.',
    scope: 'CLIENT',
    payloadExample: {},
    schedulable: false,
  },
  {
    code: 'load.stage',
    label: 'Stage a large file',
    description: 'Stages a stored file of many rows and checks it, for the person who asked on Load data. A client\'s loads run one at a time.',
    scope: 'CLIENT',
    payloadExample: { importInstanceId: '' },
    schedulable: false,
  },
  {
    code: 'load.promote',
    label: 'Promote a large batch',
    description: 'Writes a staged batch of many rows to live records, for the person who asked on Load data. A client\'s loads run one at a time.',
    scope: 'CLIENT',
    payloadExample: { batchId: '' },
    schedulable: false,
  },
];

export function jobType(code: string): JobTypeDef | null {
  return JOB_TYPES.find((type) => type.code === code) || null;
}

/** Returns a message when the job type cannot be used for this client, or null when it can. */
export function jobScopeProblem(code: string, clientId: string | null): string | null {
  const type = jobType(code);
  if (!type) return `"${code}" is not a job type.`;
  if (type.scope === 'PLATFORM' && clientId) return `${type.label} is a platform job and cannot belong to a client.`;
  if (type.scope === 'CLIENT' && !clientId) return `${type.label} needs a client.`;
  return null;
}

/** Returns a message when this type cannot be put on a schedule, or null when it can. */
export function jobScheduleProblem(code: string, clientId: string | null): string | null {
  const scope = jobScopeProblem(code, clientId);
  if (scope) return scope;
  const type = jobType(code);
  if (type && type.schedulable === false) {
    return `${type.label} runs when someone is due. It is not put on a schedule from this page.`;
  }
  return null;
}
