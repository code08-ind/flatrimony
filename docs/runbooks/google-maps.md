# Google Maps: place search and the Discover map (T16.5)

Three separate keys, because each is used from a different place and must be locked down differently.
How to add settings: [vendor-setup.md](vendor-setup.md).

## Set up

1. In a Google Cloud project with billing, add a **budget alert**, then enable the APIs below.
2. Create one key for each row and restrict it as shown.

| Key | API to enable | Restrict to | Where it goes |
| --- | --- | --- | --- |
| `GOOGLE_PLACES_API_KEY` | Places API (New) | That API only | Secret, on the API (`api_secrets`). Never in an app or page |
| `GOOGLE_MAPS_ANDROID_API_KEY` | Maps SDK for Android | That API, the package and its signing certificate (SHA-1) | The EAS build environment |
| `GOOGLE_MAPS_WEB_API_KEY` | Maps JavaScript API | That API and the website's address | The website (`web_env`), optional |

The last two are visible to anyone by design; the restrictions are what protect them.

3. **Place search** (required in production): `PLACES_PROVIDER=google` in `api_env` and
   `GOOGLE_PLACES_API_KEY` in `api_secrets`.
4. **Map in the Android app:** add `GOOGLE_MAPS_ANDROID_API_KEY` as an EAS environment variable for
   the staging and production builds, then make a **new build** (it is written into the app, so an
   over-the-air update is not enough). For the certificate, add the **Play App Signing** SHA-1 (Play
   Console → App integrity), and the EAS keystore's SHA-1 for builds installed directly. The staging
   package is `in.flatrimony.app.staging`.
5. **Map on the website** (off by default, because every web map load counts towards billing):
   `WEB_MAP_ENABLED=true` and `GOOGLE_MAPS_WEB_API_KEY` in `web_env`.

## Check

1. Search for an office in the app: real places appear, not only the test areas.
2. Android: Discover shows a Map button beside Deck and List. A blank grey map means the key's
   package or certificate restriction does not match the build.
3. Website, if on: the map loads with no security-policy error in the browser console.
4. A day later, look at the usage by API in Google Cloud.

Pins sit on a rounded grid point about 500 m wide, never the real address. Without a key the Map
button is hidden and nothing else changes.
