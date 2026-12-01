-- Position rules measure the book in MARKET_VALUE, the value every position
-- carries.
--
-- Some fund rule versions summed CURRENT_VALUE, an attribute only a sample book
-- written by 20261105132321 carries. Booked positions from files and the fund
-- administrator, saved allocations, Hypo positions and the capacity probe all
-- carry MARKET_VALUE. Those rules therefore measured the sample book alone:
-- the fund's real holdings and any deal counted as zero, so a new issuer showed
-- 0% of a 5% cap after the deal and had no capacity line.
--
-- Now they sum MARKET_VALUE, as the portfolio rules on the same funds do. The
-- sample positions carry no MARKET_VALUE, so they drop out of these tests; the
-- figures become the fund's real book over the same denominator. The versions
-- are changed in place, so past As Of dates are re-read the same way.
--
-- guard: data-migration Rules summed an attribute only sample positions carry, so the fund's real book and every deal counted as zero in them.

UPDATE compliance.rule_versions v
SET numerator_attribute_code = 'MARKET_VALUE'
FROM compliance.rules r
WHERE v.rule_id = r.id
  AND r.anchor_domain_code = 'FUND'
  AND v.base_domain_code = 'POSITION'
  AND v.numerator_attribute_code = 'CURRENT_VALUE';
