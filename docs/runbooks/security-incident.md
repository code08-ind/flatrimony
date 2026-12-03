# Security incident response

What to do when personal data may have leaked, an account or a key is compromised, or the service
is being abused at scale (spec §7.6; docs/03 §14). Short on purpose: in an incident, follow the
steps; improve the runbook afterwards.

**Not legal advice.** The reporting duties (CERT-In for cyber incidents, the Data Protection Board
and affected members under DPDP) and their deadlines must be confirmed with a lawyer before launch
(T6.11, risk R10). Until then, treat every deadline as short: hours, not days.

## Roles

| Role | Who | Does |
| --- | --- | --- |
| Incident lead | The founder (until there is a team) | Decides severity, who is told and when; owns the timeline |
| Responder | Whoever is on call (today: the founder or the developer) | Contains, investigates, fixes |
| Legal | The company's lawyer | Confirms reporting duties and wording |

Contact details live in the founder's password manager, not in this repository.

## Severity

| Level | Examples |
| --- | --- |
| Sev-1 | Personal data exposed (identity, phone numbers, addresses, chats, live location); a service-role key, signing key or field encryption key leaked; an admin account taken over |
| Sev-2 | A member's account taken over; abuse at scale (scraping, OTP pumping, brokers) that controls do not stop |
| Sev-3 | A vulnerability reported or found, not exploited |

## Steps

1. **Open a private log.** Time-stamped notes from now on: what was seen, by whom, what was done.
   Keep it out of public channels and out of GitHub issues.
2. **Contain.**
   - Leaked key: rotate it at once (Secret Manager, then redeploy). Supabase service-role or JWT
     keys: rotate in the dashboard; every session is signed out. Field encryption key: add a new
     key version (each stored value starts with its key's version byte, packages/field-crypto) and
     re-encrypt the columns with it (a one-off script).
   - Compromised account: revoke its sessions (`delete from auth.sessions where user_id = …`), pause
     or ban it (admin app, or SQL with an audit log entry).
   - Abuse: tighten the rate limit or block at Cloudflare.
   - A vulnerable release: roll back the Cloud Run revision (docs/03 §10).
3. **Preserve evidence.** Export the relevant `private.audit_log` rows and Cloud Logging entries
   before retention removes them. Do not delete anything to "clean up".
4. **Assess.** Which data, how many members, since when. Logs carry ids only, so join on ids in the
   database; never copy personal data into the incident log.
5. **Report.** With the lawyer: CERT-In, the Data Protection Board, and the affected members, in
   the confirmed deadlines. Member notices say what happened, what data, what we did, what they
   should do. No speculation, no numbers we have not verified.
6. **Fix and verify.** A test that would have caught it (pgTAP, integration or E2E), then the fix.
7. **Review within a week.** Timeline, cause, what to change; update this runbook and
   docs/runbooks/security-checklist.md.

## Reports from outside

Security reports arrive through GitHub private vulnerability reporting (`SECURITY.md`). Acknowledge
promptly, treat as Sev-3 until assessed, credit the reporter if they want it.
