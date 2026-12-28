-- pgTAP: 0069: the account's identity is its email; trusted contacts are reached by email.
begin;
create extension if not exists pgtap with schema extensions;
select plan(13);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000690001', 'a690@example.com'),
  ('00000000-0000-4000-8000-000000690002', 'b690@example.com');
insert into public.profiles (id, display_name, date_of_birth, intent, category) values
  ('00000000-0000-4000-8000-000000690001', 'Asha', '1998-01-01', 'need_room', 'professional'),
  ('00000000-0000-4000-8000-000000690002', 'Bela', '1998-01-01', 'need_room', 'professional');

select lives_ok($$insert into private.user_contact (user_id, email_hash)
  values ('00000000-0000-4000-8000-000000690001', decode(repeat('a1', 32), 'hex'))$$, 'an account needs no phone');
select throws_ok($$insert into private.user_contact (user_id, email_hash)
  values ('00000000-0000-4000-8000-000000690002', decode(repeat('a1', 32), 'hex'))$$, '23505', null, 'one account per mailbox');
select throws_ok($$insert into private.user_contact (user_id)
  values ('00000000-0000-4000-8000-000000690002')$$, '23514', null, 'an account has an identity');
select throws_ok($$insert into private.user_contact (user_id, email_hash)
  values ('00000000-0000-4000-8000-000000690002', convert_to('b690@example.com', 'utf8'))$$, '23514', null, 'never the address itself');

select lives_ok($$insert into private.banned_identities (email_hash, reason)
  values (decode(repeat('b1', 32), 'hex'), 'broker')$$, 'a mailbox can be banned');
select throws_ok($$insert into private.banned_identities (reason) values ('nothing')$$, '23514', null, 'a ban still needs a hash');
select throws_ok($$insert into private.banned_identities (email_hash, reason) values ('\x01', 'x')$$, '23514', null, 'ban hashes are 32 bytes');

-- Version byte 1, then 12 (iv) + 1 (data) + 16 (tag) bytes: the shape the API writes.
select lives_ok($$insert into public.trusted_contacts (user_id, name, email_enc, email_hint)
  values ('00000000-0000-4000-8000-000000690001', 'Didi', decode('01' || repeat('cd', 29), 'hex'), 'd…@gmail.com')$$,
  'a trusted contact needs only an email');
select throws_ok($$insert into public.trusted_contacts (user_id, name)
  values ('00000000-0000-4000-8000-000000690001', 'Nobody')$$, '23514', null, 'a contact can be reached');
select throws_ok($$insert into public.trusted_contacts (user_id, name, email_enc)
  values ('00000000-0000-4000-8000-000000690001', 'Didi', decode('01' || repeat('cd', 29), 'hex'))$$, '23514', null, 'an address comes with its hint');
select throws_ok($$insert into public.trusted_contacts (user_id, name, email_enc, email_hint)
  values ('00000000-0000-4000-8000-000000690001', 'Didi', convert_to('didi@gmail.com', 'utf8'), 'd…@gmail.com')$$, '23514', null, 'never the address in clear');

set local role authenticated;
select throws_ok($$select email_hash from private.user_contact$$, '42501', null, 'clients cannot read the hashes');
select throws_ok($$select email_enc from public.trusted_contacts$$, '42501', null, 'nor the contacts'' addresses');
reset role;

select * from finish();
rollback;
