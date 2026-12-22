#!/usr/bin/env bash
# Pushes the tested `routing:release` image and moves the production routing service to it
# (.github/workflows/deploy-production.yml, job `routing`). The new revision gets traffic only once
# Cloud Run has started it, so a failure leaves the old one serving.
# Needs: PROJECT, REGION, REGISTRY, VERSION, GITHUB_RUN_ID, and a signed-in gcloud.
set -euo pipefail

service() { gcloud run services describe routing --region "$REGION" --project "$PROJECT" --format=json; }

# A tag of its own per run: refreshing the map on the same version never replaces an older image.
image="$REGISTRY/$PROJECT/flatrimony/routing:$VERSION-$(date -u +%Y%m%d)-$GITHUB_RUN_ID"
gcloud auth configure-docker "$REGISTRY" --quiet
docker tag routing:release "$image"
docker push "$image"

before=$(service | jq -r '[.status.traffic[]? | select((.percent // 0) > 0) | "\(.revisionName)=\(.percent)"] | join(",")')
gcloud run deploy routing --region "$REGION" --project "$PROJECT" --image "$image" --no-traffic --quiet

json=$(service)
rev=$(jq -r '.status.latestReadyRevisionName // empty' <<<"$json")
created=$(jq -r '.status.latestCreatedRevisionName // empty' <<<"$json")
[ -n "$rev" ] && [ "$rev" = "$created" ] || { echo "::error::the new routing revision is not ready; the old one still serves"; exit 1; }

gcloud run services update-traffic routing --region "$REGION" --project "$PROJECT" --to-revisions "$rev=100" --quiet
echo "routing: $rev serves $image"
echo "to go back: gcloud run services update-traffic routing --region $REGION --project <project> --to-revisions ${before:-<previous>=100}"
