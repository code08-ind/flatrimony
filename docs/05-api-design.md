# Flatrimony — API Design Document

| Field            | Value                                                                                                                                                          |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Document version | 1.0                                                                                                                                                            |
| Date             | 12 Nov 2026                                                                                                                                                    |
| API style        | REST over HTTPS, JSON, OpenAPI 3.1 generated from Zod schemas                                                                                                  |
| Base URLs        | Production `https://api.flatrimony.in/v1` · Staging `https://api.staging.flatrimony.in/v1` · Local `http://localhost:8080/v1` (domains pending name clearance) |
| Owner            | Aryan Garg                                                                                                                                                     |
| Related          | `02-prd.md` (FR-IDs), `04-database-design.md` (tables), `03-technical-stack.md` (implementation)                                                               |

> **For the implementing agent.** Define every request and response schema in `packages/shared/src/api/*.ts` with Zod first; generate OpenAPI and the typed client (`packages/api-client`) from those schemas. Each endpoint below lists its FR-IDs; every endpoint needs integration tests for: unauthenticated (401), wrong user (403/404), invalid input (422), and the happy path.

---

## Table of contents

1. Conventions
2. Authentication and session model
3. Authorisation model
4. Errors
5. Pagination, filtering and sorting
6. Idempotency, concurrency and rate limits
7. Resource schemas (shared types)
8. Endpoints
   - 8.1 Health and config
   - 8.2 Me (account, Flat Biodata)
   - 8.3 Photos
   - 8.4 Verification
   - 8.5 Areas and commute
   - 8.6 Listings
   - 8.7 Discovery
   - 8.8 Swipes and likes
   - 8.9 Matches and decisions
   - 8.10 Messages
   - 8.11 Meet-ups (Pehli Mulaqat)
   - 8.12 Safety
   - 8.13 Reports and blocks
   - 8.14 Notifications and devices
   - 8.15 Privacy and consents
   - 8.16 Stays and Flatmate Passport (v1.1)
   - 8.17 Move-in log and deposit (v1.1)
   - 8.18 Replacement finder (v1.1)
   - 8.19 Payments (v1.1)
   - 8.20 Living together (v1.2)
   - 8.21 Admin
   - 8.22 Webhooks
9. Realtime channels
10. Push notification payloads
11. Versioning and deprecation
12. Security checklist per endpoint
13. Error code catalogue

---

## 1. Conventions

| Topic                   | Rule                                                                                                                                                                                                                                                            |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Protocol                | HTTPS only (TLS 1.2+). HTTP is redirected at the edge.                                                                                                                                                                                                          |
| Format                  | `application/json; charset=utf-8` for requests and responses. Uploads go directly to storage with signed URLs, never through the API.                                                                                                                           |
| Naming                  | JSON fields in `camelCase`; URL paths in `kebab-case`, plural nouns (`/listings`, `/meetups`). Enum values in `snake_case` exactly as in the database (`women_only`, `have_room`).                                                                              |
| IDs                     | UUID v4 strings. Reference data uses `slug` or short ids (`areas` use numeric `id` + `slug`).                                                                                                                                                                   |
| Times                   | ISO 8601 in UTC with `Z` (`2026-11-12T08:30:00Z`). Dates without time as `YYYY-MM-DD`. Times of day as `HH:mm` (24 h).                                                                                                                                          |
| Money                   | Listing prices as integer rupees with `Inr` suffix (`rentPerPersonInr`). Payments and bills as integer paise with `Paise` suffix.                                                                                                                               |
| Locations               | `{ "lat": 28.4950, "lng": 77.0890 }`. Polygons as GeoJSON.                                                                                                                                                                                                      |
| Language                | `Accept-Language: en` or `hi` selects localised strings in responses (reference data labels, error messages).                                                                                                                                                   |
| Client info             | Required headers: `X-App-Platform: android                                                                                                                                                                                                                      | ios | web`, `X-App-Version: 1.0.0`. Optional: `X-Request-Id` (echoed back). |
| CORS                    | Browsers may call the API only from origins listed in `CORS_ALLOWED_ORIGINS` (the web app, the admin app; locally also the Expo web preview). With the list empty, no cross-origin browser call is allowed. The Android app is not a browser and is unaffected. |
| Empty values            | Omit unknown optional fields rather than sending `null`, except where `null` has meaning (e.g., clearing a field in PATCH).                                                                                                                                     |
| PATCH                   | JSON Merge Patch semantics: fields present are updated; `null` clears nullable fields.                                                                                                                                                                          |
| Successful status codes | `200` read/update, `201` create (with `Location` header), `202` accepted async, `204` no content.                                                                                                                                                               |

## 2. Authentication and session model

1. **Login** uses Supabase Auth directly from the client:
   - By code: `supabase.auth.signInWithOtp({ email })`, then `supabase.auth.verifyOtp({ email, token, type: 'email' })` → returns `access_token` (JWT, short-lived) and `refresh_token` (rotating).
   - By Google: PKCE through Supabase's `/auth/v1/authorize?provider=google` in the browser, then `/auth/v1/token?grant_type=pkce`. The button shows only when `/auth/v1/settings` says Google is on. The same confirmed address is the same account. Google skips our hook, so the client asks `otp-guard` afterwards to show a ban, and the API refuses every session of a banned account.
   - Staff sign in to the admin app by code only.
   - Supabase's Send Email hook calls our API, which emails the code (§8.22). Code rate limits are configured in Supabase Auth **and** enforced by `POST /v1/auth/otp-guard` (see below) for ban checks and device limits.
2. **API calls** send `Authorization: Bearer <access_token>`. The API verifies signature, issuer, audience (`authenticated`), expiry, that the session was established by a code or Google (`amr` contains `otp` or `oauth`; a password never counts), that the account is not banned, and that the session is not revoked: the token's `session_id` must still have a row in `auth.sessions` for that user, not past its `not_after`, with at least one refresh token that is not revoked (sessions on Supabase's newer counter-based refresh tokens have none and are judged by the row alone). Signing out (this device or everywhere) deletes the row; refresh-token reuse makes Supabase Auth revoke all of the session's refresh tokens. Either way a token stops working within a minute instead of at its expiry; the API follows Supabase's own view of the session (if Auth later lets the newest refresh token renew it, it is live again). Answers are cached 60 s per session; a failed check is remembered 5 s and gives up after 2 s. Tokens without a `session_id` are refused. If the check cannot run (database unreachable or slow) the request is `503 upstream.unavailable` with `Retry-After: 5`, never `401`, so clients do not take an outage for a sign-out. Deleting an account is a soft delete (refused per route as `auth.account_deleted`); its sessions are revoked at once (`POST /me/deletion`, T6.5) and `auth.users` is purged 29 days later. Supabase's timebox and inactivity limits (off today) are enforced by Auth only at refresh.
3. **Token storage:** mobile in `expo-secure-store`; web in an `HttpOnly`, `Secure`, `SameSite=Lax` cookie set by the Next.js server (web never stores tokens in `localStorage`).

   **Web session (apps/web):**
   - The browser calls `otp-guard`, Supabase `/auth/v1/otp` and `/auth/v1/verify` itself, so Supabase's per-IP limits apply to the user rather than to the web server. It then hands the tokens once to `POST /api/session` on the web app, which stores them in two HttpOnly cookies (`fl_at`, `fl_rt`; 30 days, renewed on every refresh). The page keeps no copy.
   - Every other API call goes to the web app's `/api/v1/<path>`, which forwards it to `API_URL/v1/<path>` with `Authorization: Bearer` from the cookie, `X-App-Platform: web` and `X-App-Version`. Only the roots the web app uses pass (`me`, `config`, `reference`, `places`, `commute`, `listings`, `verifications` (email links and DigiLocker: list, status, start), `discover`, `profiles`, `swipes`, `likes`, `matches`, `meetups`, `reports`, `blocks`, `notifications`, `safety`, `stays`, `review-rounds`, `passport` (the Passport, and flagging an item), `move-in-logs`, `agreements`, `chores`, `bill-shares`, `replacements`, `products`, `payments`, `dev` (only the mock provider's test checkout, `POST dev/payments/pay`), `public` (the trusted contacts' page only), `waitlist`), as plain path segments; anything else is `404`. Bodies over 100 KB (the API's own limit) get `413` unread. Bodies, query strings, status codes, `ETag`, `Retry-After`, `Idempotency-Key`/`Idempotent-Replayed` and the `RateLimit-*` headers pass through unchanged.
   - The web server refreshes the access token at Supabase when it is within 60 s of expiry or unreadable, and once more after a 401, writing the rotated tokens back to the cookies. A refused refresh token clears them. If Supabase cannot be reached and the access token has already expired, the answer is `503 auth.unavailable` with the cookies kept (the page offers a retry; it is not a sign-out). A refresh token that a parallel request has just rotated ("already used") also keeps the cookies. The browser waits 30 s for `/api/v1`, longer than the server's own budget (two refreshes at 4 s, two API calls at 10 s), so a rotated cookie is never lost to a page that gave up.
   - State-changing calls (`POST`, `PUT`, `PATCH`, `DELETE`, and both `/api/session` methods) must carry an `Origin` from the web app's own host, or they get `403 forbidden`.
   - With `WEB_PROXY_SECRET` set on both sides, the web server sends `X-Flatrimony-Proxy-Secret` and `X-Flatrimony-Client-IP` (taken from its own trusted `X-Forwarded-For` entry), and the API's rate limits count that IP. Without the matching secret the header is ignored. The secret is redacted from the API's logs.
   - `DELETE /api/session` signs out: it renews an expired access token if needed, revokes the session at Supabase (`scope=local`) and clears the cookies. The page also forgets any unsaved onboarding answers, on sign-out and on every new sign-in.
   - `GET /api/email` answers `{ email }`, the member's address as Supabase Auth has it (asked with the session's token; `401` without a session). `POST /api/email { email }` (same origin) asks Supabase Auth to change the address (`PUT /auth/v1/user`, FR-AUTH-03), which sends one code to the current address and one to the new: `204`, `409 auth.email_in_use`, `429 auth.rate_limited` or `502`. The browser checks both codes with Supabase (`/auth/v1/verify`, `type: email_change`); only the second right one changes the address and gives the new session, handed to `POST /api/session`. Addresses are never logged.
4. **Bootstrap:** after the first OTP login, the client calls `POST /v1/me/bootstrap` once to create the profile row, record consents and register the device.
5. **Logout (FR-AUTH-04):** this device: `DELETE /v1/devices/current`, then `supabase.auth.signOut({ scope: 'local' })`. All devices (after a confirmation): `DELETE /v1/devices` (every phone stops getting pushes), then `signOut({ scope: 'global' })`; a failure in either step is shown and the member stays signed in. The website does both steps in `DELETE /api/session?scope=global` (502 `auth.sign_out_failed` if either is not confirmed; the cookies stay).

### `POST /v1/auth/otp-guard` (public)

Called by the client **before** requesting a code, and after a Google sign-in. Checks bans and device/IP abuse, returns whether the client may proceed. FR-AUTH-02, FR-AUTH-08.

Request:

```json
{ "email": "asha@example.com", "deviceId": "b7c1…", "integrityToken": "eyJ…" }
```


Response `200`:

```json
{ "allowed": true }
```

Response `403` with code `auth.banned` or `429` with `auth.otp_rate_limited` (`retryAfterSeconds`). The address is hashed immediately and never logged.

Implementation notes (T2.3): the mailbox and `deviceId` are HMAC-SHA-256'd with `HASH_PEPPER` (kind-separated; an address is lower-cased and loses its `+tag`, and its dots at Gmail, so one mailbox is one identity) before any use. Limits are **sliding** windows checked in the order IP (IPv6 by /64) → device → address; nothing is recorded unless all three pass, so a caller over its own budget cannot burn a victim's per-address quota, and a request over any limit gets `429` **before** any ban lookup (the limits bound ban probing). `integrityToken` is accepted but not yet verified (Play Integrity, T3.6). The client IP is the socket address unless `TRUST_PROXY_HOPS` is set (Cloud Run: 1). This endpoint is advisory, since a client can call Supabase's `/otp` directly, so the Send Email hook (§8.22) re-applies the enforceable part: banned addresses get no code, and at most 5 codes are sent per address per 15 minutes, counting only successful sends; "banned" and "over the limit" get the same hook answer. Residual risk: anyone can hold one address's quota for 15 minutes with 5 requests from fresh IPs/devices (nothing is sent); stronger client proof (OQ-08 c/d) mitigates it. Counters are per API instance until `private.rate_limits` (migration 0012).

### `POST /v1/auth/review-code` (public)

Google Play's reviewers cannot open the mailbox a code goes to. `{ email, code }` with the fixed `REVIEW_CODE` → `200 { token }`: a one-time code from Supabase Auth (`admin/generate_link`), which the client then verifies as usual. Only for accounts in `private.review_accounts`; the route does not exist while `REVIEW_CODE` is unset. The sign-in screens ask it when Auth says a code is wrong. Every refusal is the same `404` (wrong code, any other account, more than 5 wrong tries per address in 15 minutes or 50 per IP in an hour), and the account is looked up only after the code matched.

## 3. Authorisation model

| Principal     | How identified                                                 | Can do                                                                                                      |
| ------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Anonymous     | No token                                                       | Health, public config, reference data, `otp-guard`, public safety share page, webhooks (signature-verified) |
| User          | Supabase JWT, `role = authenticated`                           | Own resources; resources of matches they belong to; discovery results the API chooses to return             |
| Verified user | User + `profiles.is_identity_verified = true`                  | Everything a user can, plus send messages, propose meet-ups, share contact, create stays                    |
| Moderator     | JWT with `app_metadata.role = "moderator"` + Cloudflare Access | Admin endpoints except configuration and bans by identity hash                                              |
| Admin         | JWT with `app_metadata.role = "admin"` + Cloudflare Access     | All admin endpoints                                                                                         |
| System        | Cloud Run OIDC token from `worker-sa`                          | `/internal/*` endpoints                                                                                     |

Staff roles live in `private.staff_roles` (docs/04 §15.23, T6.1). The JWT's `app_metadata.role` is a mirror of that table, kept by a database trigger. Today `requireRole` reads the claim; the admin API (T6.2) must also check the table on every request, so a removed role stops working at once rather than when the token expires, and a claim set outside the table (the Supabase dashboard) grants nothing. Staff writes name the acting staff member with `set local app.actor_id` so the database audits them. A caller without a staff role gets `404` on `/v1/admin/*` (nothing confirms the admin API exists).

**Rules every handler follows**

1. Load the resource, then call the policy function (`policies/<resource>.ts`) with the caller and the resource. Return **404** (not 403) when a caller asks for a resource they are not allowed to know exists (other users' matches, messages, listings in draft, women-only resources).
2. Suspended users (`suspended_until > now`) get `403 account.suspended` on all write endpoints, a home's shared tools included. Leaving a home and deleting one's own things stay possible.
3. Deleted users get `401 auth.account_deleted`.
4. The women-only rule is applied in discovery SQL **and** in `GET /profiles/{id}` and `GET /listings/{id}`.

## 4. Errors

All errors use **RFC 9457 Problem Details** (`application/problem+json`):

```json
{
  "type": "https://docs.flatrimony.in/errors/verification.required",
  "title": "Verification required",
  "status": 403,
  "code": "verification.required",
  "detail": "Verify your identity with DigiLocker to start chatting.",
  "requestId": "req_01J…",
  "errors": [
    { "path": "body.budgetMaxInr", "code": "too_small", "message": "Must be at least 1000" }
  ]
}
```

| Status      | When                                                                         |
| ----------- | ---------------------------------------------------------------------------- |
| 400         | Malformed JSON or headers                                                    |
| 401         | Missing/invalid/expired token                                                |
| 403         | Authenticated but not allowed (suspended, not verified, entitlement missing) |
| 404         | Not found or not visible to caller                                           |
| 409         | Conflict (duplicate, state transition not allowed)                           |
| 412         | Precondition failed (`If-Match` ETag mismatch)                               |
| 413         | Payload too large                                                            |
| 422         | Validation failed (`errors[]` lists fields)                                  |
| 429         | Rate limited (`Retry-After` header)                                          |
| 500         | Unexpected error (no internals in the body)                                  |
| 502/503/504 | Upstream provider or dependency failure (retryable)                          |

The full list of `code` values is in section 13. Messages are localised by `Accept-Language`.

## 5. Pagination, filtering and sorting

- **Cursor pagination** on all lists: `?limit=20&cursor=<opaque>`; response:
  ```json
  { "data": [ … ], "page": { "nextCursor": "eyJ…", "hasMore": true } }
  ```
- `limit` default 20, max 50 (messages max 100).
- Cursors are opaque base64url of `{ sortKey, id }`; clients never build them.
- Sorting is fixed per endpoint (documented below); no arbitrary `sort` parameters at v1.

## 6. Idempotency, concurrency and rate limits

### 6.1 Idempotency

`Idempotency-Key: <uuid>` is **required** on: `POST /swipes`, `POST /matches/{id}/messages`, `POST /matches/{id}/decision`, `POST /payments/orders`, `POST /reports`, and accepted (never required) on `POST /safety/sos`, so an SOS from a client that forgot it still goes through. The API stores the key with the response for 24 hours (per user); a retry with the same key returns the original response with header `Idempotent-Replayed: true`. Reusing a key with a different body returns `409 idempotency.key_reused`. Keys and responses live in Postgres (`private.idempotency_keys`, docs/04 §15.42; the body encrypted), so a retry that reaches another API instance is replayed too.

While the first request runs, a repeat gets `409 conflict`. If it never finished (the server crashed or was stopped), the same request can run again a minute later (an SOS after 15 seconds, as long as the apps wait for an answer); a late answer from the first one no longer counts. The first request may have done its work before the crash, so every handler with a key must also be safe to repeat: a message has its `clientId`, a swipe is one per member and room, a report is one open per target, a meet-up is one active proposal per match, and a second SOS replaces the first (the contacts may get a second text).

### 6.2 Optimistic concurrency

Mutable singletons (`/me`, `/me/preferences`, `/listings/{id}`) return an `ETag`. Clients send `If-Match` on `PATCH`/`PUT`; mismatch returns `412`.

### 6.3 Rate limits (initial values; remote-configurable)

Fixed windows, counted in Postgres (`private.rate_limits`, docs/04 §15.42; bucket names stored only as HMACs) so every API instance shares them. While Postgres is out of reach an instance counts in memory. Cloudflare adds an edge limit (docs/03 §14).

| Scope                                        | Limit                                                                                     |
| -------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Global per IP                                | 300 requests / minute                                                                     |
| Per user (default)                           | 120 requests / minute                                                                     |
| `otp-guard`                                  | 5 / 15 min per email hash; 20 / hour per device; 50 / hour per IP                         |
| Swipes                                       | 60 / minute; daily likes per `ref.app_config.daily_like_limit` (unlimited with Move Pass) |
| New conversations (first message in a match) | 10 / day for new accounts (FR-CHAT-04)                                                    |
| Messages                                     | 30 / minute per user                                                                      |
| Discover map (`/discover/map`)               | 30 / minute per user                                                                      |
| Reports                                      | 10 / day                                                                                  |
| Upload URL requests                          | 30 / hour                                                                                 |
| SOS                                          | No limit (never blocked)                                                                  |

Responses include `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` headers. Exceeding returns `429 rate_limited` with `Retry-After`.

## 7. Resource schemas (shared types)

These are the canonical JSON shapes (TypeScript notation). Field names map 1:1 to database columns converted to camelCase.

```ts
type UUID = string;
type ISODateTime = string; // 2026-11-12T08:30:00Z
type ISODate = string; // 2026-11-12
type TimeOfDay = string; // "23:00"
type LatLng = { lat: number; lng: number };

type Intent = 'have_room' | 'need_room' | 'pair_up';
type Category = 'professional' | 'student' | 'women_only' | 'relocating';
type GenderPreference = 'female_only' | 'male_only' | 'any';
type TravelMode = 'car' | 'two_wheeler' | 'metro_transit' | 'walk';
type Importance = 'dealbreaker' | 'matters' | 'dont_care';
type LifestyleAttribute =
  | 'bedtime'
  | 'wake_time'
  | 'cleaning'
  | 'smoking'
  | 'pets'
  | 'food'
  | 'cooks_at_home'
  | 'drinking'
  | 'guests'
  | 'parties'
  | 'work_mode';

interface Badge {
  type: 'identity_verified' | 'female_verified' | 'work_verified' | 'student_verified';
}

interface Me {
  id: UUID;
  displayName: string;
  age: number | null; // computed from DOB
  intent: Intent;
  category: Category;
  bio?: string;
  languages: string[];
  locale: 'en' | 'hi';
  collegeName?: string; // student category only
  courseEndDate?: ISODate; // student category only
  isIdentityVerified: boolean;
  badges: Badge[];
  isPaused: boolean;
  hideAge: boolean; // FR-PRIV-04: other members are shown no age
  biodataCompletion: number; // 0..100
  photos: Photo[];
  preferences?: Preferences;
  anchor?: Anchor;
  lifestyle?: Lifestyle;
  importance: Partial<Record<LifestyleAttribute, Importance>>;
  scenarioAnswers?: { questionId: string; optionId: string }[]; // FR-BIO-06 (T2.11)
  entitlements: { movePass: { active: boolean; validUntil?: ISODateTime } };
  createdAt: ISODateTime;
}

interface Photo {
  id: UUID;
  url: string;
  position: number;
  moderationStatus: 'pending' | 'approved' | 'rejected';
}

interface Preferences {
  budgetMinInr: number;
  budgetMaxInr: number;
  moveInFrom: ISODate;
  moveInTo: ISODate;
  leaseMonths: number;
  flatmateGenderPref: GenderPreference;
  areaIds: number[]; // max 3
}

interface Anchor {
  kind: 'office' | 'college';
  label: string;
  location: LatLng;
  travelMode: TravelMode;
  maxCommuteMin: number;
}

interface Lifestyle {
  bedtime: TimeOfDay;
  wakeTime: TimeOfDay;
  cleaning: 'daily' | 'few_times_week' | 'weekly' | 'rarely';
  smoking: 'no' | 'outside_only' | 'yes';
  pets: 'have' | 'love' | 'ok' | 'no';
  food: 'veg' | 'eggetarian' | 'non_veg' | 'vegan';
  cooksAtHome?: boolean;
  drinking?: 'never' | 'rarely' | 'sometimes' | 'often';
  guests?: 'never' | 'rarely' | 'sometimes' | 'often';
  parties?: 'never' | 'rarely' | 'sometimes' | 'often';
  workMode?: 'office' | 'hybrid' | 'wfh' | 'night_shift' | 'student';
}

interface PublicProfile {
  // what other users see
  id: UUID;
  displayName: string; // first name only
  age: number | null;
  category: Category; // 'women_only' shown only to eligible viewers
  intent: Intent;
  bio?: string;
  languages: string[];
  badges: Badge[];
  photos: { id: UUID; url: string }[];
  lifestyle: Lifestyle;
  budget: { minInr: number; maxInr: number };
  moveInFrom: ISODate;
  commuteSummary?: { minutes: number; travelMode: TravelMode; anchorLabel: string }; // from viewer's anchor perspective, when computable
  passport: PassportSummary;
}

interface ListingSummary {
  id: UUID;
  owner: PublicProfile;
  title: string;
  area: { id: number; slug: string; name: string };
  approxLocation: LatLng; // rounded ~500 m
  bhk: number;
  roomType: 'private' | 'shared';
  furnishing: 'unfurnished' | 'semi_furnished' | 'furnished';
  availableFrom: ISODate;
  minLeaseMonths: number;
  totalFlatmates: number;
  currentFlatmates: number;
  rentPerPersonInr: number;
  depositPerPersonInr: number;
  trueMonthlyPerPersonInr: number; // rent + recurring costs
  rules: ListingRules;
  coverPhotoUrl: string;
  hasWalkthroughVideo: true;
  offersVideoTour: boolean;
  lastConfirmedAt: ISODateTime;
}

interface ListingRules {
  bachelorsAllowed: boolean;
  foodRule: 'any' | 'veg_only' | 'eggetarian_ok';
  guestsRule: 'allowed' | 'day_only' | 'not_allowed';
  petsAllowed: boolean;
  smokingAllowed: boolean;
  genderRule: GenderPreference;
}

interface ListingCosts {
  maintenanceInr: number;
  electricityEstimateInr: number;
  wifiInr: number;
  helpInr: number;
  otherRecurringInr: number;
  oneTimeCosts: { label: string; amountInr: number }[];
}

interface RishtaReport {
  score: number; // 0..100
  agreements: { attribute: LifestyleAttribute; label: string }[]; // top 3
  biggestGap?: { attribute: LifestyleAttribute; label: string; you: string; them: string };
  perAttribute: Partial<Record<LifestyleAttribute, number>>; // 0..1 similarity
}

interface DeckCard {
  kind: 'person' | 'room';
  person: PublicProfile;
  listing?: ListingSummary;
  rishta: RishtaReport;
  sharedHabits: string[]; // top 3 labels for the card
  boosted?: boolean;
  locked?: boolean; // FR-DISC-12: gendered room shown to an unverified viewer; liking needs verification
}

interface Match {
  id: UUID;
  otherUser: PublicProfile;
  listing?: ListingSummary;
  rishta: RishtaReport;
  status: 'matched' | 'chatting' | 'met' | 'moving_in' | 'closed';
  canChat: boolean; // both verified and not closed
  contactShared: { me: boolean; them: boolean; phone?: string }; // phone only when both shared
  addressShared: { me: boolean; them: boolean; address?: string }; // for room matches
  lastMessage?: Message;
  unreadCount: number;
  createdAt: ISODateTime;
}

interface Message {
  id: UUID;
  matchId: UUID;
  senderId: UUID | null;
  kind: 'text' | 'image' | 'system' | 'meetup' | 'contact_share';
  body?: string;
  metadata?: Record<string, unknown>;
  clientId: UUID;
  isFlagged: boolean; // only true for the recipient's warning display
  createdAt: ISODateTime;
  deliveredAt?: ISODateTime;
  readAt?: ISODateTime;
}

interface Meetup {
  id: UUID;
  matchId: UUID;
  proposedBy: UUID;
  startsAt: ISODateTime;
  placeName: string;
  placeLocation?: LatLng;
  isFlatVisit: boolean;
  status: 'proposed' | 'accepted' | 'declined' | 'cancelled' | 'completed';
}

interface PassportSummary {
  identityVerified: boolean;
  memberSince: ISODate;
  badges: Badge[];
  habitConfirmations: { tagId: string; label: string; confirmedBy: number }[]; // v1.1
  pastStays: number; // v1.1
  hasReferences: boolean; // v1.1
}
```

## 8. Endpoints

Notation: **Auth** column — `public`, `user`, `verified`, `moderator`, `admin`, `system`. All paths are under `/v1` unless shown otherwise.

### 8.1 Health and config

| Method | Path                  | Auth   | Description                                                                                                                                                               | FR                    |
| ------ | --------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| GET    | `/healthz` (no `/v1`) | public | Liveness                                                                                                                                                                  | —                     |
| GET    | `/readyz` (no `/v1`)  | public | Readiness (DB reachable, migration version)                                                                                                                               | —                     |
| GET    | `/config`             | public | Public remote config: `{ dailyLikeLimit, features: { videoTours: false, houseAgreement: false, selfieCheck: false }, minSupportedAppVersion: "0.1.0", legalVersions: { terms, privacy, … } }` | FR-ADM-07, FR-AUTH-09 |
| GET    | `/reference`          | public | Areas, habit tags, scenario questions, products (localised), with `ETag` for caching                                                                                      | FR-BIO-06             |

The Android app compares `minSupportedAppVersion` with its own version when it opens (and again after an hour in the background) and shows an "Update Flatrimony" screen when it is older; with no answer it goes on as usual. `legalVersions` gives the policy version a user must accept now for each consent purpose; it is empty until the legal documents are published (T0.15).

### 8.2 Me (account and Flat Biodata)

| Method | Path                                 | Auth | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | FR                               |
| ------ | ------------------------------------ | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| POST   | `/me/bootstrap`                      | user | Create profile on first login (idempotent)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | FR-AUTH-06, FR-AUTH-09           |
| GET    | `/me`                                | user | Full `Me` object                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | FR-BIO-01                        |
| GET    | `/me/biodata-card.png?locale=en\|hi` | user | The shareable Flat Biodata card: a 1080 × 1350 PNG of what other members already see (first name, age unless hidden, badges, looking for, category, budget, move-in date, up to 3 preferred localities, four habits by name, the main photo unless rejected); never the phone number, a surname, the date of birth or an exact location. `409 profile.incomplete` before preferences and habits; `Cache-Control: private, no-store`; 20 an hour. Drawn by the API with sharp from raw pixels and the fonts in `apps/api/assets/fonts` (SIL Open Font License), so only the photo is decoded (JPEG/WebP, as everywhere) | FR-BIO-10                        |
| PATCH  | `/me`                                | user | Update display name, bio, languages, locale, intent, category, college fields, `isPaused`, `hideAge` (Discover cards and profile detail then show `age: null`)                                                                                                                                                                                                                                                                                                                                                                                                                                                         | FR-BIO-01, FR-BIO-08, FR-PRIV-04 |
| PUT    | `/me/preferences`                    | user | Replace preferences (incl. `areaIds`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | FR-BIO-02                        |
| PUT    | `/me/anchor`                         | user | Set office/college anchor; enqueues `commute.compute`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | FR-BIO-03                        |
| DELETE | `/me/anchor`                         | user | Remove it with its commute zone and any waiting job; `409 conflict` without a preferred area (T2.8)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | FR-BIO-03                        |
| GET    | `/me/commute-zone`                   | user | `{ status: none \| computing \| ready, zone: GeoJSON MultiPolygon \| null, approx, travelMode, maxCommuteMin, computedAt }` (T2.9)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | FR-BIO-03                        |
| PUT    | `/me/lifestyle`                      | user | Replace lifestyle answers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | FR-BIO-04                        |
| PUT    | `/me/importance`                     | user | Set importance per attribute                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | FR-BIO-05                        |
| PUT    | `/me/scenario-answers`               | user | Upsert answers `[{ questionId, optionId }]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | FR-BIO-06                        |
| GET    | `/me/passport`                       | user | Own Passport (full detail, including references received)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | FR-PASS-01                       |

**`POST /me/bootstrap`** request:

```json
{
  "displayName": "Karan",
  "dateOfBirth": "2002-04-18",
  "intent": "need_room",
  "category": "professional",
  "locale": "en",
  "consents": [
    { "purpose": "terms", "version": "2026-11-01" },
    { "purpose": "privacy", "version": "2026-11-01" },
    { "purpose": "analytics", "version": "2026-11-01" }
  ],
  "device": {
    "deviceId": "b7c1…",
    "platform": "android",
    "appVersion": "1.0.0",
    "pushToken": "ExponentPushToken[…]",
    "integrityToken": "eyJ…"
  }
}
```

Response `201` → `Me` (with `Location: /v1/me`) when the profile is created, `200` → `Me` when it already existed (the profile fields are not changed; active consents keep their original time; the device is recorded again). Errors:

- `422 profile.underage`: under 18 on today's date in India.
- `422 validation.failed`: missing Terms/Privacy consent (`consent_required`), a version other than the current one (`consent_version_outdated`), a purpose not offered (`consent_not_offered`).
- `403 auth.banned`: banned phone or device hash (FR-AUTH-08). `403 account.suspended` (with `suspendedUntil`) for an existing, suspended profile.
- `401 auth.account_deleted`.
- `409 conflict`: the auth user has no verified phone, or the number is still on another account.
- `503 upstream.unavailable`: the legal documents are not published yet. Clients show "sign-up is not open yet" and must not retry automatically.

Rules:

- The phone hash comes from the number Supabase verified (`auth.users.phone`), never from the request. The device id is HMAC'd; the push token is stored; the Play Integrity token is not stored, and until Play Integrity is set up the device is recorded as `unverified`.
- `GET`/`PATCH /me` and the consent routes answer `409 profile.incomplete` before bootstrap.
- `PATCH /me` is strict (unknown fields are `422`). Date of birth and verified fields are not editable. `collegeName`/`courseEndDate` are for the `student` category only; leaving it clears them. Choosing `women_only` after verifying as non-female is `403 profile.category_not_allowed`.
- `GET /me` returns `ETag: W/"<version>"`; `PATCH /me` with `If-Match` answers `412 precondition.failed` when the profile changed since (without `If-Match` the last write wins).
- A suspended account (`account.suspended`, docs/05 §3) can still read its profile and withdraw consents; profile edits and new grants are refused.
- If the number is still on another account but that account has since moved to a new number, the stored hash is moved to its new number and this bootstrap continues.
- Biodata completion weights (initial, founder-adjustable; `BIODATA_WEIGHTS` in `packages/shared`): basics 10, preferences 10, anchor or areas 10, lifestyle 10 (the six onboarding steps give 40 %, FR-AUTH-06 AC), photos 20, bio 10, languages 5, importance 10, scenario answers 10, DigiLocker verified 5.
- `category: "women_only"` is accepted before verification (profile stays invisible to all until verified female). If verification later returns a non-female gender, the API switches the category to `professional` and notifies the user.
- `biodataCompletion` is recomputed on every write.

**`PUT /me/preferences`**:

```json
{
  "budgetMinInr": 15000,
  "budgetMaxInr": 20000,
  "moveInFrom": "2026-12-01",
  "moveInTo": "2026-12-20",
  "leaseMonths": 11,
  "flatmateGenderPref": "any",
  "areaIds": [12, 14]
}
```

**Biodata writes (`PUT /me/preferences`, `/me/anchor`, `/me/lifestyle`, `/me/importance`, `/me/scenario-answers`)** — T2.7:

- Each answers `200` with the updated `Me` and its new `ETag` (every write changes it), and recomputes `biodataCompletion`. Optional `If-Match` as for `PATCH /me` (`412 precondition.failed` when stale; without it the last write wins). Writes for one user run one after another.
- Order of checks: body schema, then `409 profile.incomplete` (before bootstrap) and `403 account.suspended`, then the checks below. The codes below are `errors[].code` values inside `422 validation.failed`.
- Bodies are strict. `PUT` replaces the part: the area set, the optional lifestyle answers and the importance map are replaced, not merged. Scenario answers are upserted per question.
- `preferences`: every `areaIds` entry must be an active area (`unknown_area`); the window may not have ended already on today's date in India (`in_the_past`); budget, lease and window rules as in §7.
- `anchor`: the point must lie in Delhi NCR (`outside_ncr`; an approximate bounding box, `LIMITS.ncrBounds`, to be confirmed by the founder); `maxCommuteMin` defaults to 45. A new point, travel mode or time drops the old commute zone and enqueues `commute.compute` (one pending job per user; a waiting one is pulled forward with fresh attempts). `GET /me/commute-zone` then answers `computing` until a zone that fits the anchor is stored (`ready`; it stays `ready` while the daily refresh redraws it); `none` without an anchor. `approx: true` marks the radius approximation (metro/transit until a transit source is decided, ADR-0008, or routing unavailable).
- `lifestyle`: the six core answers (bedtime, wake time, cleaning, smoking, pets, food) are required; times are `HH:mm`.
- `scenario-answers`: `[{ questionId, optionId }]` (up to 50), each question once; unknown or inactive questions `unknown_question` (at `body.<i>.questionId`), options a question does not have `invalid_option` (at `body.<i>.optionId`).

### 8.3 Photos

| Method | Path                           | Auth | Description                                                                                                 | FR                                                                           |
| ------ | ------------------------------ | ---- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| POST   | `/me/photos/upload-url`        | user | Body `{ contentType: "image/webp"                                                                           | "image/jpeg", sizeBytes }`→`{ uploadUrl, storageKey, expiresAt }` (max 8 MB) | FR-BIO-07 |
| POST   | `/me/photos`                   | user | Confirm `{ storageKey, position }` → `202 PhotoUploadStatus`; processed in the background (`media.process`) | FR-BIO-07                                                                    |
| GET    | `/me/photo-uploads/{uploadId}` | user | `PhotoUploadStatus` `{ id, status: processing \| done \| failed, position, error }`                         | FR-BIO-07                                                                    |
| PATCH  | `/me/photos/order`             | user | `{ photoIds: [uuid, …] }` reorders                                                                          | FR-BIO-01                                                                    |
| DELETE | `/me/photos/{photoId}`         | user | Delete photo (must keep ≥ 1)                                                                                | FR-BIO-01                                                                    |

Implementation notes (T2.10):

- `upload-url` returns a staging key `<user_id>/uploads/<uuid>` and a Supabase signed upload URL (the client `PUT`s the file there). Supabase signed upload URLs are valid for **2 hours** (not configurable), so `expiresAt` is 2 h, not the 10 min of docs/04 §7.1. Limited to 30 per user per hour (`RATE_LIMITS.uploadUrls`). The bucket itself enforces 8 MB and JPEG/WebP.
- `upload-url` also deletes the caller's unconfirmed uploads older than 2 h (originals still carry EXIF/GPS).
- `POST /me/photos` (limited to 30 per user per hour) checks `If-Match` (`412`), the key and the position before anything else: the key must be the caller's staging key (`invalid_key`), the position the next free one or an existing one (photos always fill 0..n-1; `position_gap`), and the upload present (`upload_missing`, a listing of the member's uploads, nothing downloaded). It then queues the upload and answers **`202 PhotoUploadStatus`** (`status: processing`) with `Location: /v1/me/photo-uploads/{id}`; confirming the same key again answers the same upload. The API's media runner processes it within seconds (docs/04 §15.46; T1.14), at most two at a time per instance, with only the JPEG and WebP decoders enabled: it must decode as a still JPEG or WebP (`unsupported_format`, `not_an_image`, `animated`, `too_large`); the EXIF orientation is applied and the image is re-encoded as WebP (longer side ≤ 1600 px), which removes all metadata including GPS; a 64-bit perceptual hash and the dimensions are stored; the result is saved as `<user_id>/<uuid>.webp` and the original is deleted (also when the image is refused). A photo already at that `position` is replaced (its object deleted); if a photo was removed meanwhile, the new one takes the next free position. `moderationStatus` is `pending`.
- `GET /me/photo-uploads/{uploadId}`: the caller's own upload (`404` otherwise, and a day after it finished). `done`: the photo is on the profile (reload `GET /me`); `failed`: `error` is one of the codes above, `upload_missing` or `processing_failed` (storage failed 3 times). The Android app asks after 0.5 s, 1 s, then every 2 s (gentle on the per-member rate limit) for up to 45 seconds, then says the photo is still being processed.
- **Chat and move-in photos in the background** (T1.14): `POST /matches/{id}/messages` (an image) and `POST /move-in-logs/{id}/items` with **`Prefer: respond-async`** answer **`202 QueuedPhotoStatus`** `{ id, status, error, resultId }` with `Location: /v1/matches/{id}/photo-uploads/{uploadId}` (or `/v1/move-in-logs/{id}/photo-uploads/{uploadId}`); the same message id answers the same upload. The runner processes it like a profile photo and sends the message (or adds the item); `GET …/photo-uploads/{uploadId}` (the sender's own; `404` otherwise) then shows `done` with `resultId` (the message or the item), or `failed` with `error`: the image codes above, `explicit_content`, `not_allowed` (the chat closed, or the member can no longer add to the log, meanwhile), `log_full`, `upload_missing`, `processing_failed`. The key must be exactly the one `image-upload-url` / `upload-url` gave (`<match or log>/uploads/<you>/<uuid>`; anything else is `422 invalid_key`). A message id or upload that already belongs to another member's upload or to another message is `409 idempotency.key_reused` (chat) or `422 invalid_key` (move-in). The chat's `GET …/photo-uploads/{uploadId}` answers **`ChatPhotoStatus`** (`QueuedPhotoStatus` plus `message`: the sent message as its sender sees it once `done`, otherwise `null`), so the app needs no second read. The Android app and the website send the header and poll like a profile photo; without the header (older Android versions) the photo is still processed in the request (`201`).
- **The automatic photo check** (FR-BIO-07): every photo (profile, listing, chat, move-in) is checked after re-encoding. An explicit photo fails with `explicit_content` (in the request: `422` with that field code). A profile photo with a face, or after the first, is approved at once; a first photo without a face waits for a moderator. `IMAGE_MODERATION_PROVIDER=none` is the default (no check; `has_face` stays empty and every profile photo waits for a moderator, as before). `mock` (tests only, refused in production) decides by size: 333×333 is explicit, 444×444 has no face. `google` (T16.3) asks Google Cloud Vision (SafeSearch `adult` `LIKELY` or more is explicit; a face counts at 0.8 or more); a photo it gives no answer on is never let through (`503 upstream.unavailable` in the request, retried in the background). Setup: docs/runbooks/photo-check.md.
- `PATCH /me/photos/order` must list each of the caller's photos exactly once (`mismatch`); positions become 0..n-1. `DELETE` closes the gap and returns the new `ETag`; removing the last photo is `409 conflict`. All photo writes accept `If-Match` and change the `ETag`; a refused write (`422`, `404`, `409`) changes nothing, not even the `ETag`; `Me.photos` carries 1-hour signed URLs in position order.
- Without Storage configured (`SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY`), the photo routes answer `503 upstream.unavailable` and `Me.photos` is empty.

### 8.4 Verification

| Method | Path | Auth | Description | FR |
| --- | --- | --- | --- | --- |
| POST | `/verifications/digilocker` | user | Start DigiLocker flow → `{ verificationId, redirectUrl, expiresAt }` | FR-VER-01 |
| GET | `/verifications/{verificationId}` | user | Poll status `{ status, failureCode? }` | FR-VER-01 |
| GET | `/verifications` | user | List own verifications and badges | FR-VER-08 |
| POST | `/verifications/selfie` | user | `{ consentVersion }` → `201 { verificationId, redirectUrl, expiresAt }`: the liveness provider's page (P1). Polled like DigiLocker (`GET /verifications/{id}`) | FR-VER-04 |
| POST | `/verifications/email` | user | `{ email, type: "work_email" | "college_email" }` → sends link | FR-VER-05 |
| POST | `/verifications/email/confirm` | public | `{ token }` (from link) → `{ status: "verified" }` | FR-VER-05 |

DigiLocker flow:

```mermaid
sequenceDiagram
  participant App
  participant API
  participant Provider as DigiLocker provider
  participant DL as DigiLocker
  App->>API: POST /verifications/digilocker
  API->>Provider: create session (consent for name, DOB, gender)
  Provider-->>API: session id + redirect URL
  API-->>App: { verificationId, redirectUrl }
  App->>DL: open redirectUrl in in-app browser (Custom Tab)
  DL-->>Provider: user consents
  Provider->>API: webhook /webhooks/digilocker (signed)
  API->>API: verify signature, fetch result, name check, age ≥ 18, hash DigiLocker id, uniqueness, ban check
  API->>API: write private.identity_records, set profiles.is_identity_verified, verified_gender, DOB
  App->>API: GET /verifications/{id} (poll every 2 s up to 60 s, or realtime notification)
  API-->>App: { status: "verified" }
```

Failure codes: `name_mismatch`, `underage`, `identity_in_use` (DigiLocker identity already linked to another account), `banned`, `provider_error`, `user_cancelled`; an abandoned attempt becomes status `expired`.

Implementation notes (T3.1):

- **Selfie liveness check** (FR-VER-04, P1; migration 0060): only after DigiLocker (`403 verification.required`) and with an approved profile photo (`409 selfie.photo_required`: the selfie is never compared with a photo nobody has accepted); `409 conflict` once passed. The same `identity_verification` consent as DigiLocker (the lawyer should confirm the notice covers it). The provider's page takes the selfie; its signed webhook (`POST /webhooks/liveness`, Standard Webhooks, `LIVENESS_WEBHOOK_SECRETS`) makes the API fetch the result: a live person who matches the profile photos is `verified` if the member is still DigiLocker-verified, not suspended or deleted and has an approved photo (otherwise `failed`, `provider_error`) (the profile's `selfie_verified` badge; the member is notified), otherwise `failed` with `not_live`, `face_mismatch`, `user_cancelled` or `provider_error`. No selfie image or face data is stored or logged. No vendor is chosen (founder, 28 Dec 2026: off at launch): `LIVENESS_PROVIDER` is `mock` in local development (a test page at `/dev/liveness/{ref}` where a tester picks the outcome) and `none` elsewhere, where the start is not offered and the apps hide the check (`features.selfieCheck` in `GET /v1/config`); production refuses `mock`. The website's proxy passes `POST verifications/selfie`.
- **Start** `POST /verifications/digilocker` takes `{ consentVersion }`: the current `identity_verification` policy version (`ref.app_config` `legal.versions`), which is recorded as a consent (DigiLocker and provider terms require explicit consent). An older version is `422` (`body.consentVersion`, `outdated_version`); none published is `503`. Already verified is `409 conflict`; no profile `409 profile.incomplete`; deleted `401`, suspended `403 account.suspended`. A new start replaces an unfinished one (one pending attempt per user; two starts at the same moment: the second is `409 conflict`). 5 starts per hour per user (each is a paid provider session). `201 { verificationId, redirectUrl, expiresAt }`.
- **Message Central (T16.2, `DIGILOCKER_PROVIDER=messagecentral`):** eKYCNow's DigiLocker consent flow, never an Aadhaar number or OTP. `POST /v1/verifications/digilocker` calls `POST /aadhaar/digilocker-url` (redirection URL `<PUBLIC_API_URL>/digilocker/return`, a static page that reads nothing from the query) and returns the consent URL. There is no webhook: `GET /v1/verifications/:id` on a pending attempt asks `GET /aadhaar/url-status` (at most once per 3 s per session; `PENDING`/`EXPIRED` keep waiting, `DENIED` is `user_cancelled`) and, on `AUTHENTICATED`, `GET /aadhaar/get-document` once (name, date of birth and gender are kept; address, photo and XML are dropped unread). A document that cannot be read fails the attempt with `provider_error`; Message Central being unreachable leaves it pending and the next poll asks again. The provider reference is the vendor reference hex-encoded with digits turned into letters (the database refuses 12-digit runs). **Identity key:** Message Central documents no stable DigiLocker user id, so the key hashed for the one-account rule and bans is currently a fingerprint of the normalised name (NFKC, lower case, punctuation stripped, every script kept), date of birth and gender (`identityKey()` in `messagecentral.ts`, the one function to swap once a stable id is confirmed; an id in the answer is used when present, but never an Aadhaar-shaped or purely numeric one). A name with no letters, or such an id, fails the attempt with `provider_error`. Risk: two different people with the same name, date of birth and gender collide (the second sees `identity_in_use`), and a different spelling of one person's name on a later check gives a different key (a ban or the one-account rule can then be missed). There is no admin action to release an `identity_in_use` identity yet: support resolves a false collision directly in the database (`private.identity_records`) until one is built (follow-up). Repeated unknown statuses end the attempt with `provider_error`; a Message Central outage is remembered for 3 s per session so polls do not hit it each time. The return page sends `x-content-type-options: nosniff` and `referrer-policy: no-referrer`.
- **Webhook** `POST /webhooks/digilocker` uses Standard Webhooks signatures (`webhook-id`, `webhook-timestamp`, `webhook-signature`; secrets `DIGILOCKER_WEBHOOK_SECRETS`, 5-minute tolerance) over a body naming the provider reference `{ "providerRef": "…" }`. The API then fetches the result from the provider and never trusts the webhook body. Bad signature `401`; unknown, already decided or expired references `200` (so the provider stops retrying); provider unreachable `503` (it retries). The webhook is not counted in the per-IP rate limits (like the Send SMS hook).
- **Decision order** (so the answer reveals as little as possible): banned identity → under 18 on today's date in India → identity already on another account → first name does not match. First-name match (FR-VER-03): the display name's first real word (titles such as "Dr", "Smt" and single-letter initials skipped) matches a word of the DigiLocker name, after folding common spellings (Pooja/Puja, Laxmi/Lakshmi, Mohd/Mohammed/Muhammad, Deepak/Dipak, Bhavna/Bhawna), or one starts with the other with at least 3 letters ("Abhi" for "Abhishek"); case and Latin accents ignored. Any word of the DigiLocker name counts (records put the given name first, last or after an initial). DigiLocker names are in Latin script, so a display name in Devanagari does not match (founder decision pending, docs/07 T3.1). After verification, `PATCH /me` refuses a new display name that does not match the verified name (`422`, `body.displayName`, `name_mismatch`). DigiLocker ids are canonicalised (NFKC, trimmed, lower case) before hashing, so formatting cannot get past the one-account rule or a ban.
- **Verified**: one transaction writes `private.identity_records` and sets `is_identity_verified`, `verified_gender` and `date_of_birth` (DigiLocker's), recomputes completion (+5) and bumps the profile version. A `women_only` profile with a non-female result becomes `professional`, and a `female_only` flatmate preference becomes `any` (FR-VER-06). Two accounts finishing with one identity at once: the second fails `identity_in_use`.
- **Telling the member (T3.1 follow-up):** the result is often in while the member is out of the app, so the transaction that records it also adds a notification (pushed like any other, category `account`): `verification.completed` ("You're verified with DigiLocker…") or `verification.failed` ("We couldn't verify you… open the app to see why"), deep link `flatrimony://verify` (the app's verification screen), no params: never the reason, the name or anything from DigiLocker. Not announced: an attempt the member cancelled in DigiLocker (`user_cancelled`) or one that only expired.
- **Status** `GET /verifications/{id}` (owner only, else `404`) and `GET /verifications` (newest first) return `{ id, type, status, failureCode, startedAt, completedAt, expiresAt }`, never identity data.
- **Expiry, one rule:** an attempt past `expiresAt` is over. It reads as `expired` (computed on read, so polling never writes), and a result that arrives later (webhook or consent page) is ignored: the user starts again. A result for an account deleted meanwhile, or after the user withdrew the `identity_verification` consent (`DELETE /me/consents/identity_verification` also stops a pending attempt at once), is ignored too. An Aadhaar-shaped "DigiLocker id" (12 digits) fails as `provider_error` and is never stored, not even hashed. Mock provider references contain no digits, so they can never trip the database's Aadhaar-pattern check on `provider_ref` (a real provider's reference format must be checked against it too). A failed attempt does not change the profile version (ETag); a verified one does.
- **Mock provider** (`DIGILOCKER_PROVIDER=mock`, refused in production): `redirectUrl` is a test consent page on the API (`/dev/digilocker/:ref`; served in local development, and elsewhere only with `DIGILOCKER_MOCK_CONSENT_PAGE=true`, because anyone can then verify as any identity, women-only included: test data only, and one API instance since mock sessions live in memory) where a tester enters the name, DOB, gender and DigiLocker id DigiLocker would return, or denies; the page then sends a signed webhook like a provider. In local development only, `POST /dev/digilocker-latest` (loopback callers only) answers the newest waiting consent page's path, so an end-to-end flow on an emulator (whose browser cannot reach the host) can approve it from the host (T3.11). It does not look at who started the session, so it suits one tester per local API. Notifications (`verification.completed` / `verification.failed`, §11) come with the notifications work.

Implementation notes (T3.3, work and college email):

- **Request** `POST /verifications/email` `{ email, type }` (user; 5 per hour per user). The address must be a plain one (`invalid_email`); a work email cannot be at a personal mail service such as Gmail, Outlook or Rediffmail (`personal_domain`); neither kind at a throwaway inbox (`disposable_domain`); a college email must end in `.ac.in`, `.edu.in` or `.edu` (`not_a_college_domain`). These are `422` on `body.email`, and the same rules (`@flatrimony/shared` `emailProblem`) run in the apps before sending. A badge already on the profile is `409 conflict` (`already_verified`; also when a link is opened while the request runs); another request of the member for that type at the same moment is `409 conflict` (`in_progress`); no profile `409 profile.incomplete`; deleted `401`, suspended `403`. A new request replaces a pending one of the same type. One address gets at most 3 links a day from any one member and 10 from all members together, so a member typing someone else's address cannot use up the owner's links (`429 rate_limited`, `body.email` `address_limited`). The link (`{WEB_APP_URL}/{locale}/verify-email#token=…`, 32 random bytes; the fragment never reaches a server log or a Referer) is valid for 24 hours and goes out in the profile's language; if the email cannot be sent the attempt fails `provider_error` and the answer is `503`. `201 { verificationId, expiresAt }`. The attempt shows in `GET /verifications` (`pending` → `verified` / `failed` / `expired`).
- **Confirm** `POST /verifications/email/confirm` `{ token }` (public: the link may be opened on any device; 30 per hour per IP). `200 { status: "verified", type }` spends the link, verifies the attempt, sets `has_work_badge` or `has_college_badge` (badges `work_verified` / `student_verified` in `Me`) and bumps the profile version. Opening a spent link again answers the same `200` (mail scanners open links first). Otherwise `422 verification.failed` on `body.token`: `link_expired`, `email_in_use` (the address is confirmed on an account already: one mailbox, one account), or `link_invalid` (unknown, replaced, already failed, or the account is deleted).
- **Privacy:** only the domain and an HMAC of the address are stored (docs/04 §15.10); addresses, links and tokens are never logged (`body.email` and `body.token` are redacted). The email names neither the member nor the employer. Profiles show "Verified company" / "Verified student", never the domain.
- **Email delivery:** `EMAIL_PROVIDER=mock` (refused in production) keeps the latest message per address in memory; in local development `POST /dev/email-outbox/latest { email }` (loopback only) returns it for tests. `EMAIL_PROVIDER=resend` (T16.6) sends through Resend's HTTP API with `RESEND_API_KEY`, `EMAIL_FROM` and optional `EMAIL_REPLY_TO`, an `Idempotency-Key` per link (`email-verification-<id>`), and plain text plus HTML bodies; 429/409/5xx/timeouts answer `503 upstream.unavailable` (retry later), other refusals do too but are logged as `EmailRejected` (docs/runbooks/email-resend.md).

### 8.5 Areas and commute

| Method | Path                   | Auth   | Description                                                                                                                                                                                                                                                                                                                                                                                                             | FR        |
| ------ | ---------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| GET    | `/areas?city=gurugram` | public | Area list (localised)                                                                                                                                                                                                                                                                                                                                                                                                   | FR-BIO-02 |
| POST   | `/commute/preview`     | user   | `{ location, travelMode, maxCommuteMin = 45 }` → `{ zone: GeoJSON MultiPolygon, approx }`. Routed by the routing service (4 s timeout); metro/transit, no road near the point, or routing slow/down give the radius approximation (`approx: true`). Cached per place (~100 m), mode and minutes for an hour (temporary routing failures are not cached). `outside_ncr` as for the anchor; 30 per user per minute (T2.9) | FR-BIO-03 |
| POST   | `/places/autocomplete` | user   | `{ q (2–100 chars), sessionToken (UUID) }` → `{ suggestions: [{ placeId, label, secondary }] }` (up to 5). A POST, not `GET ?q=`, so what the user types (their office) stays out of URLs and logs. Google Places (New) restricted to `LIMITS.ncrBounds` and India, with the session token; the key stays server-side. `mock` provider (local, CI) searches the seeded areas. Vendor down `503`; 60/min per user (T2.8) | FR-BIO-03 |
| POST   | `/places/details`      | user   | `{ placeId, sessionToken }` → `{ placeId, label \| null, location }` (a POST: the chosen place is the user's office). `label` null for Google (location-only details; use the suggestion's name). `404` unknown, `422 outside_ncr`, `503` vendor down or misconfigured; ends the search session (T2.8)                                                                                                                  | FR-BIO-03 |

### 8.6 Listings

| Method | Path                                             | Auth               | Description                                                                                                                        | FR                                                                                                                   |
| ------ | ------------------------------------------------ | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| POST   | `/listings`                                      | user (`have_room`, or leaving a stay: §8.18) | Create draft                                                                                                                       | FR-LST-01, 02                                                                                                        |
| GET    | `/me/listings`                                   | user               | Own listings (all statuses)                                                                                                        | FR-LST-09                                                                                                            |
| GET    | `/listings/{listingId}`                          | user               | Listing detail (owner sees everything; others see `ListingSummary` + photos + video URL; women-only rule applies)                  | FR-LST-06                                                                                                            |
| PATCH  | `/listings/{listingId}`                          | owner              | Update fields (`If-Match`); content edits on an active listing re-run checks                                                       | FR-LST-09                                                                                                            |
| PUT    | `/listings/{listingId}/rules`                    | owner              | Replace rules                                                                                                                      | FR-LST-04                                                                                                            |
| PUT    | `/listings/{listingId}/costs`                    | owner              | Replace costs (`brokerage` must be 0 — not even accepted as input)                                                                 | FR-LST-03                                                                                                            |
| POST   | `/listings/{listingId}/media/upload-url`         | owner              | `{ kind: "photo"                                                                                                                   | "walkthrough_video", contentType, sizeBytes }` → presigned URL (photo ≤ 8 MB → Supabase Storage; video ≤ 25 MB → R2) | FR-LST-05 |
| POST   | `/listings/{listingId}/media`                    | owner              | Confirm upload (see below): a photo → `202 ListingPhotoUploadStatus` (processed in the background); the video → `201 OwnerListing` | FR-LST-05                                                                                                            |
| GET    | `/listings/{listingId}/photo-uploads/{uploadId}` | owner              | `ListingPhotoUploadStatus` `{ id, status: processing \| done \| failed, position, error }`                                         | FR-LST-05                                                                                                            |
| DELETE | `/listings/{listingId}/media/{mediaId}`          | owner              | Remove media                                                                                                                       | FR-LST-09                                                                                                            |
| POST   | `/listings/{listingId}/submit`                   | owner              | Validate completeness → `active` or `pending_review`                                                                               | FR-LST-08                                                                                                            |
| POST   | `/listings/{listingId}/confirm-available`        | owner              | One-tap 7-day confirmation; extends `expiresAt`                                                                                    | FR-LST-07                                                                                                            |
| POST   | `/listings/{listingId}/pause`                    | owner              | Pause                                                                                                                              | FR-LST-09                                                                                                            |
| POST   | `/listings/{listingId}/resume`                   | owner              | Resume (re-confirms availability)                                                                                                  | FR-LST-07                                                                                                            |
| DELETE | `/listings/{listingId}`                          | owner              | Soft delete                                                                                                                        | FR-LST-09                                                                                                            |
| POST   | `/matches/{matchId}/address-share`               | verified member    | Owner shares the exact address with this match                                                                                     | FR-LST-06                                                                                                            |

**Create listing** `POST /listings`:

```json
{
  "title": "Sunny room in 3BHK near Cyber Hub",
  "description": "Two working professionals, quiet weeknights.",
  "areaId": 12,
  "location": { "lat": 28.4951, "lng": 77.0889 },
  "address": "Tower B, Flat 1203, …",
  "bhk": 3,
  "roomType": "private",
  "furnishing": "semi_furnished",
  "availableFrom": "2026-12-01",
  "minLeaseMonths": 11,
  "totalFlatmates": 3,
  "currentFlatmates": 2,
  "rentPerPersonInr": 18000,
  "depositPerPersonInr": 36000
}
```

Response `201` → listing (owner view), `status: "draft"`. `address` is encrypted at rest and returned only to the owner (and to a match after `address-share`).

**Confirm media** `POST /listings/{id}/media`:

```json
{
  "kind": "walkthrough_video",
  "storageKey": "walkthroughs/7f3c…/a1b2.mp4",
  "sha256": "9f86d081884c7d65…",
  "durationS": 64,
  "width": 1280,
  "height": 720,
  "capturedAt": "2026-11-12T07:55:10Z",
  "recordedInApp": true,
  "integrityToken": "eyJ…"
}
```

A **photo** (`{ kind: "photo", storageKey, position }`) is processed in the background (T1.14 `media.process`; docs/04 §15.46): the confirm checks `If-Match`, the key (`invalid_key`) and that the upload is there (`upload_missing`, nothing downloaded), queues it and answers **`202 ListingPhotoUploadStatus`** with `Location: /v1/listings/{id}/photo-uploads/{uploadId}`. The API's runner re-encodes it as before (JPEG/WebP only, EXIF and GPS removed, WebP ≤ 1600 px, perceptual hash) and puts it at `position` with the same write as before, whose transaction runs the automatic listing checks (T3.8): a duplicate photo on a live listing sends it to review as the photo is added, so no photo is on a listing before it is checked. A photo still processing is not on the listing yet and does not count towards the 3 photos `submit` needs. `GET /listings/{id}/photo-uploads/{uploadId}` (the owner's, under that listing; `404` otherwise): `done` → reload the listing; `failed` → `error` is `unsupported_format`, `not_an_image`, `animated`, `too_large`, `upload_missing`, `processing_failed` (storage failed 3 times) or `listing_unavailable` (deleted or no longer editable meanwhile). The Android app asks after 0.5 s, 1 s, then every 2 s, for up to 45 s.

The **walkthrough video** is still checked in the request. Server checks: object exists with matching size/hash; `durationS` 30–90; `recordedInApp = true`; Play Integrity verdict acceptable (web clients cannot upload walkthrough videos — must use the Android app); capture time within the last 24 h. A draft created on the web is finished on Android: the web client shows a QR code / link to `flatrimony://listings/{id}/video` (FR-LST-05). Errors: `listing.video_invalid`, `integrity.failed`.

**Submit** `POST /listings/{id}/submit` checks: rules and costs present; 3–12 photos; 1 walkthrough video; owner verified (identity) — **listings require DigiLocker verification of the owner**; automatic checks pass. Returns `{ status: "active" | "pending_review", expiresAt }`.

**As built (T3.5):**

- Every owner route answers with the owner's view of the listing (`OwnerListing` in `@flatrimony/shared`, with an `ETag`), including `submit`, `confirm-available`, `pause` and `resume`. That view holds `status` and `expiresAt` among everything else, plus `missing` (what still blocks submitting: `rules`, `costs`, `photos`, `video`, `verification`) and `trueMonthlyPerPersonInr` (rent plus each person's share of the recurring costs).
- `GET /me/listings` answers `{ listings: OwnerListing[] }`, newest first, at most 50, with no cursor (an owner lists a room, rarely a few).
- `PATCH`, `PUT …/rules` and `PUT …/costs` take an optional `If-Match`: a stale one gives 412, and `*` or no header means the last write wins.
- **Going live:**
  - `submit` (from `draft`), `confirm-available` (from `active` or `expired`) and `resume` (from `paused` or `expired`) need a `have_room` owner (`403 listing.not_allowed_for_intent`), verified with DigiLocker (`403 verification.required`), and a complete listing (`409 listing.incomplete`, one error per missing part);
  - other starting statuses give `409 conflict`;
  - going live runs the automatic checks (T3.8, FR-LST-08). A finding sends the listing to `pending_review` instead of `active` (no `expiresAt`), for a moderator (T6). The checks:
    - broker words in the title or description ("no brokerage" and similar are fine);
    - contact details: a phone number in any written form (digits, spaced groups, +91, Devanagari digits, English or Hindi number words), e-mail, links, messaging apps;
    - a photo that matches another owner's listing (perceptual hash), or the same photo twice;
    - a rent far from the median of at least 5 comparable live listings (same area and BHK).

    The same checks run when a live listing's title, description, rent, area or BHK is edited, or it gets a new photo; a finding moves it to `pending_review`. Findings are stored for moderators without the matched text, and the owner is not told which check fired;

  - going live sets `expiresAt` 7 days ahead.
- **Suspended owners** can still read, pause and delete their listings.
- **Removed listings:** a listing a moderator removed is shown to its owner but cannot be edited; it can be deleted. A deleted listing is `404` everywhere.
- **Brokerage:** a one-time cost naming a broker, agent, commission or dalal (look-alike spellings included) is `422 listing.brokerage_not_allowed`.
- **Others' view:** a listing that is not the caller's is `404` until discovery brings the others' view (`ListingSummary`, women-only rule).
- **Media (T3.6):**
  - `upload-url` gives `{ uploadUrl, storageKey, expiresAt }`:
    - a photo (JPEG or WebP, ≤ 8 MB) is a Supabase signed upload to `<listing>/uploads/<uuid>` in `listing-photos`, valid 2 h;
    - the video (`video/mp4`, ≤ 25 MB, Android only) is a 10-minute presigned R2 PUT to `uploads/<listing>/<uuid>.mp4`, with its size and type signed.
  - **Confirming a photo** (`{ kind: "photo", storageKey, position }`): the photo is re-encoded as a WebP without metadata (as profile photos, §8.3) at `<listing>/<uuid>.webp`. A photo already at that position is replaced and its file deleted. The original is deleted.
  - **Confirming the video:** the API reads the file (streamed, capped at 25 MB) and checks, in order:
    1. the SHA-256 matches;
    2. the file is an MP4;
    3. its own duration is 30–90 s (whole seconds) and within 2 s of `durationS` (the file's length is stored);
    4. `capturedAt` is within 24 h, and so is the MP4's own creation time when the recorder wrote one (and it is within 10 minutes of `capturedAt`);
    5. the Play Integrity token says `meets_device_integrity` and was issued for this upload: its request hash is SHA-256 (hex) of `<storageKey>:<file SHA-256 hex>`. The key names the listing and the upload, so a token cannot be reused for the same file on another listing or upload.

    A refused upload is deleted. A passing one is moved to `<listing>/<uuid>.mp4`, replacing (and deleting) the previous video.

  - Both confirms answer `201` with the owner's view. Errors: `422 listing.video_invalid` (`hash_mismatch`, `not_mp4`, `duration`, `old`, `too_large`), `403 integrity.failed` (web clients, or a bad or weak token), `422` with `invalid_key` or `upload_missing`, `503` when storage or the integrity check is down.
  - `DELETE …/media/{id}` removes the file too; a live listing cannot drop below 3 photos or lose its video (`409 listing.incomplete`). Media writes take `If-Match`.
  - The owner's view carries 1-hour signed `url`s.
  - Deleting a listing deletes its files and any staged uploads.

### 8.7 Discovery

| Method | Path                                                        | Auth                                                        | Description                                                                                            | FR                                                                                      |
| ------ | ----------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| GET    | `/discover/deck?mode=rooms                                  | people&limit=20&cursor=`                                    | user                                                                                                   | Ranked `DeckCard[]` for swiping                                                         | FR-DISC-01..10 |
| GET    | `/discover/list?mode=rooms                                  | people&limit=20&cursor=&areaId=&maxCommuteMin=&maxRentInr=` | user                                                                                                   | Same ranking, list/map view with optional narrowing filters (cannot widen hard filters) | FR-DISC-01     |
| GET    | `/discover/map?mode=rooms&bbox=minLng,minLat,maxLng,maxLat` | user                                                        | Approximate pins for the map (the ~500 m public grid point, never the address; each pin: `listingId`, `ownerId`, `approxLocation`, `rentPerPersonInr`, `score`; max 200)                                              | FR-DISC-01                                                                              |
| GET    | `/profiles/{userId}?listing=`                                        | user                                                        | `PublicProfile` + `rishta` relative to the caller (404 if not visible). With `?listing={listingId}`: also `room`, that live room of theirs with every photo and the walkthrough video (1-hour signed links); absent once the room is not live                                 | FR-DISC-05                                                                              |
| GET    | `/discover/empty-hints`                                     | user                                                        | Suggestions when the deck is empty: `[{ code: "widen_commute", from: 20, to: 35, estimatedMore: 42 }]` | FR-DISC-11                                                                              |

`GET /discover/deck` response `200`:

```json
{
  "data": [
    {
      "kind": "room",
      "person": {
        "id": "…",
        "displayName": "Meera",
        "age": 28,
        "category": "professional",
        "intent": "have_room",
        "badges": [{ "type": "identity_verified" }, { "type": "work_verified" }],
        "photos": [{ "id": "…", "url": "https://…signed…" }],
        "lifestyle": {
          "bedtime": "23:00",
          "wakeTime": "07:00",
          "cleaning": "daily",
          "smoking": "no",
          "pets": "love",
          "food": "veg"
        },
        "budget": { "minInr": 15000, "maxInr": 20000 },
        "moveInFrom": "2026-12-01",
        "commuteSummary": {
          "minutes": 28,
          "travelMode": "metro_transit",
          "anchorLabel": "Your office"
        },
        "passport": {
          "identityVerified": true,
          "memberSince": "2026-11-03",
          "badges": [],
          "habitConfirmations": [],
          "pastStays": 0,
          "hasReferences": false
        },
        "languages": ["en", "hi"]
      },
      "listing": {
        "id": "…",
        "title": "Sunny room in 3BHK near Cyber Hub",
        "rentPerPersonInr": 18000,
        "trueMonthlyPerPersonInr": 21500,
        "…": "…"
      },
      "rishta": {
        "score": 94,
        "agreements": [{ "attribute": "bedtime", "label": "Both asleep by 11 PM" }],
        "biggestGap": {
          "attribute": "pets",
          "label": "Pets",
          "you": "OK with pets",
          "them": "Loves dogs"
        },
        "perAttribute": { "bedtime": 1, "cleaning": 1, "pets": 0.67 }
      },
      "sharedHabits": ["Asleep by 11 PM", "Cleans daily", "Non-smoker"]
    }
  ],
  "page": { "nextCursor": "eyJ…", "hasMore": true }
}
```

Behaviour:

- Deck is computed by the discovery service (candidate SQL → `packages/matching` scoring → ranking) and cached in `deck_cache` for 10 minutes; preference changes invalidate it.
- Signed photo URLs expire in 1 hour; clients refetch the deck page if a URL expires.
- `mode=rooms` is available to `need_room`; `mode=people` to all intents (owners browse seekers who liked them via likes, and can browse `need_room`/`pair_up` seekers).

Implementation notes (T4.4):

- **Pipeline:** the candidate functions of migration 0017 (hard filters, women-only, blocks, swipes) → deal-breakers, the second women-only check and scores (`packages/matching`, self-ratings for deal-breakers) → ranking (score + small boosts) → a cached, ordered list in `deck_cache`, one per member and mode (10 minutes; a change to the member's preferences, habits, importance, scenario answers, areas, commute zone or verification rebuilds it) → pages of cards. Every read of a cached deck (cards, list and map pins alike) checks each card again: swiped since, blocked either way, paused, suspended or deleted since, and the women-only rule on both members' current state; a new room or member joins a cached deck within 10 minutes. A member who joined in the last 14 days gets the new-member boost until 50 different members have been shown their card: each served deck or list page records one impression per viewer and card (`private.card_impressions`, docs/04 §15.43), and the next deck build reads the counts.
- **Who:** a finished Flat Biodata is required (`409 profile.incomplete`); suspended members get `403 account.suspended`; `mode=rooms` is for members looking for a room (`422`, `query.mode`, `mode_not_available` for owners); `mode=people` for everyone.
- **Cards:** `PublicProfile` (first name, age, category, intent, bio, languages, badges, photos as 1-hour signed URLs (rejected photos never; every photo waits for human moderation until a vendor exists), habits, budget, move-in date, a Passport summary whose v1.1 parts are empty), the room's `ListingSummary` (the ~500 m point, never the pin or address; `trueMonthlyPerPersonInr` = rent + recurring costs), the Rishta report in the caller's language (`Accept-Language`), up to 3 `sharedHabits` (the agreements' labels) and `locked` for gendered rooms shown to unverified viewers. `commuteSummary` is left out until commute minutes per card exist.
- **Pages:** `limit` 1–50 (default 20); `cursor` is opaque and belongs to one deck build (and, for the list, one set of filters); a cursor from a rebuilt deck starts from the top.
- **List:** the same deck; `areaId` and `maxRentInr` (the rent, not the true monthly cost) only narrow, rooms only (`422 rooms_only` in people mode); `maxCommuteMin` comes with commute minutes per card.
- **Map:** rooms in the deck whose ~500 m point lies in `bbox`, at most 200, with rent and score; an inverted box is `422 invalid_bbox`.
- **Empty hints:** `widen_budget` (a quarter more, rounded to ₹500, at most ₹2,00,000), `widen_move_in` (the same day a calendar month later) and `add_areas` (for a member with fewer than 3 areas: counted with the nearest active areas they have not chosen, by centroid distance, up to 3 in all; the app opens the area picker and the member chooses), each only when it would bring more candidates, counted by running the same candidate function with the changed preference inside a transaction that is rolled back (`estimatedMore` is an upper bound: deal-breakers can still remove some of them, and counts stop at 300, so the app says "up to"); `verify_identity` for unverified members; otherwise `check_back_later` (`complete_profile` without a Flat Biodata).
- **Profile detail:** `404` for the caller themselves (use `/me`), unknown or deleted members, anyone the women-only rule hides, a block either way, paused or suspended members, and anyone a flatmate-gender preference hides either way (the deck's rule: someone who wants female or male flatmates sees, and is seen by, only members DigiLocker verified as such; founder decision 2026-11-30, so a link is no way around it), unless the two share an open match. The deck's live re-check applies the same preferences, so a preference changed while a deck is cached takes effect at once. Empty hints answer whenever they are asked; the app asks when the deck is empty.

### 8.8 Swipes and likes

| Method | Path                      | Auth             | Description                                                                              | FR             |
| ------ | ------------------------- | ---------------- | ---------------------------------------------------------------------------------------- | -------------- |
| POST   | `/swipes`                 | user             | Record like/pass/super_like; may create a match                                          | FR-DISC-06, 08 |
| POST   | `/swipes/rewind`          | user + Move Pass | Undo the last swipe (within 10 minutes, if no match was created)                         | FR-PAY-01      |
| GET    | `/likes/received?cursor=` | user + Move Pass | People who liked you (blurred preview without Move Pass via `GET /likes/received/count`) | FR-PAY-01      |
| GET    | `/likes/received/count`   | user             | `{ count }`                                                                              | FR-PAY-01      |

**Built (Move Pass, FR-PAY-01):**

- **`GET /likes/received`:** returns `{ data: [{ person: PublicProfile, likedAt, superLike, note, listingId }] }`, newest first, up to 100. These are members who liked or super-liked the caller and are not answered yet. The deck's visibility rules apply. There is no cursor yet.
- **`POST /swipes/rewind`:** undoes the caller's last swipe if it was in the last 10 minutes and made no match. Returns `{ targetUserId, listingId, action }`; otherwise `409 swipe.nothing_to_rewind`.
- **Without Move Pass:** both return `403 entitlement.required`.
- **Deck priority:** Move Pass holders get the paid rank boost in the people deck (`RANK_BOOST.boosted`), among similar scores only.

`POST /swipes` (header `Idempotency-Key`):

```json
{ "targetUserId": "…", "listingId": "…", "action": "like" }
```

Response `200`:

```json
{
  "matched": true,
  "match": { "id": "…", "status": "matched", "rishta": { "score": 94, "…": "…" } },
  "remainingLikesToday": 41
}
```

Swipes are per room: `listingId` is required for room cards, and a mutual like on a room creates a match tied to that listing (FR-DISC-06). Liking a `locked` room while unverified returns `403 verification.required` (passing is allowed).

Errors: `409 swipe.already_swiped`, `403 swipe.daily_limit_reached`, `403 verification.required`, `404` (target not visible), `403 entitlement.required` (super_like note without Move Pass).

Implementation notes (T4.5):

- **Which cards:** a swipe must be on a card of the caller's own deck (`listingId` for room cards, none for person cards), checked again at that moment like every read (swiped, blocked, paused, suspended, women-only, preferences), and a room card's room as it is now, inside the swipe's transaction (live and within its week, even before the expiry job marks it; the target's; and its gender rule against the caller's verified gender). A member who arrived after the deck was cached gets one fresh deck build first, at most once a minute and never right after a build. Anything else, the caller included, is `404` (never `403`: no existence leak). Owners cannot swipe rooms (`422`, `body.listingId`, `mode_not_available`).
- **Answers:** a like is final; a pass can be answered again after 30 days (FR-DISC-09; the same row is updated and counts from then). Again too early: `409 swipe.already_swiped` (that card only: a like on one of an owner's rooms does not answer their others). Liking a locked room (FR-DISC-12) while unverified: `403 verification.required`; passing it is fine. A super like, or any note, needs Move Pass: `403 entitlement.required` until payments (v1.1).
- **Daily limit (FR-DISC-08):** likes since midnight in India, at most `ref.app_config` `daily_like_limit` (default 50, 1–1000); passes never count; the answer carries `remainingLikesToday`; over the limit: `403 swipe.daily_limit_reached`.
- **Matches:** two person likes make a person match; a seeker's like on a room plus the owner's like on the seeker's person card, in either order, make a room match for that room (one per room the seeker liked). One transaction per swipe, under an advisory lock per member (the daily limit) and per pair (two members liking each other at the same moment make exactly one match). A new match stores the score and the Rishta report facts and adds a `match.created` notification for both members (ids only; push delivery comes with M5). The answer's `matches` lists every match the like made (an owner's like can complete one per room the seeker liked: the person match first, then rooms by id) and `match` is the first; each carries its id, status, listing and the Rishta report in the caller's language. A seeker's like on a room that was paused at the time does not wait for it: if the room comes back, the two match only by swiping again later (founder decision: pending room matches are not created on resume).
- `Idempotency-Key` (a UUID) is required; a repeat with the same key answers the same. Swipes are limited to 60 a minute per member.
- `GET /likes/received/count`: members who liked the caller (person card or any room) and are still around, not answered yet (a pass, a like back, or a like on one of their rooms answers), not blocked either way.

### 8.9 Matches and decisions

| Method | Path                               | Auth            | Description                                                 | FR                                                               |
| ------ | ---------------------------------- | --------------- | ----------------------------------------------------------- | ---------------------------------------------------------------- |
| GET    | `/matches?status=active            | closed&cursor=` | user                                                        | Match list sorted by `lastMessageAt desc`, then `createdAt desc` | FR-CHAT-01 |
| GET    | `/matches/{matchId}`               | member          | Match detail                                                | FR-DISC-05                                                       |
| POST   | `/matches/{matchId}/unmatch`       | member          | Close match (`closed_reason: unmatched`)                    | FR-CHAT-07                                                       |
| POST   | `/matches/{matchId}/contact-share` | verified member | Record "share my number"; numbers revealed when both shared | FR-CHAT-03                                                       |
| POST   | `/matches/{matchId}/decision`      | verified member | `{ stillInterested: boolean }` after a completed meet-up    | FR-MEET-03                                                       |

Decision rules: allowed only after at least one meet-up with `status = completed` or `startsAt < now()` and `accepted`. When both answers are `true` → `status = moving_in` and both receive "Rishta pakka!" notifications. When either is `false` → `status = closed`, `closed_reason = not_interested`; the other user sees a neutral message. Answers are never shown to the other user.

Sharing (T5.4; FR-CHAT-03, FR-LST-06):

- `GET /matches/{matchId}/sharing` → `{ contact: { mine, theirs, numbers }, address: { role, canShare, canRequest, requested, shared, place } }` for either member. `numbers` (both, as `+91 XXXXX XXXXX`) only once both have shared; `place` (the exact address and pin) only once the room match's seeker asked **and** its owner shared, in either order (founder decision 2026-12-02: both sides agree). Both show only while the chat could carry on: open, both members still verified, neither suspended, both accounts still there.
- `POST /matches/{matchId}/contact-share` ("Share my number"), `POST /matches/{matchId}/address-share` (the room's owner) and `POST /matches/{matchId}/address-request` (the room match's seeker): `201` with the new state, `200` if already done; 20 a minute per member. The same gates as sending (members only and no block, else `404`; open, else `409 match.closed`; both verified, else `403 verification.required` / `verification.other_party_pending`; suspended `403`). Address: the wrong side, or a person match, `409 conflict`; a room without an address, or deleted, `409 listing.incomplete`. Each adds a note to the chat (a `contact_share` message with its event, no text), notifies the other member (`contact.shared`, `address.shared`, `address.requested`), and the two shares are written to the audit log (`pii.share.phone`, `pii.share.address`; ids only). Nothing can be taken back. Notes never count as messages (masking, the new-chat cap). Numbers and addresses never appear in logs.
- **A room in a person match (T5.4 follow-up; docs/04 §15.48):** `POST /matches/{matchId}/room-share` `{ listingId }` lets an owner show one of their live rooms in a person match (where no room is attached). `201` with the new state, `200` for the same room again; `409 conflict` for a room match, a second room, a room that is not the caller's own live one, or a room whose flatmate rule leaves the other member out (women-only only to a DigiLocker-verified woman, men-only only to a verified man); the same gates as the other shares. It adds a `room_shared` note, notifies the other member (`room.shared`, category messages) and is audited (`match.room_shown`). The state gains `room` (the card: `listingId`, `mine`, `title`, `areaName`, `bhk`, `rentPerPersonInr`, `availableFrom`, a 1-hour `coverUrl`, `live`; never the address) and `roomOptions` (the caller's rooms they may still show, empty in a room match or once a room is shown). The shown room's address then takes the two steps above: the other member asks (`address-request`), the owner shares (`address-share`).

### 8.10 Messages

| Method | Path                                           | Auth                            | Description                                                                                                                                                                                                                                                | FR                     |
| ------ | ---------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| GET    | `/matches/{matchId}/messages?cursor=&limit=50` | member                          | Newest first; cursor on `(createdAt, id)`                                                                                                                                                                                                                  | FR-CHAT-02             |
| POST   | `/matches/{matchId}/messages`                  | verified member (both verified) | Send message                                                                                                                                                                                                                                               | FR-CHAT-01, 02, 04, 05 |
| POST   | `/matches/{matchId}/read`                      | member                          | `{ upToMessageId }` marks read                                                                                                                                                                                                                             | FR-CHAT-02             |
| GET    | `/matches/{matchId}/house-rules`               | member                          | The house-rules quiz: `{ mine, theirsAnswered, theirs }`; `theirs` stays `null` until the caller has answered (nobody copies). `404` for a closed match, like its chat                                                                                     | FR-CHAT-09             |
| PUT    | `/matches/{matchId}/house-rules`               | member                          | All five answers `{ guests, cleaning, bills, quiet, groceries }` (options in `HOUSE_RULES`, packages/shared) → the same view. An open match with both members verified (the chat's rule: `403 verification.required` / `verification.other_party_pending`) | FR-CHAT-09             |
| POST   | `/matches/{matchId}/messages/image-upload-url` | verified member (both verified) | `{ contentType, sizeBytes }` (JPEG or WebP, ≤ 8 MB) → `{ uploadUrl, storageKey, expiresAt }`: a staging key `<matchId>/uploads/<senderId>/<uuid>` in the private `chat-images` bucket; 30 an hour                                                          | FR-CHAT-02             |

`POST /matches/{matchId}/messages` (header `Idempotency-Key`):

```json
{ "clientId": "5b0e…", "kind": "text", "body": "Hi Meera! Is the room still available for Dec 1?" }
```

Response `201` → `Message`. Server pipeline: authorise → both verified (`403 verification.required` / `verification.other_party_pending`) → match not closed → rate limits (new-conversation cap) → content checks (length, phone numbers/UPI IDs/URLs in first 5 messages are masked and flagged, scam keywords) → insert (unique `match_id, client_id`) → push notification to recipient. Realtime delivers the row to both clients.

**Photos (FR-CHAT-02, P1).** After uploading to the signed URL, the app sends `{ "clientId", "kind": "image", "storageKey" }`. Same gates as text (open match, both verified, not suspended, not blocked, the new-conversation cap). The key must be the caller's staging key in this match (`422 invalid_key`); `422 upload_missing` without an upload, or `unsupported_format` / `not_an_image` / `animated` / `too_large` for one that is not a still JPEG or WebP. The original is deleted at once; the photo is re-encoded as `<matchId>/<uuid>.webp` with no metadata (no EXIF or GPS). No text checks run (there is no text); photos are reported like any message. A retry with the same `clientId` after the upload was used answers the message already sent (`200`). In every message the API returns, an image's `metadata` is `{ url, width, height }`: a 1-hour signed URL (null if Storage is out of reach), never the storage key. The Rishtas list says "Photo". Moderators see the photo in the report view (`imageUrl`, also after it is removed). The chat purge (docs/04 §12) deletes a chat's photos with its messages.

Implementation notes (T5.2):

- **Who:** only the match's two members; anyone else, an unknown match, or a match with a block either way is `404` (never `403`: no existence leak). A closed match's messages are `404` too: unmatching ends the chat for both (FR-CHAT-07); sending to it is `409 match.closed`. A suspended member reads but cannot send (`403 account.suspended`).
- **Sending** (`Idempotency-Key` required; 30 a minute per member): caller verified, else `403 verification.required`; the other member verified, else `403 verification.other_party_pending` (FR-CHAT-01). `201` for a new message; the same `clientId` with the same text again answers `200` with the message already sent, and with other text (or from the other member) `409 idempotency.key_reused`. A body with nothing visible (spaces, invisible characters, blank-looking letters, lone accents) or with text-direction overrides is `422`. Block, suspension and both members' verification are checked again inside the send's transaction.
- **New-conversation cap (FR-CHAT-04):** an account under 3 days old, or with replies (the other member writing after the account's own first message) in fewer than 2 chats, can send the first message of at most `ref.app_config` `new_account_daily_conversations` chats (default 10) since midnight in India; over it: `429 message.new_conversation_limit`. Replies, and further messages in a chat already started, are never capped. One transaction per send under a lock per sender.
- **Content checks (FR-CHAT-03, 05; `@flatrimony/shared` `checkMessage`):** until both members have written 5 messages each, phone numbers (mobiles and landlines, with any prefix or separator, Devanagari or full-width digits, invisible characters between digits, or spelled out in English, Hinglish or Hindi words, also mixed with digits; and a number split over the sender's messages of the last 30 minutes, whose completing part is hidden), UPI IDs on real UPI handles, emails (also "[at] … [dot]"), links and social handles are replaced by `•••`, and the sender's copy says `masked: true`; round amount ranges ("75000-80000") are not numbers. Scam and broker phrases (English, Hindi, Hinglish, including digit-for-letter and invisible-character spellings), and a UPI ID at any point, flag the message; an honest "no brokerage" or "not a broker" does not: the recipient's copy says `warning: true` (never the sender's), and a broker signal is recorded (`private.broker_signals`: ids and the rule, never the text). Logs carry ids and outcomes only.
- **Receipts (FR-CHAT-02):** fetching the first page marks the other member's messages delivered; `POST /read` marks them read up to and including the given message (`{ read: n }`; a message of another chat is `404`). A deleted message comes back as a tombstone (`deleted: true`, no body).
- **Notifications:** one unread `message.received` per chat at a time (ids only; push delivery comes with T5.7).
- **Limits of masking:** it is a speed bump, not a wall (a number can still be described in other ways); flagged messages, broker signals, reports and moderation (T5.8, M6) are the backstop.
- **Language:** the Rishta report and other words follow `Accept-Language`, read with its weights (`en;q=0.5, hi;q=0.9` is Hindi), the same way in every module.
- **The sender's `clientId`** comes back on their own messages only (null for the other member's), so the app can settle a message whose send answer was lost.
- **Cursors** keep Postgres' microsecond timestamps, so paging never skips or repeats messages written in the same millisecond.

`GET /matches` (T5.2): `status=active` (default) or `closed`; newest chat first (`lastMessageAt`, never-written matches last, then `createdAt`); each item has the other member (name, main photo, verified), the room for a room match, the last message (none for closed chats), the unread count and `chatBlocker` (`verification.required`, `verification.other_party_pending`, `match.closed` or null). Matches with a block either way are left out. `GET /matches/{matchId}` adds the Rishta report from match time, read from the caller's side (its biggest gap's "you" is the caller).

**Live video tours** (FR-SAFE-06, P1 v1.1; migration 0061): `GET /matches/{id}/video-tour` → `VideoTourState { allowed, tour }`; `POST /matches/{id}/video-tours` → `201 VideoTour { id, startedBy, startedAt, expiresAt, joinUrl }` (a tour already going on is returned instead; the other member gets a `message.video_tour` notification); `POST /matches/{id}/video-tours/end` → `204`. Offered (`allowed`) in an open chat (not closed, no block, both DigiLocker-verified, the caller not suspended) where one of the two members is relocating (category `relocating`); otherwise `403 video_tour.not_offered` (or `422 match.closed`). One tour per chat at a time, at most 30 minutes (from the database's clock). The other member gets one heads-up per chat in 10 minutes. A chat that closes, or a block, ends the tour going on and closes its room the next time either member asks. `joinUrl` is the caller's own link into the provider's room. Nothing of the call is stored or logged. `VIDEO_PROVIDER=hms` (T16.4) runs the call on 100ms with no native SDK: each tour creates its own room through the REST management API (recording off) and no room code (a shared code would let a forwarded link in). `joinUrl` is each member's own link, the Prebuilt page `https://{subdomain}.app.100ms.live/preview/{room-id}/{role}?auth_token=…` with a 35-minute auth token for that room and role and an opaque user id (an HMAC, no personal data), opened in the browser on Android and the website. When the tour ends, runs out of time, or the chat closes or a block ends it, the live session is ended with `lock` and the room disabled; a failed close is logged by status only and retried by the worker's `video.close-rooms` sweep (every tick), which records `room_closed_at`. The API also closes expired rooms when a member starts or looks. A vendor failure answers `503 upstream.unavailable`. `VIDEO_PROVIDER` is `mock` in local development (a test room page at `/dev/video/{ref}`, no camera) and `none` elsewhere, where tours are not offered; production refuses `mock`; `hms` needs `HMS_ACCESS_KEY`, `HMS_APP_SECRET`, `HMS_TEMPLATE_ID` and `HMS_SUBDOMAIN`.

### 8.11 Meet-ups (Pehli Mulaqat)

| Method | Path                                  | Auth            | Description                                                    | FR           |
| ------ | ------------------------------------- | --------------- | -------------------------------------------------------------- | ------------ |
| POST   | `/matches/{matchId}/meetups`          | verified member | Propose `{ startsAt, placeName, placeLocation?, isFlatVisit }` | FR-MEET-01   |
| GET    | `/matches/{matchId}/meetups`          | member          | List                                                           | FR-MEET-01   |
| GET    | `/meetups/upcoming`                   | user            | The caller's meet-ups still ahead across their Rishtas         | FR-MEET-01   |
| POST   | `/meetups/{meetupId}/respond`         | other member    | `{ response: "accept"                                          | "decline" }` | FR-MEET-01 |
| POST   | `/meetups/{meetupId}/cancel`          | member          | Cancel                                                         | FR-MEET-01   |
| POST   | `/meetups/{meetupId}/check-in`        | member          | v1.1 check-in                                                  | FR-SAFE-05   |
| GET    | `/meetups/{meetupId}/suggested-spots` | member          | v1.1 public places near the flat                               | FR-SAFE-05   |

**Built (the Rishtas tab, docs/06 §8.9):** `GET /meetups/upcoming` → `{ data: Meetup[] }`, soonest first, at most 20.

- **Which:** the caller's proposals whose time has not come, and accepted meet-ups until check-in closes (3 hours after the start; the worker marks them completed 2 hours after). Meet-ups of closed matches, of a pair with a block either way, or with a deleted member are left out.
- **Who:** any signed-in member; only their own Rishtas. The app shows each with the other member from `GET /matches` and opens the chat on a tap.

**Built (FR-SAFE-05, check-in):** `POST /meetups/{meetupId}/check-in`.

- **Who and when:** a member of an accepted (or just completed) meet-up, from 30 minutes before it starts until 3 hours after (`MEETUP_LIMITS`). Outside that window, `409 meetup.check_in_closed`. It is checked on the database's clock.
- **What happens:** the caller is added to `checkedInBy`; checking in again changes nothing. A chat note (`checked_in`) is added, and the other member is notified (`meetup.checked_in`).
- **Response:** the same `Meetup`, which now carries `checkedInBy`.
- **Gates:** the same as the other meet-up actions (members only; an open match; both verified).
- **Suggested spots:** `GET /meetups/{meetupId}/suggested-spots` waits for a places search near the flat (Google Places with the maps key, T2.8: **Blocked**).

Rules: `startsAt` must be at least 1 hour in the future and within 30 days; one active proposal per match at a time; system messages are posted in the chat for each state change.

Implementation notes (T5.5):

- **Who and when:** members only (else `404`, also with a block); writing needs an open match and both members verified (`409 match.closed`, `403 verification.required` / `verification.other_party_pending`, suspended `403`); 20 writes a minute. `startsAt` at least 1 hour ahead and within 30 days (`422 meetup.invalid_time`). One active meet-up per match: a proposal or an accepted one, still ahead (`409 meetup.active_exists`; a proposal whose time passed unanswered no longer counts). A flat visit (`isFlatVisit`) is for room matches only and never carries a point (the address share shows the flat, FR-LST-06; `422`); a `placeLocation` must be in Delhi NCR (`422 outside_ncr`). The place name is one line of visible text (no line breaks, invisible or direction-control characters, `422`) and goes through the chat's content checks (contact details are hidden).
- **Answers:** only the other member accepts or declines, while it is a proposal and still ahead; either member cancels a proposal or an accepted meet-up before it starts; anything else is `409 conflict` (checked in the update itself, so a race with the worker's cancelling is a `409`, never a `500`). "Suggest another time" in the app opens the planner and, only when the new plan is sent, declines the old proposal and proposes the new one. Each change adds a note to the chat (a `meetup` message with the meet-up id and the event) and notifies the other member (`meetup.proposed`, `.accepted`, `.declined`, `.cancelled`).
- **The worker** (every 5 minutes): reminders to both members 24 hours and 1 hour before an accepted meet-up (`meetup.reminder_day`, only for one agreed at least a day ahead; `meetup.reminder_hour`), never for a blocked pair or a deleted member; a proposal whose time came unanswered is cancelled with a note; 2 hours after an accepted meet-up starts it is `completed`; the first one moves the match to `met` and asks both "Still interested?" (`match.decision_open`, a note in the chat), once: later meet-ups ask nothing again.
- **"Still interested?"** (`GET/POST /matches/{matchId}/decision`, `Idempotency-Key`): open once a meet-up is completed (or accepted and past) in an open match (`409 match.decision_not_open` otherwise). `GET` answers `{ open, mine }`: never the other member's answer. Answering again the same way is `200`, also after the match moved in or closed; the other way `409 conflict`. Two yeses: the match is `moving_in` ("Rishta pakka", a note and a notification for both). A no: the match closes (`not_interested`, with no `closed_by`: the match row never names who said no), and the other member is told only that the Rishta ended (`match.ended`).

### 8.12 Safety

| Method | Path                                     | Auth                       | Description                                                                                                                                      | FR         |
| ------ | ---------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| GET    | `/me/trusted-contacts`                   | user                       | List (phone shown as last 4 digits)                                                                                                              | FR-SAFE-01 |
| POST   | `/me/trusted-contacts`                   | user                       | Add `{ name, phone }` (max 3)                                                                                                                    | FR-SAFE-01 |
| DELETE | `/me/trusted-contacts/{contactId}`       | user                       | Remove                                                                                                                                           | FR-SAFE-01 |
| POST   | `/safety/sessions`                       | user                       | Start `{ type: "visit", meetupId?, durationMin ≤ 180 }` → `{ sessionId, shareUrl, expiresAt }`; API emails the link to trusted contacts | FR-SAFE-02 |
| POST   | `/safety/sessions/{sessionId}/locations` | owner                      | Batch `[{ recordedAt, lat, lng, accuracyM }]` (max 20 per call)                                                                                  | FR-SAFE-02 |
| POST   | `/safety/sessions/{sessionId}/end`       | owner                      | "I'm safe" → ends session; location points purged                                                                                                | FR-SAFE-02 |
| POST   | `/safety/sos`                            | user                       | One-shot SOS `{ location, meetupId? }` → alerts trusted contacts; response includes `{ emergencyNumber: "112" }`; also alerts ops                | FR-SAFE-03 |
| POST   | `/public/safety`                         | public (token in the body) | Minimal page data for trusted contacts: first name, latest location, meet-up place and time, session status. Returns 410 after end/expiry        | FR-SAFE-02 |

Safety endpoints are never rate limited in a way that blocks SOS; failures to notify contacts are retried by the worker and surfaced to the user ("We couldn't reach Priya — call 112 if you need help").

Implementation notes (T5.6):

- **Trusted contacts:** `{ name, email }` (one line of text up to 60 characters; an email address), at most 3 (`409 safety.contacts_full`), never the same address twice (`409 safety.contacts_duplicate`) nor the member's own (`422 safety.contacts_own`); the address is encrypted (AES-GCM, the member's id as context) and only a hint (`emailHint`, `p…@example.com`) is ever returned. Removing a contact keeps its name on past alerts.
- **Also served:** `GET /safety/sessions/current` → `{ session }` (the live one, or null), so the app's banner survives a restart. A session answers `{ id, type, meetupId, startedAt, expiresAt, endedAt, alerts: [{ name, status }] }`; `shareUrl` only in the answer that starts it.
- **Start** (`POST /safety/sessions`): needs a trusted contact (`409 safety.contacts_required`); a `meetupId` must be an accepted meet-up of the member's own open match (`404` otherwise), from a day before it starts until 3 hours after (`409 conflict` otherwise); `durationMin` 15–180 (default 180). A member has at most one live session: a live one (visit or SOS) is returned as it is (`200`, no second emails). Each contact gets an email in the member's language (Accept-Language): "{name} is meeting someone about a flat and is sharing their live location with you: {link} If they need help, call 112." The link is `{WEB_APP_URL}/{locale}/s#{token}` (32 random bytes; only its SHA-256 is stored): the token is the fragment, which browsers never send to a server, so no request log (ours or Cloud Run's) holds it. The email is sent at once; one that fails stays `pending` and the worker retries it a minute later at the earliest (the app names a contact the worker gave up on). Never held back by the general rate limits (its own: 30 an hour).
- **Locations:** points recorded outside the session's window are dropped, not the batch; a session that ended is `410 safety.session_over`; someone else's is `404`.
- **"I'm safe"** (`/end`): ends it (an expired one at its expiry), deletes its points and its links' tokens; answering again is `200`.
- **SOS:** never refused: no contacts, no location, a location or meet-up that does not validate (left out), unknown fields, no body, a meet-up that is not the member's (left out), or a missing or malformed `Idempotency-Key` still go through (a repeat with the same valid key replays without texting again; a broken key store is ignored); no rate limit. A visit being shared becomes the SOS (it ends, its meet-up is kept, the contacts get the SOS's link), so there is one live session and one "I'm safe". It starts an `sos` session (3 hours, so contacts can follow the page), texts every contact ("Flatrimony SOS: {name} needs help. Their location: {link} If you cannot reach them, call 112.") and answers `201 { emergencyNumber: "112", session }`. Ops are alerted through an `error`-level log event `safety.sos` (ids only).
- **The contacts' page** (`POST /public/safety { token }`, web `/{locale}/s#{token}`, which asks through the web app's proxy): `{ firstName, type, startedAt, expiresAt, lastLocation, meetup: { placeName, startsAt }, emergencyNumber }`, `Cache-Control: no-store`, `Referrer-Policy: no-referrer` (the web page too, with `noindex`); `410 safety.session_over` for an ended, expired, unknown or malformed token. 120 requests a minute per IP. The web page refreshes every 30 seconds, links the location to Google Maps and is never indexed.
- **Emails** go through `EMAIL_PROVIDER` (docs/runbooks/email-resend.md); with the mock, a local-only `POST /dev/email-outbox/latest { email }` shows the last one. The member can also send the link from the phone's share menu.

### 8.13 Reports and blocks

| Method | Path               | Auth | Description                                                                                                        | FR                    |
| ------ | ------------------ | ---- | ------------------------------------------------------------------------------------------------------------------ | --------------------- |
| POST   | `/reports`         | user | `{ targetType, targetId, reason, details? }` → `201 { reportId }`. `harassment` and `threat_safety` set priority 1 | FR-CHAT-06, FR-ADM-05 |
| GET    | `/me/reports`      | user | Own reports with status (no details about the action taken against others beyond "We took action"). Shown at Profile → Your reports (`/profile/reports`, website and app) | FR-NOTIF-01           |
| POST   | `/blocks`          | user | `{ userId }` → hides both users from each other and closes any match (`closed_reason: blocked`)                    | FR-CHAT-06            |
| DELETE | `/blocks/{userId}` | user | Unblock (does not restore the match)                                                                               | FR-CHAT-06            |
| GET    | `/me/blocks`       | user | Blocked users list                                                                                                 | FR-CHAT-06            |
| POST   | `/me/appeals`      | user | Appeal a moderation action `{ actionId, message }`                                                                 | Section 9 PRD         |

Implementation notes (T5.8):

- **Who can be reported or blocked:** only what the member could have come across: a member they share a match with (any status), swiped on, or have on a card in their deck; a live listing they could see in discovery (women-only rooms for DigiLocker-verified women only, no block either way), or one they swiped or matched on; a message the other member sent in one of their chats, or in the home chat of the stay the caller lives in (as far back as they can read it); and anyone they share, or shared, a home with. Anything else, oneself and one's own messages are `404` (the same as an unknown id, so nothing confirms an account exists).
- **Reports** (`POST /reports`, `Idempotency-Key` required, 10 a day): `{ targetType: user | listing | message, targetId, reason, details? (≤ 1000), matchId? }` → `201 { reportId }`, or `200` with the open report's id when the same target is reported again (a more serious reason moves it up the queue; every call counts towards the daily 10). `matchId` (the chat it was reported from) must be the reporter's own, with that member; the API also finds it itself (a message's chat, the pair's match), and that chat's messages stay for moderators while the report is open. Two reports of the same target at once make one. Priority 1 for `harassment` and `threat_safety`, 2 for `scam_payment`, `broker` and `sexual_content`. `GET /me/reports` → `{ data: [{ id, targetType, reason, status: open | in_review | closed, outcome: action_taken | no_action | null, createdAt }] }`: never what was done. The reported member is never told.
- **Blocks:** `POST /blocks { userId }` → `201` (`200` if already blocked): both are hidden from each other everywhere (discovery, chat, sharing, meet-ups) and any match between them closes (`blocked`); the blocked member is not told. `DELETE /blocks/{userId}` → `204` (`404` if not blocked); the match stays closed. `GET /me/blocks` → `{ data: [{ userId, displayName, blockedAt }] }`.
- **Unmatch** (`POST /matches/{matchId}/unmatch`): either member, `200 { status: "closed" }` (again: `200`, nothing more); a blocked match or a stranger is `404`. The other member gets `match.ended` ("This Rishta has ended"), never who ended it or why. The chat is purged 90 days later.
- **The app:** the chat header's ⋯ menu (Report, Block, Unmatch); a report picks a reason (harassment and threats also say "If you are in danger, call 112"), takes optional details and blocks too by default (if the block does not go through, the sheet says so and offers it again); Profile → Blocked members, with Unblock. A block after an unmatch keeps the chat as long as any blocked chat. When a chat closes (block or unmatch), its notifications are marked read for both, so none opens a chat that is gone.
- **Appeals** (data model in T6.1, endpoint with the admin app): `actionId` is a moderation action taken on the caller's own account (anything else is `404`), not a restore; one appeal per action (`409` the second time); `message` 1–1000 characters. A different staff member from the one who acted decides it (PRD §9.4); the database refuses the same one.

### 8.14 Notifications and devices

| Method | Path                        | Auth | Description                                                                                                              | FR          |
| ------ | --------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------ | ----------- |
| PUT    | `/devices/current`          | user | Upsert `{ deviceId, platform, appVersion, pushToken? }` (Play Integrity goes with sign-up and listing actions, not here) | FR-NOTIF-01 |
| DELETE | `/devices/current`          | user | Remove push token on logout                                                                                              | FR-AUTH-04  |
| DELETE | `/devices`                  | user | Sign-out of all devices: clear the push token of every one of the member's devices → `204`                               | FR-AUTH-04  |
| GET    | `/notifications?cursor=`    | user | In-app notifications                                                                                                     | FR-NOTIF-02 |
| POST   | `/notifications/read`       | user | `{ ids: [] }` or `{ all: true }`                                                                                         | FR-NOTIF-02 |
| GET    | `/me/notification-settings` | user | Per-type toggles + quiet hours                                                                                           | FR-NOTIF-03 |
| PUT    | `/me/notification-settings` | user | Update                                                                                                                   | FR-NOTIF-03 |

Implementation notes (T5.7):

- **Devices:** `PUT /devices/current` `{ deviceId, platform, appVersion, pushToken? }` → `204` (the device id is HMAC'd; a push token, and the installation, belong to one member at a time: signing in as someone else on the same phone stops the first member's pushes). `DELETE /devices/current { deviceId }` → `204` clears its push token. `DELETE /devices` → `204` clears the push tokens of all the member's devices (sign-out of all devices).
- **The centre:** `GET /notifications?cursor=` → `{ data: [{ id, type, titleKey, params, deepLink, readAt, createdAt }], nextCursor, unreadCount }`, 30 a page, newest first (an unknown cursor is `422`). The app words each one from `titleKey` and `params`. `GET /notifications/unread` → `{ count }` for the tab badge. `POST /notifications/read` `{ ids }` (1–100, one's own only; others' ids are ignored) or `{ all: true }` → `{ count }` (unread left). Reading a chat (`POST /matches/{id}/read`) also marks that chat's "new message" notification read.
- **Settings:** `GET/PUT /me/notification-settings` `{ mutedCategories, quietHours, quietStart, quietEnd }` (categories `matches`, `messages` (also numbers and addresses), `meetups`, `listings`, `account`; "HH:00" or "HH:30" India time, start ≠ end; defaults: nothing muted, quiet 23:00–08:00). Safety is never a category: always pushed, quiet hours or not.
- **Push** (worker, every tick): each new notification once, to every device of the member with a push token, titled in the member's language (`message.received` names the sender, "New message from Meera", never the message, FR-NOTIF-04), `data: { type, notificationId, deepLink }`, Android channel per category (`safety` high importance). Held through quiet hours, given up after a day or once read (also when read while being sent); a chat's push names the sender only for an open match. The app takes the phone's token off the member's pushes before it signs out. The sender is a mock until the Expo account and EAS project exist (T1.12): the app gets no push token without them, and the worker never uses the mock in production.

### 8.15 Privacy and consents

| Method | Path                     | Auth | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                   | FR         |
| ------ | ------------------------ | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| GET    | `/me/consents`           | user | `{ consents: [{ purpose, version, grantedAt, withdrawnAt? }], currentVersions }`, newest first (history kept)                                                                                                                                                                                                                                                                                                                                                 | FR-AUTH-09 |
| POST   | `/me/consents`           | user | Grant `{ purpose, version }` → `201` (`200` when the same grant is already active); the version must be the current one (`422 consent_version_outdated`). Consents are append-only: granting after a withdrawal adds a record                                                                                                                                                                                                                                 | FR-AUTH-09 |
| DELETE | `/me/consents/{purpose}` | user | Withdraw (`204`). `terms`/`privacy` cannot be withdrawn here: `409 conflict`, use the account deletion flow                                                                                                                                                                                                                                                                                                                                                   | FR-PRIV-03 |
| POST   | `/me/data-export`        | user | `202 { requestId }` (the pending request again while one is being built); `429 rate_limited` (with `Retry-After`) after 3 requests in 7 days. The member is notified when it is ready (`account.export_ready`)                                                                                                                                                                                                                                                | FR-PRIV-01 |
| GET    | `/me/data-exports`       | user | `{ data: [{ id, status: pending \| ready \| failed \| expired, createdAt, readyAt, expiresAt, files: [{ name, kind: data \| photo, url }] }] }`, the last 5, newest first; `files` only while ready, each a signed link valid 24 hours; files are kept 7 days                                                                                                                                                                                                 | FR-PRIV-01 |
| POST   | `/me/phone-change`       | user | **Off** (phone sign-in only; the route exists while `SMS_PROVIDER` is set). `{ newPhone }` (E.164 Indian mobile) → `204`: grants a phone-number change to that number for 10 minutes; needs a phone OTP sign-in within the last 5 minutes (`403 auth.recent_login_required`); the current number is `409 auth.phone_same`. The app then calls Supabase `updateUser({ phone })` (Auth texts the new number through the Send SMS hook, which refuses a code to a new number without a live grant) and `verifyOtp({ type: 'phone_change' })` | FR-AUTH-03 |
| POST   | `/me/deletion`           | user | `202 { status: "scheduled", purgeAfter }`; needs a sign-in by code within the last 5 minutes (the newest `otp` entry of the JWT's `amr`), else `403 auth.recent_login_required`. The account is hidden at once and purged 29 days later (so within the 30 days); asking again returns the same date                                                                                                                                                         | FR-PRIV-02 |

**T6.5 notes.** Deleting the account ends the member's sessions, closes their chats (the other member sees only that the Rishta ended), removes their listings and stops their pushes; the app confirms with a fresh code to the member's phone, then signs out. Export files live in the private `data-exports` bucket; the export never holds other members' messages or any encrypted, hashed or exact-location field (docs/04 §15.25).

### 8.16 Stays and Flatmate Passport (v1.1)

| Method | Path                                           | Auth                          | Description                                                                                               | FR         |
| ------ | ---------------------------------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------- | ---------- |
| POST   | `/stays`                                       | verified                      | `{ matchId, startedOn }` (match must be `moving_in`) → stay `pending_confirmation`; other member confirms | FR-PASS-02 |
| POST   | `/stays/{stayId}/confirm`                      | member                        | Confirm membership → `active` when all confirmed                                                          | FR-PASS-02 |
| GET    | `/stays/current`                               | user                          | Active stay with members                                                                                  | FR-PASS-02 |
| POST   | `/stays/{stayId}/members/me/leave`             | member                        | `{ leftOn }`                                                                                              | FR-REPL-03 |
| GET    | `/stays/{stayId}/review-round`                 | member                        | Open round with prompts: members × habit tags                                                             | FR-PASS-03 |
| POST   | `/review-rounds/{roundId}/habit-confirmations` | member                        | `[{ toUserId, tagId, verdict }]`                                                                          | FR-PASS-03 |
| POST   | `/review-rounds/{roundId}/references`          | member                        | `{ toUserId, body }`                                                                                      | FR-PASS-03 |
| GET    | `/profiles/{userId}/passport`                  | user (matched for references) | `PassportSummary` (+ revealed references if the caller is matched with the user)                          | FR-PASS-05 |
| POST   | `/passport/items/{itemId}/flag`                | subject user                  | Flag an unfair confirmation/reference                                                                     | FR-PASS-06 |

**Built (FR-PASS-02..06):** `POST /stays`, `POST /stays/{stayId}/confirm`, `GET /stays/current`, `POST /stays/{stayId}/members/me/leave`, the review rounds, and the flags below.

- **Start** (`POST /stays { matchId, startedOn }`):
  - Allowed for a verified member of their own `moving_in` match. Errors:
    - `404` for anyone else, or when either member has blocked the other;
    - `409 stay.not_moving_in`;
    - `403 verification.required` / `verification.other_party_pending`;
    - `403 account.suspended`.
  - `startedOn` must be within `STAY_LIMITS` (60 days either side of today, IST), else `422 stay.invalid_date`.
  - One stay per match: a second start returns the existing stay with `200`.
  - Each member is in one stay at a time (pending or active), else `409 stay.already_in_stay`.
  - Returns `201 Stay`: `pending_confirmation`, both members joined on `startedOn`, the starter confirmed. The other member gets `stay.confirm_requested`.
- **Confirm:** the member's own confirmation. Repeating it is a no-op. Once everyone has confirmed, the stay becomes `active` and the others get `stay.active`. Once it is no longer pending, an unconfirmed member gets `409 stay.not_pending`.
- **Current:** `{ data: Stay | null }`, the stay the caller has not left.
- **Leave** (`{ leftOn }`):
  - Leaving a pending stay calls it off: the stay is deleted, the others get `stay.called_off`, and the response is `{ data: null }`.
  - In an active stay, `leftOn` must be on or after the member joined and within 60 days of today (`422 stay.invalid_date`).
  - Today or earlier is at once. A later day is a plan (`members[].leavingOn`): the member keeps the home, its chat and Ghar until that day is over (IST), then the worker moves them out (`stays.move-out`). The others get `stay.member_leaving`. They are still in this stay until then, so they cannot start another. Sending another day changes the plan; `DELETE /stays/{stayId}/members/me/leave` takes it back (`stay.member_staying`).
  - With fewer than two members left, the stay ends that day and everyone has left (`stay.ended`). Otherwise the others get `stay.member_left`.
  - Returns `{ data: Stay | null }`.
- **Removing a housemate:** `PUT /stays/{stayId}/members/{userId}/removal-vote` agrees to it and `DELETE` takes that back; both return the `Stay`.
  - Everyone else living there must agree; the last yes moves the person out that day (`stay.removed` to them).
  - `members[].removal` is `{ votes, needed, mine }`. It is null for the person themself, who is not told of a vote.
  - Two people must agree, so a home of two gets `409 stay.removal_too_few`: move out instead, or an admin removes the member (`POST /admin/users/{userId}/remove-from-stay`). A ban by itself does not move anyone out.
- **Notifications:** carry `{ stayId }` and link to `flatrimony://stay` (the app's Profile → Your stay). Category: `matches`.
- **Limits and logs:** 20 writes a minute. Logs carry ids and the outcome only.
- **Passport:** `PassportSummary.pastStays` counts stays the member has left that every member had confirmed.
- **Review rounds (FR-PASS-03, 04):**
  - **When rounds open:**
    - 30 days after a stay starts, and every 6 months after the start: the worker opens these for the members living there.
    - When a member moves out: opened with the leave, for the leaver and those still living there.
    - A round needs at least two members. Opening notifies them (`stay.review_open`, link `flatrimony://review`).
  - **`GET /review-rounds/current`:** replaces `/stays/{stayId}/review-round`, so a member who has moved out can still answer. Returns `{ data: ReviewRound | null }` for the caller's latest unrevealed round:
    - the other members;
    - the active habit tags in the caller's language;
    - `submitted` and `waitingFor`;
    - the caller's own inputs, never anyone else's.
  - **`POST /review-rounds/{roundId}/habit-confirmations { confirmations: [{ toUserId, tagId, verdict }] }`:**
    - Replaces the caller's verdicts as a whole and marks them submitted (`204`). An empty list is allowed.
    - Each person must be another member of the round, and each tag must be active (`422 validation.failed`).
    - When everyone has submitted, the round is revealed and its members are told (`stay.review_revealed`).
  - **`POST /review-rounds/{roundId}/references { toUserId, body }`:** 20–500 characters. Contact details are hidden as in chat. Returns `204`; resubmitting replaces the earlier text.
  - **Errors and reveal:** non-members get `404`. After the reveal, changes get `409 review.closed`. The worker reveals rounds after 14 days.
- **Passport counts (FR-PASS-05):**
  - `PassportSummary.habitConfirmations` lists `{ tagId, label, confirmedBy }`: distinct past flatmates who confirmed, from revealed rounds only. Never disputes, never stars.
  - `hasReferences` is real.
  - **Reference text:** returned on `GET /profiles/{userId}` as `references: [{ id, body, writtenOn }]`, but only to a member in an open match with the person. It is absent otherwise. This replaces a separate `/profiles/{userId}/passport`.
  - A reference shows unless a moderator removed it (FR-PASS-06).
- **Own Passport and flags (FR-PASS-06):**
  - **`GET /me/passport`:** `{ items: [{ id, kind: confirmation | reference, label, body, writtenOn, flagged }] }`, the caller's own items as matches see them. Each confirmation is listed on its own, in the caller's language; disputes are never shown.
  - **`POST /passport/items/{itemId}/flag { reason: unfair | abusive, details? (≤ 1000) }`:**
    - Allowed only for the person the item is about, on an item that is shown. Anyone else gets `404`.
    - Files a report with target type `reference` against the item's author: `unfair` as `other`, `abusive` as `harassment` (safety priority, alerting like any safety report).
    - Returns `201 { reportId }`, or `200` with the open report. 10 a day.
  - **Moderation:** in the admin reports queue, `remove_content` rejects a reference or hides a confirmation. The author is notified, and the moderation action records content type `reference`.

### 8.17 Move-in log and deposit (v1.1)

| Method | Path                                     | Auth   | Description                                                                                              | FR         |
| ------ | ---------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------- | ---------- |
| POST   | `/stays/{stayId}/move-in-log`            | member | Create log → `{ logId }`                                                                                 | FR-MOVE-01 |
| POST   | `/move-in-logs/{logId}/items/upload-url` | member | Signed upload URL                                                                                        | FR-MOVE-01 |
| POST   | `/move-in-logs/{logId}/items`            | member | Confirm `{ storageKey, sha256, roomLabel, note?, takenAt, location? }`                                   | FR-MOVE-01 |
| POST   | `/move-in-logs/{logId}/sign`             | member | Sign; when all members signed → locked with `contentHash`                                                | FR-MOVE-02 |
| GET    | `/move-in-logs/{logId}`                  | member | Log with items and signatures                                                                            | FR-MOVE-01 |
| GET    | `/move-in-logs/{logId}/pdf`              | member | P1 export (`202` then link)                                                                              | FR-MOVE-04 |
| PUT    | `/stays/{stayId}/deposit-shares`         | member | `{ shares: [{ userId, amountInr, paidTo }] }`; each member acknowledges their own (`POST …/acknowledge`) | FR-MOVE-03 |

**Built (FR-MOVE-01, 02):** the log endpoints, with these changes:

- **Finding the log:** `GET /stays/{stayId}/move-in-log` returns `{ data: MoveInLog | null }` and replaces `GET /move-in-logs/{logId}`. Any member of the stay can read it, including past members (evidence in a dispute). Anyone else gets `404`.
- **Start** (`POST /stays/{stayId}/move-in-log`): a member living in an **active** stay (`409 move_in.not_active` otherwise). Returns `201`, or `200` with the existing log.
- **Upload URL** (`POST …/items/upload-url { contentType, sizeBytes }`): the same signed upload as profile photos. The key is `<log_id>/uploads/<user_id>/<uuid>`.
- **Confirm a photo** (`POST …/items { storageKey, roomLabel (1–40), note? (≤ 300), takenAt, location? }`):
  - The client no longer sends a `sha256`. The API re-encodes the photo (no metadata) and hashes what it stores.
  - `takenAt` must be within the last 30 days. `location` must be in Delhi NCR (`422`).
  - Up to 60 photos (`409 limit_exceeded`). Returns `201 MoveInLog`.
- **Remove a photo:** `DELETE …/items/{itemId}` removes the caller's own photo before the log is locked.
- **Changes clear signatures:** adding or removing a photo clears every signature, so members sign what is there now.
- **Sign** (`POST …/sign`): needs at least one photo (`409 move_in.empty`). Others are notified (`stay.log_signed`). Once everyone living there has signed, the log is locked with `contentHash` (SHA-256, docs/04 §15.34) and the others get `stay.log_locked` (link `flatrimony://ghar`).
- **After locking:** every change gets `409 move_in.locked`.
- **PDF export (FR-MOVE-04):** built in the app, not through `GET /move-in-logs/{logId}/pdf`. The app turns the log into a page with the photos embedded, each photo's SHA-256, the signatures and the fingerprint, then prints it to a PDF on the phone (`expo-print`) and opens the share sheet (`expo-sharing`). The phone's own text engine renders Hindi correctly. The API serves nothing new.

**Built (FR-MOVE-03):**

- **`GET /stays/{stayId}/deposit-shares`:** returns `{ data: [{ userId, displayName, amountInr, paidTo, acknowledged, recordedBy, recordedAt }], allAcknowledged }` to any member of the stay. Anyone else gets `404`.
- **`PUT /stays/{stayId}/deposit-shares { shares: [{ userId, amountInr (0–50,00,000), paidTo (1–80) }] }`:**
  - Allowed for a member living in an active stay (`409 move_in.not_active` otherwise).
  - Each share must be for a different member living there (`422 not_member`).
  - Replaces the earlier record. A share left exactly as its member acknowledged it keeps that; a changed one waits for them again. The recorder's own share counts as acknowledged.
  - Contact details in `paidTo` are hidden.
  - Members whose share is new or changed are notified (`stay.deposit_recorded`).
- **`POST /stays/{stayId}/deposit-shares/acknowledge`:** the caller confirms their own share. Returns `404` if they have none.
- **Logs:** never include amounts.

**Built (FR-MOVE-01, 02):** the log endpoints, with these changes:

- **Finding the log:** `GET /stays/{stayId}/move-in-log` returns `{ data: MoveInLog | null }` and replaces `GET /move-in-logs/{logId}`. Any member of the stay can read it, including past members (evidence in a dispute). Anyone else gets `404`.
- **Start** (`POST /stays/{stayId}/move-in-log`): a member living in an **active** stay (`409 move_in.not_active` otherwise). Returns `201`, or `200` with the existing log.
- **Upload URL** (`POST …/items/upload-url { contentType, sizeBytes }`): the same signed upload as profile photos. The key is `<log_id>/uploads/<user_id>/<uuid>`.
- **Confirm a photo** (`POST …/items { storageKey, roomLabel (1–40), note? (≤ 300), takenAt, location? }`):
  - The client no longer sends a `sha256`. The API re-encodes the photo (no metadata) and hashes what it stores.
  - `takenAt` must be within the last 30 days. `location` must be in Delhi NCR (`422`).
  - Up to 60 photos (`409 limit_exceeded`). Returns `201 MoveInLog`.
- **Remove a photo:** `DELETE …/items/{itemId}` removes the caller's own photo before the log is locked.
- **Changes clear signatures:** adding or removing a photo clears every signature, so members sign what is there now.
- **Sign** (`POST …/sign`): needs at least one photo (`409 move_in.empty`). Others are notified (`stay.log_signed`). Once everyone living there has signed, the log is locked with `contentHash` (SHA-256, docs/04 §15.34) and the others get `stay.log_locked` (link `flatrimony://ghar`).
- **After locking:** every change gets `409 move_in.locked`.

### 8.18 Replacement finder (v1.1)

| Method | Path                                   | Auth             | Description                                                                             | FR         |
| ------ | -------------------------------------- | ---------------- | --------------------------------------------------------------------------------------- | ---------- |
| POST   | `/stays/{stayId}/replacements`         | member           | `{ moveOutOn }` → creates request + pre-filled draft listing                            | FR-REPL-01 |
| GET    | `/replacements/{requestId}/candidates` | stay member      | Candidates who liked the listing, with Rishta reports relative to each remaining member | FR-REPL-02 |
| POST   | `/replacements/{requestId}/approvals`  | remaining member | `{ candidateId, verdict }`                                                              | FR-REPL-02 |
| POST   | `/replacements/{requestId}/cancel`     | leaving member   | Cancel                                                                                  | FR-REPL-01 |

**Built (FR-REPL-01..03):** with these changes:

- **Current request:** `GET /stays/{stayId}/replacement` returns `{ data: ReplacementRequest | null }` (the open request, or the latest one) and replaces the per-request candidates call. The request carries:
  - the people staying (`remaining`);
  - the candidates, each with every remaining member's verdict and whether they are `verified`, and a status (`pending`, `approved`: everyone staying said yes and the candidate is asked, `rejected`, or `declined`: the candidate said no);
  - the listing and its status;
  - the accepted candidate, once filled.
- **Rishta reports:** each member sees their own report relative to a candidate on that candidate's profile (`GET /profiles/{id}`).
- **Start** (`POST /stays/{stayId}/replacements { moveOutOn }`):
  - Allowed for a member living in an active stay with someone staying on (`409 replacement.alone` otherwise).
  - `moveOutOn` must be from today to 60 days ahead (`422 stay.invalid_date`).
  - One open request per stay (`409 replacement.exists`).
  - Returns `201`, with the stay's listing copied as the leaving member's draft. They finish and publish it in the listing editor, which is allowed even without a "have a room" profile (docs/04 §15.36).
- **`PUT /replacements/{id}/listing { listingId }`:** links one of the leaving member's own listings instead. A home without a listing has nothing to copy: the leaving member may then create one (`POST /listings`, whatever their profile's intent, while their open request has none) and the apps link it here at once.
- **Candidates:** members who liked or super-liked that listing after the request started, who do not live there and have no block with anyone staying.
- **Approvals** (`POST …/approvals { candidateId, verdict }`):
  - Only a member staying may decide; the leaving member, strangers, and a non-candidate get `404`.
  - When everyone staying has approved, the candidate is asked (`stay.replacement_offer`). Nobody joins a home without their own yes.
- **The candidate's answer:** `GET /me/replacement-offers` → `{ data: [{ requestId, moveInOn, listingId, listingTitle, area, flatmates }] }`, the homes that chose the caller. `POST /replacements/{requestId}/answer { accept }`:
  - A yes needs DigiLocker verification (`403 verification.required`) and no other stay (`409 replacement.candidate_busy`). The request is then filled: the candidate joins on the move-out date, the leaving member lives there until that day is over, and a move-out review round opens for those who lived together.
  - A no tells the home (`stay.replacement_declined`), which can choose someone else.
  - Notifications: `stay.replacement_started`, `stay.replacement_offer`, `stay.replacement_declined`, `stay.replacement_filled`.
- **The room's listing:** once a stay is active or a replacement has moved in, its listing is paused if it is still live. Its owner can put it live again. When a stay starts, the owner is told (`listing.filled`); for a replacement, `stay.replacement_filled` says it.
- **Cancel:** `POST …/cancel` (leaving member) returns `204`; a copied draft is removed. A closed request gets `409 replacement.closed`.

### 8.19 Payments (v1.1)

| Method | Path                  | Auth | Description                                                                 | FR                                                                                                                                                  |
| ------ | --------------------- | ---- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/products`           | user | Active products with localised names and prices                             | FR-PAY-01                                                                                                                                           |
| POST   | `/payments/orders`    | user | `{ product: "move_pass_30d"                                                 | "listing_boost_7d", listingId? }`(listingId required for boosts) +`Idempotency-Key`→`{ purchaseId, razorpayOrderId, amountPaise, currency, keyId }` | FR-PAY-02 |
| GET    | `/payments/purchases` | user | Purchase history                                                            | FR-PAY-03                                                                                                                                           |
| GET    | `/me/entitlements`    | user | `{ movePass: { active, validUntil }, boosts: [{ listingId, validUntil }] }` | FR-PAY-01                                                                                                                                           |

Client opens Razorpay Checkout with `razorpayOrderId`. Entitlements are granted **only** by the webhook (`payment.captured` / `order.paid`), never by the client callback. The client polls `/me/entitlements` (or receives a realtime notification).

**Built (FR-PAY-01, 02, 04; mock provider):**

- **`GET /products`:** the priced, active products, localised (the same as `GET /reference`'s). Nothing is listed until an admin sets a price.
- **`POST /payments/orders`:**
  - Needs a UUID `Idempotency-Key` (`422` without one); a repeat returns the same order.
  - Returns `201 { purchaseId, providerOrderId, provider, amountPaise, currency, keyId }`. This renames `razorpayOrderId` to `providerOrderId`.
  - Errors: `409 payment.not_available` (not priced or not on sale); `422` when a boost does not name one of the caller's own live listings; `502 payment.provider_error`.
- **`POST /webhooks/razorpay`:**
  - Checks `X-Razorpay-Signature` (hex HMAC-SHA256 of the raw body with `RAZORPAY_WEBHOOK_SECRET`; a fixed test secret locally); a bad signature gets `401`.
  - Each event (`X-Razorpay-Event-Id`) is stored once; replays are no-ops.
  - `payment.captured` / `order.paid` with the order's exact amount grants the entitlement; `payment.failed` fails the order.
  - Always answers `200` to a valid signature.
- **Android: Google Play Billing (T16.8).** Play requires its own billing for digital features unlocked in the app, so the Android app does not use Razorpay or link to the website checkout. The website keeps its own checkout; a Move Pass belongs to the account, so one bought on the website works in the app.
  - **`POST /payments/play/orders`:** `{ product, listingId? }` + `Idempotency-Key` returns `201 { purchaseId, orderId, provider: "mock" | "google", sku, obfuscatedAccountId, obfuscatedProfileId }` (a retry gets the same order, `200`). It makes a pending purchase with provider `play_billing`; a boost's listing is kept on this order, never taken from the app. `sku` is the Play Console product id from config (`PLAY_SKU_*`). `obfuscatedAccountId` is an opaque hash of the member's id (no personal data) and `obfuscatedProfileId` is the purchase id; the app passes both to Play. Same errors as `/payments/orders`.
  - **`POST /payments/play/verify`:** `{ orderId, purchaseToken }` (our order id, or the purchase id the app finds in a purchase Play still holds). The API reads the token from the Google Play Developer API (`purchases.products.get`) and requires: Google knows it; it is for this product's Play id; purchase state is purchased (`pending` answers `200 { status: "pending" }` and grants nothing; canceled is refused); the obfuscated account id is this member's and the profile id is this order; quantity 1; not a rewarded purchase; and Google's order id has not paid another purchase (it is stored as the purchase's unique `provider_payment_id`, so a token cannot be used twice). Only then the purchase goes through the same `applyPayment` as a Razorpay payment (stacking, boost, notification) and the API acknowledges it with Google (`purchases.products.acknowledge`; a failure does not undo the grant). Answers `200 { status: "paid" | "pending", purchaseId }`; the app then consumes the purchase so it can be bought again. A retry of a paid order answers `paid`. Errors: `404 not_found` (not the caller's order), `422 payment.purchase_invalid`, `502 payment.provider_error` (Google not reachable).
  - **Off (`none`, the default outside local):** the two routes are not served, so nothing is on sale in the app.
  - **Late payments:** a pending purchase has no Google order id yet. The app checks for purchases Play still holds each time it is opened or comes back to the front, so one that clears later is confirmed inside Google's 3 days.
  - **Mock (`PLAY_BILLING_PROVIDER=mock`, local only):** no Google call; the app makes up the token `mock|sku|accountId|profileId|nonce` (a nonce starting `pending` or `canceled` plays those states).
  - **Refunds made in Google Play:** the worker reads Google's Voided Purchases API every tick (`payments.play-refunds`, the last 29 days each time, so a missed run heals) and ends what the refunded order paid for, as the admin refund does; audited as `payment.play_refund`. The worker's service account needs the same Play Console access as the API's. The admin refund route stays for Razorpay payments only: refund a Play purchase in Play Console.
- **`GET /payments/purchases`:** history (not unfinished orders).
- **`GET /me/entitlements`:** returns `{ movePass, boosts }`. `Me.entitlements.movePass` is now real.
- **Mock provider:**
  - `PAYMENTS_PROVIDER=none` sells nothing on the website: the product list is empty (unless Google Play sells) and an order is refused with `payment.not_available`. For a launch without paid plans.
  - A second, different payment for an order already paid is `second_payment` in the logs at `error`: money was taken twice and someone must refund it.
  - `PAYMENTS_PROVIDER=mock` is refused in production. Without a webhook secret, the payment routes are off outside local.
  - `POST /dev/payments/pay { orderId, outcome }` (local only) plays Razorpay Checkout for the caller's own waiting order and delivers a signed webhook.
  - Play Billing for Android (OQ-04) waits for the founder's account.
- **Razorpay on the website (T16.7):**
  - `PAYMENTS_PROVIDER=razorpay` with `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET` (all three, else the API refuses to start). `POST /payments/orders` then makes a Razorpay Order (`POST https://api.razorpay.com/v1/orders`: paise from the admin-set price, `INR`, `receipt` = the Idempotency-Key, notes without personal data) and returns `provider: "razorpay"`, the Razorpay order id and the public key id.
  - The website loads `checkout.js` from Razorpay's CDN only on the Move Pass page (its hosts are in the CSP only there) and opens Checkout (UPI and cards, nothing prefilled). The success callback grants nothing: the page polls `/me/entitlements` until the signed webhook has arrived. The Android app has no Razorpay checkout (Play policy).
  - Webhook events `payment.captured`, `order.paid`, `payment.failed` are applied; `refund.*` and others are stored and ignored (the admin refund already ended the entitlement). An event for a payment without one of our orders gets `200`. A capture after an earlier failed attempt on the same order still pays it (Razorpay lets the member retry on one order).
  - A capture that does not grant (amount or currency not matching, an unknown order, or no order id) is logged at `error` with the event type, outcome and Razorpay order id only; only `INR` captures grant. `payment.captured` followed by `order.paid` is one grant (the second is a quiet repeat).
  - `refund.processed` (a refund made in the Razorpay dashboard) for one of our paid purchases ends the entitlement like the admin refund (reason "Refunded at the payment provider", no staff member). Only a **full** refund is applied; a partial refund is logged at `warn` and left as is, because the model has no partial entitlements (an admin can then refund it in full). An admin refund followed by its own `refund.processed` is a no-op. `refund.created` is not acted on (it can still fail); `refund.failed` is ignored.
  - The Move Pass page, when Checkout is closed without a result (UPI can still be pending), checks entitlements once more and shows "payment pending, do not pay again".
  - `private.payment_events` keeps each webhook's references, amount, currency and status, never the payer's contact, card or UPI details; API-only access. The worker deletes them with the purchases, or sooner if `payments.event_retention_days` is set (docs/04 §12).
  - The admin refund (`POST /admin/purchases/:id/refund`) calls `POST /v1/payments/:id/refund` (full amount, `speed: normal`, `X-Refund-Idempotency`), then ends the entitlement, and a pass bought on top of the refunded one starts that much earlier; a vendor failure is `502 payment.provider_error` and changes nothing.
- **What Move Pass unlocks now:**
  - **API:** no daily like limit, and super likes with a note (contact details hidden, `403 entitlement.required` without Move Pass).
  - **App (T14.2):**
    - a super-like button on the deck, with an optional note;
    - rewind;
    - a "liked you" count on Rishtas that opens the list with Move Pass (and the Move Pass screen without it);
    - "No daily limit with Move Pass" on the like-limit sheet.
- **Boosts:** a running boost ranks the room higher among similar scores in the rooms deck (`RANK_BOOST.boosted`). It never bypasses a filter.
- **Admin:**
  - `GET /admin/products`;
  - `PUT /admin/products/{code} { pricePaise, isActive, reason }` (audited `admin.product.update`);
  - `GET /admin/users/{id}/purchases`;
  - `POST /admin/purchases/{id}/refund { reason }`: refunds through the provider first, ends the entitlement, and is audited `admin.purchase.refund`.
  - All admin only.
- **Refund policy (FR-PAY-04):** before purchase the app says refunds follow the Terms, which are waiting for the lawyer (T0.10, T6.11).

### 8.20 Living together (v1.2)

| Method       | Path                                    | Auth                | Description                                                                                                                                                                                                                                                                                                                                                                                        | FR                           |
| ------------ | --------------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| GET/POST     | `/stays/{stayId}/agreements`            | member              | List / create new version `{ terms }`                                                                                                                                                                                                                                                                                                                                                              | FR-HOME-04                   |
| POST         | `/agreements/{agreementId}/sign`        | member              | Sign                                                                                                                                                                                                                                                                                                                                                                                               | FR-HOME-04                   |
| GET/POST     | `/stays/{stayId}/chores`                | member              | List / create `{ title, recurrence, rotation[], nextDueOn }`                                                                                                                                                                                                                                                                                                                                       | FR-HOME-01                   |
| PATCH/DELETE | `/chores/{choreId}`                     | member              | Update / deactivate                                                                                                                                                                                                                                                                                                                                                                                | FR-HOME-01                   |
| POST         | `/chores/{choreId}/complete`            | assignee            | `{ dueOn }`                                                                                                                                                                                                                                                                                                                                                                                        | FR-HOME-01                   |
| POST         | `/chores/{choreId}/skip`                | assignee            | Moves assignee to end of rotation                                                                                                                                                                                                                                                                                                                                                                  | FR-HOME-01                   |
| GET/POST     | `/stays/{stayId}/bills`                 | member              | List / create `{ title, amountPaise, paidBy, dueOn?, split: "equal"                                                                                                                                                                                                                                                                                                                                | [{ userId, amountPaise }] }` | FR-HOME-02 |
| GET          | `/bill-shares/{shareId}/upi-link`       | debtor              | `{ upiUri: "upi://pay?pa=…&am=…&tn=…" }` (payee VPA from payer's settings)                                                                                                                                                                                                                                                                                                                         | FR-HOME-02                   |
| POST         | `/bill-shares/{shareId}/settle`         | debtor or payer     | Mark settled                                                                                                                                                                                                                                                                                                                                                                                       | FR-HOME-02                   |
| POST         | `/stays/{stayId}/nudges`                | member              | `{ template }` (max 3/day per member; anonymous)                                                                                                                                                                                                                                                                                                                                                   | FR-HOME-03                   |
| GET          | `/stays/{stayId}/chat?cursor=&limit=50` | member living there | The home chat (group chat): `{ data: [{ id, senderId, senderName, body, createdAt, clientId }], page }`, newest first, only messages sent since the caller joined (their confirmation, else the day they joined); opening it reads the caller's `stay.message` notice. a message a moderator removed is left out; any other can be reported (`POST /reports`, `targetType: message`). `404` for past members and anyone else                                                                                      | FR-CHAT-10                   |
| POST         | `/stays/{stayId}/chat`                  | member living there | `{ clientId, body }` (1–2,000 characters with something visible; Idempotency-Key; 30 a minute) → `201` (`200` for a retry; `409 idempotency.key_reused` for the same id with other text; `409 move_in.not_active` once the stay ended). Everyone else living there gets one unread `stay.message` notice (deep link `flatrimony://ghar/chat`). No contact masking: flatmates already live together | FR-CHAT-10                   |

- **House agreement (FR-HOME-04), as built:**
  - `GET /stays/{stayId}/agreements` → `{ data: HouseAgreement[] }`, newest first. Any member of the stay, past ones too; anyone else gets `404`.
  - `POST /stays/{stayId}/agreements { terms }` → `201 HouseAgreement`. Only a member living in an active stay (`404` otherwise; `409 move_in.not_active` once the stay is not active).
    - `terms`: `quiet`, `guests`, `cleaning`, `bills` and `groceries` take the house-rules quiz choices (§8.10); `noticeDays` is 0–90; `notes` is up to 500 characters, with contact details hidden as in chat.
    - The writer signs the new version at once. The stay's deposit shares at that moment are copied in (`deposits`). The others living there are notified (`stay.agreement_proposed`).
  - `POST /agreements/{agreementId}/sign` → `HouseAgreement`. Only a member living there; signing again changes nothing. An older version answers `409 agreement.superseded`. When the last member signs, the others are notified (`stay.agreement_signed`).
  - `HouseAgreement`: `id`, `version`, `terms`, `deposits` (with names), `createdBy`, `createdAt`, `signatures`, `waitingFor` (members living there who have not signed; empty for older versions), `latest`, `allSigned`.
  - Writes share a rate limit of 30 an hour.
- **Chore rota (FR-HOME-01), as built:**
  - `GET /stays/{stayId}/chores` → `{ data: Chore[] }`: the active chores, soonest due first. Any member of the stay; anyone else gets `404`.
  - `POST /stays/{stayId}/chores { title, recurrence, rotation[], nextDueOn }` → `201 Chore`.
    - Only a member living in an active stay (`404` otherwise; `409 move_in.not_active` once it is not active).
    - Everyone in `rotation` must live there (`422`, `not_member` at `body.rotation.{i}`); each member once.
    - `nextDueOn` is from yesterday to 60 days ahead (India time; `422 stay.invalid_date`).
    - At most 30 active chores a stay (`409 chore.too_many`).
  - `PATCH /chores/{choreId}` takes any of the same fields → `Chore`. A new rotation starts with its first member. `DELETE /chores/{choreId}` → `204` stops the chore.
  - `POST /chores/{choreId}/complete` and `/skip` take `{ dueOn }`, the due day the caller saw, and return `Chore`.
    - Only whoever's turn it is (`409 chore.not_your_turn`). A stale `dueOn` gets `409 chore.not_due`, so a double tap never counts twice.
    - Done: the next member is up and the day moves on by the recurrence (an overdue chore is next due today).
    - Skip: the caller goes to the end of the line and the next member takes the same day (`409 chore.no_one_else` when alone in the rotation).
    - The member now up is notified (`stay.chore_turn`).
  - `Chore`: `id`, `title`, `recurrence`, `nextDueOn`, `assignee`, `rotation` (in turn order, the assignee first), `last` (who did or skipped it last, for which day).
  - Moving out takes the member out of every rotation; the turn passes to whoever was after them.
  - Writes share a rate limit of 120 an hour.
- **Bills and UPI IDs (FR-HOME-02), as built:**
  - `GET /stays/{stayId}/bills` → `{ data: Bill[], youOwePaise, owedToYouPaise }`: the latest 100, newest first, and the caller's pending balance. Any member of the stay; anyone else gets `404`.
  - `POST /stays/{stayId}/bills { title, amountPaise, paidBy, dueOn?, split: "equal" | [{ userId, amountPaise }] }` → `201 Bill`.
    - Only a member living in an active stay. `paidBy` and every share are members living there (`422`, `not_member` at the path).
    - A custom split adds up to the amount (`422`); `"equal"` divides among everyone living there, the payer taking any odd paise.
    - The payer's share (and any zero share) is settled at once. The others with a share are notified (`stay.bill_added`).
  - `GET /bill-shares/{shareId}/upi-link` → `{ upiUri }`, for the debtor only (`404` for anyone else): `upi://pay?pa=<payer's UPI ID>&pn=<payer's name>&am=<rupees.paise>&cu=INR&tn=<title>`.
    - `409 bill.no_upi` when the payer has no UPI ID yet; `409 bill.settled` once the share is settled.
    - The link travels in the response body, never in a URL the API logs.
  - `POST /bill-shares/{shareId}/settle` → `Bill`, by the debtor or the payer (`404` for anyone else); idempotent. The other side is notified (`stay.bill_settled`).
  - `GET /me/payment-handle` → `{ upiVpa | null }`, the caller's own UPI ID; `PUT { upiVpa }` saves it (`name@bank`, encrypted at rest); `DELETE` → `204` removes it.
  - `Bill`: `id`, `title`, `amountPaise`, `paidBy` (null once that account is gone), `dueOn`, `createdAt`, `payerHasUpi`, `shares` (`id`, `userId`, `displayName`, `amountPaise`, `status`, `settledAt`), `settled`.
  - Logs carry ids and counts, never amounts, titles or UPI IDs. Writes share a rate limit of 120 an hour.
- **Nudges (FR-HOME-03), as built:**
  - `POST /stays/{stayId}/nudges { template }` → `201 { leftToday }`.
    - `template` is one of `dishes_pending`, `trash_out`, `bill_due`, `quiet_hours`, `cleaning_turn`.
    - Only a member living in an active stay (`404` otherwise; `409 move_in.not_active` once it is not active).
    - Everyone else living there is notified (`stay.nudge`, title `notifications.nudge.<template>`). The sender is never stored, returned or logged with the nudge.
    - 3 a day per member, India time (`429 nudge.daily_limit`).
  - `GET /stays/{stayId}/nudges` → `{ data: [{ template, createdAt }], leftToday }`: the latest 20 to the home. Any member of the stay; anyone else gets `404`.
  - The app says nudges are anonymous, and says when there are only two members that the other will likely guess.

### 8.21 Admin (served under `/v1/admin`, requires moderator/admin role + Cloudflare Access)

| Method | Path                                                   | Role      | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | FR                        |
| ------ | ------------------------------------------------------ | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| GET    | `/admin/me`                                            | moderator | `{ userId, role }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | FR-ADM-01                 |
| GET    | `/admin/reports?status=open\|closed&priority=&cursor=` | moderator | Queue: open by priority then oldest; closed by most recently decided. Each with reporter and target (id, name), `dueAt` (priority 1: 2 hours counted only within 9 AM–11 PM IST, so a report at 10:30 PM is due at 10:30 AM; others 24 hours) and `overdue`                                                                                                                                                                                                                                                                                                                                                                                              | FR-ADM-02, 05             |
| GET    | `/admin/reports/{reportId}`                            | moderator | Detail: the report, up to 10 messages before and after a reported message (or the end of the reported chat), deleted messages' text included for moderation, the listing for a listing report, the flagged Passport item (`passportItem: { kind, text, removed }`) for a `reference` report, how many other reports name the member, their actions; for a home chat message, the home's messages around it with each sender's name (`homeChat`, `senderName`); no phone or address                                                                                                                                                                                                                                                                                  | FR-ADM-02, 04, FR-PASS-06 |
| POST   | `/admin/reports/{reportId}/decision`                   | moderator | `{ action: dismiss \| warn \| remove_content \| suspend \| ban, reason, suspendDays? (1–30, default 7) }` → `{ reportId, status, actionId }`. Once only (`409`); never by a staff member the report is about or who made it (`409`). `ban` is admin only (`404` for moderators). The member is notified of a warning, a removal or a suspension, the notification's params naming the action (`actionId`) they may appeal                                                                                                                                                                                                                                | FR-ADM-03                 |
| GET | `/admin/photos/review-queue` | moderator | Profile photos waiting for a decision, oldest first: `{ total, data: [{ id, owner, isMain, hasFace, createdAt, url }] }`, each with a 1-hour signed link. Only their owner sees a photo until it is approved | FR-BIO-07, FR-ADM-02 |
| POST | `/admin/photos/{photoId}/approve`, `/admin/photos/{photoId}/reject` | moderator | Decide one photo; `reject` takes `{ reason }`, and the member is told (`account.photo_rejected`) and may appeal | FR-BIO-07, FR-ADM-03 |
| GET    | `/admin/listings/review-queue`                         | moderator | Listings held for review, highest risk first, with the automatic checks' notes, and what a reviewer needs to decide: description, area, size, deposit, monthly costs, date, photos and video (signed, short-lived links)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | FR-ADM-02                 |
| POST   | `/admin/listings/{listingId}/approve` · `/reject`      | moderator | `{ reason }` → `204`; approve makes it live (a fresh week), reject removes it (a `remove_content` action); the owner is notified                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | FR-ADM-03                 |
| GET    | `/admin/users/{userId}`                                | moderator | Profile state (paused, on hold, suspended, banned), masked phone (last 2 digits), verifications, listings, reports about and by them, broker score, the home they live in now, actions                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | FR-ADM-02, 04             |
| POST   | `/admin/users/lookup` | admin | `{ phone, reason }` (the exact +91 number) → the member's id and name, or `404`; audited as `admin.member.lookup` without the number; 30 an hour |
| POST   | `/admin/users/{userId}/pii-access`                     | admin     | `{ field: "phone" \| "address", reason, listingId? }` → `{ field, value }`; the reason (never the value) is written to the audit log first (`admin.pii.phone` / `admin.pii.address`); 20 an hour                                                                                                                                                                                                                                                                                                                                                                                                                                                         | FR-ADM-04                 |
| POST   | `/admin/users/{userId}/ban`                            | admin     | `{ reason }` (3–500 characters; never one's own account, `409`): bans by email, every device and the DigiLocker hash, suspends the account for good, revokes its sessions and pushes → `{ actionId, hashes }`                                                                                                                                                                                                                                                                                                                                                                                                                                            | FR-ADM-03                 |
| POST | `/admin/users/{userId}/remove-from-stay` | admin | `{ reason }` → `204`: moves the member out of the home they live in, today (`404` when they live in none). They are told and may appeal; the others see that they left | FR-PASS-02, FR-ADM-03 |
| POST   | `/admin/users/{userId}/phone`                          | admin     | `{ newPhone, reason }` → `{ sessionsEnded }`: a member who lost their old number gets a new one once support has checked it is them (FR-AUTH-03). The new number is confirmed at once; every session ends and the old phones stop getting pushes; audited as `admin.phone.change` with the reason and never a number. `409 auth.phone_same` (their number), `409 auth.phone_in_use` (another account's), `403 auth.banned` (a banned number), `404` for a deleted or unknown member; 20 an hour                                                                                                                                                          | FR-AUTH-03                |
| GET    | `/admin/broker-signals`                                | moderator | Members by broker risk, accounts on hold first, with the automatic pause waiting for review                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | FR-ADM-02                 |
| POST   | `/admin/actions/{actionId}/review`                     | moderator | Review an automatic (`system`) action once: `{ outcome: uphold \| restore, reason }`; restore lifts the hold (T6.4)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | FR-ADM-03                 |
| GET    | `/admin/verifications/failed`                          | moderator | Failed verifications of the last 30 days: member, check, failure code                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | FR-ADM-02                 |
| GET    | `/admin/appeals`                                       | moderator | Open appeals with the action appealed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | PRD §9.4                  |
| POST   | `/admin/appeals/{appealId}/decision`                   | moderator | `{ outcome: actioned \| dismissed, note }`; never by the staff member who took the action or the member themselves (`409`); a ban's appeal is decided by an admin (`404` for moderators). `actioned` reverses it: a ban's identity bans are removed; the account's suspension is recomputed from what still stands (a ban not overturned, else the latest suspension not overturned); a removed listing comes back paused, or to review if it was never live; a removed message stays deleted (the restore records the decision); and a `restore` naming the appealed action is recorded. An appeal against an automatic pause also counts as its review | PRD §9.4                  |
| GET    | `/admin/config`                                        | admin     | Every remote config key with its value, whether it is public, its description and who changed it last                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | FR-ADM-07                 |
| PUT    | `/admin/config/{key}`                                  | admin     | `{ value, reason }` → `204`; known settings have rules (`CONFIG_RULES` in `@flatrimony/shared`: like limit 1–1000, confirm days 1–30, app version `x.y.z`, consent versions as tokens, the broker threshold a whole number or `null` to switch automatic pauses off), others keep their kind of value and an object its keys, else `422`; audited (`admin.config.update`, with the old and new value). Apps read config within a minute                                                                                                                                                                                                                  | FR-ADM-07                 |
| GET    | `/admin/audit-log?actorId=&targetId=&cursor=`          | admin     | Audit trail, newest first, 50 a page                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | FR-ADM-03                 |
| GET    | `/admin/metrics/daily?days=14`                         | moderator | Per India-time day (1–90 days, oldest first): sign-ups, verifications completed, matches, reports, listings published; and now: active listings, open and overdue reports, accounts on hold, open appeals, photos waiting (`photosWaiting`)                                                                                                                                                                                                                                                                                                                                                                                                                                                | FR-ADM-06                 |
| POST   | `/admin/purchases/{purchaseId}/refund`                 | admin     | Razorpay refund                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | FR-PAY-04                 |

**T6.2 notes.** Staff are read from `private.staff_roles` on every request (not the token), so a removed role stops working at once; anyone else gets `404` on every admin path. Every write names the acting staff member (`set local app.actor_id`) so the database checks their role and audits the action (T6.1). Responses are `Cache-Control: no-store`. A member appeals with `POST /v1/me/appeals` `{ actionId, message }` → `201 { appealId }` (an action on their own account, not a restore; once: again is `409 appeal.already_made`). The action's id reaches the member in its notification (`account.warning`, `account.suspended`, `account.content_removed`, and `account.paused` from the broker-risk job), whose `params.actionId` the Android app opens as the Appeal screen. Refunds (payments are v1.1) come later. Reasons and notes are 3–500 characters. Moderators see only appeals they can decide (ban appeals go to admins). Paged cursors are opaque; a forged one is `422`. A role removed while a request is in flight stops its write (re-read `FOR SHARE` in the transaction, `404`). A banned member's existing token works until the API's 60-second session cache expires. A banned member cannot sign in, so they appeal from the sign-in screen (docs/07 S5, decided 2026-12-14, as Tinder's Appeal Center and Instagram's "Disagree with decision" do): `POST /v1/ban-appeals/code { phone }` → `202 {}` either way, and when a ban stands on that number's account a 6-digit code is texted to it (HMAC-stored, 10 minutes, 5 tries; one a minute and 5 a day per account, else `429`); `POST /v1/ban-appeals/verify { phone, code }` → `200 { ticket, appeal }` (`appeal` is the earlier appeal's status, or null) or `422 ban_appeal.code_invalid` (also for numbers without a ban); `POST /v1/ban-appeals { ticket, message }` → `201 { appealId }`, `409 appeal.already_made`, or `401 ban_appeal.ticket_expired` (tickets last 30 minutes, stored as a SHA-256). No session is ever issued; per-IP limits 10/30/10 an hour. The appeal joins the admins' queue like any ban appeal. Cloudflare Access in front of these routes is T6.3.

**Scenario questions (FR-ADM-07).** `GET /admin/scenario-questions` (admin): every question, on or off, with how many members answered it. `POST /admin/scenario-questions` (admin) `{ id, attribute, promptEn, promptHi, options: [{ id, labelEn, labelHi, value 0..1 }] (2–5, unique ids), sortOrder, isActive, reason }` → `201`; `409` if the id exists. `PUT /admin/scenario-questions/{id}` (admin), the same without `id` → `204`; `409` when it would remove an option members chose (turn the question off instead); `404` for an unknown id. Each change is audited (`admin.scenario.create` / `admin.scenario.update`, target `scenario_question`, with the reason). Members get active questions from `GET /v1/reference` (cached for 5 minutes).

**Play review accounts (T7.1, migration 0035).** `GET /admin/review-accounts` (admin): the review accounts (user id, name, gender, when). `POST /admin/review-accounts` (admin) `{ email, gender }`: the account signed in with that **test address** becomes a review account: verified without DigiLocker (a placeholder identity record whose id hash no real identity can have), matched (`chatting`) with every other review account, and audited (`admin.review_account.mark`). `404` without an account with a profile for the address; `409 verification.identity_in_use` if the account verified with DigiLocker (only test accounts). Review accounts and real members never see each other (`private.same_review_world`), and the database refuses a like or match across. The address is never logged.

### 8.22 Webhooks (public, signature-verified)

| Method | Path                      | Source                        | Verification                                                                                                                                                                                                                                              | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------ | ------------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/webhooks/digilocker`    | DigiLocker provider           | HMAC signature header with `DIGILOCKER_WEBHOOK_SECRET`; timestamp tolerance 5 min                                                                                                                                                                         | Fetch result server-to-server; complete verification                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| POST | `/webhooks/auth/send-email` | Supabase Auth (Send Email hook) | Standard Webhooks: `webhook-id`, `webhook-timestamp`, `webhook-signature` (HMAC-SHA256 of `id.timestamp.raw body`) with `SEND_EMAIL_HOOK_SECRETS`; timestamp tolerance 5 min; replayed `webhook-id`s are no-ops per instance | Synchronous (Auth waits ≤ 5 s): emails the 6-digit code (never a link) in the member's language. For an address change it sends both: `token` to the current address and `token_new` to `new_email` (Auth's names are crossed). A banned address or one over the limit → `403`; provider failure or in-flight duplicate → `503` + `retry-after: 1`; links, invites and recovery → `400`; `*_notification` → `200`, not sent. Never logs an address or a code. Failed signature checks are capped per IP |
| POST   | `/webhooks/auth/send-sms` | Supabase Auth (Send SMS hook) | Standard Webhooks: `webhook-id`, `webhook-timestamp`, `webhook-signature` (HMAC-SHA256 of `id.timestamp.raw body`) with `SEND_SMS_HOOK_SECRETS`; timestamp tolerance 5 min; replayed `webhook-id`s are no-ops per instance (cross-instance dedupe: later) | **Off** (exists only while `SMS_PROVIDER` is set). Synchronous (Auth waits ≤ 5 s): Indian mobiles only (a Postgres `before_user_created` hook also refuses other numbers before Auth creates a user), send the OTP via the SMS provider (DLT; mock until T0.6) with a 2 s abortable timeout, reply `200 {}` or `{ "error": { "http_code", "message" } }`; provider failure or in-flight duplicate → `503` + `retry-after: 1`. Never logs phone or OTP. Exempt from the per-IP request limit (all calls come from Auth); failed signature checks are capped per IP. T2.2 |
| POST   | `/webhooks/razorpay`      | Razorpay                      | `X-Razorpay-Signature` HMAC-SHA256 of raw body with webhook secret                                                                                                                                                                                        | Store in `private.payment_events` (unique `event_id`), process idempotently, grant entitlement                                                                                                                                                                                                                                                                                                                                                                                                                       |
| POST   | `/internal/jobs/run`      | Cloud Scheduler / worker      | Google OIDC token, audience = service URL, service account allow-list                                                                                                                                                                                     | Optional HTTP trigger for maintenance tasks                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

Webhook handlers respond `200` quickly after durable storage and process asynchronously; they never trust payload fields without re-fetching from the provider where the provider supports it.

### 8.23 Waitlist (public, T0.4)

| Method | Path        | Auth | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------ | ----------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/waitlist` | none | Join the Phase 0 waitlist from the landing page (W01). Body: `contact` (an Indian mobile in any common form, or an email address), `persona` (`professional`, `student`, `women_only`, `relocating`), `areaSlug` (a `ref.areas` slug, else `422`, or `null` for "somewhere else"), `budget` (a band or `null`), `locale`, and `website` (a field people never see; when filled, the entry is dropped). → `202 { "status": "joined" }`, the same answer for a new contact, a repeat (which updates the entry) or a dropped one. The contact is HMAC'd with its own kinds (`waitlist_phone`, `waitlist_email`: one entry per number or mailbox, `name+x@` counts as `name@`, and no match with account, ban or work-email hashes) and stored encrypted; never logged. 20 per IP per hour. The web app calls it through its server (`/api/v1/waitlist`, POST only) |

## 9. Realtime channels

Clients subscribe with the Supabase client using the same access token. RLS restricts rows.

| Channel / table              | Filter                  | Events                         | Used for                                 |
| ---------------------------- | ----------------------- | ------------------------------ | ---------------------------------------- |
| `public.messages`            | `match_id=eq.<matchId>` | INSERT, UPDATE (read receipts) | Live chat                                |
| `public.matches`             | (RLS: own)              | INSERT, UPDATE                 | New match, status changes                |
| `public.meetups`             | `match_id=eq.<matchId>` | INSERT, UPDATE                 | Meet-up proposals/responses              |
| `public.notifications`       | `user_id=eq.<me>`       | INSERT                         | Badge counts, in-app toasts              |
| Broadcast `typing:<matchId>` | —                       | `typing`                       | Typing indicator (ephemeral; not stored) |

Clients must handle reconnects: on resubscribe, fetch missed messages with `GET /matches/{id}/messages?after=<lastSeenCreatedAt>`.

## 10. Push notification payloads

Sent through Expo Push. Payloads carry **no sensitive content**.

```json
{
  "to": "ExponentPushToken[…]",
  "title": "It's a Rishta! 🎉",
  "body": "You and Meera matched. Say hi!",
  "data": { "type": "match.created", "matchId": "…", "deepLink": "flatrimony://matches/…" },
  "channelId": "matches",
  "priority": "high"
}
```

| Type                                                      | Title (EN)                                           | Android channel                                  |
| --------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------ |
| `match.created`                                           | "It's a Rishta!"                                     | `matches`                                        |
| `message.received`                                        | "New message from {firstName}" (no body text)        | `messages`                                       |
| `meetup.proposed` / `meetup.accepted` / `meetup.reminder` | "Pehli Mulaqat …"                                    | `meetups`                                        |
| `decision.prompt`                                         | "Still interested in living with {firstName}?"       | `meetups`                                        |
| `match.moving_in`                                         | "Rishta pakka! 🏠"                                   | `matches`                                        |
| `verification.completed` / `verification.failed`          | "You're verified" / "Verification didn't go through" | `account`                                        |
| `listing.expiring`                                        | "Is your room still available?"                      | `listings`                                       |
| `safety.session_started` (to self)                        | "Safety sharing is on"                               | `safety` (high importance, bypasses quiet hours) |
| `report.update`                                           | "Update on your report"                              | `account`                                        |

Deep links: `flatrimony://` scheme on Android and `https://flatrimony.in/…` universal/app links (verified with `assetlinks.json`).

## 11. Versioning and deprecation

- Path versioning: `/v1`. Additive changes (new optional fields, new endpoints, new enum values the client can ignore) are non-breaking. Clients must ignore unknown fields and unknown enum values (render a safe default).
- Breaking changes → new version for the affected resources, announced via `Deprecation` and `Sunset` headers on old endpoints, with ≥ 90 days of overlap.
- `GET /config.minSupportedAppVersion` forces updates when a security fix requires it.
- OpenAPI diff in CI blocks accidental breaking changes (see tech stack doc).

## 12. Security checklist per endpoint

Every endpoint implementation must satisfy:

- [ ] Zod validation on params, query and body; unknown fields stripped.
- [ ] Authentication plugin applied (unless explicitly public) and role checked.
- [ ] Object-level authorisation via a policy function; 404 for invisible resources.
- [ ] Women-only and block rules applied to any response containing other users.
- [ ] No sensitive fields in responses (exact location, address, phone, verified name, DOB of others, identity hashes).
- [ ] Rate limit bucket assigned.
- [ ] Idempotency for create-style endpoints listed in 6.1.
- [ ] Audit log entry for admin actions and PII access.
- [ ] Logging without PII.
- [ ] Integration tests: 401, 403/404 (cross-user), 422, happy path, and rate-limit behaviour where relevant.

## 13. Error code catalogue

| Code                               | Status | Meaning                                                                                        |
| ---------------------------------- | ------ | ---------------------------------------------------------------------------------------------- |
| `auth.unauthenticated`             | 401    | Missing or invalid token                                                                       |
| `auth.account_deleted`             | 401    | Account deleted                                                                                |
| `auth.banned`                      | 403    | Identity banned                                                                                |
| `auth.otp_rate_limited`            | 429    | Too many OTP requests                                                                          |
| `auth.recent_login_required`       | 403    | Re-verify OTP for sensitive action                                                             |
| `auth.phone_same`                  | 409    | `POST /me/phone-change` with the account's current number                                      |
| `auth.phone_in_use`                | 409    | `POST /admin/users/{id}/phone` with a number another account uses                              |
| `account.suspended`                | 403    | Temporarily suspended (`suspendedUntil` in body)                                               |
| `account.under_review`             | 403    | `PATCH /me` with `isPaused: false` while the account is paused pending moderator review (T6.4) |
| `profile.underage`                 | 422    | Under 18                                                                                       |
| `profile.incomplete`               | 409    | Required biodata missing for this action                                                       |
| `profile.category_not_allowed`     | 403    | Women-only requires verified female identity                                                   |
| `verification.required`            | 403    | Caller must verify identity                                                                    |
| `verification.other_party_pending` | 403    | The other user has not verified yet                                                            |
| `verification.failed`              | 422    | Provider returned failure (`failureCode`)                                                      |
| `verification.identity_in_use`     | 409    | DigiLocker identity linked to another account                                                  |
| `listing.not_allowed_for_intent`   | 403    | Only `have_room` users can list                                                                |
| `listing.incomplete`               | 409    | Missing rules/costs/media for submit                                                           |
| `listing.video_invalid`            | 422    | Video failed checks                                                                            |
| `listing.brokerage_not_allowed`    | 422    | Brokerage present in text or costs                                                             |
| `integrity.failed`                 | 403    | Play Integrity verdict not acceptable                                                          |
| `swipe.already_swiped`             | 409    | Duplicate swipe                                                                                |
| `swipe.daily_limit_reached`        | 403    | Free daily likes used                                                                          |
| `swipe.nothing_to_rewind`          | 409    | No swipe to undo (older than 10 minutes, or it made a match)                                   |
| `match.closed`                     | 409    | Action on a closed match                                                                       |
| `match.decision_not_open`          | 409    | No completed meet-up yet                                                                       |
| `message.too_long`                 | 422    | Over 2,000 characters                                                                          |
| `message.new_conversation_limit`   | 429    | New-account conversation cap                                                                   |
| `meetup.invalid_time`              | 422    | Outside allowed window                                                                         |
| `meetup.active_exists`             | 409    | Another proposal is open                                                                       |
| `meetup.check_in_closed`           | 409    | Check-in is open from 30 minutes before an accepted meet-up until 3 hours after it starts      |
| `stay.not_moving_in`               | 409    | The match is not Rishta pakka yet                                                              |
| `stay.already_in_stay`             | 409    | A member is already in a stay                                                                  |
| `stay.not_pending`                 | 409    | The stay is no longer waiting for confirmation                                                 |
| `stay.invalid_date`                | 422    | Start or leaving date outside the allowed window                                               |
| `review.closed`                    | 409    | The review round was already revealed                                                          |
| `move_in.not_active`               | 409    | The stay is not active (not confirmed, or ended)                                               |
| `move_in.locked`                   | 409    | Everyone signed the move-in log; it cannot change                                              |
| `move_in.empty`                    | 409    | Nothing to sign: add a photo first                                                             |
| `replacement.exists`               | 409    | A replacement is already being looked for                                                      |
| `replacement.alone`                | 409    | Nobody else lives in the stay                                                                  |
| `agreement.superseded`             | 409    | A newer version of the house agreement exists; only the latest can be signed                   |
| `chore.not_your_turn`              | 409    | Someone else's turn for this chore                                                             |
| `chore.not_due`                    | 409    | The turn moved on since the caller loaded it                                                   |
| `chore.no_one_else`                | 409    | A skip with nobody else in the rotation                                                        |
| `chore.too_many`                   | 409    | The stay already shares 30 active chores                                                       |
| `bill.no_upi`                      | 409    | The payer has not saved a UPI ID yet                                                           |
| `bill.settled`                     | 409    | The share is already settled (no UPI link)                                                     |
| `nudge.daily_limit`                | 429    | The member has sent 3 nudges today (India time)                                                |
| `appeal.already_made`              | 409    | The member has already appealed this moderation action (once per action)                       |
| `ban_appeal.code_invalid`          | 422    | The ban-appeal code is wrong, used up or expired, or no ban stands on the number               |
| `ban_appeal.ticket_expired`        | 401    | The ban-appeal ticket is unknown or older than 30 minutes: ask for a new code                  |
| `replacement.candidate_busy`       | 409    | The candidate already lives in another stay                                                    |
| `replacement.closed`               | 409    | The request was filled or cancelled                                                            |
| `safety.contacts_required`         | 409    | Add a trusted contact first                                                                    |
| `safety.contacts_full`             | 409    | Already 3 trusted contacts                                                                     |
| `safety.session_over`              | 410    | The safety session or link has ended                                                           |
| `entitlement.required`             | 403    | Feature needs Move Pass/boost                                                                  |
| `payment.provider_error`           | 502    | Razorpay error                                                                                 |
| `payment.not_available`            | 409    | The product is not priced or not on sale                                                       |
| `payment.purchase_invalid`         | 422    | A Google Play purchase could not be confirmed (unknown token, wrong member or order, replay)    |
| `idempotency.key_reused`           | 409    | Same key, different request                                                                    |
| `limit_exceeded`                   | 409    | Max items reached (areas, contacts, photos)                                                    |
| `rate_limited`                     | 429    | Generic rate limit                                                                             |
| `validation.failed`                | 422    | Input validation errors (`errors[]`)                                                           |
| `not_found`                        | 404    | Not found or not visible                                                                       |
| `conflict`                         | 409    | Generic state conflict                                                                         |
| `internal`                         | 500    | Unexpected error                                                                               |
| `bad_request`                      | 400    | Body is not valid JSON                                                                         |
| `precondition.failed`              | 412    | `If-Match` does not match the current version (§6.2)                                           |
| `payload_too_large`                | 413    | Body over 100 KB                                                                               |
| `unsupported_media_type`           | 415    | Not `application/json`                                                                         |
| `upstream.unavailable`             | 503    | A dependency or a founder-published input (e.g. the legal versions) is missing                 |
