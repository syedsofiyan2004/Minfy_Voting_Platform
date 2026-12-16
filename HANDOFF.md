# EventVote – Session Handoff

Last updated: Wednesday, Dec 16, 2026

Use this file to brief a new chat session. It covers what was done, the current git state, what still needs doing, and the rules to follow.

---

## 1. Project overview

EventVote is an internal event voting platform, built as a TypeScript npm-workspaces monorepo:

| Package | Purpose |
|---|---|
| `packages/shared` | Shared domain rules (voting rules, identity matching, CSV parsing, Zod schemas) |
| `packages/backend` | API Gateway Lambda handler, SQS notification worker, EventBridge reminder Lambda, DynamoDB + in-memory repositories, Cognito JWT verification, WhatsApp and Teams adapters |
| `packages/frontend` | Vite + React 19 + React Router v7 + Tailwind v4 SPA |
| `packages/infra` | AWS CDK v2 stack (S3 + CloudFront, Cognito federated to Entra ID, API Gateway, DynamoDB, SQS, Scheduler, Secrets Manager, CloudWatch alarms) |

- Repo: https://github.com/syedsofiyan2004/Minfy_Voting_Platform
- Local path: `d:\Ritayan's Projects\Events_handler`
- Owner: Ritayan Banerjee (IT/Security) · Client context: Minfy Technologies (multi-client SI)

---

## 2. Current git state

| Item | State |
|---|---|
| `main` (local and `origin/main`) | `80e74cf` – "Prepare AWS staging: dependency fixes, Entra federation, identity hardening, lazy routes, CI browser checks" |
| Staging work | Committed directly to `main` (29 files, +915 / −504). Parent chain: `1784c89` → `80e74cf` |
| `feature/eventvote-hardening-ci-deploy` | **Deleted** on GitHub and locally (content was identical to `main`) |
| `backup/single-commit-3fdbf87` | Still exists locally (`3fdbf87`, "Add CI, Teams manifest, staging deploy workflow, and delivery revalidation"). Not pushed. Not touched. Pending a decision on whether to delete |
| `.env` (repo root) | Git-ignored (`.gitignore:5`). Contents were never read or committed. Do not commit it |

History note: an earlier direct push attempt was rejected as non-fast-forward because `origin/main` had two merge commits (`f205e37`, `1784c89`) from PRs #1 and #2 that were not in the feature branch. Their tree content matched the base, so the staging commit was cherry-picked onto `origin/main` and pushed. No force push was used.

---

## 3. What was completed (Phase 5: AWS Staging Readiness & Security Hardening)

### Dependency security
- `npm audit` went from 4 findings to **0**, using major upgrades:
  - `zod` → `^4.6.7` (shared, backend)
  - `vitest` → `^5.1.2` (root)
  - `vite` → `^6.4.6` (frontend)
  - `playwright-core` `1.66.0` (dev-only, Apache-2.0)

### Entra ID / Cognito federation
- `packages/infra/lib/event-voting-stack.ts`:
  - New optional prop `entraOidcSecretArn`. When set, the stack imports a pre-provisioned secret. Otherwise it creates a RETAINed placeholder.
  - Throws if only one of `entraTenantId` / `entraClientId` is provided (fail-closed).
  - New outputs: `EntraOidcRedirectUri` = `https://<cognito-domain>/oauth2/idpresponse` and `CognitoCallbackUrl` = `<public-url>/auth/callback`.
  - `FrontendRuntimeConfig` includes `cognitoIdentityProvider` (default `MicrosoftEntraID`).
  - `iam:PassRole` is restricted with `iam:PassedToService = scheduler.amazonaws.com`.
- `packages/infra/bin/app.ts`: `optionalEnv()` rejects empty values and `<...>` placeholders.
- Frontend `lib/auth.tsx` adds `identity_provider=MicrosoftEntraID` to the Hosted UI request.

### Identity claims and matching
- `packages/backend/src/auth/cognito.ts`: verifies `token_use === 'id'` and `aud === cognitoClientId`. Claim mapping is rewritten. Corporate email is extracted and validated.
- `packages/shared/src/voting-rules.ts`:
  - `normalizeEntraObjectId` (lowercase).
  - `matchEmployeeIdentity` detects conflicting OIDs and employee IDs.
  - `canHandlerAccessEvent` is case-insensitive against subject, corporate email, and Entra OID.
- `packages/shared/src/csv.ts`: detects duplicate Entra OIDs (`field: 'entra_object_id'`).
- `packages/backend/src/services/employee-service.ts`: normalizes OIDs; duplicate OID throws `DUPLICATE_ENTRA_OID`.

### Ballot privacy
- `packages/backend/src/services/vote-service.ts`: `AnonymousBallot.submittedAt` is coarsened to the UTC minute. This does not change voter-lock timing.
- `VoterParticipation.votedAt` and the `VOTER_LOCK` record keep exact time (in `dynamodb-repository.ts` and `memory-repository.ts`).

### WhatsApp and Teams
- `whatsapp-adapter.ts`:
  - Invalid secret JSON is classified as non-retryable `failed`.
  - 10 s `AbortSignal.timeout`.
  - Network errors are retryable.
  - 401/403 clears the cached secret.
- `teams-adapter.ts`: same secret-error classification. Token fetch is wrapped. 401 clears the cached secret and token.
- `dispatcher.ts`: adapter exceptions are caught, the job is marked `failed` with a reason, `notification.adapter_exception` is logged, and the result is retryable.
- `router.ts`: `whatsappConfigured = messagingMode === 'live' && whatsappSecretArn`.

### Frontend performance
- `packages/frontend/src/App.tsx`: every page is `React.lazy` with `Suspense` and a `RouteLoadingFallback` (`role="status"`, "Loading…"). UI is unchanged.
- Core gzip bundle down about 44%.

### Browser checks and CI
- `scripts/capture-screenshots.mjs`: `--no-screenshots`, `--check-only`, and `--with-servers` (starts the backend dev server and Vite, waits on `/api/health` and `/`).
- Root `npm run test:e2e` runs the journey checks.
- `.github/workflows/ci.yml`: new `browser-journeys` job (Node 22, installs Chromium with `playwright-core`, runs `npm run test:e2e`).
- `scripts/deploy-staging.mjs`: validates Entra vars when any are set. Uploads static files with cache headers. Prints the Entra redirect URI and the Cognito callback URL.
- `deploy/staging.env.example`: documents `ENTRA_OIDC_SECRET_ARN`, redirect URI registration, `WHATSAPP_TEMPLATE_LANGUAGE=en`, and `TEAMS_APP_ID`.

### README
- New "Phase 5" section, verification table, "AWS Staging Deployment Instructions, External Configuration & Rollback", and a remaining-tasks list. Live integrations are explicitly marked **not verified**.

---

## 4. Verification results (from the last full run in the previous session)

| Check | Result |
|---|---|
| `npm run build` | Passed (zod rollup `@__PURE__` warnings are informational) |
| `npm run typecheck` | Passed |
| `npm run lint` | Passed |
| `npm test` (Vitest) | Passed, 51 tests |
| `npm audit` | 0 vulnerabilities |
| `cdk synth` (staging and production) | Passed |
| `npm run deploy:staging:dry-run` | Passed |
| `npm run test:e2e` (browser journeys) | 41/41 passed |

Caveats:
- These results were from the previous session's working tree. Re-run them on `main` before relying on them.
- The DynamoDB Local integration suite (`dynamodb.integration.test.ts`, needs Docker and `amazon/dynamodb-local`) was **not run**.
- The GitHub Actions result for the push to `main` (including the new `browser-journeys` job) has **not been checked**.

---

## 5. Remaining tasks

### Must do before staging go-live
1. **Re-verify on `main`:** run `npm ci`, then build, typecheck, lint, test, `test:e2e`, `cdk synth`. Check the GitHub Actions run for `80e74cf`.
2. **DynamoDB Local integration tests:** start Docker, run the `dynamodb.integration.test.ts` suite, and record the result.
3. **Entra ID live login:** register the Cognito redirect URI (`EntraOidcRedirectUri` output) in the Entra app registration. Create the OIDC client secret in Secrets Manager and set `ENTRA_OIDC_SECRET_ARN`. Test a real login end to end. Confirm the `oid`, `employeeid`, and `email` claims map correctly.
4. **WhatsApp live test:** provision the Cloud API credentials in the WhatsApp secret. Get the `event_poll_invite` template approved in the right language (`WHATSAPP_TEMPLATE_LANGUAGE`). Test a real send, the webhook (HMAC-SHA256 `X-Hub-Signature-256`), and the verify token.
5. **Teams live test:** create the Graph app with `TeamsActivity.Send`, `TeamsAppInstallation.ReadForUser.All`, and `User.Read.All`. Install the app for test users (`TEAMS_APP_ID`). Test `sendActivityNotification`.
6. **Secrets and config:** confirm all secrets are in Secrets Manager (not in env files or code). Confirm `RemovalPolicy.RETAIN` on secrets and DynamoDB, and that PITR is enabled.
7. **Staging deploy and rollback:** deploy to staging with `scripts/deploy-staging.mjs`. Practice a rollback. Confirm CloudWatch alarms and the DLQ work.

### Should do
8. **Governance:** the team rules say changes should go through a PR reviewed by the delivery lead, and that `.cursor/**`, `AGENTS.md`, and `.cursorignore` need CODEOWNERS protection (owner `@minfy/security`). The staging commit was pushed directly to `main` and skipped that review. Decide whether to enable branch protection and open a retrospective PR.
9. **Secret scanning:** turn on GitHub secret scanning and push protection. Add a pre-commit secret scanner such as gitleaks.
10. **Branch cleanup:** decide whether to delete `backup/single-commit-3fdbf87` (local only).

### Nice to have
11. Manual accessibility review.
12. Real-device testing (mobile voting flow).
13. Design review of the UI.

---

## 6. Ground rules for the next session

These come from the Minfy Team Rules and the workspace rules:

- **Ask before destructive or outbound actions.** This includes pushes, deletions, deployments, migrations, infrastructure changes, permission changes, and anything touching production.
- **Do not read or print secrets.** Do not print `.env`, Secrets Manager values, tokens, or keys. If a secret shows up in the workspace, stop, do not repeat it, and tell the user to rotate it and raise a security incident.
- **Do not claim live integrations work** until they are tested with real Entra, WhatsApp, and Teams.
- **Do not copy code or data between client repos.** This repo belongs to one client only.
- **Do not weaken security controls**, including tests, lint rules, `.cursorignore`, or branch protection.
- **Do not force-push.**
- Keep PowerShell commands PowerShell-compatible. Use `;` instead of `&&`, and avoid `head`/`tail`.
- Long-running commands (build, test, CDK synth) may exceed the 30 s foreground timeout. Run them in the background and poll.

---

## 7. Useful commands

```powershell
# Install and verify
npm ci
npm run build
npm run typecheck
npm run lint
npm test
npm audit
npm run test:e2e

# Infrastructure
npm run cdk:synth
npm run deploy:staging:dry-run

# Git state
git status
git log --oneline -5
git branch -a
```

---

## 8. Key references

- `README.md`: Phase 5 section, deployment steps, external config, rollback, and remaining tasks.
- `STARTER_PROMPT.md`: original project brief.
- `deploy/staging.env.example`: staging environment template.
- `Cursor_Teams_Ruleset_Multi-Client_SI.docx` and the governance pack (`team-rules.md`, `.cursor/rules/*.mdc`, `AGENTS.md`, `.cursorignore`) apply to this repo.
- Earlier chat transcript: `e80d90c6-51f8-4fc7-b8d1-eb038c936380` (in the Cursor agent transcripts folder).
