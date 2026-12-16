# Security checklist (T6.6)

The pre-launch security review of spec §7 (section by section) and NFR-SEC-01..06, with the
evidence for each control: where it lives and what tests it. Reviewed on 3 Dec 2026 against
`main` after T6.5 (#86). Re-run this review before closed testing (L1) and after any feature that
touches location, identity or money (spec §7.7).

Status: **Done** (built and tested), **Partial** (built, with a named gap), **Blocked** (needs a
founder account, vendor or decision), **Later** (planned for a later task or release).

## Automated checks (every pull request)

| Check | Where | Fails on |
| --- | --- | --- |
| Database posture: RLS on every exposed table (`public`, `ref`, `graphql_public`), no client writes, anon reads only `ref`, a policy on every readable table, `private` and `auth` unreachable, pinned `search_path` on callable functions, no client-callable `SECURITY DEFINER` function, views as invoker, every bucket private and no client storage policies | `supabase/tests/0031_security_posture.test.sql` (CI `db`) | Any table, grant, function or bucket that breaks a rule (the failure names it) |
| Per-table row access (who reads which rows, incl. other members' rows) | `supabase/tests/0004_0005_profiles_identity.test.sql` and the table's own pgTAP file (below) | A member reading another member's row |
| Object-level authorisation (BOLA) through HTTP | `apps/api/test/integration/*.db.test.ts` (each module tests another member's ids → `404`) | A cross-member read or write |
| OWASP ZAP baseline (passive) of the web app and the API | `scripts/zap-baseline.mjs` (CI `web-e2e-smoke`) | Any high-risk alert |
| Content Security Policy: a nonce on every page (404s included), no violations | `apps/web/e2e/csp.spec.ts`, `apps/web/test/csp.test.ts`; every web E2E spec reports violations (`apps/web/e2e/fixtures.ts`) | A page without the policy, or anything the policy blocks on any page a test opens |
| Secret scan, SAST, dependency audit | CI `security`: gitleaks, Semgrep `p/default`, `pnpm audit --audit-level high`; Dependabot (`.github/dependabot.yml`) | A secret, a Semgrep finding, a high advisory |

### Row access coverage (tables clients can read)

Every other table in `public` has no client grants (API only). The readable ones and where
"another member cannot read it" is tested:

| Table | Policy | Tests |
| --- | --- | --- |
| `profiles` | own row | 0004_0005 |
| `preferences`, `lifestyle`, `anchors`, `consents` | own rows | 0004_0005, 0008 |
| `matches`, `match_decisions`, `contact_shares` | the match's members | 0004_0005, 0016 |
| `messages`, `meetups` | the match's members | 0004_0005, 0020 |
| `ref.*` | everyone (reference data) | 0003 |

## Spec §7.2 Accounts and authentication

| Control | Status | Evidence / gap |
| --- | --- | --- |
| OTP rate limits per number, device and IP; OTP pumping | Done | `POST /v1/auth/otp-guard` (5/15 min per phone, 20/h per device, 50/h per IP) and the Send SMS hook's enforceable per-phone limit (docs/05 §4, §8.22) |
| Short-lived access tokens, rotating refresh tokens | Done | `jwt_expiry = 900` and refresh token rotation (`supabase/config.toml`; hosted: docs/runbooks/supabase-auth-settings.md) |
| Sign out of all devices | Done in code | "Sign out" (this phone) and "Sign out of all devices" in Profile and on the website ([#107](https://github.com/code08-ind/flatrimony/pull/107), docs/07 T6.12); account deletion revokes every session too (T6.5) |
| Session bound to the device; new OTP on a new device and before a number change | Partial | Every request checks the session still exists (revocation); a new device always signs in with a phone code (sessions are never moved between devices); a deletion needs an OTP from the last 5 minutes; a number change needs a fresh code on the current number, then one on the new number (docs/07 T6.12). **Device binding Blocked:** binding a session to the phone only means something with a hardware-backed device key (Play Integrity / Android Keystore attestation, T3.6), which waits on the Play Console account; a device-id header alone would be copied with a stolen token, so it is not built as a half-measure |
| App lock (PIN or biometric) | Done in code | Optional, in Profile → "App lock" (docs/01): the phone's own lock (fingerprint, face, or the phone's PIN/pattern) when the app starts and after more than a minute in the background (`apps/mobile/src/appLock`). Offered only when the phone has a lock set up; turning it on needs one unlock first; signing out turns it off; the app never sees a PIN or biometric. The lock screen keeps "Call 112" reachable |
| Admin accounts: separate login, 2FA, allow-list, every action logged | Partial | Roles in `private.staff_roles`, checked on every request, and every moderation action audited (T6.1, T6.2); staff sign in to the admin app with a phone code (12-hour sessions); Cloudflare Access in front with the identity provider, a required second factor and an optional IP allow-list, its token verified by the admin app on every request (T6.3; `infra/terraform/modules/platform/cloudflare.tf`). **Blocked** on the Cloudflare account, an identity provider that reports MFA, the admin domain and how it reaches the service (`infra/terraform/README.md`); the IP allow-list is optional until the founder gives office/VPN ranges |

## Spec §7.3 Data and storage

| Control | Status | Evidence / gap |
| --- | --- | --- |
| TLS everywhere; HSTS | Partial | HSTS (2 years, preload) on the web app (`apps/web/next.config.ts`); TLS terminates at Cloudflare and Cloud Run (staging blocked on accounts, T1.10) |
| Certificate pinning in the app | Later | docs/03 §14: pin to the intermediate or public key with backup pins; decide once production domains exist |
| RLS on every table, tested automatically | Done | Above |
| Sensitive columns encrypted, keys outside the database | Done | AES-256-GCM (`packages/field-crypto`) for the DigiLocker-verified name, flat addresses, trusted contacts' numbers and safety alert links; the key from Secret Manager (`FIELD_ENCRYPTION_KEY`); lookup hashes HMAC-SHA-256 with a pepper. Gaps: the key cannot be rotated yet (one `v1` key; see docs/runbooks/security-incident.md), and `verifications.provider_ref` is stored in plain text |
| Exact flat location only after consent | Done | `listings.location_public` (rough area) in discovery; the address only through an accepted address share (T5.4) |
| Photo metadata stripped | Done | Re-encoded as WebP without metadata (`apps/api/src/lib/image.ts`) |
| Data in India | Blocked | Supabase Mumbai and GCP `asia-south1` (docs/03); accounts are the founder's (T0.x) |
| Retention: chats 12 months after close, everything within 30 days of deletion | Done | `chats.purge` (T5.8), `account.purge` 29 days after the request, exports kept 7 days, passes 90 days, deck caches 24 hours (T6.5) |

## Spec §7.4 API and app hardening

| Control | Status | Evidence / gap |
| --- | --- | --- |
| Object-level authorisation on every request | Done | Every handler checks ownership or membership, `404` for others' ids; integration tests per module |
| Schema validation; parameterised queries | Done | Zod on every route (fastify-type-provider-zod); Kysely and tagged `sql` templates only (no string-built SQL with user input) |
| Rate limits on search, swipes, likes, messages | Done | Per IP 300/min and per user 120/min on every route, plus per-route buckets (swipes 60/min, messages 30/min, reports, uploads, places, …) (`packages/shared/src/constants.ts`) |
| No sequential ids in URLs | Done | UUIDs everywhere |
| Web: strict CSP, secure cookies, CSRF | Done | Nonce-based CSP (`apps/web/proxy.ts`, `lib/server/csp.ts`; `style-src 'unsafe-inline'` accepted: styles cannot run code); session cookie `HttpOnly`, `Secure`, `SameSite=Lax`; writes through the web app's API proxy must come from its own origin (`lib/server/proxy.ts`); COOP and CORP `same-origin` |
| Android: no screenshots of profiles and chats | Done | `FLAG_SECURE` via `useSecureScreen` (T5.3) |
| Android: rooted and tampered devices (Play Integrity) | Blocked | Verified on listing video uploads (`apps/api/src/lib/integrity.ts`); needs the Play Console project (founder) |
| Android: obfuscated release build | Done in code | Hermes bytecode; R8 shrinks and obfuscates the Java/Kotlin code and removes unused resources in every release build (`expo-build-properties` in `apps/mobile/app.config.ts`); the Android E2E run tests that release build. Keep the R8 mapping file of each Play upload (EAS keeps it) to read crash stack traces |
| No secrets in the app | Done | Only the public Supabase URL and anon key and the API URL; gitleaks in CI |
| Secrets in a managed store, rotated | Partial | Secret Manager through Terraform; a rotation schedule is part of T6.8 (production) |
| Dependency and secret scanning in CI | Done | Above |

## Spec §7.5 Fraud and abuse

| Control | Status | Evidence |
| --- | --- | --- |
| Broker detection (image hashes, phone and device fingerprints, message patterns) | Done in code | Broker signals and risk score (T5.2, T6.4); the automatic pause waits for the founder's threshold |
| New-account limits | Done | New-conversation cap (T5.2) |
| Scam keywords warn in chat | Done | T5.2, T5.3 |
| Report and block everywhere; urgent reports first | Done | T5.8 (priority 1 within 2 hours); the moderator queue is T6.2 |
| Bans by device and DigiLocker identity | Done | `private.banned_identities` (0007) checked at OTP and verification |

## Spec §7.6 Monitoring and response

| Control | Status | Evidence / gap |
| --- | --- | --- |
| Security events in a store the app cannot edit | Done | `private.audit_log` (append-only; deletes need the retention flag): deletions, exports, address and number shares, moderation, purges |
| Alerts on OTP spikes, reports, scraping | Done in code | T6.9: alerts on API errors, latency and uptime, dead jobs, a stopped worker and the backlog, SOS and new or escalated safety reports, and OTP SMS sent over a founder-set threshold (`infra/terraform/modules/platform/monitoring.tf`; docs/runbooks/monitoring.md). **Blocked** on the GCP project (T1.10); scraping patterns beyond the rate limits are not alerted yet |
| Incident plan, CERT-In duty | Done (plan) | docs/runbooks/security-incident.md; deadlines to confirm with a lawyer |

## Spec §7.7 Before launch

| Item | Status | Evidence / next step |
| --- | --- | --- |
| Threat-model review of features touching location, identity or money | Ongoing | Each such task's code review covers it (docs/Prompts/04-code-review.md); repeat this checklist before L1 |
| Automated tests for row-level security | Done | Above |
| OWASP ZAP against the web app and the API | Done (local) | No high findings (below); nightly against staging once it exists (docs/03 §14) |
| OWASP MASVS review | Done (L1 review) | Below |
| Independent penetration test | Founder | Before 10,000 users or raising money (NFR-SEC-06) |
| Privacy policy and consent screens reviewed by a lawyer | Founder | T6.11 / T0.10 |
| Public page for reporting security bugs | Partial | `SECURITY.md` (GitHub private vulnerability reporting: the repository owner turns it on in Settings → Security); a page on the website needs the founder's security contact address |

## ZAP baseline results (7 Dec 2026, local stack)

`node scripts/zap-baseline.mjs` (ZAP 2.17.1, passive scan, one minute of spidering per target):
**no high-risk findings.**

Web app (`/en`), accepted:

- **CSP: style-src unsafe-inline (Medium):** Next.js and React set inline styles; styles cannot
  run code, and scripts need the nonce.
- **Cross-Origin-Embedder-Policy missing (Low):** COEP `require-corp` would block the signed
  photo URLs from Storage, whose headers we do not control.
- **Big redirect (Low):** `/` redirects to `/en` with a short HTML body; it holds no personal
  data.
- **Storable and cacheable content (Informational):** Next.js's static files under
  `/_next/static` (meant to be cached) and the `/` redirect. Pages themselves are `no-store`.

API: the baseline only reaches the public, unauthenticated surface (`GET /v1/config` and what it
links to); the result is one informational alert (`/v1/config` is cacheable, by design). Signed-in
routes are covered by the BOLA integration tests; an authenticated ZAP API scan (`zap-api-scan.py`
with an OpenAPI description) is a follow-up.

## OWASP MASVS (L1) review of the Android app

| Group | Status | Notes |
| --- | --- | --- |
| STORAGE | Done | Session in `expo-secure-store` (`apps/mobile/src/storage.ts`); logs carry ids only; screenshots blocked on profiles and chats |
| CRYPTO | Done | No custom crypto in the app; TLS only |
| AUTH | Done | Phone OTP; the server checks every request; short tokens with rotating refresh |
| NETWORK | Partial | HTTPS only in release builds: plain HTTP is allowed only in the local E2E build and in debug builds (for Metro) (`app.config.ts`); certificate pinning later (above) |
| PLATFORM | Done | Deep links only to known routes; notification data carries ids and keys, no personal data |
| CODE | Done in code | Dependencies scanned; R8 for release builds (above) |
| RESILIENCE | Blocked | Play Integrity needs the Play Console project |
| PRIVACY | Done | Data export and deletion in the app (T6.5); optional consents can be withdrawn |
