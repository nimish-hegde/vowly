# Restricted Cloud Run staging

This runbook covers Cloud Run staging for Issue #20. Deployment, API activation, and any new cloud resources require explicit PM approval. Keep the project on the free trial with zero out-of-pocket spending. Use controlled Google test accounts and synthetic data only.

## Before deployment

- [ ] Verify the display name, project ID `project-e4c4e6c3-3e0e-43d9-8ee`, linked trial billing account, remaining trial credit and expiry. Use that exact project on every command. Leave the separate `vowly-staging` Google Cloud project untouched. Record the reported introductory trial balance of approximately CA$421.31 as unverified until checked in Billing. Stop if Cloud Run or Artifact Registry asks for paid activation. [Google Cloud Free Trial](https://docs.cloud.google.com/free/docs/free-cloud-features)
- [ ] In **Cloud Billing → Budgets & alerts**, confirm the **CA$5/month Cloud Run spend cap** is active in this project. Separately verify the **CA$15/month project-wide budget alert**, scoped to this project across all services, with a monitored recipient. Check that credit offsets do not mask gross usage. If either control is missing or scoped to the wrong project, stop before building or deploying in the cloud. Billing alerts report usage and can lag. They supplement the Cloud Run cap. [Cloud Run billing and spend caps](https://docs.cloud.google.com/run/docs/configuring/billing-settings) · [Cloud Billing budgets](https://docs.cloud.google.com/billing/docs/how-to/budgets)
- [ ] Check unused trial credit and projected build, image storage, network and logging usage. The documented path builds locally, so it uses zero Cloud Build minutes and creates no Cloud Build source archive. Artifact Registry includes 0.5 GiB-month per billing account and same-location pulls. Above the allowance, storage is about US$0.10/GiB-month. For example, a 0.15 GiB image would add about US$0.015/month if the allowance were already used. Confirm the actual image size and account usage before pushing. Cloud Logging includes 50 GiB/project/month for standard log storage. Verify remaining allowance and check egress and any exports separately. If you need a cloud build, obtain separate approval for its build time, source staging, image storage and logs. Do not upgrade, prepay, or increase limits. [Cloud Run pricing](https://cloud.google.com/run/pricing) · [Artifact Registry pricing](https://cloud.google.com/artifact-registry/pricing) · [Cloud Logging pricing](https://cloud.google.com/products/observability/pricing)
- [ ] Confirm Supabase `vowly-staging` remains on Free in Canada Central. Verify the Google provider, tester migration, signup hook, and first tester entered during manual setup. Verify who can operate the allowlist. The Google Web OAuth redirect URI continues to point to the Supabase provider callback. The final app callback belongs in Supabase's redirect allowlist.
- [ ] Before allowing any OAuth request, add an exclusion to `_Default` and every other project or inherited sink that could retain or export this service's request logs. Review destination buckets and external exports. Use the filter below to exclude **all request logs for this service**, including callback query strings. Leave admin audit and unrelated service logs in place. If any applicable route or sink cannot be verified, keep the service private and stop before OAuth testing. Cloud Run generates request log entries independently of application logging. Exclusions control retention and routing. Avoid Live Tail and do not capture URLs, cookies, credentials or codes in screenshots or diagnostics. [Cloud Run logging](https://docs.cloud.google.com/run/docs/logging) · [Logs Router exclusions](https://docs.cloud.google.com/logging/docs/routing/overview)

```text
resource.type="cloud_run_revision"
resource.labels.project_id="project-e4c4e6c3-3e0e-43d9-8ee"
resource.labels.service_name="vowly-pilot-staging"
log_id("run.googleapis.com/requests")
```

## Verify the container locally

Run from the repository root using Linux containers. The reserved test domains and synthetic publishable key let the server start without real credentials. Skip the sign-in button for this smoke test.

```powershell
docker build --platform linux/amd64 -t vowly-pilot:local .
if ($LASTEXITCODE -ne 0) { throw 'Pilot image build failed' }
docker run --rm -d --name vowly-pilot-local -p 127.0.0.1:3080:8080 -e PORT=8080 -e VOWLY_PILOT_ORIGIN=https://pilot.example.test -e SUPABASE_URL=https://supabase.example.test -e SUPABASE_PUBLISHABLE_KEY=sb_publishable_synthetic -e VOWLY_WORKSPACE_DATABASE_URL=postgresql://synthetic:synthetic@127.0.0.1/synthetic vowly-pilot:local
if ($LASTEXITCODE -ne 0) { throw 'Pilot container failed to start' }
try {
  curl.exe --fail --retry 5 --retry-connrefused http://127.0.0.1:3080/
  if ($LASTEXITCODE -ne 0) { throw 'Pilot home check failed' }
  foreach ($path in @('/api/state', '/api/health', '/index.html')) {
    if ((curl.exe -sS -o NUL -w '%{http_code}' "http://127.0.0.1:3080$path") -ne '404') {
      throw "Unexpected response from $path"
    }
  }
  foreach ($path in @('/api/extract', '/api/review/approve')) {
    if ((curl.exe -sS -o NUL -w '%{http_code}' -X POST "http://127.0.0.1:3080$path") -ne '404') {
      throw "Unexpected response from $path"
    }
  }
  docker image inspect vowly-pilot:local --format '{{.Size}}'
} finally {
  docker stop vowly-pilot-local
}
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

3. Deploy with the IAM invoker check enabled and no `allUsers` or `allAuthenticatedUsers` binding. Use a deliberately inert HTTPS origin during initial bootstrap. Use an env YAML file outside the repository for non-secret settings. For the workspace build, complete the [owner workspace configuration](PRIVATE_PILOT_SETUP.md#owner-workspace-pr--issue-20) and inject the restricted database login from an approved runtime secret. Grant the runtime identity access to that secret only. Cloud Run supplies `PORT` and the image listens on `0.0.0.0`. Leave Gemini and all extraction settings unset.

| Runtime variable | Value |
|---|---|
| `VOWLY_PILOT_ORIGIN` | `https://bootstrap.invalid` during the private bootstrap. Replace with the exact Cloud Run `status.url` before opening access. |
| `SUPABASE_URL` | Exact HTTPS project origin for the existing Supabase `vowly-staging` project. |
| `SUPABASE_PUBLISHABLE_KEY` | The same project's `sb_publishable_` key. |
| `VOWLY_WORKSPACE_DATABASE_URL` | TLS-verified connection for the dedicated workspace writer login, injected from the approved runtime secret. |
| `HOST` | `0.0.0.0` set by the container. |
| `PORT` | Supplied by Cloud Run. |

```powershell
$pilotEnvFile = '<local-env-yaml-outside-the-repository>'
gcloud run deploy "$pilotService" --project "$stagingProject" --region "$stagingRegion" --image "$digestRef" --service-account "$runtime" --invoker-iam-check --no-allow-unauthenticated --cpu-throttling --min=0 --max=1 --max-instances=1 --no-cpu-boost --env-vars-file "$pilotEnvFile"
gcloud run services describe "$pilotService" --project "$stagingProject" --region "$stagingRegion" --format='value(status.url)'
```

Check each command succeeds before continuing. Verify request-based billing, minimum zero, maximum one at service and revision level, no revision tags or traffic splits, and the intended project. The instance limit is an operational control. Cloud Run can briefly exceed configured maxima during rollout or exceptional conditions. Short-lived in-memory sessions may be lost on scale-to-zero, replacement, or rollout. Test that a lost session prompts sign-in again. [Container runtime contract](https://docs.cloud.google.com/run/docs/container-contract) · [Maximum instances](https://docs.cloud.google.com/run/docs/configuring/max-instances-limits)

4. Put the exact `status.url` in `VOWLY_PILOT_ORIGIN`, set the Supabase Site URL to that origin, and allowlist only `<status.url>/auth/callback` for this staging app. Add the exact Cloud Run origin to the Google Web client's authorized JavaScript origins as described in setup. Keep the Supabase callback as the Google client's authorized redirect URI. Update the local env YAML and run `gcloud run services update "$pilotService" --project "$stagingProject" --region "$stagingRegion" --env-vars-file "$pilotEnvFile"` while the IAM invoker check is enabled.
5. Keep the IAM invoker check enabled. Set `$stagingOrigin` to the exact service HTTPS URL and use an authorized invoker account from PowerShell 7. Confirm anonymous access is denied. The authorized request to `/` must return 200 and show the pilot sign-in page. The synthetic callback must return 403 with the app's message `This sign-in could not be completed. Start again.` That distinguishes a real app request from a Cloud Run IAM rejection. After log delivery settles, verify scoped service request logs are absent from all applicable retained and exported destinations. Inspect counts by service and test time window without capturing URLs or tokens. [Testing private Cloud Run services](https://docs.cloud.google.com/run/docs/authenticating/developers)

```powershell
$anonymous = Invoke-WebRequest -SkipHttpErrorCheck -Uri "$stagingOrigin/"
if ($anonymous.StatusCode -notin @(401, 403)) { throw 'Anonymous access is not blocked' }
$stagingIdentityToken = & gcloud auth print-identity-token --project "$stagingProject"
if ($LASTEXITCODE -ne 0 -or !$stagingIdentityToken) { throw 'Sign in as an authorized Cloud Run invoker' }
try {
  $invokerHeaders = @{ Authorization = "Bearer $stagingIdentityToken" }
  $entry = Invoke-WebRequest -SkipHttpErrorCheck -Uri "$stagingOrigin/" -Headers $invokerHeaders
  $probe = Invoke-WebRequest -SkipHttpErrorCheck -Uri "$stagingOrigin/auth/callback?privacy_probe=synthetic" -Headers $invokerHeaders
  if ($entry.StatusCode -ne 200 -or $entry.Content -notmatch 'Sign in with Google') { throw 'Pilot entry did not respond' }
  if ($probe.StatusCode -ne 403 -or $probe.Content -notmatch 'This sign-in could not be completed') { throw 'Probe did not reach the pilot app' }
} finally {
  Remove-Variable stagingIdentityToken, invokerHeaders
}
```

6. Keep public access disabled until the exact OAuth origins and callbacks, Supabase Auth settings, tester restriction, and logging privacy checks are verified. Only after separate PM authorization for browser testing, make the service reachable to OAuth redirects using **Allow public access** or `gcloud run services update "$pilotService" --project "$stagingProject" --region "$stagingRegion" --no-invoker-iam-check`. Application access is still restricted by Supabase and the server-side tester allowlist. If organization policy prevents browser reachability, stop and review the staging setup with PM. [Cloud Run browser access](https://docs.cloud.google.com/run/docs/authenticating/overview)

## Hosted verification before recommending merge

- [ ] Record the result of the private callback logging probe before starting hosted OAuth testing.
- [ ] Sign in with an approved controlled Google account. On the workspace build, confirm a first-time tester reaches onboarding, creates an empty workspace, and returns to saved data. Verify two owners' workspace isolation, a stale edit, and mobile account controls. Use a controlled account without an allowlist entry to verify denial. Verify sign-out and confirm an existing session loses access on the next request after allowlist removal. Confirm secure, HttpOnly, SameSite cookies without recording values.
- [ ] Check that `/api/state`, `/api/health`, `/index.html`, and POSTs to `/api/extract` and `/api/review/approve` return 404 with and without a pilot session. Verify the HTTP-to-HTTPS behavior and check billing activity against the project limits.
- [ ] Keep the later AI gate separate. Verify US$10/month developer credit redemption, balance, and exact SKU eligibility before future inference. The application cap remains US$5/month gross. No Gemini use belongs in staging auth verification.

## Roll back or pause

- **Roll back a healthy prior deployment.** Route 100% to the previous verified revision using `gcloud run services update-traffic "$pilotService" --project "$stagingProject" --region "$stagingRegion" --to-revisions "<verified-revision>=100"`. Confirm the previous revision still uses the canonical origin and pilot-only entry. Expect users to sign in again. If there is no safe prior revision, pause.
- **Pause immediately.** Re-enable the IAM invoker check, confirm no public invoker grants, and use `gcloud run services update "$pilotService" --project "$stagingProject" --region "$stagingRegion" --scaling=0`. Verify public and tag URLs cannot serve requests. The staging configuration uses no traffic tags. Leave auth request-log exclusions in place. Verify runtime usage stops. [Disable a Cloud Run service](https://docs.cloud.google.com/run/docs/managing/services)
- **Prevent residual charges.** Stop image pushes and builds. Review retained images and any Cloud Build or logging artifacts. Artifact Registry storage can continue billing after hosting is paused. Obtain approval before deleting staging artifacts. Keep the rollback image only for the agreed rollback window. Leave the other Google Cloud project and Supabase data untouched.
