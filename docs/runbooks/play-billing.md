# Payments in the Android app: Google Play Billing (T16.8)

The app opens Play's own checkout, then the API checks the purchase with Google before granting it.
How to add settings: [vendor-setup.md](vendor-setup.md).

## Set up

1. Open the Play developer account and create the app with the package `in.flatrimony.app`. The
   package cannot change later.
2. Upload a build to the internal testing track, so that products can be created. It must be a
   build that includes billing (any build made after T16.8).
3. Create two **one-time products** with these exact IDs, set their prices and activate them:
   - `move_pass_30d`
   - `listing_boost_7d`

   Other IDs work if `PLAY_SKU_MOVE_PASS_30D` and `PLAY_SKU_LISTING_BOOST_7D` name them.
4. Set a price for both in the admin app as well: the API sells nothing without one. Members see
   Play's price.
5. Let the API read purchases:
   - enable the **Google Play Android Developer API** in the Google Cloud project;
   - in Play Console → Users and permissions, invite the API's service account email with "View
     financial data, orders, and cancellation survey responses" and "Manage orders and
     subscriptions".
     Guide: https://developers.google.com/android-publisher/getting_started
   - invite the **worker's** service account email with the same two permissions: it reads the
     refunds.

   On Cloud Run the API uses its own service account, so **no key file is needed**. Use
   `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` (a secret, in `api_secrets`) only if that is not possible.

| Setting | Where |
| --- | --- |
| `PLAY_BILLING_PROVIDER=google` | API (`api_env`); Terraform gives it to the worker too |
| `GOOGLE_PLAY_PACKAGE_NAME=in.flatrimony.app` | API (`api_env`); Terraform gives it to the worker too |

Staging builds have their own package (`in.flatrimony.app.staging`). Play treats that as a different
app, so testing on staging needs a second Play app with the same two products.

## Check

1. Add your account under Play Console → License testing, and install from the internal track (a
   build installed any other way cannot buy).
2. Buy a Move Pass: it turns active in the app.
3. Buy it again after it was granted: Play allows it, because the first purchase was consumed.
4. Turn the network off right after paying, then open the Move Pass screen again: the purchase is
   finished then.

5. Refund the test purchase in Play Console with "Remove entitlement" ticked: the pass ends within a
   few minutes of Google listing the refund. This has not been tried against the real Google yet. If
   nothing happens, look for `payments.play-refunds` in the worker's logs: it gives Google's status.

## Refunds

Refund a purchase made in the app in Play Console, not in the admin app. The worker asks Google every
5 minutes for payments it took back in the last 29 days and ends the pass or boost each one paid for
(docs/05 §8.19).

## Play Integrity (walkthrough videos, T3.6)

The API accepts a walkthrough video only when Google confirms that it was sent by our app, installed
from Google Play, on a genuine phone. This is separate from payments: either can be on without the
other.

1. In Play Console, open the app → **Protected with Play** → Play Integrity API → **Get started** →
   **Link Cloud project**, and choose the project the API runs in. Linking also enables the **Play
   Integrity API** there; check that it is enabled in Google Cloud → APIs and services.
   Guide: https://developer.android.com/google/play/integrity/setup
2. The API signs in as for Play Billing (its own service account on Cloud Run, or
   `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`). Google asks for a service account that belongs to the linked
   project, and its guide names no role to grant.
3. Set the values below. The app's value is fixed when the app is built, so make a new build.

| Setting | Where |
| --- | --- |
| `PLAY_INTEGRITY_PROVIDER=google` | API |
| `GOOGLE_PLAY_PACKAGE_NAME=in.flatrimony.app` | API (the same setting as for payments) |
| `EXPO_PUBLIC_PLAY_INTEGRITY_CLOUD_PROJECT` | App build: the linked project's **number**, not its id. Public, not a secret |

A production app built without the last one does not offer the video recorder. A build that has it
needs an API on `google`: the `mock` provider refuses real tokens. Staging needs its own Play app
here too.

**Check:** install from the internal testing track, record a walkthrough and see it on the listing. The
same build installed any other way must be refused. No real token has been checked yet, so do this
before launch. If the app says the check is unavailable, look for `integrity check unavailable` in the
API's logs: it gives Google's status.

Google's default limit is 10,000 checks a day for each Cloud project.
