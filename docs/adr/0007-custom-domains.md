# ADR-0007: Custom domains for Cloud Run

| Field    | Value                            |
| -------- | -------------------------------- |
| Status   | Proposed                         |
| Date     | 15 Nov 2026                      |
| Deciders | Founder (Aryan Garg)             |
| Related  | `docs/03-technical-stack.md` §18 |

## Context

Cloud Run domain mapping options differ by region (docs/03 §4.3). The domain is `flatrimony.in`: the founder decided on 16 Dec 2026 to register the domain and social handles under the app's name (T0.3). How it reaches Cloud Run is still open below.

## Decision

**Not decided.** Options: (1) Cloudflare proxy in front of Cloud Run with a supported mapping method; (2) Firebase Hosting rewrites to Cloud Run (free tier); (3) a global external Application Load Balancer with serverless NEGs (fixed monthly cost, adds Cloud Armor and IAP). Until decided, staging uses default `run.app` URLs.

## Consequences

Decision needed from the founder after name clearance; cost of option 3 must be checked against the ₹5,000/month budget.

## Alternatives considered

See options above.
