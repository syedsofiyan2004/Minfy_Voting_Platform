# EventVote – Session Handoff

Last updated: Wednesday, Dec 16, 2026 (release-readiness session)

Use this file to brief a new chat session. It covers what was done, the current git state, verified results, what still needs doing, deployment prerequisites, and the rules to follow.

---

## 1. Project overview

EventVote is an internal event voting platform, built as a TypeScript npm-workspaces monorepo:

| Package | Purpose |
|---|---|
| `packages/shared` | Shared domain rules (voting rules, identity matching, CSV parsing, Zod schemas) |
| `packages/backend` | API Gateway Lambda handler, SQS notification worker, EventBridge reminder Lambda, DynamoDB + in-memory repositories, Cognito JWT verification, WhatsApp and Teams adapters |
| `packages/frontend` | Vite + React 19 + React Router v7 + Tailwind v4 SPA (route-level code splitting) |
| `packages/infra` | AWS CDK v2 stack (S3 + CloudFront, Cognito federated to Entra ID, API Gateway, DynamoDB, SQS, Scheduler, Secrets Manager, CloudWatch alarms) |
| `scripts/` | Dev server, browser journey checks, staging deploy, frontend release management, dependency policy check |

- Repo: https://github.com/syedsofiyan2004/Minfy_Voting_Platform
- Local path: `d:\Ritayan's Projects\Events_handler`
- Owner: Ritayan Banerjee (IT/Security) · Client context: Minfy Technologies (multi-client SI)

---

## 2. Current git state

| Item | State |
|---|---|
| `main` (local and `origin/main`) | `f58b118` – "Add session handoff document for EventVote staging work" (on top of `80e74cf`, the Phase 5 staging commit) |
| This session's release-readiness work | Committed on branch `release/phase6-release-readiness` and pushed to GitHub. **Not merged into `main`**; waiting for a PR reviewed by the delivery lead |
| `backup/single-commit-3fdbf87` | Local-only branch, untouched. Pending a decision on whether to delete it |
| `.env` (repo root) | Git-ignored. Contents were never read or committed. Do not commit it |

---

## 3. Completed work

### This session (Phase 6: release readiness), on branch `release/phase6-release-readiness`

**Frontend asset retention and rollback**
- Bug fixed: `scripts/deploy-staging.mjs` ran `aws s3 sync assets/ --delete`. Each deploy deleted the previous build's hashed chunks, which caused two problems:
  - Users with the app already open got errors when lazy-loading a route chunk. The CloudFront SPA fallback served `index.html` with status 200 in place of the missing JavaScript.
  - Restoring an older `index.html` from S3 versions pointed at deleted assets.
- Deploys now keep old assets (no `--delete`). Each deploy writes an immutable snapshot (`index.html`, `config.json` and `manifest.json` with the asset list, git SHA and dirty flag) under `releases/<releaseId>/`, plus a `releases/current.json` pointer.
  - Release ID format: `YYYYMMDDTHHMMSSZ-<git-sha>`.
- New `scripts/frontend-release.mjs`:
  - `npm run frontend:releases` lists releases.
  - `npm run frontend:rollback -- --release <id> [--with-config] [--dry-run]` checks that every asset of the target release is still in the bucket, restores `index.html` (and optionally `config.json`), updates the pointer and invalidates CloudFront.
  - `npm run frontend:prune [-- --keep 10 --apply]` is a dry run by default. It never removes the live release or any asset that a retained release or the live `index.html` references.
- CDK frontend bucket:
  - Lifecycle rules: noncurrent versions expire after 90 days (the newest 5 are always kept), incomplete multipart uploads are aborted after 7 days, and expired delete markers are removed.
  - Bucket policy `DenyCloudFrontReadOfReleaseSnapshots` keeps `releases/*` from being served publicly.
- Real deploys refuse to run in two cases:
  - Tracked files have uncommitted changes (override with `--allow-dirty`).
  - The active AWS credentials (`aws sts get-caller-identity`) belong to a different account than `CDK_DEFAULT_ACCOUNT`. This was found during verification: the CDK CLI always deploys to the account of the active credentials.
- Pure logic is in `scripts/lib/frontend-release.mjs`, AWS CLI wrappers in `scripts/lib/aws-cli.mjs`, and tests in `scripts/lib/frontend-release.test.mjs`.

**Entra secret validation at the CDK level**
- New `packages/infra/lib/entra-config.ts`, `resolveEntraFederationConfig()`, called by the stack. Synth fails closed in these cases:
  - Only some of `entraTenantId`, `entraClientId` and `entraOidcSecretArn` are set.
  - The tenant ID or client ID is not a GUID.
  - The secret ARN is a secret name, a partial ARN (no 6-character suffix), a placeholder, or in a different region or account than the stack.
- The stack no longer creates a placeholder Entra secret. Before this change, tenant and client IDs without an ARN wired Cognito to a random generated secret.
- New output `EntraFederation` (`enabled` or `disabled`). `EntraOidcSecretArn` is output only when federation is configured.
- `WHATSAPP_TEMPLATE_LANGUAGE` is now passed from env to the Lambdas and validated. Before this change it was hard-coded to `en` even though `deploy/staging.env.example` documented it.

**Dependency security in CI** (`.github/workflows/ci.yml`)
- New job `Dependency Security & Licence Policy`:
  - `npm ci --ignore-scripts`
  - `npm audit --omit=dev --audit-level=low` (any runtime advisory fails)
  - `npm audit --audit-level=high`
  - `npm audit signatures`
  - `npm run deps:check`
- The workflow also runs weekly (Monday 03:00 UTC) and manually (`workflow_dispatch`). On the weekly schedule only the dependency job runs; the other jobs are skipped.
- New `scripts/check-dependencies.mjs` with policy file `scripts/dependency-policy.json`. Every locked package must come from `registry.npmjs.org`, have a sha512 integrity hash, and have an allow-listed SPDX licence. OR/AND expressions are evaluated.
- Reviewed licence exceptions, all dev-only. The check fails if any of them becomes a runtime dependency:
  - `lightningcss` (MPL-2.0, build-time CSS compiler)
  - `caniuse-lite` (CC-BY-4.0, build-time data)
  - `argparse` (Python-2.0, ESLint tooling)
- `case` (`MIT OR GPL-3.0-or-later`, bundled in `aws-cdk-lib`) is used under MIT.
- New `.github/dependabot.yml`: weekly grouped npm updates (aws-cdk, aws-sdk, react, dev tooling) and GitHub Actions updates.

**Staging deployment and UAT checklist**
- New `docs/STAGING_RELEASE_CHECKLIST.md`:
  - 6 release gates and 11 one-time prerequisites
  - 8 deployment steps and 6 smoke tests
  - 37 UAT cases covering auth, roster, polls, voting, privacy, notifications and accessibility/devices
  - an 8-step rollback drill and a sign-off table

**Docs**
- README: new "Phase 6: Release readiness" section, rewritten frontend rollback and retention instructions, and new verification commands.
- `deploy/staging.env.example`: documents the strict Entra requirements and the template language.

### Earlier sessions (committed)
- **Phase 5** (`80e74cf`):
  - `npm audit` fixes (zod 4, vitest 5, vite 6)
  - Entra redirect URI and callback outputs, ID-token claim mapping, identity matching hardening
  - Anonymous ballot timestamps coarsened to the minute
  - WhatsApp and Teams failure classification
  - `React.lazy` route splitting
  - CI browser-journey job
- **Phases 1–4**: event, roster, poll and voting vertical slice; DynamoDB transactions; notifications; Teams manifest; staging deploy script; UI/UX refinement. See README.

---

## 4. Verification results (this session, on the committed branch content)

| Check | Result |
|---|---|
| `npm run build` | Passed (zod rollup `@__PURE__` warnings are informational) |
| `npm run typecheck` | Passed (all 4 workspaces) |
| `npm run lint` | Passed, 0 errors (re-run after the final script changes) |
| `npm run test` | **100 tests in 9 files passed**, up from 51 in 7. Infra 15 (was 2); new `scripts` project 36 |
| `npm run test:e2e` | **41 of 41** browser journey and accessibility checks passed |
| `npm audit` / `npm audit --omit=dev --audit-level=low` | 0 vulnerabilities |
| `npm audit signatures` | 386 packages with verified registry signatures, 157 with verified attestations |
| `npm run deps:check` | Passed: 481 locked packages; 3 reviewed exceptions in use; 1 dual-licensed package under MIT |
| `npm run teams:validate` | Passed |
| `npm run deploy:staging:dry-run` | Passed (build plus staging CDK synth; nothing deployed) |
| `npm run cdk:synth` (production) | Passed (synth only) |
| Entra synth: tenant and client without ARN | Correctly **failed**: "Missing: entraOidcSecretArn" |
| Entra synth: cross-region ARN | Correctly **failed**: "region us-east-1 but the stack deploys to ap-south-1" |
| Entra synth: valid same-account ARN (CDK app run directly) | Passed. The IdP client secret is a `{{resolve:secretsmanager:...}}` dynamic reference; 2 secrets created; `EntraFederation=enabled`; lifecycle rules present; `WHATSAPP_TEMPLATE_LANGUAGE=en_US` reached the Lambdas |
| DynamoDB integration suite against a real `amazon/dynamodb-local` container | **9 of 9 passed** (container stopped afterwards) |

Not verified:
- **GitHub Actions:** the new dependency job, the weekly schedule and Dependabot have not been checked yet. The CI workflow runs on pull requests, so opening the PR triggers it. The weekly schedule and Dependabot only take effect once the change is on `main`.
- **Release tooling against real AWS:** `frontend:releases`, `frontend:rollback` and `frontend:prune` have only been unit-tested, plus argument validation. They have not run against a real bucket.
- **Live integrations:** no AWS deployment. Live Entra sign-in, WhatsApp and Teams are still untested.

Observations from this session:
- The CDK CLI replaced `CDK_DEFAULT_ACCOUNT` with the account of the AWS credentials configured on this machine. That is why the new STS account guard exists. Before any real deploy, confirm the active credentials point at the intended staging account.
- One read-only `cloudformation describe-stacks` call reached that account while smoke-testing the release CLI. It reported that `EventVotingPlatformStagingStack` does not exist. Nothing was created or changed. The CLI now validates arguments before any AWS call.

---

## 5. Outstanding tasks

### Next steps
1. **Open and merge the PR** for `release/phase6-release-readiness` into `main` (https://github.com/syedsofiyan2004/Minfy_Voting_Platform/compare/main...release/phase6-release-readiness), reviewed by the delivery lead. Confirm all four CI jobs pass on the PR, including `Dependency Security & Licence Policy`.

### Must do before staging go-live
Follow `docs/STAGING_RELEASE_CHECKLIST.md` end to end.

2. Complete the one-time prerequisites (section 6 below).
3. Run the first staging deploy (`npm run deploy:staging`) and record the outputs and the frontend release ID.
4. **Live Entra sign-in:** confirm the `email`, `oid` and `employeeid` claims map correctly (`GET /api/me`), and that a non-handler is refused on `/events`.
5. **WhatsApp live test:** populate the secret, register the webhook, send to opted-in numbers, check status updates, and confirm unsigned webhooks are rejected.
6. **Teams live test:** admin consent, app installation, activity notification, and skip behaviour for employees without consent.
7. **Rollback drill on staging:** deploy twice, roll back with `frontend:rollback`, then roll forward (checklist section 6).
8. **CloudWatch alarms:** subscribe an SNS topic or on-call channel to `ApiLambdaErrorsAlarm` and `NotificationDlqDepthAlarm`. They currently have no alarm actions.
9. **UAT:** run the 37 cases and get sign-off from the delivery lead, the client product owner, IT Security and the client security contact.

### Should do
10. **Governance:** enable branch protection on `main`, add CODEOWNERS for `.cursor/**`, `AGENTS.md` and `.cursorignore` (owner `@minfy/security`), and fill in `AGENTS.md` for this client.
11. **Secrets:** turn on GitHub secret scanning and push protection; add a pre-commit secret scanner such as gitleaks; record the Entra client secret expiry date and a rotation plan.
12. **Licence policy:** have IT Security approve the three reviewed exceptions in `scripts/dependency-policy.json`.
13. **Branch cleanup:** decide whether to delete `backup/single-commit-3fdbf87`.
14. **Optional hardening:**
    - Pin GitHub Actions to commit SHAs (Dependabot will keep them updated).
    - Consider `actions/dependency-review-action` on PRs. It needs GitHub Advanced Security on private repos.
    - Add a CloudFront Function so `/assets/*` misses return 404 rather than the SPA fallback.

### Nice to have
15. Manual accessibility pass (NVDA, VoiceOver, keyboard only, 200% zoom, measured contrast).
16. Physical iOS Safari and Android Chrome testing.
17. Design review against `ui-references/`.

---

## 6. Deployment prerequisites (summary; full list in the checklist)

- **AWS:**
  - Staging account bootstrapped (`npx cdk bootstrap aws://<ACCOUNT_ID>/<REGION>`).
  - Deployer identity with least-privilege permissions.
  - AWS CLI v2 and Node.js 22 installed.
  - Active credentials match `CDK_DEFAULT_ACCOUNT`.
- **Entra ID:**
  - App Registration (Web) with redirect URI `https://<COGNITO_DOMAIN_PREFIX>.auth.<REGION>.amazoncognito.com/oauth2/idpresponse`.
  - ID token includes `email` (or `preferred_username`/`upn`), `oid` and `employeeid`.
- **Secrets Manager:**
  - Entra client secret stored as a plain string in the stack's account and region.
  - Its complete ARN exported as `ENTRA_OIDC_SECRET_ARN`.
  - WhatsApp and Teams JSON secrets populated after deploy.
- **Environment:** values from `deploy/staging.env.example`:
  - `STAGE`, `STACK_NAME`, `CDK_DEFAULT_ACCOUNT`, `CDK_DEFAULT_REGION`, `COGNITO_DOMAIN_PREFIX`
  - `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_OIDC_SECRET_ARN`
  - `WHATSAPP_TEMPLATE_NAME`, `WHATSAPP_TEMPLATE_LANGUAGE`
  - `TEAMS_APP_INSTALLED`, `TEAMS_APP_ID`
  - optional `PUBLIC_APP_URL`
  - No secrets in env files.
- **Meta:** approved `event_poll_invite` template in the configured language; webhook registered to the `WhatsAppWebhookUrl` output.
- **Teams:** Graph application permissions with admin consent; app package uploaded and installed; redeploy with `TEAMS_APP_INSTALLED=true`.
- **Git:** deploy from a clean, committed, reviewed revision on `main`.

---

## 7. Ground rules for the next session

These come from the Minfy Team Rules and the workspace rules:

- **Ask before destructive or outbound actions.** This includes pushes, deletions, deployments, migrations, infrastructure changes, permission changes, anything touching production, and any `frontend:rollback` or `frontend:prune --apply`.
- **Do not read or print secrets.** Do not print `.env`, Secrets Manager values, tokens, keys or the `client_secret` field of synthesized templates. If a secret shows up in the workspace, stop, do not repeat it, and tell the user to rotate it and raise a security incident.
- **Do not claim live integrations work** until they are tested with real Entra, WhatsApp and Teams.
- **Do not copy code or data between client repos.**
- **Do not weaken security controls**, including tests, lint rules, `.cursorignore`, branch protection or `scripts/dependency-policy.json`. New licence exceptions need IT Security review.
- **Do not force-push.**
- Keep PowerShell commands PowerShell-compatible. Use `;` instead of `&&`, and avoid `head`/`tail`.
- Long-running commands (build, test, CDK synth, `test:e2e`) can exceed the 30 s foreground timeout. Run them in the background and poll.
- With local AWS credentials present, `npx cdk synth` uses the credentials' account. To synthesize with a fixed test account, run the CDK app directly: `npx tsx bin/app.ts` in `packages/infra` with `CDK_OUTDIR=cdk.out/<name>`.

---

## 8. Useful commands

```powershell
# Install and verify
npm ci
npm run build
npm run typecheck
npm run lint
npm test
npm run test:e2e
npm audit
npm audit signatures
npm run deps:check
npm run teams:validate

# Infrastructure
npm run cdk:synth
npm run deploy:staging:dry-run
npm run deploy:staging                 # real deploy, needs approval

# Frontend releases (real AWS, need approval)
npm run frontend:releases
npm run frontend:rollback -- --release <releaseId> --dry-run
npm run frontend:prune                 # dry run; add -- --apply to delete

# DynamoDB Local integration tests
docker run -d --rm -p 8000:8000 --name eventvote-ddb-local amazon/dynamodb-local:latest -jar DynamoDBLocal.jar -inMemory -sharedDb
$env:DYNAMODB_LOCAL_ENDPOINT='http://localhost:8000'; npx vitest run packages/backend/src/dynamodb.integration.test.ts
docker stop eventvote-ddb-local
```

---

## 9. Key references

- `docs/STAGING_RELEASE_CHECKLIST.md`: release gates, prerequisites, deploy steps, smoke tests, UAT cases, rollback drill, sign-off.
- `README.md`: architecture, Phases 4–6, deployment instructions, external configuration, rollback and remaining tasks.
- `STARTER_PROMPT.md`: original project brief.
- `deploy/staging.env.example`: staging environment template.
- `scripts/dependency-policy.json`: licence and registry policy.
- The governance pack (`team-rules.md`, `.cursor/rules/*.mdc`, `AGENTS.md`, `.cursorignore`) applies to this repo.
