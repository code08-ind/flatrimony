# Requirements coverage: v1.0 (audit of 9 Dec 2026)

Every v1.0 requirement in docs/02-prd.md checked against what each app does today: the API (and
database), the Android app, the website and the admin app. Founder request: "I do not want any
functionality in mobile app, website and admin to be missed." This file lists what is missing and
what happens to each gap; docs/07 tracks the work.

The PRD says (§2): "The web app covers iPhone users at launch." The founder changed this on
9 Dec 2026: "We are not focusing on Iphone users for now", and on 16 Dec 2026 decided there will be
no iPhone app at all. Asked whether the website should then get the member features, the founder
answered (16 Dec 2026): "yes build web parity". So v1.0 launches on Android, and **the website
(`apps/web`, Next.js) gets the member app's features**, so iPhone and desktop members can use
Flatrimony in a browser. They are rebuilt as Next.js pages on the same API and shared code
(`@flatrimony/client`), not published from the Android app's web build: that build keeps the
session in browser storage, while the website keeps it in HttpOnly cookies (docs/05 §2).

## Missing in every app (P0 unless marked)

| Requirement | What is missing | Status |
| --- | --- | --- |
| FR-AUTH-04 Log out of this device or all devices | The Android app has **no sign-out button** (it signs out only after account deletion); no "sign out of all devices" anywhere | Done ([#107](https://github.com/code08-ind/flatrimony/pull/107)) |
| FR-AUTH-03 New device and phone change need OTP | Signing in on a new device already needs a code. **Changing the phone number** (a code to the old and the new number) does not exist | Done: a code to both numbers ([#112](https://github.com/code08-ind/flatrimony/pull/112)); since 28 Dec 2026 it is the email address, with a code to both; a lost old one is changed by an admin after support checks it is the member ([#114](https://github.com/code08-ind/flatrimony/pull/114)) |
| FR-AUTH-05 Language can be changed later | Chosen on the first screen; no way to change it afterwards in Profile | Done ([#108](https://github.com/code08-ind/flatrimony/pull/108)) |
| FR-BIO-09 Category-specific fields | Students' college name and course end date: the database has the columns, no screen asks for them | Done ([#109](https://github.com/code08-ind/flatrimony/pull/109)) |
| FR-PASS-01 Flatmate Passport (v1.0 part) | The API returns it (verified, badges, member since); the profile detail screen does not show it | Done ([#110](https://github.com/code08-ind/flatrimony/pull/110)), with every badge and the v1.1 parts reading "None yet" |
| FR-PRIV-04 (P1) Hide age, hide employer badge details | Pausing the profile exists; hiding age and badge details does not | Built: hide age ([#111](https://github.com/code08-ind/flatrimony/pull/111)); badges never name the employer, so nothing more to hide |
| FR-CHAT-09 (P1) Icebreakers and a house-rules quiz in chat | Not built | Done ([#113](https://github.com/code08-ind/flatrimony/pull/113)) |
| FR-VER-04 (P1: v1.0 if budget allows, else v1.1) Selfie liveness check | Built against a test provider (API, Android and the website, after DigiLocker); no real vendor | Off at launch and hidden in the apps (founder, 28 Dec 2026); works with the mock locally |
| FR-SAFE-05 (P1, v1.1) Suggested public meeting spots, "check in" | Check-in built (the meet-up card's "I'm here", from 30 minutes before to 3 hours after; the other member is told). Suggested spots need a places search near the flat | Check-in done; spots **Blocked** (maps key, T2.8) |
| FR-BIO-10 (P2) Shareable Flat Biodata card | Not built | Done (Android app): Profile → "Share my Flat Biodata" previews the card and opens the share sheet (`GET /v1/me/biodata-card.png`, docs/05; [#146](https://github.com/code08-ind/flatrimony/pull/146)) |
| FR-CHAT-10 (P2) Group chat for 3+ | Not built | Done (Android app): Ghar → "Home chat" for everyone living in a stay (`/stays/{stayId}/chat`, docs/05 §8.20; migration 0053) |
| FR-SAFE-06 (P1, v1.1) Live video tour in chat | Built against a test provider (API, Android and the website: offered when one of the two is relocating); the real vendor is not chosen | **Blocked** (founder: vendor); works with the mock locally |
| FR-DISC-01 Map view | List and deck exist; the map is built (T16.5): Android with a Maps key, website behind a flag; both hidden until the keys are set | Built, waits on the Maps keys (T2.8) |

## The website (member features, in progress)

The website has: the landing page and waitlist, sign-in, onboarding, the listing editor and My
Flat, work/college email confirmation, account deletion and the legal pages. The member app's
other features are being added area by area (founder, 16 Dec 2026: "yes build web parity"). Until
an area is on the website, the page says to use the Android app for that step.

| Area | Requirements | On the website |
| --- | --- | --- |
| Discover: deck, list, profile detail, Rishta report, like/pass, match | FR-DISC-01, 04–06, 08, 11, 12 | Done (`/discover`, `/profiles/{id}`): the deck with Pass and Like buttons and ← → keys, the list, rooms or people, locked women-only rooms, the empty deck with one-click fixes, the like limit, the Rishta report and Passport, a room's photos and walkthrough video, "It's a Rishta!", and Move Pass undo and super like. Verifying, editing the profile and chat say to use the Android app until those areas arrive |
| Rishtas: chat, receipts, warnings, report/block/unmatch | FR-CHAT-01–03, 06, 07 | Done (`/rishtas`, `/chat/{matchId}`): new Rishtas, chats with the last message, unread count and warning, upcoming meet-ups; messages with receipts, scam warnings, hidden contact details, photos, icebreakers; report (112 on safety reasons), block and unmatch. The website asks for new messages every 5 seconds (no Realtime: the browser holds no token) |
| Sharing numbers and the flat's address | FR-CHAT-03, FR-LST-06 | Done: share my number, the flat's address (asked and shared), showing a room in a person match, call and map links, copy buttons |
| Meet-ups and "Still interested?" | FR-MEET-01, 03 | Done (in the chat): plan a Pehli Mulaqat (day, time, public place or the flat), accept, decline or suggest another time, cancel, "I'm here" check-in, "Still interested?" (private) and Rishta pakka; the house-rules quiz at `/chat/{matchId}/house-rules`. Sharing live location from a meet-up waits for the safety area |
| Safety: trusted contacts, live location, SOS | FR-SAFE-01–03 | Done (`/profile/safety`, and on every member page): up to 3 trusted contacts; "Share live location" on a meet-up (asks first, then the browser's location while a Flatrimony page is open); the live banner with "I'm safe" and the link to send yourself; SOS by holding the button for 2 seconds or "Send SOS now", then who was alerted and "Call 112". The browser cannot share location with every page closed; the Android app keeps sharing while open |
| DigiLocker verification | FR-VER-01, 03, 07, 08 | Done (`/verify`): the gate and consent line, DigiLocker in a new tab, the result checked every 2 s and on returning to the tab, every outcome (name mismatch with the name fixed in place, under 18, identity in use, cancelled, expired), the attempt picked up again on reopening; linked from Profile, locked rooms, "It's a Rishta!" and the chat. The email badge page already existed |
| Profile: edit basics, habits, importance, scenarios, photos, areas, office | FR-BIO-01–06, 08 | Done (`/profile/biodata`, `/profile/edit/{part}`): the Flat Biodata editor with completion; basics (name, bio, languages, college and course end), budget and dates, office or college with the commute zone, areas, habits with the optional ones, importance, scenarios, photos (add, make main, remove) and pause; every save with If-Match |
| Notifications centre and settings | FR-NOTIF-02, 03 | Done (`/notifications`, `/notifications/settings`, `/notifications/appeal`): the unread count in the top bar (checked every minute), the centre (open one to mark it read and go to its page, mark all, older ones), the settings (categories, safety always on, quiet hours) and appealing a decision on the account once. The website sends no alerts of its own; the settings decide what reaches the phone |
| Privacy: data export, consents | FR-PRIV-01, 03 | Done (`/profile/privacy`): request a copy of your data and download it when ready, the optional permissions (marketing, analytics), the link to the deletion page, and changing the email address (a code to both addresses; `/api/email` asks Supabase Auth to send them, as the browser holds no session token) |
| Blocked members | FR-CHAT-06 | Done (`/profile/blocked`): who and since when, unblock after asking |
| Your reports | FR-NOTIF-01 | Done (`/profile/reports`, website and app): what was reported, why, when and where it stands; never who, nor what was done to them |
| Flatmate Passport and the shareable Flat Biodata card | FR-PASS-05, 06, FR-BIO-10 | Done (`/profile/passport`, `/profile/biodata-card`): what past flatmates confirmed and wrote, each flaggable as unfair or abusive; the card's preview, shared through the browser's share sheet where it can share pictures (phones), else downloaded |
| Move Pass, who liked you, listing boosts (v1.1) | FR-PAY-01–04 | Done (`/profile/move-pass`, `/likes`): the offer and purchases, the test checkout until Razorpay (**Blocked**, T14.3), how many liked you on Rishtas, who liked you with super-like notes, and a 7-day boost from My Flat |
| Your stay, reviews and replacement (v1.1) | FR-PASS-02–04, FR-REPL-01–03 | Done (`/profile/stay`, `/profile/review`, `/profile/replacement`): start a stay from the Rishta pakka chat, confirm, call off, move out now or on a later day (and change your mind), agree with the others to remove someone, answer a home that chose you, review flatmates (double-blind), find a replacement (finish its listing in the website's editor; approve or reject candidates) |
| Ghar (v1.1, v1.2) | FR-HOME-01–04, FR-MOVE-01–04, FR-CHAT-10 | Done (`/ghar`, in the navigation while living in a stay): chores, bills (pay a share with a UPI QR code or link; mark paid or received; your UPI ID), deposits, the house agreement, anonymous nudges, the home chat (report a message), and the move-in log (photos, sign, printable PDF) |

Order of work: Discover, Rishtas and chat with sharing, meet-ups and the house-rules quiz,
DigiLocker verification, profile editing, privacy and blocked members, notifications, safety, and
your stay and Ghar (all done); then Move Pass payments and "Who liked you". Features that need the phone itself stay
Android-only: the app lock (biometric or PIN), screenshot blocking, and live location while the
app is closed.

## Covered

All other v1.0 requirements have their API and Android screens, tested in the Android and
mobile-web E2E journeys 1–6; the admin requirements FR-ADM-01–07 are in the admin app (Cloudflare
Access and its second factor wait on the accounts, T6.3). Non-functional requirements are tracked
in docs/runbooks/security-checklist.md (NFR-SEC), T6.7 (NFR-PERF), T6.9–T6.10 (NFR-REL) and
docs/07.
