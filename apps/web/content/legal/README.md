# Legal pages

`policies/<page>.<locale>.md` holds the text of the six legal pages: Terms, Privacy Policy, Community
Standards, Tenancy Guidelines, Refund Policy and Grievance Redressal, in English and Hindi. It was
written against Indian law and what the product actually does (docs/07 T0.15), and simplified on 18 Dec 2026 for an app run by the founder and the founder's sister as individuals (no company):

- the DPDP Act 2023 and Rules 2025;
- the IT Act 2000 and IT Rules 2021 (grievance officer and timelines);
- the Consumer Protection (E-Commerce) Rules 2020;
- the Registration Act 1908, and UP's tenancy law 2021.

It is plain-language text by the founder's choice, not legal advice. There is no lawyer review for now; revisit it if the app goes commercial.

`{{PLACEHOLDERS}}` mark details only the founder can give:

- the names of the two people who run the app, a postal address, a phone number and the support hours;
- the grievance officer's name and email;
- the Data Protection Board of India's website;
- how long banned-person fingerprints, audit logs and payment records are kept (the retention table in the Privacy Policy);
- the city whose courts have jurisdiction;
- the vendors not chosen yet (DigiLocker partner, SMS, email);
- the effective date and the policy version.

A page is published only once none remain (`apps/web/lib/legal.ts`); until then it says it is being
prepared. To preview the drafts locally: `LEGAL_PREVIEW=1 pnpm --filter @flatrimony/web dev`.

The text uses a small Markdown subset:

- headings (`#`, `##`, `###`);
- paragraphs (a line break inside one is kept);
- lists (`- `, one nested level with `  - `);
- tables;
- `**bold**`;
- `[links](/page)` (site links get the page's language).

Keep the English and Hindi files in step: the tests check that both have the same placeholders and
that no emergency number other than 112 appears.
