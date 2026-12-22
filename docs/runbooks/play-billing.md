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

   On Cloud Run the API uses its own service account, so **no key file is needed**. Use
   `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` (a secret, in `api_secrets`) only if that is not possible.

| Setting | Where |
| --- | --- |
| `PLAY_BILLING_PROVIDER=google` | API (`api_env`) |
| `GOOGLE_PLAY_PACKAGE_NAME=in.flatrimony.app` | API (`api_env`) |

Staging builds have their own package (`in.flatrimony.app.staging`). Play treats that as a different
app, so testing on staging needs a second Play app with the same two products.

## Check

1. Add your account under Play Console → License testing, and install from the internal track (a
   build installed any other way cannot buy).
2. Buy a Move Pass: it turns active in the app.
3. Buy it again after it was granted: Play allows it, because the first purchase was consumed.
4. Turn the network off right after paying, then open the Move Pass screen again: the purchase is
   finished then.

**Not built:** refunds made in Play Console do not reach us, so the pass stays active. End it by hand
until this exists (docs/05 §8.19).
