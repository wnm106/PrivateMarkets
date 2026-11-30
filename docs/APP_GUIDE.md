# The app guide: training for people and the assistant

Every page carries its own training: what it is for, the steps for its common tasks, and the terms it uses. People read it in the **Guide** panel (the Guide button in the top bar). The assistant reads the same words, so when someone asks "how do I…" it answers the way the page explains itself.

## Where the words live

| What | Where | Read by |
|---|---|---|
| Page guides and the basics that apply everywhere | `packages/graphql/src/lib/app-guide.ts` (`PAGE_GUIDES`, `BASICS_GUIDE`) | The Guide panel, the chat prompt and `get_app_guide` |
| A mounted surface's guide | Its own manifest, `surfaces/<code>/src/manifest.ts` (`guide`, required by `SurfaceManifest`) | Registered by `apps/web/lib/app-guides.ts`, then read like the others |
| What a named agent does | The agent's "What it does" (required) and charter, on the Agents page | `list_agents` |
| What each tab of a surface shows and how to read it | The tab's own `purpose` and `howToRead` (`docs/SURFACE_TABS.md`) | The Guide panel's "On this page", and the assistant's screen data |

Tab guidance is not repeated in `app-guide.ts`: the panel shows the tabs the page publishes, so every surface's tabs are explained the moment they are published.

## How the assistant gets it

- `ChatPanel` sends the page's path, and the open tab (`?tab=`) read when the message is sent.
- The chat route (`apps/web/app/api/chat/route.ts`) names the page on screen and puts its guide and the basics in the prompt (`pageGuideBlock`). `HELPING_WITH_THE_APP` tells it that "this page", "here", "this tab", or a control or term with no page named, means the page on screen: answer from that guide and the open tab's purpose and howToRead, and do not look up another page's guide for it.
- For any other page or topic the assistant calls `get_app_guide` (`packages/mcp-server/src/tools/guide-tools.ts`), by `topic` in the user's words, by `path`, or with nothing for the index. The route fills in `currentPath`, so the page on screen ranks first whenever its guide covers the topic. For what a named agent does it calls `list_agents`. Both tools are also on the MCP server.
- In the panel, each task has "Ask the assistant about this", which opens the chat with that question.

## Writing a guide

- One `PageGuide` per page, matched by `paths`. `:name` matches one segment and a trailing `/*` the rest; the most specific pattern wins (literal segments count most). Add the path to the cases in `app-guide.test.ts`.
- `summary` says what the page is for. Each task is what the person wants to do, in their words, and its steps name the controls exactly as the screen labels them. Check each label in the code; do not describe a control that is not there.
- `terms` explains words a reader could get wrong on that page. Words used everywhere go in `BASICS_GUIDE`.
- Write for a business user: no attribute codes, record codes or table names.
- Keep a guide short. It is in the prompt for every message sent from that page.

## Features document themselves

An agent or person who builds a feature documents it where the feature lives, so the assistant can explain it:

| You build | You document it in | Checked by |
|---|---|---|
| A page in `apps/web/app` | A guide's `paths` and tasks in `app-guide.ts` | `npm run guard` (new pages, at the Stop hook) and `app-guide.test.ts` (every page) |
| A mounted surface | `guide` in its manifest | `tsc`: `SurfaceManifest.guide` is required |
| A tab on a surface | Its published `purpose` and `howToRead` (`docs/SURFACE_TABS.md`) | The surface checklist |
| A named agent | "What it does" and its charter on the Agents page | The Agents page will not save without it; `list_agents` flags any that lack it |
| An assistant tool | Its `description`: when to call it and what it returns | Review |
| A control renamed, moved or removed | The steps that name it, in the same change | Review |

## Checklist when you add or change a page

- [ ] The page has a guide, or an existing guide's `paths` covers it.
- [ ] Each task's steps name controls as the screen labels them, and still do after your change.
- [ ] Tabs publish `purpose` and `howToRead` (they appear in the Guide panel).
- [ ] `npx vitest run src/lib/app-guide.test.ts` in `packages/graphql` passes.
