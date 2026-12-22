# Usage analytics (PostHog)

Answers "how many people go from sign-up to a match to moving in". Built and **off** until a project
key is set. What is sent, and what is not, is in PRD §11.

- The worker reads new events from the database every five minutes and sends them. The apps and the
  website have no tracker.
- Only for members who switched on analytics under **Profile → Your data and account**, and only for
  what they did after that. Switching it off stops everything not yet sent.
- An event holds its name, the member's random ID, the time and a few plain properties. Never a
  name, number, place or message, and never the other member. No person profile is made.

## Switch it on

1. Create a PostHog account and choose the **EU** region (the default here). For the US region also
   set `POSTHOG_HOST = "https://us.i.posthog.com"`.
2. Copy the **project API key** (starts with `phc_`). Never use a personal key (`phx_`): the worker
   refuses it.
3. Before production: have the lawyer confirm sending these events outside India (PRD NFR-PRIV-01),
   and declare app interactions in the Play data safety form (docs/launch/play-store.md).
4. Set `POSTHOG_KEY` in `api_env` of the environment's `terraform.tfvars`, staging first, and apply.
   Only the worker uses it.
5. Allow analytics on a test account, send a message, wait ten minutes, and look under **Activity**.

Counting starts from the first run: earlier activity is not sent.

## If something is wrong

- **Nothing arrives:** PostHog accepts a well-formed key of no project without complaint, so check the
  key first. Then look for `task done` with `analytics.send` in the worker's logs: it counts the
  events sent.
- **`analytics.send` fails:** the log says what PostHog answered. Nothing is lost: the same events
  are tried again on the next run, and a repeat has the same id.
- **Switch it off:** remove `POSTHOG_KEY` and apply. If it is set again later, activity in between by
  members who allow analytics is sent then.
- **A member asks for their analytics to be deleted:** events carry only their random ID. Delete them
  in PostHog by that ID, before the account's own purge removes it from our database.
