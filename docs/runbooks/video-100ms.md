# Live video tours through 100ms (T16.4)

Each tour gets its own room, and each member a personal link that opens in the browser. Nothing is
recorded. Code: `packages/video-hms`. How to add settings: [vendor-setup.md](vendor-setup.md).

## Set up

1. Create a 100ms account, with a separate workspace for staging.
2. Create a template:
   - one role for both members, named `guest` (or set `HMS_ROLE` to its name), able to publish and
     see audio and video;
   - **recording off**. The app also turns it off on every room, but the template must agree.
3. Copy the app access key and app secret (dashboard → Developer), the template ID, and the
   subdomain: only the first part of `<subdomain>.app.100ms.live`.

| Setting | Where |
| --- | --- |
| `VIDEO_PROVIDER=hms` | API (`api_env`) |
| `HMS_ACCESS_KEY`, `HMS_APP_SECRET`, `HMS_TEMPLATE_ID`, `HMS_SUBDOMAIN` | Secrets, all four (`api_secrets`) |
| `HMS_ROLE` | API (`api_env`), only if the role is not `guest` |
| `video_provider = "hms"` | Worker, after the four secrets have values |

The last line gives **the worker** the same settings, so it closes the rooms of tours that ran out
of time. Without it a room closes only when a member ends the tour or opens it again.

## Check on staging

1. Start a tour between two test accounts on two phones: both see and hear each other.
2. End it: neither link lets anyone back in.
3. Start another and leave it past 30 minutes: the room shows as disabled in the dashboard, and the
   worker's logs do not list `video.close-rooms` among the skipped tasks.
4. The dashboard shows no recording.

Nobody has joined a real room with this code yet, so do this before offering tours to members.
