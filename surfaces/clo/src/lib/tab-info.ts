/**
 * Each tab's name and the question it answers. Server-safe: no React, so the assistant's
 * surface reader can describe the tabs without loading the surface UI.
 */

export const INDENTURE_TAB = {
  label: 'Indenture',
  purpose: 'The open CLO’s indenture terms, and every test the indenture sets, as the compliance engine scores it today, with a drill-down into what drives each one.',
};

export const COLLATERAL_TAB = {
  label: 'Collateral',
  purpose: 'What the open CLO holds: every loan with its obligor, rating, spread, price and flags, and how the book splits by industry, Moody’s rating, maturity year and obligor, each chosen from the menu at the top of the tab.',
};

export const KPI_TAB = {
  label: 'KPIs',
  purpose: 'The headline measures the indenture holds the open CLO to (WARF, WAS, WAL, WARR, diversity, the CCC bucket, and OC and IC by class), each against its limit, and the same measures across every CLO, with each CLO’s composition by industry, Moody’s rating, maturity and spread.',
};

export const DRIFT_TAB = {
  label: 'Drift',
  purpose: 'How the open CLO’s headline measures have moved quarter by quarter to the As Of date, each against its limit, and which way each is drifting.',
};

export const LIABILITIES_TAB = {
  label: 'Liabilities & waterfall',
  purpose: 'The open CLO’s capital structure (every note class with its terms, ratings and coverage tests), its trustee accounts, and how the next payment date’s interest and principal flow down the waterfall.',
};

export const OPPORTUNITIES_TAB = {
  label: 'Opportunities',
  purpose: 'Loans offered in the market that the open CLO does not hold, each scored as a buy by the compliance engine, ranked by how much it would improve the CLO’s tests and composition.',
};

export const MATRIX_TAB = {
  label: 'Matrix',
  purpose: 'The open CLO’s Moody’s test matrix: the point the manager has elected, every point of the grid scored against today’s WARF, spread and diversity, and moving the CLO to another point from a date.',
};

export const MODEL_TAB = {
  label: 'Model',
  purpose: 'The open CLO’s model portfolio while it warehouses: each target against its fills, and three portfolios side by side (Model: the targets alone; Blended: the fills plus the rest of each target at today’s price; Filled: what is booked), each scored on every indenture test, with drift in KPIs and in distribution, and reshaping the model from a date.',
};

export const HYPO_TAB = {
  label: 'Hypo',
  purpose: 'What the open CLO would look like after a set of buys and sells typed on one line, each security picked from a search after an @ (@Name $5M, @Name -3M, @Name max), or promoted from an idea: the engine’s pro forma on every test, the tracked measures before and after, cash, collateral and the industry and rating mix. Each test and each bucket opens to its pro forma detail or the positions in it.',
};

export const OVERRIDES_TAB = {
  label: 'Overrides',
  purpose: 'The values the open CLO’s manager has set in place of the global ones (an issuer’s Moody’s industry, which is open to manager discretion): each with the global value it replaces, the reason, who set it and from when. Every test, pro forma and report on this CLO reads the manager’s value; no other CLO does.',
};
