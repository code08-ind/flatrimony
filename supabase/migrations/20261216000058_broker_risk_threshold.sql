-- 0058 — The broker-risk pause threshold (T6.4; PRD §9.3; docs/04 §15.24; docs/07 T6.4).
--
-- 0030 left `broker_risk.pause_threshold` null (nobody paused) until the founder chose a number. The
-- founder delegated the choice (16 Dec 2026): 60. With the signal weights (keyword 10, payment ask
-- 15, broker report 20, another owner's photo 60), one photo taken from another owner's listing, or
-- three broker reports, or a mix of smaller signals adding up to 60, pauses the account for staff to
-- review. A pause only hides the account until a moderator decides; it is never a ban.
--
-- Data only (an existing key's value); expand-only.

update ref.app_config
   set value = '60'::jsonb,
       description = 'Broker risk score at which an account is paused for review (PRD §9.3): 60, set 16 Dec 2026 (docs/07 T6.4)'
 where key = 'broker_risk.pause_threshold';
