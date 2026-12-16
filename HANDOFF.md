# EventVote – Session Handoff

Last updated: Wednesday, Dec 16, 2026 (Phase 7: AWS staging deployment)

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
| `origin/main` | `9333041` – merge of PR #3 (Phase 6 release readiness). CI green: all 4 jobs |
| `phase7/staging-deployment` | Local branch based on `9333041`, with `75803e3` (non-interactive deploy flag), `06985a0` (staging defect fixes) and the Phase 7 docs commit. **Not pushed yet**; needs a PR reviewed by the delivery lead. Staging currently runs `06985a0` |
| `release/phase6-release-readiness` | Merged via PR #3; can be deleted on GitHub |
| `backup/single-commit-3fdbf87` | Local-only branch, untouched. Pending a decision on whether to delete it |
| `.env` (repo root) | Git-ignored. Contents were never read or committed. Do not commit it |

---

## 3. Completed work

### This session (Phase 7: AWS staging deployment), on branch `phase7/staging-deployment`

**Deployment (approved by the user: Cognito-only, no Entra)**
- Account `996122083346`, region `ap-south-1`, stack `EventVotingPlatformStagingStack`. The account is **shared with other projects**. Approval for EventVote staging still has to be confirmed (`AGENTS.md` is unfilled).
- Outputs:

  | Output | Value |
  |---|---|
  | App | https://d2k41picwjh9h.cloudfront.net |
  | API | https://7pqwmzmwxi.execute-api.ap-south-1.amazonaws.com |
  | CloudFront distribution | `E2M187U2BXX7GF` |
  | User Pool | `ap-south-1_5DIxsl70I` |
  | Cognito domain | `eventvote-staging-083346` |
  | `EntraFederation` | `disabled` |

- WhatsApp and Teams secrets were created but **still hold the CDK placeholder** (never populated).
- Deploy environment: `STAGE=staging`, `STACK_NAME=EventVotingPlatformStagingStack`, `CDK_DEFAULT_ACCOUNT=996122083346`, `CDK_DEFAULT_REGION=ap-south-1`, `COGNITO_DOMAIN_PREFIX=eventvote-staging-083346`, `WHATSAPP_TEMPLATE_NAME=event_poll_invite`, `WHATSAPP_TEMPLATE_LANGUAGE=en`, `TEAMS_APP_INSTALLED=false`.
- Two deploys:
  1. Frontend release `20261216T174744Z-75803e39821b`.
  2. After the fixes: `20261216T180157Z-06985a02bde6` (live).

**Defects found on staging and fixed (no scope expansion)**
- **STG-01 (High)** `06985a0`:
  - CloudFront's distribution-wide custom error responses (403/404 mapped to `/index.html` with status 200) also rewrote `/api/*` errors. Every authorization refusal reached clients as `200` HTML.
  - The backend still enforced every rule. No unauthorized ballot was stored and no data was returned.
  - Replaced by a viewer-request CloudFront Function (`packages/infra/lib/spa-routing.ts`) on the static site behavior only. It serves `index.html` for extension-less paths.
  - Side effect: missing `/assets/*` and `releases/*` now return 403 instead of HTML. This resolves the old "optional hardening" item.
- **STG-02 (Medium)** `06985a0`: the WhatsApp webhook returned `500` because the placeholder secret is not JSON. `parseWhatsAppWebhookSecretString()` now treats it as unconfigured, so the webhook fails closed (`403` verify, `503 WEBHOOK_SECRET_NOT_CONFIGURED` POST).
- **STG-03 (Low)** `75803e3`:
  - In a non-interactive shell, CDK's `--require-approval broadening` throws `TtyNotAttached` mid-deploy.
  - `deploy-staging.mjs` now stops early with guidance.
  - New `--approve-reviewed-diff` flag: use it only after reviewing `npx cdk diff`.

**Docs:** `docs/STAGING_RELEASE_CHECKLIST.md` now records the actual results of every row, a defect log and the test data left in the table. README documents the new flag.

### Previous session (Phase 6: release readiness), merged via PR #3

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

## 4. Verification results

### Phase 7 (staging, 2026-12-16)

| Check | Result |
|---|---|
| CI on `main` `9333041` | All 4 jobs passed (dependency security, lint/typecheck/test/build/synth, DynamoDB Local, browser journeys) |
| Local checks on `06985a0` | Typecheck, lint, build passed; **112 tests** passed (new SPA routing and webhook secret tests) |
| `cdk diff` | First deploy: 59 new resources, IAM scoped to the stack's own resources. Redeploy: only `SpaRoutingFunction`, a distribution update and Lambda code. No replacements |
| Health (`/api/health`) | 200, `authMode` `cognito`, `storageBackend` `dynamodb` |
| Automated staging run (script, temporary Cognito users created and deleted) | **42 of 43** after the fixes (36 of 43 before). The remaining item is the unsigned webhook POST getting `503` by design while the WhatsApp secret is unpopulated |
| Covered by that run | Security headers; caching; private release snapshots; `401` for missing and forged tokens; Hosted UI sign-in with PKCE for 4 users; `/api/me` roles; `403 HANDLER_ROLE_REQUIRED`; CSV duplicate detection; link-only publish; `NOT_ON_LIST` / `403 NOT_ELIGIBLE`; `403 SELF_VOTE_FORBIDDEN`; 10 concurrent duplicate votes giving exactly one `201` and nine `409`; results and CSV export without voter identities; DynamoDB ballots without identity attributes, minute-rounded; `POLL_CLOSED` |
| Rollback drill | Passed: list, dry run (23 of 23 assets present), rollback to the previous release (served `index.html` matched its snapshot; entry asset 200), roll forward, prune dry run (0 to prune). Both releases had identical frontend builds |
| CloudWatch alarms | Both `OK`; **no alarm actions** |

Not verified on staging (blocked by missing prerequisites):
- Microsoft Entra sign-in and the `oid` / `employeeid` claims (Entra disabled).
- WhatsApp sends, delivery-status webhook and signature rejection with a real app secret.
- Teams notifications.
- UI-level refusal messages in a browser, physical devices, and screen readers.

The verification script lives only in the git-ignored `cdk.out/phase7/staging-check.mjs`. It is not committed. To re-run it, set `APP_URL`, `USER_POOL_ID`, `TABLE_NAME` and `AWS_REGION_NAME`. It needs approval because it creates and deletes Cognito users.

### Phase 6 (local, before merge)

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

The Phase 6 gaps (GitHub Actions, release tooling against real AWS) were closed in Phase 7.

---

## 5. Outstanding tasks

### Next steps
1. **Push `phase7/staging-deployment` and open a PR** into `main`, reviewed by the delivery lead. Confirm all four CI jobs pass. Staging already runs `06985a0`.
2. **Confirm account approval:** confirm that shared account `996122083346` is approved for EventVote staging, and fill in `AGENTS.md`. If it is not approved, destroy the stack (needs approval) and redeploy to a dedicated account.
3. **Dependabot:**
   - Do **not** merge the 4 major-bump PRs that fail CI: eslint 10, @eslint/js 10, eslint-plugin-react-hooks 7, @vitejs/plugin-react 6.
   - Some npm update jobs failed. Someone with repo write access should check https://github.com/syedsofiyan2004/Minfy_Voting_Platform/network/updates/1795611525.

### Must do before staging go-live
Follow `docs/STAGING_RELEASE_CHECKLIST.md`. Rows still marked OPEN or BLOCKED there are the source of truth.

4. **Entra:**
   - Register the redirect URI `https://eventvote-staging-083346.auth.ap-south-1.amazoncognito.com/oauth2/idpresponse`.
   - Configure the claims, store the client secret, export the three Entra values and redeploy (`EntraFederation` must become `enabled`).
   - Then verify the `email` / `oid` / `employeeid` mapping via `GET /api/me`.
5. **WhatsApp live test:**
   - Populate the secret (D5) and register the webhook (D6).
   - Send to opted-in numbers and check status updates.
   - Re-test that an unsigned POST now returns `401 INVALID_WEBHOOK_SIGNATURE`.
6. **Teams live test:**
   - Admin consent, app installation, then redeploy with `TEAMS_APP_INSTALLED=true` and `TEAMS_APP_ID`.
   - Check the activity notification, and that employees without consent are skipped.
7. **CloudWatch alarms:** subscribe an SNS topic or on-call channel. Both alarms currently have no actions.
8. **Deployer identity:** the deploy used an IAM user's long-lived keys, and the CDK bootstrap roles (`cdk-hnb659fds-*-role`) are not assumable by it. Move to a role or SSO session and fix the bootstrap role trust.
9. **Node 22 LTS on the deploy machine.** Node 26 on Windows intermittently crashes `vite build` with a libuv `UV_HANDLE_CLOSING` assertion; a re-run works.
10. **UAT:** run the remaining cases with real corporate accounts and devices, then get sign-off from the delivery lead, the client product owner, IT Security and the client security contact.
11. **Staging test data:** synthetic, anonymous, closed polls remain (`evt_0485bd87-071` / `poll_89742d16-103`, `evt_514cbae2-8a8` / `poll_7da3cf2f-449`). Leave them or delete them before UAT (deleting needs approval).

### Should do
12. **Governance:** enable branch protection on `main`, add CODEOWNERS for `.cursor/**`, `AGENTS.md` and `.cursorignore` (owner `@minfy/security`), and fill in `AGENTS.md` for this client.
13. **Secrets:** turn on GitHub secret scanning and push protection; add a pre-commit secret scanner such as gitleaks; record the Entra client secret expiry date and a rotation plan.
14. **Licence policy:** have IT Security approve the three reviewed exceptions in `scripts/dependency-policy.json`.
15. **Branch cleanup:** decide whether to delete `backup/single-commit-3fdbf87` and the merged `release/phase6-release-readiness`.
16. **Optional hardening:**
    - Pin GitHub Actions to commit SHAs (Dependabot will keep them updated).
    - Consider `actions/dependency-review-action` on PRs. It needs GitHub Advanced Security on private repos.
    - Custom domain and ACM certificate. Without a custom certificate, CDK warns that `minimumProtocolVersion` has no effect on the default CloudFront certificate.

### Nice to have
17. Manual accessibility pass (NVDA, VoiceOver, keyboard only, 200% zoom, measured contrast).
18. Physical iOS Safari and Android Chrome testing.
19. Design review against `ui-references/`.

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
- **Shared AWS account:** `996122083346` hosts other projects. Touch only `EventVotingPlatformStagingStack` resources, and never use or read other projects' secrets.
- **Do not add CloudFront custom error responses.** They apply to `/api/*` as well and hide authorization failures (STG-01). SPA routing belongs in `spa-routing.ts`.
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
node scripts/deploy-staging.mjs --approve-reviewed-diff   # non-interactive shell, only after reviewing `npx cdk diff`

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
