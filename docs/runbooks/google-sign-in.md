# Sign in with Google

Members can use **Continue with Google** instead of an emailed code (FR-AUTH-01). The same confirmed
email address is the same account, whichever way they sign in. Staff cannot: the admin app takes
emailed codes only.

The button shows by itself once Google is switched on in Supabase, and stays hidden until then, so
nothing needs a new release.

## What the founder sets up

Do it once for staging and once for production, each with its own OAuth client.

1. In the [Google Cloud console](https://console.cloud.google.com/), open the project, then
   **Google Auth Platform**. Fill in the app name (Flatrimony), a support email and the domain
   `flatrimony.in`, and choose **External** users. Ask only for the basic scopes: `openid`, `email`
   and `profile`. These need no review by Google beyond the app's name and logo.
2. Under **Clients**, create one of type **Web application**. The Android app uses it too: it opens
   Google's page in the phone's browser. Add one **authorised redirect URI**, the callback shown in
   Supabase in step 3: `https://<project-ref>.supabase.co/auth/v1/callback`.
3. In Supabase → Authentication → Sign In / Providers → **Google**: switch it on and paste the
   client ID and client secret. They live only there, never in this repository or in a chat.
   Leave "Skip nonce checks" off.
4. In Supabase → Authentication → URL Configuration, set the **Site URL** to `https://<domain>` and
   add these **redirect URLs**:
   - `https://<domain>/en/sign-in` and `https://<domain>/hi/sign-in` (the website);
   - `flatrimony://google` (the Android app).
5. In Google Auth Platform → Audience, **publish** the app. While it is in "Testing", only the test
   users listed there can sign in.

## How it works

PKCE, in the browser: the page or app keeps a secret, Google returns to it with a one-time code, and
Supabase swaps the code and the secret for a session. An app that catches `flatrimony://google`
cannot use the code without the secret. Code: `packages/client/src/auth/google.ts`,
`apps/web/lib/client/auth.ts`, `apps/mobile/src/auth/google.ts`.

Google does not go through the Send Email hook, so bans are checked in two more places: the API
refuses every session of a banned account, and the client asks `POST /v1/auth/otp-guard` right after
Google so that the member sees the ban and its appeal.

## Checking it

1. On staging, the button appears on the sign-in page and in the Android app.
2. Sign in with Google, sign out, then ask for a code to the same address: it is the same account.
3. Press Back on Google's page: nothing changes and no error shows.
4. Ban a test account in the admin app and sign in with Google: the ban and "Appeal" show.

Not tested end to end yet: the steps with Google itself need the client from step 2.
