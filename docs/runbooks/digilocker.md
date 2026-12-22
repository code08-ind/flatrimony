# DigiLocker through Message Central eKYCNow (T16.2)

Members prove their identity on DigiLocker's own consent page. We keep the name, date of birth and
gender; the address, photo and document are dropped unread. Only DigiLocker is used, never an Aadhaar
number or OTP. Code: `apps/api/src/modules/verification/messagecentral.ts`. How to add settings:
[vendor-setup.md](vendor-setup.md).

## Set up

1. Confirm the price per check and that an individual is accepted (lean launch plan, step 3).
2. Open an eKYCNow account. It is a separate product, with its own key and customer ID: do not reuse
   the SMS ones.
3. Copy the API key (Developers Guide → API Key), **without** the word `Bearer`, and the Customer ID
   (Settings).

| Setting | Where |
| --- | --- |
| `DIGILOCKER_PROVIDER=messagecentral` | API (`api_env`) |
| `MESSAGE_CENTRAL_EKYC_API_KEY`, `MESSAGE_CENTRAL_EKYC_CUSTOMER_ID` | Secrets (`api_secrets`) |
| `PUBLIC_API_URL` | API (`api_env`): its public address, without `/v1` |

DigiLocker sends the member back to `<PUBLIC_API_URL>/digilocker/return`. There is no webhook, so
`DIGILOCKER_WEBHOOK_SECRETS` is not needed with this provider.

## Check in the sandbox before launch

Their public page has no example responses, so these are assumptions until a real check has run:

- the names of the fields in the answers (read tolerantly, in one place);
- how long the consent link lasts (we assume 10 minutes);
- whether a stable DigiLocker user ID comes back. Without one, "one account per person" and bans use
  a fingerprint of name, date of birth and gender, so two people who share all three would clash.
  There is no admin action to release such a clash yet (docs/05 §8.4).

Then, on staging: verify one account from start to finish, refuse consent once, let one link expire,
and try the same identity on a second account (it must be refused).
