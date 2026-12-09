-- 0034 — The waitlist's rent bands follow the landing design (W01; T0.4): ₹12–18k, ₹18–25k,
-- ₹25–35k and ₹35k+ a month. The page has not been published; any test entry with an old band
-- keeps its contact and loses only the band (the old and new ranges do not line up).

alter table private.waitlist drop constraint waitlist_budget_chk;
update private.waitlist set budget = null
 where budget not in ('12k_18k', '18k_25k', '25k_35k', 'over_35k');
alter table private.waitlist add constraint waitlist_budget_chk check (budget is null or budget in
  ('12k_18k', '18k_25k', '25k_35k', 'over_35k'));
