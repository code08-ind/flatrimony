# Routing service: commute zones (T2.9)

`apps/routing` is Valhalla with routing tiles for Delhi NCR baked into the image. The worker's
`commute.compute` job and the API's `POST /v1/commute/preview` ask it for isochrones: the area
reachable from an office or college within the user's maximum commute (FR-BIO-03, ADR-0008).

| Travel mode     | Source                                                                          |
| --------------- | ------------------------------------------------------------------------------- |
| `car`           | Valhalla `auto`, top speed 30 km/h                                              |
| `two_wheeler`   | Valhalla `motorcycle`, top speed 30 km/h                                        |
| `walk`          | Valhalla `pedestrian`                                                           |
| `metro_transit` | Radius approximation until a transit data source is decided (ADR-0008, founder) |

When routing is not configured, is down, or finds no road near the point, the zone is a radius
approximation (`source = 'fallback_radius'`, `approx: true` in the API) at the straight-line speeds
in `packages/routing` (`FALLBACK_SPEED_KMH`: assumptions awaiting founder review). "No road near
the point" is decided by us, not Valhalla: Valhalla snaps a point to a road even kilometres away
and answers 200, so a routed zone that neither contains the pin nor comes within 300 m of it is
replaced by the approximation. The worker stores the approximation and finishes; its daily
`commute.refresh` redraws approximate road zones, zones older than 30 days and missing ones.

**Traffic:** Valhalla has no traffic data. Car and two-wheeler zones are therefore capped at
30 km/h (`ROAD_TOP_SPEED_KMH` in `packages/routing`, founder decision 2026-11-22): from Cyber City,
45 min by car ≈ 710 km² (~19 km), 30 min ≈ 290 km², 90 min ≈ 3,300 km². Uncapped, 45 min reached
~53 km. Changing the cap changes every new zone; existing zones are redrawn by the 30-day refresh
(or enqueue `commute.compute` for all anchors to redraw at once).

## Data and licence

- OpenStreetMap extracts from Geofabrik: India **Northern Zone** (Delhi, Haryana, Rajasthan) and
  **Central Zone** (Uttar Pradesh), MD5-checked, merged and cut to the NCR bounding box
  (`LIMITS.ncrBounds`) with osmium. About 75 MB after the cut.
- OpenStreetMap data is © OpenStreetMap contributors, available under the Open Database Licence
  (ODbL). **Any screen that shows a commute zone must credit "© OpenStreetMap contributors"**
  (the anchor map picker, T2.8). Confirm the wording in the legal review (T0.10).
- Valhalla image pinned by version and digest in `apps/routing/Dockerfile`.

## Build and run locally

```bash
docker build -t routing:local apps/routing      # downloads ~580 MB, builds tiles (~15–25 min)
docker run -d --name routing -p 8002:8080 routing:local
apps/routing/smoke.sh http://localhost:8002       # a 30-min car isochrone from Cyber City
```

Then point the API and the worker at it with `ROUTING_URL=http://localhost:8002` (their
`.env.local`), and run `pnpm --filter @flatrimony/worker tick` to draw queued zones.

## Staging

- **Build:** `.github/workflows/routing-build.yml` runs monthly (2nd, 02:30 IST) and on demand. It
  builds, smoke-tests, pushes `routing:<sha>-<date>` and deploys the `routing` Cloud Run service
  (2 vCPU, 4 GiB, 0–2 instances). It needs `STAGING_ENABLED` and the GCP secrets (T1.10/T1.12).
- **Production:** every release (`deploy-production.yml`, job `routing`) builds it again with a fresh
  map, tests it, pushes `routing:<version>-<date>-<run>` and moves the traffic only once the new
  revision has started (`scripts/deploy-routing.sh`). To refresh the map between releases, run the
  workflow by hand on the latest release's tag; only the routing service is touched:

  ```bash
  gh workflow run deploy-production.yml --ref v1.4.0
  ```

  Both wait for the founder's approval of the `production` environment.
- **Access:** no public invoker. Only `api-sa` and `worker-sa` may call it, with Google ID tokens
  from the metadata server (`@flatrimony/routing` `googleIdToken`). Ingress is "all" until both
  callers have Direct VPC egress; then switch it to internal (docs/03 §4).
- **Rollback:** `gcloud run services update-traffic routing --region asia-south1 --to-revisions <previous>=100`.
- **Cold start:** with `min 0` the first request after idle loads the tiles; the API waits at most
  4 s for a preview and falls back to the approximation, the worker 20 s per zone and retries.
