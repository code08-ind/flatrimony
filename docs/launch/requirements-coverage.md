# Requirements coverage: v1.0 (audit of 9 Dec 2026)

Every v1.0 requirement in docs/02-prd.md checked against what each app does today: the API (and
database), the Android app, the website and the admin app. Founder request: "I do not want any
functionality in mobile app, website and admin to be missed." This file lists what is missing and
what happens to each gap; docs/07 tracks the work.

The PRD says (§2): "The web app covers iPhone users at launch." The founder changed this on
9 Dec 2026: "We are not focusing on Iphone users for now". On 16 Dec 2026 the founder confirmed no iPhone app is planned. So v1.0 launches on Android; the
website keeps what it has (below) and the member app's other features stay Android-only until the
founder reopens iPhone support.

## Missing in every app (P0 unless marked)

| Requirement | What is missing | Status |
| --- | --- | --- |
| FR-AUTH-04 Log out of this device or all devices | The Android app has **no sign-out button** (it signs out only after account deletion); no "sign out of all devices" anywhere | Done ([#107](https://github.com/code08-ind/flatrimony/pull/107)) |
| FR-AUTH-03 New device and phone change need OTP | Signing in on a new device already needs a code. **Changing the phone number** (a code to the old and the new number) does not exist | Done: a code to both numbers ([#112](https://github.com/code08-ind/flatrimony/pull/112)); a lost old number is changed by an admin after support checks it is the member ([#114](https://github.com/code08-ind/flatrimony/pull/114)) |
| FR-AUTH-05 Language can be changed later | Chosen on the first screen; no way to change it afterwards in Profile | Done ([#108](https://github.com/code08-ind/flatrimony/pull/108)) |
| FR-BIO-09 Category-specific fields | Students' college name and course end date: the database has the columns, no screen asks for them | Done ([#109](https://github.com/code08-ind/flatrimony/pull/109)) |
| FR-PASS-01 Flatmate Passport (v1.0 part) | The API returns it (verified, badges, member since); the profile detail screen does not show it | Done ([#110](https://github.com/code08-ind/flatrimony/pull/110)), with every badge and the v1.1 parts reading "None yet" |
| FR-PRIV-04 (P1) Hide age, hide employer badge details | Pausing the profile exists; hiding age and badge details does not | Built: hide age ([#111](https://github.com/code08-ind/flatrimony/pull/111)); badges never name the employer, so nothing more to hide |
| FR-CHAT-09 (P1) Icebreakers and a house-rules quiz in chat | Not built | Done ([#113](https://github.com/code08-ind/flatrimony/pull/113)) |
| FR-VER-04 (P1: v1.0 if budget allows, else v1.1) Selfie liveness check | Not built; needs a liveness vendor | **Blocked** (founder: vendor) |
| FR-SAFE-05 (P1, v1.1) Suggested public meeting spots, "check in" | Check-in built (the meet-up card's "I'm here", from 30 minutes before to 3 hours after; the other member is told). Suggested spots need a places search near the flat | Check-in done; spots **Blocked** (maps key, T2.8) |
| FR-BIO-10 (P2) Shareable Flat Biodata card | Not built | Done (Android app): Profile → "Share my Flat Biodata" previews the card and opens the share sheet (`GET /v1/me/biodata-card.png`, docs/05; [#146](https://github.com/code08-ind/flatrimony/pull/146)) |
| FR-CHAT-10 (P2) Group chat for 3+ | Not built | Done (Android app): Ghar → "Home chat" for everyone living in a stay (`/stays/{stayId}/chat`, docs/05 §8.20; migration 0053) |
| FR-SAFE-06 (P1, v1.1) Live video tour in chat | Not built; needs a video-call vendor | **Blocked** (founder: vendor) |
| FR-DISC-01 Map view | List and deck exist; the map waits on the maps key (T2.8) | Blocked (vendor key) |

## The website (iPhone parity deferred)

The website has: the landing page and waitlist, sign-in, onboarding, the listing editor and My
Flat, work/college email confirmation, account deletion and the legal pages. **It does not have
the rest of the member app:**

| Area | Requirements | On the website (deferred) |
| --- | --- | --- |
| Discover: deck, list, profile detail, Rishta report, like/pass, match | FR-DISC-01, 04–06, 08, 11, 12 | Missing |
| Rishtas: chat, receipts, warnings, report/block/unmatch | FR-CHAT-01–03, 06, 07 | Missing |
| Sharing numbers and the flat's address | FR-CHAT-03, FR-LST-06 | Missing |
| Meet-ups and "Still interested?" | FR-MEET-01, 03 | Missing |
| Safety: trusted contacts, live location, SOS | FR-SAFE-01–03 | Missing (only the page trusted contacts open) |
| DigiLocker verification | FR-VER-01, 03, 07, 08 | Missing (email badge only) |
| Profile: edit basics, habits, importance, scenarios, photos, areas, office | FR-BIO-01–06, 08 | Onboarding only; no editing afterwards |
| Notifications centre and settings | FR-NOTIF-02, 03 | Missing |
| Privacy: data export, consents | FR-PRIV-01, 03 | Missing (deletion only) |
| Blocked members | FR-CHAT-06 | Missing |

Deferred by the founder (9 Dec 2026): not focusing on iPhone users for now. When iPhone support
comes back, the plan put forward was to publish the Android app's web build (Expo) for iPhone
browsers rather than rebuild each screen in Next.js.

## Covered

All other v1.0 requirements have their API and Android screens, tested in the Android and
mobile-web E2E journeys 1–6; the admin requirements FR-ADM-01–07 are in the admin app (Cloudflare
Access and its second factor wait on the accounts, T6.3). Non-functional requirements are tracked
in docs/runbooks/security-checklist.md (NFR-SEC), T6.7 (NFR-PERF), T6.9–T6.10 (NFR-REL) and
docs/07.
