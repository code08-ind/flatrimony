# Lean launch plan (founder decisions, 19 Dec 2026)

Flatrimony's first year is planned for about **100 members**, run by the founder and the founder's
sister as a personal project (no company; income declared under personal income tax, T0.9). The
rule for every choice: free tiers everywhere, and pay only for what a law or an app store requires.

Prices come from web research on 19 Dec 2026 (vendor pricing pages where they loaded, otherwise
third-party pages or search summaries). Several vendors quote only through sales and some sources
disagreed, so **confirm each price at sign-up**. Rupee figures use about ₹88 to the US dollar and
exclude GST unless stated. Nothing here is tax or legal advice.

## 1. Choices and year-one cost (about 100 members)

| Area | Choice | Cost a year | Notes |
| --- | --- | --- | --- |
| Sign-in codes | WhatsApp authentication messages through Meta's Cloud API; SMS fallback through Message Central VerifyNow (sends under its own DLT registration) | ~₹160 | No DLT registration of our own. About ₹0.115 per WhatsApp code (Meta rate card from 1 Oct 2026); fallback SMS about ₹0.10–0.20. Safety texts (trusted contacts, SOS) use the same route. |
| Identity (DigiLocker only) | Message Central eKYCNow | ₹250–1,000 | ₹2.49 per check on its pricing page; another of its pages says ₹10. Confirm before signing up. Setu (₹4) is the fallback. |
| Selfie liveness and face match | None at launch (28 Dec 2026; was AWS Rekognition) | ₹0 | Optional in the PRD (P1); DigiLocker verifies identity. |
| Live video tours | 100ms | ₹0 | 10,000 free participant-minutes a month. Daily.co is the equal alternative. |
| Photo moderation | Google Cloud Vision (28 Dec 2026; was AWS Rekognition) | ₹0 | 1,000 free uses of each check every month, about 1,000 photos; then about $3 per 1,000 photos. No extra account. |
| Maps and place search | Google Maps Platform, India pricing | ₹0 | Far inside the free monthly caps; place autocomplete is free when the session ends in a place-details call. |
| Database, sign-in, storage | Supabase free plan: one live project and one staging project | ₹0 | Free projects pause after a week without activity and have no daily backups. Move the live project to Pro ($25 a month, ~₹26,400 a year) once real members depend on the data. |
| API, worker, website | Google Cloud Run free monthly allowance, live and staging | ~₹0 | Check the small charges for container storage, secrets and schedulers; budget alerts catch anything else. |
| Email (work and college email links) | Resend free tier | ₹0 | Needs the domain's DNS records. |
| Domain | flatrimony.in | ~₹700–1,000 | Already used in the code, the legal pages and emails. |
| WhatsApp number | A SIM or number not already on WhatsApp | ~₹100–300 | One number per app. |
| Google Play developer account | One-time | ~₹2,200 ($25) | Needed to publish the Android app. |
| **Total** | | **~₹3,500–5,000** | |
| Payments | Razorpay on the website; Google Play Billing in the Android app | A share of each sale | Section 2. |

At this size that is about ₹35–50 per member in year one, mostly the one-time Play account and the
domain. Usage costs are about ₹6–14 per member a year.

## 2. Payments

- **Website: Razorpay**, opened as an individual (unregistered) account with PAN and a bank
  account; about 2.4% per sale including GST on the fee; UPI included. Razorpay is not a merchant of
  record, so Flatrimony is the seller. Sources say GST registration is needed only above ₹20 lakh of
  sales a year; check with a chartered accountant before getting near it.
- **Android app: Google Play Billing**, 15% per sale. Play requires its billing for digital features
  unlocked inside the app (Move Pass, listing boosts). Razorpay inside the app is allowed only through
  India's alternative-billing programme (Google still takes 11%, plus PCI DSS certification and
  reporting every sale within 24 hours), which is not worth it at this size.
- **Buy on the website, use in the app:** a Move Pass belongs to the account, so one bought on the
  website already works in the Android app. The app must not link or point to the website checkout
  (check the live Play policy); the website, emails and social posts can.
- **Not usable:** Paddle and Dodo Payments prohibit dating and matchmaking apps by name, and Polar,
  Lemon Squeezy and Stripe Managed Payments rely on Stripe, which lists dating and matchmaking as
  prohibited in India. Super likes and "see who liked you" read as dating features to their reviewers.
- Prices are still the founder's decision (OQ-05), set in the admin app.

## 3. Order of work

### Step 1: real vendor connections (no accounts needed)

Each replaces a test provider and stays switchable, so the mocks keep working locally and in CI; a
mock is still refused in production.

1. WhatsApp OTP (Meta Cloud API) with the Message Central SMS fallback, in the Send SMS hook and the
   safety texts.
2. DigiLocker through Message Central.
3. Google Cloud Vision: photo moderation (replaced AWS Rekognition on 28 Dec 2026).
4. 100ms for video tours.
5. Google Maps: check the place-search connection and add the map view keys.
6. Resend for verification emails.
7. Razorpay checkout and webhook on the website.
8. Google Play Billing in the Android app, with the API verifying each purchase.

Items 1–8 do not depend on each other. Each gets tests and a review, and merges when CI is green.

### Step 2: live and staging setup (code only)

- Terraform and the deploy pipeline: two Supabase free projects (live and staging) and Cloud Run's
  free allowance for both; budget alerts on every account that has a card.
- flatrimony.in for the website, the API and email.

### Step 3: the founder's accounts (cheapest checks first)

1. Before paying anything, confirm in writing:
   - **Razorpay:** an individual account can sell Move Pass (describe it as flatmate and roommate
     finding).
   - **Meta:** an individual can run a WhatsApp Business account. If not, Firebase Phone Auth (about
     ₹6 per code, first 10 a day free) becomes the main route, about ₹7,800 a year at 100 members.
   - **Message Central:** the DigiLocker price per check, and that it accepts an individual.
2. Free accounts: Message Central, 100ms, Resend, Google Cloud (with Maps), two Supabase
   projects.
3. Paid: the domain, the WhatsApp number, the Google Play developer account.

### Step 4: connect and launch

- Add each key as it arrives, on staging first, then run CI, the website E2E tests and the nightly
  Android E2E.
- Fill the legal-page placeholders (the founder's details, left for the end).
- Google Play closed testing (check the current rule for new personal developer accounts: a set
  number of testers for a set time before production), then launch.

## 4. Keeping costs low as Flatrimony grows

- **Maps:** website map views are what cost money; map views in the Android app's native map are
  listed as free. Keep the map mainly in the app.
- **Photo moderation:** above about 1,000 photos a month, check profile and listing photos only, not every
  chat photo, which cuts that cost by about two-thirds.
- **Database:** move the live Supabase project to Pro when members depend on it and daily backups
  matter.
- **More apps later:** on Supabase Pro the $25 plan fee covers the organisation and its first
  project; each further project adds about $10 a month (~₹10,500 a year) on the smallest server. Two
  free projects suit apps still being built. WhatsApp codes need no registration per app, only one
  number each.

## 5. Reference: costs at larger sizes

Year-one estimates from the same research, before payments, at 500 / 2,000 / 10,000 new sign-ups a
month: about ₹45–55k / ₹1.6–4L / ₹11–30L a year. Maps is the largest item at the larger sizes, then
photo moderation.
