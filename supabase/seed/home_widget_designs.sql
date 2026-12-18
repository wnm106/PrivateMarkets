-- The built-in home widget templates every client starts from (Settings > Widgets, "Built-in").
-- Needs migration 20270730100000_home_widget_designs. Safe to run again: each template is matched
-- by its code and brought up to date.
--
-- A client adds its own templates on Settings > Widgets; a person copies any template into their own
-- widgets and changes it by telling the assistant what to change. The shape of a design is described
-- in packages/graphql/src/lib/home-widget-designs.ts (WIDGET_DESIGN_GUIDE). No template here reads
-- from outside Tapestrai except PRESS_RELEASES, which each person allows before it is read.

INSERT INTO ops.home_widget_designs (client_id, owner_id, code, name, description, spec)
VALUES
(NULL, NULL, 'TOTAL_MARKET_VALUE', 'Total market value', 'Every position''s market value added up, at your As Of and Known dates.',
 '{"version":1,"title":"Total market value","subtitle":"Every position you can see","display":"number","accent":"green","style":"tinted",
   "data":{"source":"tapestrai","format":"money","value":"market_value",
     "query":{"key":"widget","start":"DOMAIN","domainCode":"POSITION","metrics":[{"alias":"market_value","agg":"SUM","field":"MARKET_VALUE"},{"alias":"positions","agg":"COUNT"}]}}}'::JSONB),
(NULL, NULL, 'MARKET_VALUE_BY_FUND', 'Market value by fund', 'Position market value grouped by the fund that holds it, largest first.',
 '{"version":1,"title":"Market value by fund","display":"bars","accent":"blue","style":"plain",
   "data":{"source":"tapestrai","format":"money","label":"fund.entity_name","value":"market_value",
     "query":{"key":"widget","start":"DOMAIN","domainCode":"POSITION",
       "lookups":[{"alias":"fund","direction":"DOWN","relationshipCode":"POSITION_FUND","domainCode":"FUND","label":"Fund"}],
       "groupBy":["fund.entity_name"],"metrics":[{"alias":"market_value","agg":"SUM","field":"MARKET_VALUE"}],
       "orderBy":[{"field":"market_value","dir":"desc"}]}}}'::JSONB),
(NULL, NULL, 'EXPOSURE_BY_INDUSTRY', 'Exposure by industry', 'Position market value by the issuer''s Moody''s industry, largest first.',
 '{"version":1,"title":"Exposure by industry","display":"bars","accent":"teal","style":"plain",
   "data":{"source":"tapestrai","format":"money","label":"iss.MOODYS_INDUSTRY_CODE","value":"market_value",
     "query":{"key":"widget","start":"DOMAIN","domainCode":"POSITION",
       "lookups":[{"alias":"sec","direction":"DOWN","relationshipCode":"POSITION_SECURITY","domainCode":"SECURITY","label":"Security"},
                  {"alias":"iss","from":"sec","direction":"DOWN","relationshipCode":"SECURITY_ISSUER","domainCode":"ISSUER","label":"Issuer"}],
       "groupBy":["iss.MOODYS_INDUSTRY_CODE"],"metrics":[{"alias":"market_value","agg":"SUM","field":"MARKET_VALUE"}],
       "orderBy":[{"field":"market_value","dir":"desc"}]}}}'::JSONB),
(NULL, NULL, 'LARGEST_POSITIONS', 'Largest positions', 'The positions with the highest market value, with the fund that holds each.',
 '{"version":1,"title":"Largest positions","display":"table","accent":"violet","style":"plain","rows":8,
   "data":{"source":"tapestrai","format":"money",
     "columns":[{"field":"entity_name","label":"Position","format":"text"},{"field":"fund.entity_name","label":"Fund","format":"text"},{"field":"MARKET_VALUE","label":"Market value","format":"money"}],
     "query":{"key":"widget","start":"DOMAIN","domainCode":"POSITION",
       "lookups":[{"alias":"fund","direction":"DOWN","relationshipCode":"POSITION_FUND","domainCode":"FUND","label":"Fund"}],
       "select":["entity_name","fund.entity_name","MARKET_VALUE"],"filters":[{"field":"MARKET_VALUE","op":"notNull"}],
       "orderBy":[{"field":"MARKET_VALUE","dir":"desc"}],"limit":25}}}'::JSONB),
(NULL, NULL, 'DEALS_BY_STAGE', 'Deals by stage', 'How many deals sit at each pipeline stage.',
 '{"version":1,"title":"Deals by stage","display":"list","accent":"amber","style":"plain",
   "data":{"source":"tapestrai","format":"count","label":"DEAL_STAGE","value":"deals",
     "query":{"key":"widget","start":"DOMAIN","domainCode":"DEAL","groupBy":["DEAL_STAGE"],"metrics":[{"alias":"deals","agg":"COUNT"}],
       "orderBy":[{"field":"deals","dir":"desc"}]}}}'::JSONB),
(NULL, NULL, 'TEAM_NOTE', 'Note', 'A note in your own words, such as what the team should look at first this week.',
 '{"version":1,"title":"Note","display":"note","accent":"slate","style":"tinted",
   "data":{"source":"note","text":"Tell the assistant what this note should say."}}'::JSONB),
(NULL, NULL, 'PRESS_RELEASES', 'Federal Reserve press releases', 'The latest press releases from the Federal Reserve''s public feed. Read from the web once you allow it.',
 '{"version":1,"title":"Federal Reserve press releases","display":"links","accent":"slate","style":"plain",
   "data":{"source":"website","url":"https://www.federalreserve.gov/feeds/press_all.xml"}}'::JSONB)
ON CONFLICT (code) WHERE client_id IS NULL DO UPDATE
    SET name = EXCLUDED.name,
        description = EXCLUDED.description,
        spec = EXCLUDED.spec,
        updated_at = NOW();
