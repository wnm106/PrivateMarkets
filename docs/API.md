# API documentation

> **Reference.** Every query, mutation and subscription the server offers is listed in [api/REFERENCE.md](api/REFERENCE.md), and the schema is published as [api/schema.graphql](api/schema.graphql). Both are generated from the schema the server runs (`npm run docs:api`) and a test fails when they fall behind, so where this page and the reference differ, the reference is right. The endpoint is `/api/graphql` on your tapestr.ai host; the hosts and examples below are older and illustrative.

## GraphQL API

The Meridian MDM GraphQL API provides a flexible interface for querying and managing master data with full bi-temporal support.

## Endpoint

```
Production: https://api.meridian-mdm.com/graphql
Development: http://localhost:4000/graphql
```

## Authentication

All requests require authentication via Bearer token:

```bash
curl -X POST https://api.meridian-mdm.com/graphql \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"query": "{ entities(filter: { domainCode: \"FUND\" }) { edges { node { id entityName } } } }"}'
```

## Schema Overview

### Domain Types

```graphql
enum DomainType {
  FUND
  ISSUER
  DEAL
  SECURITY
  PRICE
  POSITION
}
```

### Core Types

Funds, issuers, securities, deals, positions, and prices are all `Entity` records. The domain is `domainCode`. Attribute values live in `attributes`, keyed by attribute code. Related entities live in `parentRelationships` and `childRelationships`.

```graphql
type Entity {
  id: ID!
  entityCode: String!
  entityName: String!
  domainCode: String!
  domainName: String!
  templateCode: String
  templateName: String
  description: String
  isActive: Boolean!
  attributes: JSONObject!
  parentRelationships: [EntityRelationship!]!
  childRelationships: [EntityRelationship!]!
  lineage: [FieldLineage!]
  metadata: JSONObject
  createdAt: DateTime!
  updatedAt: DateTime!
}
```

### Temporal Types

```graphql
type TemporalValue {
  value: String
  validFrom: Date!
  validTo: Date!
  systemFrom: DateTime!
  systemTo: DateTime!
  source: String!
  isOverride: Boolean!
}

type FieldLineage {
  attributeCode: String!
  attributeName: String!
  currentValue: String
  competingValues: [SourceValue!]!
  resolutionRule: String
}

type SourceValue {
  source: String!
  value: String
  precedenceRank: Int!
  validFrom: Date!
  validTo: Date!
  confidenceScore: Float
}
```

## Queries

### List Funds

`funds` is `entities` filtered to `domainCode: FUND`. The same query with another domain code lists issuers, securities, deals, or positions.

```graphql
query ListFunds(
  $filter: EntityFilter
  $pagination: PaginationInput
  $asOfDate: Date
) {
  funds(filter: $filter, pagination: $pagination, asOfDate: $asOfDate) {
    edges {
      node {
        id
        entityCode
        entityName
        attributes
      }
    }
    pageInfo {
      hasNextPage
      hasPreviousPage
      startCursor
      endCursor
    }
    totalCount
  }
}
```

### Get Entity by ID

```graphql
query GetEntity($id: ID!, $asOfDate: Date) {
  entity(id: $id, asOfDate: $asOfDate) {
    id
    entityCode
    entityName
    domainCode
    attributes
    parentRelationships {
      parentEntityCode
      parentDomainCode
      relationshipCode
    }
  }
}
```

### Get Field Lineage

```graphql
query GetFieldLineage($entityId: ID!, $asOfDate: Date) {
  fieldLineage(entityId: $entityId, asOfDate: $asOfDate) {
    attributeCode
    attributeName
    currentValue
    competingValues {
      source
      value
      precedenceRank
      validFrom
      validTo
      confidenceScore
    }
    resolutionRule
  }
}
```

### Get Temporal History

```graphql
query GetTemporalHistory(
  $entityId: ID!
  $attributeCode: String!
  $fromDate: Date!
  $toDate: Date!
) {
  temporalHistory(
    entityId: $entityId
    attributeCode: $attributeCode
    fromDate: $fromDate
    toDate: $toDate
  ) {
    value
    validFrom
    validTo
    systemFrom
    systemTo
    source
    isOverride
  }
}
```

### List DQ Exceptions

```graphql
query ListDQExceptions(
  $filter: DQExceptionFilter
  $pagination: PaginationInput
) {
  dqExceptions(filter: $filter, pagination: $pagination) {
    edges {
      node {
        id
        ruleCode
        ruleName
        entityCode
        entityName
        attributeName
        exceptionMessage
        severity
        status
        detectedAt
        assignedTo
      }
    }
    pageInfo {
      hasNextPage
      endCursor
    }
    totalCount
  }
}
```

### Excel: TAP Values and Attribute Search

The Excel add-in (docs/EXCEL_ADDIN.md) answers `=TAP` cells with `tapValues`, in request order. References match exactly, ignoring case. A cell that cannot be answered comes back with `error` and `message` instead of a value; one bad cell never fails the others.

```graphql
query TapValues($requests: [TapRequestInput!]!) {
  tapValues(requests: $requests) {
    attributeCode
    entityCode
    asOfDate
    value        # number, text, or true/false; a date is text, YYYY-MM-DD
    valueType    # NUMBER, TEXT, BOOLEAN, DATE
    error        # INVALID_REQUEST, UNKNOWN_ATTRIBUTE, AMBIGUOUS_ATTRIBUTE, UNKNOWN_ENTITY, AMBIGUOUS_ENTITY, NO_VALUE
    message
    candidates   # for an ambiguous reference, the codes that would settle it
  }
}
# variables: { "requests": [{ "attribute": "NAV", "entity": "FUND-1", "asOfDate": "2026-09-30" }] }
```

`tapOverridePreview(overrides)` and `submitTapOverrides(overrides, reason)` save manual entries from Excel, row by row, through the same writer as `submitManualOverride`. The preview writes nothing; the save writes only rows the preview finds `READY` and returns each row's outcome. Each row names its value the way a TAP cell does (`attribute`, `entity`, `validFrom`) and passes the preview's `currentText` back as `expected`, so a value that changed in between is not overwritten.

`searchAttributes(query, limit)` finds a field from the words a person used, including stored aliases (Ending NAV is NAV). Chat's `search_attributes` tool reads the same search.

## Mutations

### Create Entity

```graphql
mutation CreateEntity($input: CreateEntityInput!) {
  createEntity(input: $input) {
    entity {
      id
      entityCode
      entityName
      domainCode
    }
    errors {
      field
      message
    }
  }
}

input CreateEntityInput {
  entityCode: String!
  entityName: String!
  domainCode: String!
  templateCode: String
  description: String
  attributes: JSONObject!
}
```

### Update Attribute

```graphql
mutation UpdateFundAttribute($input: UpdateAttributeInput!) {
  updateAttribute(input: $input) {
    success
    goldenValueId
    errors {
      field
      message
    }
  }
}

input UpdateAttributeInput {
  entityId: ID!
  attributeCode: String!
  value: String!
  validFrom: Date!
  sourceId: ID!
  isOverride: Boolean
  overrideReason: String
}
```

### Split Valid Time

```graphql
mutation SplitValidTime($input: SplitValidTimeInput!) {
  splitValidTime(input: $input) {
    success
    newEavId
    errors {
      field
      message
    }
  }
}

input SplitValidTimeInput {
  eavId: ID!
  splitDate: Date!
  newValue: String!
  sourceId: ID!
  overrideReason: String
}
```

### Submit Manual Override

```graphql
mutation SubmitManualOverride($input: ManualOverrideInput!) {
  submitManualOverride(input: $input) {
    success
    goldenValueId
    errors {
      field
      message
    }
  }
}

input ManualOverrideInput {
  entityId: ID!
  attributeCode: String!
  value: String!
  validFrom: Date!
  overrideReason: String!
}
```

### Resolve DQ Exception

```graphql
mutation ResolveDQException($input: ResolveDQExceptionInput!) {
  resolveDQException(input: $input) {
    success
    errors {
      field
      message
    }
  }
}

input ResolveDQExceptionInput {
  exceptionId: ID!
  status: DQExceptionStatus!
  resolutionNotes: String
}

enum DQExceptionStatus {
  OPEN
  IN_REVIEW
  RESOLVED
  WAIVED
  FALSE_POSITIVE
}
```

## Subscriptions

### Entity Updated

```graphql
subscription OnEntityUpdated($entityId: ID) {
  entityUpdated(entityId: $entityId) {
    id
    entityCode
    entityName
    domainCode
    updatedAt
  }
}
```

### DQ Exception Created

```graphql
subscription OnDQExceptionCreated {
  dqExceptionCreated {
    id
    ruleCode
    entityCode
    attributeName
    exceptionMessage
    severity
    detectedAt
  }
}
```

## Filter Types

### EntityFilter

```graphql
input EntityFilter {
  domainCode: String
  templateCode: String
  entityCode: String
  entityName: String
  isActive: Boolean
  attributes: JSONObject
}

input StringFilter {
  equals: String
  contains: String
  startsWith: String
  in: [String!]
}

input FloatRangeFilter {
  gte: Float
  lte: Float
  gt: Float
  lt: Float
}

input DateRangeFilter {
  gte: Date
  lte: Date
}
```

## Pagination

```graphql
input PaginationInput {
  first: Int
  after: String
  last: Int
  before: String
}

type PageInfo {
  hasNextPage: Boolean!
  hasPreviousPage: Boolean!
  startCursor: String
  endCursor: String
}
```

## Error Handling

All mutations return a result type with errors:

```graphql
type MutationResult {
  success: Boolean!
  errors: [MutationError!]!
}

type MutationError {
  field: String
  message: String!
  code: String!
}
```

Common error codes:
- `VALIDATION_ERROR`: Input validation failed
- `NOT_FOUND`: Entity not found
- `UNAUTHORIZED`: Insufficient permissions
- `CONFLICT`: Concurrent modification detected
- `DQ_VIOLATION`: Data quality rule violation

## Rate Limiting

API requests are rate limited:
- 1000 requests per minute per user
- 10000 requests per hour per user

Rate limit headers:
```
X-RateLimit-Limit: 1000
X-RateLimit-Remaining: 995
X-RateLimit-Reset: 1640995200
```

## Examples

### Complete Fund Query with Lineage

```graphql
query CompleteEntityQuery {
  entity(id: "fund-123") {
    id
    entityCode
    entityName
    domainCode
    attributes

    lineage {
      attributeCode
      currentValue
      competingValues {
        source
        value
        precedenceRank
      }
    }
  }
}
```

### Temporal Analysis

```graphql
query TemporalAnalysis {
  # Get NAV history for Q1 2024
  temporalHistory(
    entityId: "fund-123"
    attributeCode: "NAV"
    fromDate: "2024-01-01"
    toDate: "2024-03-31"
  ) {
    value
    validFrom
    validTo
    source
  }
  
  # Positions are entities. Fund and security links are relationships.
  positions(asOfDate: "2024-03-31") {
    edges {
      node {
        entityCode
        entityName
        attributes
        parentRelationships {
          parentDomainCode
          parentEntityCode
          relationshipCode
        }
      }
    }
  }
}
```

### DQ Exception Resolution Workflow

```graphql
# 1. List open exceptions
query ListOpenExceptions {
  dqExceptions(
    filter: { status: { equals: OPEN } }
    pagination: { first: 10 }
  ) {
    edges {
      node {
        id
        ruleName
        entityCode
        exceptionMessage
        severity
      }
    }
  }
}

# 2. Get entity details
query GetEntityDetails($entityId: ID!) {
  entity(id: $entityId) {
    entityCode
    entityName
    domainCode
    attributes
    lineage {
      attributeCode
      competingValues {
        source
        value
      }
    }
  }
}

# 3. Submit override
mutation SubmitOverride {
  submitManualOverride(
    input: {
      entityId: "fund-123"
      attributeCode: "NAV"
      value: "1005000"
      validFrom: "2024-01-31"
      overrideReason: "Corrected per audit confirmation"
    }
  ) {
    success
    goldenValueId
  }
}

# 4. Resolve exception
mutation ResolveException {
  resolveDQException(
    input: {
      exceptionId: "exc-456"
      status: RESOLVED
      resolutionNotes: "NAV corrected via manual override"
    }
  ) {
    success
  }
}
```

## SDK Usage

### TypeScript Client

```typescript
import { GraphQLClient } from 'graphql-request';

const client = new GraphQLClient('https://api.meridian-mdm.com/graphql', {
  headers: {
    authorization: `Bearer ${token}`
  }
});

// Query funds
const { funds } = await client.request(`
  query {
    funds(filter: { isActive: { equals: true } }) {
      edges {
        node {
          id
          entityCode
          entityName
          nav
        }
      }
    }
  }
`);

// Update attribute
const { updateAttribute } = await client.request(`
  mutation UpdateNav($input: UpdateAttributeInput!) {
    updateAttribute(input: $input) {
      success
      goldenValueId
    }
  }
`, {
  input: {
    entityId: 'fund-123',
    attributeCode: 'NAV',
    value: '1005000',
    validFrom: '2024-01-31',
    sourceId: 'source-manual'
  }
});
```

## Assistant (Chat) API

The assistant is served by Next.js route handlers under `/api/chat`. It requires a
Supabase session token in `Authorization: Bearer <access_token>` for history; the
reporting modules already send this via `authHeaders()`.

### POST /api/chat

Sends a turn and records it against a per-user conversation.

```json
{
  "messages": [{ "role": "user", "text": "What funds changed this week?" }],
  "toolContext": "entity-explorer",
  "context": { "page": "funds", "domainCode": "FUND" },
  "conversationId": "optional-uuid-to-append-to"
}
```

Response:

```json
{
  "text": "…",
  "toolCalls": [{ "name": "list_entities", "args": {} }],
  "conversationId": "8d1fb2b2-…",
  "conversation": { "id": "8d1fb2b2-…", "title": "What funds changed this week?", "message_count": 2 }
}
```

Notes:
- The server creates the conversation on the first turn when `conversationId` is
  omitted, and titles it from the first user message.
- When a conversation already has stored turns, its history is authoritative over
  the request's `messages`, so a late response cannot overwrite newer thread state.
- Anonymous callers still get a reply; nothing is persisted.
- **Tool calls run as the calling user.** Every tool query is issued with the
  caller's token, so tenancy and row level security restrict what the assistant can
  read. A user with no tenant membership sees "0" rather than system-wide totals.
  This is also required operationally: the data schemas grant `USAGE` to the
  `authenticated` role but not to `service_role`, and the security-invoker views
  (`public.entity_master` → `read_projections.entity_master`) are refused for the
  service role before RLS is consulted. Never run the tool registry with the
  service-role key.
- **Only usable tools are offered.** Before a turn, the route reads
  `tenancy.my_capabilities` as the caller (the one interpreter is
  `tenancy.has_permission`) and lists only the tools whose declared client-wide
  right the caller holds; a tool with `permission: null` is membership-only. The
  prompt names the rights the caller lacks, so the assistant can say why an
  action is unavailable without being offered it. A direct or forged call is
  refused before any review or write, and confirmation checks the right again.
  These rules live in `packages/mcp-server/src/lib/capabilities.ts` and
  `tool-capabilities.ts` and are shared by every connection. Record ACLs, domain
  scope, view scope and a tool's conditional options (for example a SAR decision
  needing `kyc.sar`) are still decided when the tool runs. The client-wide filter
  never replaces the database's permission checks.

### Standalone MCP server (stdio)

`packages/mcp-server/src/server.ts` exposes the same tools over stdio for external
MCP clients (Claude Desktop, VS Code). A stdio process has no HTTP request, so it
cannot discover the caller and must be *given* an identity:

```bash
SUPABASE_URL=https://<project>.supabase.co
SUPABASE_ANON_KEY=<anon key>
TAPESTRAI_MCP_ACCESS_TOKEN=<signed-in user access token>
```

Every tool and resource query is issued with that token, so the server is subject
to the same tenancy/RLS rules as the web app. At startup the server also reads
`tenancy.my_capabilities` with that token, and offers only the tools the user may
use; the capability refusal is returned as an MCP tool error naming the missing
right.

> **Do not put the service-role key here.** The data schemas grant `USAGE` to
> `authenticated` only, so a service-role (or anon) token fails on the
> security-invoker views with `permission denied for view entity_master` before RLS
> is consulted. The server detects a service-role token or a missing token at
> startup, logs how to fix it, and returns an explanatory error instead of an
> opaque failure.

Access tokens expire. When the configured token ages out, calls start failing --
supply a fresh user token and restart the server.

### Remote MCP endpoint (claude.ai connectors)

`POST /api/mcp` serves the same MCP server over Streamable HTTP, for an assistant
that cannot run a local process. A person adds it in Claude under Settings ->
Connectors -> Add custom connector, with the address `https://<app>/api/mcp`.
Claude sends them to tapestr.ai to sign in and approve, and after that calls the
endpoint as them. Nobody copies a token, and Claude renews it when it expires.

| Part | Where | What it does |
| --- | --- | --- |
| The server | `packages/mcp-server/src/create-server.ts` | Tools, resources and prompts. The stdio process and the endpoint both build it here |
| HTTP | `packages/mcp-server/src/http.ts` | Answers one request in JSON and keeps nothing between requests |
| Endpoint | `apps/web/app/api/mcp/route.ts`, `apps/web/app/api/mcp/[client]/route.ts`, `apps/web/lib/mcp-endpoint.ts` | Reads the caller's token, applies the client's sign-in rules, fixes the client for a per-client address, runs the request as that person |
| Discovery | `apps/web/app/.well-known/oauth-protected-resource` | Names the Supabase Auth server as the one that signs people in (RFC 9728) |
| Approval page | `apps/web/app/oauth/consent`, `components/auth/OAuthConsent.tsx` | Shows who is asking and where the answer goes, and records Approve or Do not connect |
| Addresses and rules | `apps/web/lib/mcp-remote.ts` | The paths, the 401 challenge, which tools are offered |

**Sign-in** is the Supabase Auth server's OAuth 2.1 flow. The token it issues is
an ordinary user access token with one more claim, `client_id`, so tenancy and
row level security apply exactly as in the app. The custom access token hook
runs when it is issued, and the endpoint asks `tenancy.current_sign_in_decision`
on every request, so a client's sign-in rules hold here too: a refused method, a
check that could not be read, or a second factor still owed answers `403`.

**One connector per client.** `POST /api/mcp` works in every client the person
belongs to. A person who belongs to several, and wants Claude held to one of
them, adds a connector per client with the address
`https://<app>/api/mcp/<client>`, where `<client>` is the client's code or id.
The first request fixes that connector's sign-in to the client, through
`tenancy.choose_session_client`, the choice the Excel sign-in already uses. It is
kept against the sign-in's session and read by `tenancy.client_session_ok`, so
every tool and row-security check holds to that client. A token from one
connector is refused at another client's address, and so is a person who does
not belong to the client: both get the same answer (`403`), so it does not say
which clients exist. Each connector signs in on its own, so a change of client
means adding another connector, not changing the address. No migration is
involved. The metadata document answers for the per-client address too
(`/.well-known/oauth-protected-resource/api/mcp/<client>`).

**What is offered.** Tools that read, and tools that only stage or draft (`read`
and `stage` in `ToolEffect`), **and** that the signed-in person has the declared
client-wide right to use. A tool that changes live records, rules or settings is
never offered: in the app's chat such a call is held for the person to confirm,
and an outside assistant has no such hold. The effect list is
`REMOTE_TOOL_EFFECTS` in `lib/mcp-remote.ts`. The rights come from
`tenancy.my_capabilities` for the one client the sign-in is fixed to, resolved as
the caller; the tool declarations and server instructions leave out tools the
person cannot use and name the rights they lack in plain words. A direct call to
a tool outside that list is refused with an MCP error naming the missing right.
This limits the tools, not the token: the token carries the person's own access,
which is what the approval page tells them, and every call still runs as the
person. A failed capability read fails closed for tools that need a right.
Record-level access, domain scope and view scope are still decided by the
database when the tool runs. See `packages/mcp-server/src/lib/capabilities.ts`
and `tool-capabilities.ts`.

A **support agent account** is offered the `read` tools only
(`SUPPORT_AGENT_TOOL_EFFECTS`), and the database makes its every request
read-only. If the endpoint cannot tell whether the caller is one, it offers
`read` only. See [SUPPORT_AGENT.md](SUPPORT_AGENT.md).

**Turning it on for a hosted project** (Supabase Dashboard):

1. Authentication -> OAuth Server: enable it and set the authorization path to
   `/oauth/consent`. The path is joined to the Site URL, so the Site URL under
   Authentication -> URL Configuration must be the app's public address.
2. Let Claude register, one of:
   - Allow dynamic registration on the same page. Claude then registers itself.
     So can any other app, which is why the approval page shows where the answer
     goes; or
   - Leave it off and add an app under Authentication -> OAuth Apps with the
     redirect URL `https://claude.ai/api/mcp/auth_callback`. Give its client id
     to whoever adds the connector: in Claude it goes under the connector's
     advanced settings, "Use your own OAuth client".
3. The app must be reachable from the internet over HTTPS on port 443. Behind a
   proxy that does not pass `X-Forwarded-Host` and `X-Forwarded-Proto`, set
   `MCP_PUBLIC_ORIGIN` to the app's public address.

Locally, `supabase/config.toml` turns the same things on (`[auth.oauth_server]`).
Claude cannot reach `localhost`; use a tunnel, or test the flow with the MCP
Inspector (`npx @modelcontextprotocol/inspector`).

Two things to know:

- Supabase does not bind a token to one resource (RFC 8707), so the endpoint
  accepts any valid user access token for the project, as `/api/chat` does.
- A token issued this way belongs to a new session that records only that it
  came from the OAuth server (`aal1`, amr `oauth_provider/authorization_code`),
  not the password, single sign-on or authenticator code behind it. So the
  approval page calls `tenancy.record_oauth_approval` just before it approves:
  the database copies how the approving session signed in (its `aal`, `amr` and
  provider, read from its own token) into `tenancy.oauth_connection_approvals`.
  `tenancy.current_sign_in_decision` judges a connection's session by the
  person's latest approval for that app made in the ten minutes before the
  session began. A connection with no such record is refused and the person
  connects again. Migration `20270260100000_oauth_connection_approvals`.

### Conversation history

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/chat/conversations` | List the caller's threads, most recent first (`?limit=`, max 200) |
| `POST` | `/api/chat/conversations` | Create an empty thread |
| `GET` | `/api/chat/conversations/:id` | Thread plus all messages |
| `PATCH` | `/api/chat/conversations/:id` | Rename (`{ "title": "…" }`) |
| `DELETE` | `/api/chat/conversations/:id` | Delete the thread and its messages |

All five return `401` without a valid session. Conversations are private to their
owner: row level security is keyed on `created_by = auth.uid()`, and messages are
reachable only through a conversation the caller owns. A non-owner receives `404`
rather than a permission error.

### Attachments

A turn may carry reference files -- screenshots to design against, or sample
HTML/Markdown/JSON to imitate.

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/chat/attachments` | Multipart upload (`file`, optional `conversationId`) |
| `GET` | `/api/chat/attachments/:id` | Owner-only download |

Uploads are capped at 5 MB per file, and `POST /api/chat` accepts at most six
`attachmentIds` per turn. When no `conversationId` is supplied the upload creates
the thread and returns it, so the caller can attach its first file before it has
ever sent a message.

`attachmentIds` are only inlined when they belong to the conversation being
appended to *and* are still unbound; the ids are stamped with the resulting
message so the file stays with the turn it was sent with. Images are passed as
Gemini `inlineData` so the model actually sees the pixels; text-like files are
inlined as a fenced block; other binaries are named so the model knows they were
supplied and can ask for their contents. Once a turn is answered, the transcript
endpoint folds attachments onto their stored message.

Because only unbound ids are inlined, `attachmentIds` must all reference a single
thread. Uploading a batch in parallel against a thread that does not exist yet is
the way to get this wrong: the uploads race to create the thread, and the ids
that land in the loser are silently dropped. Establish the thread with the first
file, then upload the rest against it.

### Designing from chat

The primary chat panel doubles as the report designer's assistant, so there is a
single chat surface in the app. When a designer is open it publishes its draft to
`lib/designer-bridge.ts`; the panel reads that for context and promotes itself to
the `report-designer` tool profile. Assistant replies containing a JSON block
shaped like a proposal render as a card with an **Apply to draft** button.

Applying is deliberately two-step and never automatic: the chat *proposes*, a
human clicks Apply to merge it into the draft, then Save to persist. No MCP tool
can write a dashboard -- an assistant that can persist HTML on its own is a real
risk. The designer subscribes to proposals rather than polling for them, so a
backgrounded tab cannot strand one.

### Schema

`public.chat_conversations` (owner, title, last-known context, denormalised
`message_count` / `last_message_at`), `public.chat_messages` (role, content,
`tool_calls`, model) and `public.chat_message_attachments` (file metadata plus the
owning `message_id`). A trigger maintains the denormalised counts; deleting a
conversation cascades to its messages and attachments. Objects live in the private
`chat-attachments` bucket under an owner-prefixed path; because storage does not
participate in the cascade, `DELETE /api/chat/conversations/:id` removes them
explicitly before the rows go. See
`supabase/migrations/20261012000000_chat_history.sql` and
`supabase/migrations/20261012010000_chat_attachments.sql`.

### Assistant connections

`GET /api/assistant/connections` lists the client's MCP servers (never their credentials) and the sources one can be tied to. `POST /api/assistant/connections` adds or changes one, `DELETE /api/assistant/connections/:id` removes it, and `POST /api/assistant/connections/:id/check` connects, lists its tools and records the result. These use the signed-in session cookie. See [ASSISTANT_CONNECTIONS.md](ASSISTANT_CONNECTIONS.md).

## Best Practices

1. **Use projections**: Only request fields you need
2. **Paginate large queries**: Use cursor-based pagination
3. **Cache appropriately**: Respect cache headers
4. **Handle errors gracefully**: Check for mutation errors
5. **Use subscriptions wisely**: Only subscribe to needed updates
6. **Batch operations**: Use mutations for multiple updates
7. **Specify temporal context**: Always provide `asOfDate` when relevant

## Support

For API questions or issues:
- GitHub Issues: https://github.com/your-org/meridian-mdm/issues
- Email: api-support@meridian-mdm.com
