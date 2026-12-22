# Message files

- `en.json` and `hi.json` must have identical keys and identical ICU placeholders (enforced by tests).
- Hindi strings come from `docs/06-ui-ux-design-standards.md` §11.1 and the Hindi Stitch exports in `docs/designs/`.
  Strings not taken from those sources (for example `state.*`, `safety.emergencyNumber`, `money.*`) are agent drafts.
- **All Hindi copy is pending review by a fluent Hindi speaker (founder task T0.12) before launch.**
- No string concatenation: full sentences with ICU placeholders.
- Tab labels `tabs.discover|rishtas|myFlat|profile` (Hindi) come from the Android Hindi exports; `tabs.saved` and `state.comingSoon` in Hindi are agent drafts.
- T2.4 auth screens: Hindi for welcome/phone/OTP copy comes from the Android Hindi exports (M01–M03); `auth.phone.invalid`, `auth.phone.clear`, `auth.otp.codeLabel`, `auth.otp.tooManyAttempts`, `auth.otp.resent`, `auth.errors.*`, `common.*` are agent drafts. `legal.consent` uses rich-text tags `<terms>`/`<privacy>` for links.
- T3.7 walkthrough recorder: all `listing.video.*` Hindi strings are agent drafts.
- T3.9 listing editor and My Flat: all `listing.editor.*` and `listing.myFlat.*` Hindi strings are agent drafts.
- T3.10 listing expiry: `notifications.listing.*` Hindi strings are agent drafts (`expiring` follows docs/05 §10, "Is your room still available?").
- T3.9b web listing editor: `listing.editor.video.handover.badge|title|body|note` Hindi come from the Hindi web export (`docs/designs/web/hi/listing_stepper_video_handover`); the other new `listing.editor.*` Hindi strings are agent drafts.
- T0.4 landing page and waitlist: some `landing.*` Hindi started from the Hindi web export (`docs/designs/web/hi/landing_page_waitlist`), corrected where it was wrong or said something else (review, T0.4); treat all of `landing.*` Hindi as agent drafts. The strings not from the export (`landing.nav.why`, `landing.trust.label`, `landing.sample.label|example|sleepThem`, `landing.vs.sleepThem|note`, `landing.steps.lead|chatTitle|chatBody`, `landing.why.videoBody|brokersTitle|brokersBody|commuteTitle|commuteBody`, `landing.form.title|lead|areaChoose|areaOther|budgetChoose|budgets.*|contactInvalid|personaRequired|sending|successTitle|successBody|rateLimited|failed|website`, `landing.footer.*`) is agent drafts.
- Web account deletion page (T7.1): all `web.deleteAccount.*` Hindi strings are agent drafts.
- Google Play Billing (T16.8): `movePass.playPrice|playPending|playUnavailable` Hindi strings are agent drafts.
- T16.3 selfie check page (`liveness.*`): all Hindi strings are agent drafts.
