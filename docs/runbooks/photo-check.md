# Automatic photo check: Google Cloud Vision (T16.3)

Every member photo (profile, listing, chat, move-in) can be checked before it is kept. Explicit photos
are refused, and a profile photo that shows a face is approved at once. How to add settings:
[vendor-setup.md](vendor-setup.md).

No AWS account is needed for Flatrimony (founder, 28 Dec 2026): Vision replaced AWS Rekognition, and
the AWS selfie check was removed.

## Set up

1. The Google Cloud project needs **billing** and a budget alert, as for the rest of the app.
2. Terraform enables the API (`vision.googleapis.com`).
3. Set `IMAGE_MODERATION_PROVIDER=google` in `api_env`.

There is no key: the API signs in as its own Cloud Run service account. For the same reason it does not
work on a laptop, where the `mock` provider stands in.

## Check

1. On staging, add a first profile photo that shows a face: it is approved within seconds.
2. Add a first profile photo of a room: it waits for a moderator.
3. If photos stay "being checked", look for `image moderation unavailable` in the API's logs: it gives
   Google's status. 403 means the API is not enabled or the service account may not call it (Google's
   docs name no role for photos sent in the request itself; confirm on this first run).

## What it decides

| Google's answer | Result |
| --- | --- |
| `adult` is `LIKELY` or `VERY_LIKELY` | Refused (`explicit_content`) |
| `adult` is lower, a face at 0.8 or more | Accepted; a profile photo is approved |
| `adult` is lower, no clear face | Accepted; a first profile photo waits for a moderator |
| No answer, or `UNKNOWN` | Not let through: tried again, or the member is asked to send it again |

Swimwear and similar (`racy`) are not refused; a moderator sees reported photos. The 0.8 is a starting
point (`apps/api/src/lib/image-moderation-google.ts`): adjust it after the first weeks.

## Privacy

Photos are sent in the request and Google keeps them in memory only, does not store them and does not
train on them ([data usage](https://docs.cloud.google.com/vision/docs/data-usage), read 28 Dec 2026).
Vision offers no India location (only `us` and `eu` can be chosen), so a photo **may be checked outside
India**; the privacy policy's list of service providers says so.

## Cost

Each photo uses two units, one per check. Each check has 1,000 free units **every month**, so about
1,000 photos a month are free; after that USD 1.50 per 1,000 units, about USD 3 per 1,000 photos
([pricing](https://cloud.google.com/vision/pricing), read 28 Dec 2026).
