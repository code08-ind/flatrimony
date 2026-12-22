# Google Play: listing, data safety, content rating (T7.1)

Drafts for the Play Console, written from what the app does today (the code, migrations 0001–0033
and `apps/mobile/app.config.ts`), not from the designs. **Status: Blocked** on the Play developer
account (T0.8, E5 in docs/07), the published legal pages (T6.11, E8) and the domain (T0.3, E1).
Before submitting, check every answer again against the build being submitted: a new SDK or
permission changes them.

Nothing here is legal advice; the data safety answers go to the lawyer with the Privacy Policy
(T0.10).

## 1. Store listing

| Field              | Draft                                                | Limit    |
| ------------------ | ---------------------------------------------------- | -------- |
| App name           | Flatrimony                                           | 30       |
| Category           | House & Home                                         | —        |
| Tags               | Flatmates, Rooms, Rentals                            | up to 5  |
| Contact email      | **Founder to give** (the support address, S2/T0.15)  | —        |
| Website            | `https://<domain>` once T0.3 is done                 | —        |
| Privacy Policy URL | `https://<domain>/en/privacy` once published (T6.11) | required |

### English

**Short description** (78 of 80 characters)

> Verified flatmates in Delhi NCR, matched on budget, commute and daily habits.

**Full description**

> Know how they live before you sign.
>
> Flatrimony helps you find a flatmate or a room in Delhi NCR with people who are verified and
> who live the way you do. Flatmates, not dating.
>
> VERIFIED PEOPLE
> • Every member verifies their identity with DigiLocker before they can chat.
> • Add a work or college email badge if you like.
> • No brokers and no landlords: only people who live in the flat, or want to.
>
> MATCHED ON WHAT MATTERS
> • Budget, move-in date and the areas you want.
> • Your commute: see how long the trip from each flat to your office or college takes.
> • Daily habits: sleep, cleaning, food, guests, smoking, pets, working from home.
> • Your Rishta report shows where you agree and where you differ.
>
> REAL ROOMS
> • Room videos are recorded in the app, so you see the real flat, not stock photos.
> • All-in monthly cost, including maintenance and bills, before you visit.
> • The exact address is shared only when both of you agree.
>
> SAFER VISITS (PEHLI MULAQAT)
> • Plan your first meeting in the app.
> • Share your live location with up to 3 trusted contacts during a visit.
> • Send an SOS to them if you need help. In an emergency, call 112.
>
> WOMEN-ONLY SPACES
> • Women-only rooms are visible only to DigiLocker-verified women.
>
> YOU ARE IN CONTROL
> • Your number stays hidden until you both choose to share it.
> • Report or block anyone, any time.
> • Download your data or delete your account from the app.
>
> Available in English and हिन्दी. Delhi NCR only for now.

Checked against the founder rules: DigiLocker only (no Aadhaar), no landlords or brokers, 112 as
the only emergency number, no numbers or claims about users, prices or results.

### Hindi (agent draft: fluent review needed, T0.12)

**Short description**

> दिल्ली NCR में वेरिफ़ाइड फ़्लैटमेट्स — बजट, कम्यूट और रोज़ की आदतों के आधार पर मैच।

**Full description**

> साइन करने से पहले जानें, वे कैसे रहते हैं।
>
> Flatrimony दिल्ली NCR में ऐसे फ़्लैटमेट या कमरा ढूँढने में मदद करता है, जिनकी पहचान
> वेरिफ़ाइड हो और जो आपकी तरह रहते हों। फ़्लैटमेट्स, डेटिंग नहीं।
>
> वेरिफ़ाइड लोग
> • हर सदस्य चैट से पहले DigiLocker से अपनी पहचान वेरिफ़ाई करता है।
> • चाहें तो ऑफ़िस या कॉलेज ईमेल का बैज जोड़ें।
> • न ब्रोकर, न मकान-मालिक: सिर्फ़ वे लोग जो फ़्लैट में रहते हैं या रहना चाहते हैं।
>
> जो मायने रखता है, उस पर मैच
> • बजट, शिफ़्ट होने की तारीख़ और आपके पसंदीदा इलाक़े।
> • आपका कम्यूट: हर फ़्लैट से आपके ऑफ़िस या कॉलेज तक कितना समय लगता है।
> • रोज़ की आदतें: सोना, सफ़ाई, खाना, मेहमान, स्मोकिंग, पालतू जानवर, घर से काम।
> • आपकी रिश्ता रिपोर्ट दिखाती है कि आप कहाँ सहमत हैं और कहाँ अलग।
>
> असली कमरे
> • कमरे के वीडियो ऐप में ही रिकॉर्ड होते हैं, ताकि आप असली फ़्लैट देखें, स्टॉक फ़ोटो नहीं।
> • विज़िट से पहले ही पूरा मासिक ख़र्च, मेंटेनेंस और बिल समेत।
> • सही पता तभी शेयर होता है जब आप दोनों राज़ी हों।
>
> सुरक्षित विज़िट (पहली मुलाक़ात)
> • पहली मुलाक़ात ऐप में प्लान करें।
> • विज़िट के दौरान 3 भरोसेमंद संपर्कों के साथ अपनी लाइव लोकेशन शेयर करें।
> • ज़रूरत हो तो उन्हें SOS भेजें। आपात स्थिति में 112 पर कॉल करें।
>
> केवल महिलाओं के लिए स्थान
> • केवल महिलाओं के लिए कमरे सिर्फ़ DigiLocker-वेरिफ़ाइड महिलाओं को ही दिखते हैं।
>
> नियंत्रण आपके हाथ में
> • जब तक आप दोनों शेयर करना न चुनें, आपका नंबर छिपा रहता है।
> • किसी को भी, कभी भी रिपोर्ट या ब्लॉक करें।
> • ऐप से अपना डेटा डाउनलोड करें या अकाउंट डिलीट करें।
>
> English और हिन्दी में उपलब्ध। अभी सिर्फ़ दिल्ली NCR में।

### Graphics

| Asset             | Spec (Play)                      | Source                                                                                                                                                                                                                          | Status                                     |
| ----------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| App icon          | 512 × 512 PNG, 32-bit            | Design system (docs/design-system)                                                                                                                                                                                              | To export                                  |
| Feature graphic   | 1024 × 500 JPG or PNG            | From the landing hero (W01), no stock photo of a person (docs/09 #5)                                                                                                                                                            | To make                                    |
| Phone screenshots | 2–8, 9:16, each side 320–3840 px | From a production-like build with **synthetic test members** (never real people): welcome, Discover card, Rishta report, listing with video, chat with the safety bubble, Pehli Mulaqat sharing, verification, privacy settings | Blocked: needs an EAS build (Expo account) |

## 2. Data safety form

Play's definitions: "collected" means sent off the device; "shared" means given to a third party.
Service providers that process data for Flatrimony (Supabase, Google Cloud, Cloudflare R2, the SMS
and email vendors, the DigiLocker provider) are **not** sharing; neither is anything the member
sends on purpose (a chat message, location sent to their own trusted contacts).

**Overview answers**

| Question                                                           | Answer | Why                                                                                                                                                                                                  |
| ------------------------------------------------------------------ | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Does the app collect or share any of the required user data types? | Yes    | See below                                                                                                                                                                                            |
| Is all collected data encrypted in transit?                        | Yes    | HTTPS only; plain HTTP exists only in local test builds (`app.config.ts`)                                                                                                                            |
| Can users ask for their data to be deleted?                        | Yes    | Profile → Privacy → Delete account in the app, or on the web at `https://<domain>/en/delete-account` (`/hi/…` in Hindi): a fresh phone code, then a confirmation (FR-PRIV-02; purged within 30 days) |
| Shared with third parties?                                         | No     | Only service providers; product analytics (PostHog) are built but off: before setting `POSTHOG_KEY`, declare App activity → App interactions here (collected, optional, for analytics; linked to a user ID). Crash reports (Sentry) are in the app but off: before setting `EXPO_PUBLIC_SENTRY_DSN`, declare crash logs and diagnostics here (collected, not shared, not linked to the person)                                                             |

**Data types**

| Play category → type                                                             | Collected | Optional?         | Purposes                                                             | What it is in Flatrimony                                                                                                                                                                            |
| -------------------------------------------------------------------------------- | --------- | ----------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Location → Precise location                                                      | Yes       | Optional          | App functionality                                                    | Device location while the member shares it during a visit or sends an SOS (foreground only; deleted when the session ends). Commute anchors and areas are chosen on a map, not read from the device |
| Personal info → Name                                                             | Yes       | Required          | App functionality, Account management                                | Display name; the name verified by DigiLocker (stored encrypted, never shown to others)                                                                                                             |
| Personal info → Email address                                                    | Yes       | Optional          | App functionality                                                    | Work or college email, for a badge (only a hash and the domain are kept)                                                                                                                            |
| Personal info → Phone number                                                     | Yes       | Required          | Account management, App functionality, Fraud prevention and security | Sign-in number (kept as a hash outside Supabase Auth); trusted contacts' numbers the member adds (encrypted)                                                                                        |
| Personal info → Other info                                                       | Yes       | Required          | App functionality, Fraud prevention and security                     | Date of birth (18+ check) and gender from DigiLocker (women-only spaces); a hash of the DigiLocker id (one account per person, bans)                                                                |
| Photos and videos → Photos                                                       | Yes       | Optional          | App functionality                                                    | Profile and listing photos                                                                                                                                                                          |
| Photos and videos → Videos                                                       | Yes       | Optional          | App functionality, Fraud prevention and security                     | Listing walkthroughs recorded in the app (no sound)                                                                                                                                                 |
| Messages → Other in-app messages                                                 | Yes       | Required for chat | App functionality, Fraud prevention and security                     | Chat messages (deleted 12 months after a match closes, 90 days after unmatching)                                                                                                                    |
| App activity → App interactions                                                  | Yes       | Required          | App functionality                                                    | Likes, passes, matches, meet-ups                                                                                                                                                                    |
| App activity → Other user-generated content                                      | Yes       | Optional          | App functionality                                                    | Bio, listing text, reports, appeals                                                                                                                                                                 |
| App activity → Other actions                                                     | Yes       | Required          | App functionality                                                    | Budget, move-in dates, habits, scenario answers, preferred areas                                                                                                                                    |
| Device or other IDs                                                              | Yes       | Required          | App functionality, Fraud prevention and security                     | Installation id (hashed), push token, Play Integrity verdict                                                                                                                                        |
| Financial info                                                                   | No        | —                 | —                                                                    | No payments in v1.0 (Move Pass is v1.1: update the form then)                                                                                                                                       |
| Audio, Contacts, Calendar, Files, Health, Web browsing, App info and performance | No        | —                 | —                                                                    | No microphone, no contact list upload, no crash or diagnostics SDK yet                                                                                                                              |

## 3. Content rating (IARC questionnaire)

| Question area                                  | Answer                                                                                               |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Category                                       | Social / communication (members chat with each other)                                                |
| Violence, sexuality, language, drugs, gambling | None in the app's own content                                                                        |
| Users can interact or exchange content         | Yes: chat, photos, listing videos                                                                    |
| Shares the user's location with other users    | Yes, only with trusted contacts the member chooses, during a safety session (not with other members) |
| Digital purchases                              | No (v1.0)                                                                                            |
| Unrestricted internet access                   | No                                                                                                   |

**Target audience:** 18 and over only (the app checks the age from DigiLocker; under-18s cannot
sign up). Not designed for children; not in the Families programme.

## 4. Other Play declarations

| Declaration                      | Answer                                                                                                                                                                   |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| User-generated content           | Members can report and block from every profile, listing and chat; reports are reviewed (safety reports within 2 hours, 9 AM–11 PM IST); see Community Standards (T6.11) |
| Permissions                      | Camera (walkthrough recording), location while in use (safety sharing), notifications. No microphone, no storage, no background location, no contacts                    |
| Account deletion                 | In the app, and on the web at `/en/delete-account`                                                                                                                       |
| Government ID                    | DigiLocker through a licensed provider, with explicit consent (PRD §13)                                                                                                  |
| Ads                              | None                                                                                                                                                                     |
| News, health, financial features | None                                                                                                                                                                     |
| App access for review            | Two review accounts (section 6)                                                                                                                                          |

## 5. Gaps before submitting

- The Privacy Policy URL, support email and website (T6.11, S2, T0.3).
- Screenshots and the feature graphic from a real build.
- Fluent review of the Hindi listing (T0.12).

## 6. App access: the review accounts

Play's reviewers need to reach every feature, but chat, numbers and meet-ups open only to
DigiLocker-verified members, which a reviewer cannot be. The founder chose (9 Dec 2026) two
**review accounts**: verified by an admin instead of DigiLocker, matched with each other, and walled
off from real members (migration 0035): neither sees real members in Discover, real members never
see them, and the database refuses any like or match across the wall.

**Setting them up (founder, once the production project exists; S10 in docs/07):**

1. In Supabase → Authentication → Providers → Phone, add two **test phone numbers** with a fixed
   code each (they never receive a text). Use numbers no real person has.
2. In the app, sign in with each test number and finish onboarding (for example "Play Reviewer A"
   and "Play Reviewer B").
3. In the admin app → Settings → **Play review accounts**, enter each test number with the gender
   to record. Each becomes verified, and the two are matched with a chat ready.

**Play Console → App content → App access → "All or some functionality is restricted":**

> Sign in with +91 &lt;test number A&gt;, code &lt;code A&gt;. A second account, +91 &lt;test number B&gt;,
> code &lt;code B&gt;, is already matched with the first: open Rishtas to chat, share numbers or plan a
> Pehli Mulaqat. Identity verification (DigiLocker) is done for these accounts; real members verify
> with DigiLocker in the app. The accounts see only each other, not real members.

Never mark a real member's number: the admin action refuses an account that verified with
DigiLocker. If Play changes reviewers' needs, review accounts can be removed by deleting the
accounts in the app.
