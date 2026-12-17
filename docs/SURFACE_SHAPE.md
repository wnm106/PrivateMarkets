# Pages that follow what a record holds

A record's pages follow its shape: what it holds, not only what it is. A fund whose deals are all
one strategy has no strategy level; a strategy shows the figures of its own kind of lending and no
other; a fund with nothing held stays on its own page.

## Shape facts

A **shape fact** is a figure worked out from a record's children and tested by surface rules
(experiences, page slots, handoffs) exactly like an attribute.

- Defined as rows in `metadata_register.shape_facts` (migration `20270120100000_shape_facts`):
  the record type it is about, a path to the records it counts, the attribute it reads there and
  how it sums them up (`COUNT`, `COUNT_DISTINCT`, `ANY`, `LIST`). A path is a list of hops in the
  compliance form, `{relationship_code, direction UP|DOWN, recursive}`, plus `self: true` to keep
  the records a hop starts from (a fund and its sleeves).
- Worked out by one function, `public.shape_facts(entity, asOf, knowledge)`, which returns
  `{code: value}`. Only records the caller may read are counted, and a fact on an attribute the
  caller may not read is left out.
- Kept until anything it could read changes (`kept.source_token`, docs/PERFORMANCE_TESTS.md
  "Kept answers"), shared by everyone with the same access. A repeat read is a lookup.
- The surface resolver (`packages/graphql/src/resolvers/surface.ts`) adds them to a record's
  facts with source `SHAPE`. A stored attribute of the same code always wins.
- No code names a fact. A client adds or replaces one with a row of its own (same record type and
  code, `client_id` set). Shared rows are in `supabase/seed/shape_facts.sql`.

| Record type | Fact | What it is |
| --- | --- | --- |
| FUND | `POSITION_COUNT` | Positions held by the fund or its sleeves |
| FUND | `DEAL_COUNT` | Deals those positions finance, through their tranches |
| FUND | `STRATEGY_COUNT` | Distinct `DEAL_STRATEGY` of those deals |
| FUND | `STRATEGIES` | Those strategy codes, comma separated |
| FUND | `SLEEVE_COUNT` | Funds directly under it |
| DEAL | `POSITION_COUNT` | Positions in any of its tranches |
| DEAL | `FUND_COUNT` | Funds holding a position in it |

## The fund home

`surfaces/fund-home` is a fund's book as one tree. The `FUND_HOME` handoff on `FUND_SURFACE`
(`POSITION_COUNT > 0`, priority 90, below CLO 10 and BDC 20) is kept but **off** since Dec 14:
funds open on the fund page with its standard tabs. Set the handoff's `is_active` to switch it back on.

- One read, `fundHome(fundId, asOfDate, knowledgeDate)`, returns the whole tree, fund > strategy >
  deal > position, with every level's figures worked out on the server
  (`packages/graphql/src/lib/fund-home.ts`). Choosing any level in the tree needs no read of its
  own.
- `levels.strategy` is false when every deal is one strategy: the tree has no strategy level and
  the fund's own Overview shows that strategy's figures.
- Each strategy's own figures come from `FIGURE_SETS` in `fund-home.ts`, keyed by the deal's
  strategy: corporate lending reads net leverage, interest cover and borrower EBITDA; asset-based
  lending reads advance rate; real estate lending reads loan to value and debt service cover
  (`DEAL_LTV`, `DEAL_DSCR`). A figure no deal has a value for is left out.
- The assistant reads the same tabs through `read_surface`, built by the surface's own
  `src/lib/publish.ts` from the same load.

## Not built yet

- Figure sets are a list in code. They become rows (like shape facts) when a client needs its
  own.
- A position reaches its deal only through its tranche (`POSITION_TRANCHE`, `TRANCHE_DEAL`). A
  position with no tranche is listed under "Not linked to a deal".
- Shape facts on other record types (an investor's share classes, a fund's feeders and coverage
  from the fund accounting work) are rows to add, not code.
