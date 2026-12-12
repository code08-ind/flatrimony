-- FR-PASS-06 (v1.1): a member flags an unfair Passport item (a habit confirmation or a reference
-- about them) as a report with target type `reference`; a moderator who removes it records
-- `remove_content` on that item. Widens the moderation actions' content types to `reference`
-- (a reference or a confirmation id: both are Passport items).
alter table private.moderation_actions
  drop constraint moderation_actions_content_chk,
  add constraint moderation_actions_content_chk check (
    (content_type is null) = (content_id is null)
    and (content_type is null or content_type in ('listing', 'message', 'photo', 'reference'))
    and (action <> 'remove_content' or content_id is not null));
