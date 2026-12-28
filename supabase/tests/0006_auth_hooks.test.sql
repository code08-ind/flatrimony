-- pgTAP: Supabase Auth hooks (T2.2; Google and emailed codes since migration 0069).
begin;
create extension if not exists pgtap with schema extensions;
select plan(17);

select is(public.hook_before_user_created('{"user":{"email":"asha@gmail.com"}}'), '{}'::jsonb, 'an email address is allowed');
select is(public.hook_before_user_created('{"user":{"email":"asha@gmail.com","phone":""}}'), '{}'::jsonb, 'an empty phone, as Auth sends it, is fine');
select is(public.hook_before_user_created('{"user":{"email":"asha@gmail.com","app_metadata":{"provider":"google"}}}'), '{}'::jsonb, 'a Google account is allowed');

select is((public.hook_before_user_created('{"user":{"phone":"+919812345678"}}') -> 'error' ->> 'http_code')::int, 400, 'a phone sign-up is refused');
select is((public.hook_before_user_created('{"user":{"email":"a@b.co","phone":"919812345678"}}') -> 'error' ->> 'http_code')::int, 400, 'a phone beside an email is refused too');
select is((public.hook_before_user_created('{"user":{"email":""}}') -> 'error' ->> 'http_code')::int, 400, 'an empty address is refused');
select is((public.hook_before_user_created('{"user":{"email":"asha"}}') -> 'error' ->> 'http_code')::int, 400, 'not an address: refused');
select is((public.hook_before_user_created('{"user":{"email":"a b@c.co"}}') -> 'error' ->> 'http_code')::int, 400, 'spaces are refused');
select is((public.hook_before_user_created('{"user":{}}') -> 'error' ->> 'http_code')::int, 400, 'an anonymous user is refused');

select ok(has_function_privilege('supabase_auth_admin', 'public.hook_before_user_created(jsonb)', 'execute'), 'Auth can call the hook');
select ok(not has_function_privilege('anon', 'public.hook_before_user_created(jsonb)', 'execute'), 'anon cannot call the hook');
select ok(not has_function_privilege('authenticated', 'public.hook_before_user_created(jsonb)', 'execute'), 'authenticated cannot call the hook');

select is(public.hook_password_verification_attempt('{"user_id":"00000000-0000-4000-8000-000000000001","valid":true}') ->> 'decision', 'reject',
  'even a correct password is rejected');
select is((public.hook_password_verification_attempt('{"user_id":"00000000-0000-4000-8000-000000000001","valid":true}') ->> 'should_logout_user')::boolean, true,
  'and the user''s sessions are revoked');
select unalike(public.hook_password_verification_attempt('{}') ->> 'message', '%phone%', 'the message no longer mentions a phone');
select ok(has_function_privilege('supabase_auth_admin', 'public.hook_password_verification_attempt(jsonb)', 'execute'), 'Auth can call the password hook');
select ok(not has_function_privilege('authenticated', 'public.hook_password_verification_attempt(jsonb)', 'execute'), 'clients cannot call the password hook');

select * from finish();
rollback;
