# AWS Rekognition: photo check and selfie check (T16.3)

Rekognition does three jobs. All use region **ap-south-1 (Mumbai)**, which offers image analysis
and Face Liveness (AWS "Amazon Rekognition endpoints and quotas").

| Job | Where it runs | Calls |
| --- | --- | --- |
| Photo moderation (`IMAGE_MODERATION_PROVIDER=aws`) | API, after each photo is re-encoded | `DetectModerationLabels`, `DetectFaces` (image bytes, not S3) |
| Selfie liveness (`LIVENESS_PROVIDER=aws`) | API creates the session; the website page `/{locale}/liveness/{sessionId}` runs AWS's detector in the browser (the Android app opens that page in the phone's browser) | `CreateFaceLivenessSession` (API), `StartFaceLivenessSession` (browser) |
| Face match | API, when the page says it is done | `GetFaceLivenessSessionResults`, `CompareFaces` (selfie against up to 3 approved profile photos) |

## What to create in the AWS console

1. **Account** with billing alerts. Region ap-south-1.
2. **IAM user for the API** (`flatrimony-api-rekognition`), programmatic access only, with this
   inline policy and nothing else. Store the key pair in Secret Manager as `AWS_ACCESS_KEY_ID` and
   `AWS_SECRET_ACCESS_KEY` (rotate yearly):
   ```json
   {
     "Version": "2012-10-17",
     "Statement": [{
       "Effect": "Allow",
       "Action": [
         "rekognition:DetectModerationLabels",
         "rekognition:DetectFaces",
         "rekognition:CompareFaces",
         "rekognition:CreateFaceLivenessSession",
         "rekognition:GetFaceLivenessSessionResults"
       ],
       "Resource": "*"
     }]
   }
   ```
3. **Cognito identity pool** (`flatrimony-liveness`) in ap-south-1: enable **guest (unauthenticated)
   access**, no sign-in providers. Give its guest role only this policy (the browser needs nothing
   else):
   ```json
   {
     "Version": "2012-10-17",
     "Statement": [{
       "Effect": "Allow",
       "Action": "rekognition:StartFaceLivenessSession",
       "Resource": "*"
     }]
   }
   ```
   Copy the identity pool ID (`ap-south-1:xxxxxxxx-...`).
4. **Web app settings** (runtime env of `apps/web`, public by design):
   `LIVENESS_COGNITO_IDENTITY_POOL_ID=<pool id>` and optionally `LIVENESS_AWS_REGION` (default
   `AWS_REGION`, then `ap-south-1`; the pool must be in the same region).
5. **API settings:** `LIVENESS_PROVIDER=aws`, `IMAGE_MODERATION_PROVIDER=aws`, `WEB_APP_URL` (the
   check page's origin; required outside local anyway). Optional: `LIVENESS_MIN_CONFIDENCE`
   (default 80), `FACE_MATCH_MIN_SIMILARITY` (default 90).

## Thresholds

* Moderation: a photo is refused when a label of the top-level category `Explicit` (or the older
  `Explicit Nudity` family) has confidence 80 or more (labels are requested from 60). Swimwear,
  kissing and non-explicit nudity pass; a moderator sees reports. A face counts at confidence 90.
* Liveness 80 and face match 90 are starting points: AWS leaves the thresholds to the application
  (higher for higher-risk uses). Tune them on real selfies in the first weeks.

## Timing

AWS drops a Face Liveness session, with its result, 3 minutes after the API creates it
(CreateFaceLivenessSession reference). The attempt expires at 3.5 minutes, and the member starts again.

## Privacy

Audit images are off and nothing is written to S3. The API sends the reference image and a profile
photo to Rekognition only to compare them, and stores and logs none of it. Only error names are
logged. AWS can keep image data to improve its services unless the account opts out: set the
organisation AI services opt-out policy (`rekognition` in "AI services opt-out policies") before
launch, and list AWS as a processor in the privacy notice (lawyer check).

## Cost (about 100 members, year one)

Image moderation is free for 1,000 images a month for the first 12 months. A selfie check is about
USD 0.016 (liveness) plus CompareFaces.

## Not yet confirmed (check on the first real session)

* The CDN and WebSocket hosts the browser detector needs: the page's Content Security Policy
  allows `cdn.liveness.rekognition.amazonaws.com`, `cognito-identity.<region>`, `rekognition.<region>`
  and `wss://streaming-rekognition.<region>.amazonaws.com`. If the page shows a CSP error in the
  browser console, add the host named there (`apps/web/lib/server/csp.ts`).
* The exact moderation label names (the code matches by label and parent name).
