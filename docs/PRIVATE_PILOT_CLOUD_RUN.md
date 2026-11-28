# Restricted Cloud Run staging

This runbook covers PR #29 on Issue #20. Deployment, API activation, and any new cloud resources require explicit PM approval. Keep the project on the free trial with zero out-of-pocket spending. Use controlled Google test accounts and synthetic data only.

## Before deployment

- [ ] Verify the display name, project ID `project-e4c4e6c3-3e0e-43d9-8ee`, linked trial billing account, remaining trial credit and expiry. Use that exact project on every command. Leave the separate `vowly-staging` Google Cloud project untouched. Record the reported introductory trial balance of approximately CA$421.31 as unverified until checked in Billing.
- [ ] In Cloud Billing, confirm the CA$5/month spend cap is active for **Cloud Run in this project**. Separately verify a project-wide budget alert covering every service, with a monitored recipient. If either is missing or scoped to the wrong project, stop before building or deploying in the cloud. Billing alerts report usage and can lag. They supplement the Cloud Run cap. [Cloud Run billing and spend caps](https://docs.cloud.google.com/run/docs/configuring/billing-settings) · [Cloud Billing budgets](https://docs.cloud.google.com/billing/docs/how-to/budgets)
- [ ] Check unused trial credit and projected build, image storage, network and logging usage. The documented path builds locally, so it uses zero Cloud Build minutes and creates no Cloud Build source archive. Artifact Registry image storage, pulls and logging still need a cost check. If you need a cloud build, obtain separate approval for its build time, source staging, image storage and logs. Do not upgrade, prepay, or increase limits. [Cloud Run pricing](https://cloud.google.com/run/pricing) · [Artifact Registry pricing](https://cloud.google.com/artifact-registry/pricing) · [Cloud Logging pricing](https://cloud.google.com/stackdriver/pricing)
- [ ] Confirm Supabase `vowly-staging` remains on Free in Canada Central. Verify the Google provider, tester migration, signup hook, and first tester entered during manual setup. Verify who can operate the allowlist. The Google Web OAuth redirect URI continues to point to the Supabase provider callback. The final app callback belongs in Supabase's redirect allowlist.
- [ ] Before allowing any OAuth request, add an exclusion to `_Default` and every other project or inherited sink that could retain or export this service's request logs. Review destination buckets and external exports. Use the filter below to exclude **all request logs for this service**, including callback query strings. Leave admin audit and unrelated service logs in place. If any applicable route or sink cannot be verified, keep the service private and stop before OAuth testing. Cloud Run generates request log entries independently of application logging. Exclusions control retention and routing. Avoid Live Tail and do not capture URLs, cookies, credentials or codes in screenshots or diagnostics. [Cloud Run logging](https://docs.cloud.google.com/run/docs/logging) · [Logs Router exclusions](https://docs.cloud.google.com/logging/docs/routing/overview)

```text
resource.type="cloud_run_revision"
resource.labels.project_id="project-e4c4e6c3-3e0e-43d9-8ee"
resource.labels.service_name="vowly-pilot-staging"
log_id("run.googleapis.com/requests")
```

## Deploy only after approval

1. Use `northamerica-northeast1` (Montréal) for the service and container repository, subject to PM approval and availability. Verify the project with `gcloud projects describe project-e4c4e6c3-3e0e-43d9-8ee`. Use an approved regional Docker repository, Cloud Run and Artifact Registry APIs, and a dedicated runtime service account with no project resource roles. The server calls Supabase over HTTPS with a publishable key and caller tokens. Its runtime needs no Google Cloud API permissions, service-account key, Supabase service-role key, or Gemini credential. Give the human deployer only the required deploy permissions and Service Account User on the runtime account. Scope image writer access to the staging repository. The platform service agent handles image pulls. [Cloud Run service identity](https://docs.cloud.google.com/run/docs/securing/service-identity) · [Artifact Registry integration](https://docs.cloud.google.com/artifact-registry/docs/integrate-cloud-run)
2. From the checked-out, reviewed commit, build and push one image. The Docker context and image contain package manifests and pilot server files only. Keep the known-good digest for rollback and record the source commit. Use the digest to deploy.

```powershell
$stagingProject = 'project-e4c4e6c3-3e0e-43d9-8ee'
$stagingRegion = 'northamerica-northeast1'
$pilotService = 'vowly-pilot-staging'
$repo = '<approved-regional-docker-repository>'
$runtime = '<approved-runtime-service-account-email>'
$registryHost = "${stagingRegion}-docker.pkg.dev"
$image = "$registryHost/$stagingProject/$repo/$pilotService"
$revisionTag = git rev-parse --short HEAD
gcloud auth configure-docker "$registryHost" --project "$stagingProject"
docker build --platform linux/amd64 -t "${image}:$revisionTag" .
docker push "${image}:$revisionTag"
$digestRef = '<full-image-reference-with-sha256-digest>'
```

3. Deploy with the IAM invoker check enabled and no `allUsers` or `allAuthenticatedUsers` binding. Use a deliberately inert HTTPS origin until Cloud Run assigns its real URL. Pass the three settings through a local env YAML file outside the repository. Do not set `PORT` manually. Cloud Run sets it to 8080 by default. The image listens on `0.0.0.0` through `HOST` and serves the existing `npm run pilot` entry point. Leave Gemini and all extraction settings unset.

| Runtime variable | Value |
|---|---|
| `VOWLY_PILOT_ORIGIN` | `https://bootstrap.invalid` during the private bootstrap. Replace with the exact Cloud Run `status.url` before opening access. |
| `SUPABASE_URL` | Exact HTTPS project origin for the existing Supabase `vowly-staging` project. |
| `SUPABASE_PUBLISHABLE_KEY` | The same project's `sb_publishable_` key. |
| `HOST` | `0.0.0.0` set by the container. |
| `PORT` | Supplied by Cloud Run. |

```powershell
$pilotEnvFile = '<local-env-yaml-outside-the-repository>'
gcloud run deploy "$pilotService" --project "$stagingProject" --region "$stagingRegion" --image "$digestRef" --service-account "$runtime" --invoker-iam-check --no-allow-unauthenticated --cpu-throttling --min=0 --max=1 --max-instances=1 --no-cpu-boost --env-vars-file "$pilotEnvFile"
gcloud run services describe "$pilotService" --project "$stagingProject" --region "$stagingRegion" --format='value(status.url)'
```

Check each command succeeds before continuing. Verify request-based billing, minimum zero, maximum one at service and revision level, no revision tags or traffic splits, and the intended project. The instance limit is an operational control. Cloud Run can briefly exceed configured maxima during rollout or exceptional conditions. Short-lived in-memory sessions may be lost on scale-to-zero, replacement, or rollout. Test that a lost session prompts sign-in again. [Container runtime contract](https://docs.cloud.google.com/run/docs/container-contract) · [Maximum instances](https://docs.cloud.google.com/run/docs/configuring/max-instances-limits)

4. Put the exact `status.url` in `VOWLY_PILOT_ORIGIN`, set the Supabase Site URL to that origin, and allowlist only `<status.url>/auth/callback` for this staging app. Add the exact Cloud Run origin to the Google Web client's authorized JavaScript origins as described in setup. Keep the Supabase callback as the Google client's authorized redirect URI. Update the local env YAML and run `gcloud run services update "$pilotService" --project "$stagingProject" --region "$stagingRegion" --env-vars-file "$pilotEnvFile"` while the IAM invoker check is enabled.
5. With the logging exclusions in place and PM authorization to start staging testing, make the service reachable to browser redirects using **Allow public access** or `gcloud run services update "$pilotService" --project "$stagingProject" --region "$stagingRegion" --no-invoker-iam-check`. Application access is still restricted by Supabase and the server-side tester allowlist. If organization policy prevents browser reachability, stop and review the staging setup with PM. [Cloud Run browser access](https://docs.cloud.google.com/run/docs/authenticating/overview)

## Hosted verification before recommending merge

- [ ] Before real OAuth, request `/auth/callback?privacy_probe=synthetic` on the staging service. The request should be rejected without a bound sign-in flow. After log delivery has settled, verify scoped service request logs are absent from all applicable retained or exported destinations. Inspect filters and log counts using the test time window without capturing callback URLs.
- [ ] Sign in with an approved controlled Google account and see only the protected empty landing page. Use a separate controlled account with no allowlist entry and verify denial. Verify sign-out, then sign in again and remove the tester from the allowlist. Verify the same browser loses access on the next request. Confirm secure, HttpOnly, SameSite cookies without recording values.
- [ ] Check that `/api/state`, `/api/health`, `/index.html`, and POSTs to `/api/extract` and `/api/review/approve` return 404 with and without a pilot session. Verify the HTTP-to-HTTPS behavior and check billing activity against the project limits.
- [ ] Keep the later AI gate separate. Verify US$10/month developer credit redemption, balance, and exact SKU eligibility before future inference. The application cap remains US$5/month gross. No Gemini use belongs in staging auth verification.

## Roll back or pause

- **Roll back a healthy prior deployment.** Route 100% to the previous verified revision using `gcloud run services update-traffic "$pilotService" --project "$stagingProject" --region "$stagingRegion" --to-revisions "<verified-revision>=100"`. Confirm the previous revision still uses the canonical origin and pilot-only entry. Expect users to sign in again. If there is no safe prior revision, pause.
- **Pause immediately.** Re-enable the IAM invoker check, confirm no public invoker grants, and use `gcloud run services update "$pilotService" --project "$stagingProject" --region "$stagingRegion" --scaling=0`. Verify public and tag URLs cannot serve requests. The staging configuration uses no traffic tags. Leave auth request-log exclusions in place. Verify runtime usage stops. [Disable a Cloud Run service](https://docs.cloud.google.com/run/docs/managing/services)
- **Prevent residual charges.** Stop image pushes and builds. Review retained images and any Cloud Build or logging artifacts. Artifact Registry storage can continue billing after hosting is paused. Obtain approval before deleting staging artifacts. Keep the rollback image only for the agreed rollback window. Leave the other Google Cloud project and Supabase data untouched.
