# EventVote — Internal Event Voting Platform

A minimal, secure internal employee voting platform built as a TypeScript monorepo hosted on AWS.

## Architecture & Monorepo Layout

- `packages/shared` (`@eventvote/shared`) — Domain types, Zod validation schemas, E.164 phone normalization, CSV import validator & formula-safe results exporter, identity matching, self-vote prevention, and published-poll immutability rules.
- `packages/backend` (`@eventvote/backend`) — API Gateway HTTP API v2 Lambda handler, SQS notification worker Lambda (partial batch failure), EventBridge Scheduler reminder Lambda, DynamoDB single-table atomic `TransactWriteItems` repository, Cognito/Entra JWT verifier, WhatsApp Cloud API & Microsoft Teams proactive adapters, and an isolated local development server.
- `packages/frontend` (`@eventvote/frontend`) — React 19, Vite, TypeScript, Tailwind CSS v4 (design tokens in `src/index.css`), and Radix UI primitives implementing the event-first navigation (`Events`, `Settings`), a guided event overview, CSV roster preview/import, WhatsApp-simple poll builder with mobile preview, aggregate results dashboard, and a standalone mobile-first `/vote/:pollId` route. Shared UI building blocks live in `src/components/ui/` (see [Phase 4](#phase-4-uiux-refinement-completed)).
- `packages/infra` (`@eventvote/infra`) — AWS CDK v2 (TypeScript) stack defining DynamoDB (PITR + KMS), Cognito federated with Microsoft Entra ID (OIDC + PKCE + `event-handlers` group), API Gateway HTTP API with JWT authorizer, Lambdas, SQS + DLQ, EventBridge Scheduler, Secrets Manager, S3 private origin + CloudFront OAC, and CloudWatch alarms.

## Security & Privacy Controls

- **Fail-closed production config**: Production (`APP_ENV=production`) refuses to start with local dev auth, in-memory storage, fake messaging adapters, or missing Cognito identifiers. Tests strictly forbid live messaging calls.
- **Authoritative identity matching**: Employees are matched exclusively by verified Entra Object ID, corporate email, or employee ID — never by display name or mobile number alone.
- **Portal isolation & handler RBAC**: Employees only access `/vote/:pollId` and are blocked (`403`) from all management APIs. Handlers can only access events they own or are explicitly assigned to.
- **One anonymous ballot per employee per poll**: DynamoDB `TransactWriteItems` writes a voter participation lock (`ConditionExpression: attribute_not_exists(PK)`) completely separated from the anonymous ballot record (which stores zero voter PII). Handler reports and CSV exports expose aggregate counts, turnout, and pending non-voters only.
- **Ballot integrity**: Self-voting on linked employee options (and employee-targeted Yes/No questions) is blocked client- and server-side. Published polls reject edits to questions, question types, or options.
- **Messaging safeguards**: WhatsApp enforces explicit `whatsappOptIn` and approved templates. Teams personal proactive notifications require tenant app installation/authorization and a verified Entra Object ID — SSO sign-in alone is never treated as Teams messaging consent.

## Local Development

```bash
npm install
npm run dev
```

- Frontend: `http://localhost:5173` (management portal at `/events`, standalone employee voting at `/vote/:pollId`)
- Backend API: `http://localhost:3001` (pre-seeded with illustrative fictional data in memory)
- Local development uses isolated `AUTH_MODE=dev` and `MESSAGING_MODE=fake` adapters. Switch between Handler and Employee personas from the top-right account menu or the local dev banner on `/vote/:pollId`.

## Workflow Screenshots

Captured from the running local app (dev auth, fictional seed data) by an automated walkthrough, so they always reflect the real UI: `npm run screenshots` (see [Refreshing the screenshots](#refreshing-the-screenshots)). Files live in [`docs/screenshots/`](docs/screenshots/).

### Event handler workflow (desktop, 1440 px)

| Step | Screen |
|---|---|
| Events list (search, status filter, sortable columns) | ![Events list](docs/screenshots/01-events-list.png) |
| Create event | ![Create event dialog](docs/screenshots/02-create-event-dialog.png) |
| Create event: inline validation, focus on first error | ![Create event validation](docs/screenshots/19-create-event-validation.png) |
| Event overview ("Get this event ready" checklist) | ![Event overview](docs/screenshots/03-event-overview.png) |
| Employee roster | ![Employee roster](docs/screenshots/04-employees-roster.png) |
| CSV import preview (duplicates and invalid rows flagged) | ![CSV import preview](docs/screenshots/05-csv-import-preview.png) |
| Event polls | ![Event polls](docs/screenshots/06-event-polls.png) |
| Poll builder | ![Poll builder](docs/screenshots/07-poll-builder.png) |
| Poll builder: validation on publish | ![Poll builder validation](docs/screenshots/20-poll-builder-validation.png) |
| Mobile preview of the poll | ![Mobile preview](docs/screenshots/08-poll-mobile-preview.png) |
| Publish confirmation (what will happen, before it happens) | ![Publish confirmation](docs/screenshots/21-publish-confirmation.png) |
| Published poll (questions locked) | ![Published poll settings](docs/screenshots/09-published-poll-settings.png) |
| Poll results (aggregate only) | ![Poll results](docs/screenshots/10-poll-results.png) |
| Remind pending voters | ![Remind pending voters](docs/screenshots/11-remind-pending-dialog.png) |

### Employee voting (mobile `/vote/:pollId`, 390 px)

| Step | Screen |
|---|---|
| Identity picker (local dev) | ![Identity picker](docs/screenshots/12-vote-identity-picker.png) |
| Unlisted employee blocked | ![Not eligible](docs/screenshots/13-vote-not-eligible.png) |
| Self-vote option disabled | ![Self-vote disabled](docs/screenshots/14-vote-self-option-disabled.png) |
| Submitting early: inline error, focus on first unanswered question | ![Validation error](docs/screenshots/22-vote-validation-error.png) |
| Option selected with anonymous note | ![Option selected](docs/screenshots/15-vote-option-selected.png) |
| Ballot recorded | ![Vote recorded](docs/screenshots/16-vote-recorded.png) |
| Repeat vote prevented | ![Already voted](docs/screenshots/17-vote-already-recorded.png) |
| Employee blocked from the management portal (desktop) | ![Portal restricted](docs/screenshots/18-employee-blocked-from-portal.png) |

### Event handler workflow (mobile, 390 px)

| Step | Screen |
|---|---|
| Events as cards | ![Mobile events](docs/screenshots/23-mobile-events-list.png) |
| Navigation drawer | ![Mobile navigation](docs/screenshots/24-mobile-navigation.png) |
| Employee roster as cards | ![Mobile roster](docs/screenshots/25-mobile-event-employees.png) |
| Poll builder with sticky actions | ![Mobile builder](docs/screenshots/26-mobile-poll-builder.png) |
| Results | ![Mobile results](docs/screenshots/27-mobile-results.png) |

### Refreshing the screenshots

The walkthrough creates an event, imports a CSV, builds and publishes a poll, votes as employees and closes the event, asserting the business rules as it goes. It uses a locally installed Microsoft Edge (or Chrome via `BROWSER_CHANNEL=chrome`, or any Chromium via `BROWSER_PATH`) and refuses to run against non-local URLs.

```bash
npm run dev          # terminal 1
npm run screenshots  # terminal 2
```

The dev backend is in-memory, so the run changes the seed data. Restart `npm run dev` before re-running (the script stops with a clear message if the seed votes were already used).

## Verification Commands & Latest Results

```bash
npm audit
npm audit signatures
npm run deps:check      # lockfile registry/integrity + licence policy (scripts/dependency-policy.json)
npm run build
npm run typecheck
npm run lint
npm run test
npm run test:e2e        # starts local servers & runs all 41 browser journey/a11y checks without writing PNGs
npm run teams:validate
npm run deploy:staging:dry-run
npm run cdk:synth
npm run screenshots     # needs `npm run dev` running; see "Refreshing the screenshots"
```

### Real DynamoDB Local validation

The DynamoDB integration suite (`packages/backend/src/dynamodb.integration.test.ts`) runs against an in-process wire-protocol server by default and switches to real `amazon/dynamodb-local` whenever `DYNAMODB_LOCAL_ENDPOINT` is set:

```bash
docker run -d --rm -p 8000:8000 amazon/dynamodb-local:latest -jar DynamoDBLocal.jar -inMemory -sharedDb
DYNAMODB_LOCAL_ENDPOINT=http://localhost:8000 npx vitest run packages/backend/src/dynamodb.integration.test.ts
```

### Completed in the previous iteration (verified)

- **Delivery-time revalidation**: `NotificationProcessor.processEnvelope` re-reads event, poll, and employee records from storage after claiming each job, skipping with `skipped_poll_closed`, `skipped_not_eligible`, `skipped_opt_out`, `skipped_no_teams_consent`, or `skipped_already_voted` before invoking any channel adapter.
- **Concurrent roster-modification guards on atomic voting**: `submitBallotAtomic` verifies the matched employee's `updatedAt` timestamp and authoritative corporate identity attributes (`entraObjectId`, `corporateEmail`, `employeeId`) inside the DynamoDB `TransactWriteItems` `ConditionCheck`, rejecting concurrent identity reassignments with `403 NOT_ELIGIBLE` and concurrent metadata modifications with `409 ROSTER_MODIFIED`.
- **WhatsApp webhook resilience & notification status reporting**: `extractWhatsAppStatusEvents` orders multi-event batches by provider timestamp; `applyWhatsAppDeliveryStatus` tracks `providerStatusTimestamp`, deduplicates repeated webhooks, blocks out-of-order regressions (including `failed -> sent` and `delivered/read -> failed`), and returns `{ received, updated, duplicates, outOfOrder, unknown }`. `DeliverySummary` now exposes `read`, `byStatus`, and `skipReasons` alongside per-channel totals.
- **Microsoft Teams app manifest & permissions**: Added `teams/manifest.json` (v1.19 with `pollPublished` and `pollReminder` activity types), `teams/color.png`, `teams/outline.png`, `teams/entra-permissions.json` (`TeamsActivity.Send`, `TeamsAppInstallation.ReadForUser.All`, `User.Read.All`), and `scripts/package-teams-app.mjs` (`npm run teams:validate` / `npm run teams:package`).
- **Reproducible AWS staging deployment**: Parameterized `packages/infra` with `STAGE` / `STACK_NAME`, added `CloudFrontDistributionId` and Secrets Manager ARN outputs, pinned `aws-cdk` CLI (`2.1151.0`), and added `deploy/staging.env.example` plus `scripts/deploy-staging.mjs` (`npm run deploy:staging:dry-run` / `npm run deploy:staging`).
- **CI workflow**: Added `.github/workflows/ci.yml` running build + Lambda bundling, ESLint, TypeScript checks, unit/integration tests, Teams manifest validation, production & staging CDK synthesis, and real `amazon/dynamodb-local` integration tests.
- **Verification results**: `npm run build`, `npm run typecheck`, `npm run lint`, `npm run test` (6 test files / 26 tests passed), `npm run teams:validate`, `npm run deploy:staging:dry-run` (staging CDK synth), `npm run cdk:synth` (production CDK synth), and `packages/backend/src/dynamodb.integration.test.ts` against real `amazon/dynamodb-local:latest` (9/9 tests passed) all succeeded.

## Phase 4: UI/UX refinement (completed)

Scope: front-end only. **No backend, shared-schema, IAM or infrastructure behaviour changed.** Every client-side check mirrors a server rule and never replaces it; the existing server tests are untouched and still pass.

### What changed

**Design system.** Colour, radius and focus tokens are defined once in `packages/frontend/src/index.css` (`@theme`: `brand`, `brand-strong`, `brand-soft`, `canvas`, `sidebar`) and reused everywhere; hard-coded hex values were removed. New shared components in `src/components/ui/`: `Field` (label, hint, error and ARIA wiring), `ConfirmDialog`, `Alert`, toasts, `Skeleton`/`LoadingRegion`, `Tabs`, `Switch`, `ChoiceGroup` (native radios, with card and segmented variants), `PageHeader`/`Breadcrumbs`/`BackLink`, `EmptyState`, `Pagination`, `Progress`. Dialogs become bottom sheets on phones.

**Navigation.** One shell for every handler screen: skip link, responsive drawer on mobile, `aria-current`, breadcrumbs on poll pages and a "back to event" path from builder and results. Event detail is a tabbed hub (Overview, Employees, Polls, Results) that remembers the tab in the URL and opens on the most useful one. The Overview tab is a "Get this event ready" checklist (add employees, create poll, publish) with the next action highlighted.

**Simplified flows.**
- *Create event*: one short dialog; validation shows after the first submit attempt, focuses the first invalid field and explains the closing-time rule.
- *CSV import*: choose file or paste, default country code, add-to or replace-list choice, live preview with ready/duplicate/invalid counts and per-row reasons, template download, and a plain statement of what will be removed before a replace.
- *Poll builder*: a single page (title optional, question, type, options, deadline, channels). Pick-from-roster options keep the self-vote protection. Option reordering moves one step at a time. Preview opens the real mobile voting card. Channels show how many people each one will actually reach, and the default follows who is reachable (for example "Share link only" for a roster with no opt-ins). Publishing opens a confirmation listing exactly what will happen.
- *Reminders*: send now or schedule, with per-channel reach and the rule that only non-voters are contacted.
- *Destructive or outward-facing actions* (close event/poll, delete, publish, remind) always go through `ConfirmDialog`; failures keep the dialog open and show the server message instead of an unhandled error.

**Mobile employee voting** (`/vote/:pollId`). Each question is a `fieldset` of native radios or checkboxes (correct roles, arrow keys and screen-reader state), 16 px text and 52 px-high options (no iOS zoom), `maxSelections` enforced with a live count, a self-vote option explained instead of hidden, an anonymous reason field with a character count, and a sticky submit bar showing the deadline and a "vote is final and anonymous" note. Submitting early shows an inline message and moves focus to the first unanswered question rather than disabling the button. After submitting, focus moves to the confirmation heading. Unlisted, closed, not-yet-open and already-voted states each have their own message.

**Loading, errors, accessibility.** Skeleton placeholders replace blank screens; background refreshes are silent so open dialogs are not unmounted; a top-level `ErrorBoundary` prevents blank pages. Document titles per route, one `h1` per page, labelled controls, `aria-sort` on sortable columns, reduced-motion support, and tables that become cards below the `md` breakpoint. Low-contrast text (`slate-400` for text) was replaced; contrast was handled by choosing darker tokens, not by automated measurement.

**Bugs found and fixed during this phase.**
- *Poll builder duplicate on retry*: if publish failed after the draft was created, a retry created a second poll. The builder now remembers the saved draft id and updates it (asserted by the walkthrough: exactly one poll is created).
- *First-visit race in local dev*: with no stored dev persona, the first API call on a management page could go out unauthenticated ("Sign in required" until retry). The default `handler-1` persona is now resolved when auth state is created.
- Unhandled promise rejections on close event, delete draft, export and close poll; the stale "Please fix the highlighted fields" banner that outlived the errors; and a missing favicon request (404) on every page load.

### Verification results (this iteration)

| Check | Result |
|---|---|
| `npm run build` | passed (frontend bundle 556 kB, 170 kB gzip; Vite warns above 500 kB) |
| `npm run typecheck` | passed (all four workspaces) |
| `npm run lint` | passed, 0 errors, 0 warnings |
| `npm run test` | **47 tests in 7 files passed** (was 26 in 6): +21 frontend tests covering the voting card (self-vote, `maxSelections`, validation, preview), payload building, and every client validator |
| `npm run teams:validate` | passed |
| `npm run deploy:staging:dry-run`, `npm run cdk:synth` | passed (local build and synth only; nothing deployed) |
| `npm run screenshots` | **41 of 41 checks passed** (below) |

The automated walkthrough (Microsoft Edge, desktop 1440 px and phone 390 px) drives the whole journey and asserts:
- *Create event*: empty submit flags the field and moves focus to it; event persists as a draft.
- *CSV import*: 5 rows give 3 ready, 1 duplicate and 1 invalid; the bare 10-digit number is normalised with the default country code; 3 employees stored.
- *Poll*: an empty poll cannot be published; publishing creates exactly one active poll and activates the draft event; published questions are locked.
- *Close event*: the event closes and its active polls close automatically.
- *Voting*: the self option is disabled; an incomplete ballot is blocked with focus on the first unanswered question; the vote is recorded and the ballot count increases; a repeat voter and an unlisted employee are refused; an employee is refused on the management portal.
- *Quality*: no horizontal overflow at 390 px on any visited screen; no console, page or API errors on any flow; a lightweight accessibility audit on the main screens (named buttons and links, labelled fields, exactly one `h1`, real document titles), plus tap-target size on phone screens (at least 24 px, the WCAG 2.2 AA minimum, on the handler events list and poll builder; at least 32 px on the voter flow).

### New dependency

| Package | Version | Licence | Where / why |
|---|---|---|---|
| `playwright-core` | 1.66.0 | Apache-2.0 | root `devDependency`, used only by `scripts/capture-screenshots.mjs`. Downloads no browsers; drives the locally installed Edge or Chrome. |

`axe-core` was considered for the accessibility audit and **not** added because it is MPL-2.0 (weak copyleft); the script's built-in audit is deliberately limited (see below).

### Remaining tasks

- **Manual accessibility pass.** The automated audit is intentionally basic. Still to do by a person: screen-reader walkthrough (NVDA and VoiceOver) of voting and poll creation, keyboard-only pass, 200% zoom, and a measured colour-contrast review (or an approved `axe-core` run, which needs IT Security sign-off for the MPL-2.0 licence).
- **Real-device testing.** Layouts were verified with Chromium emulation at 390 px only. Check on physical iOS Safari and Android Chrome (safe-area insets, on-screen keyboard with the sticky submit bar).
- **Reference fidelity.** The two reference images in `ui-references/` guided layout and hierarchy; the result is not pixel-matched. A design review should confirm that is acceptable.
- **Bundle size.** The single 556 kB chunk could be split per route with `React.lazy` (employee voting is the one that benefits most on mobile networks).
- **`npm audit`** reports 4 findings (1 moderate, 1 high, 2 critical) in `vitest`/`@vitest/mocker`, `tinypool` and `zod`. They pre-date this phase (the lockfile change here adds only `playwright-core`) and were not changed, because fixes need major upgrades. Triage with IT Security.
- **Not covered by this phase**: live Cognito/Entra sign-in screens, real WhatsApp/Teams delivery, and any change to the production infrastructure (see below).
- **Possible follow-ups**: drag-and-drop option ordering, dark mode, localisation of dates and copy, and an axe-style check in CI once a licence decision is made.

## Phase 5: AWS Staging Readiness & Security Hardening (completed)

### Completed changes

- **Dependency vulnerability remediation (`npm audit` = 0 vulnerabilities)**:
  - Upgraded `zod` (`^4.6.7`, MIT) in `@eventvote/shared` and `@eventvote/backend` to remediate GHSA-mrhx-c7xc-m3w5 (high severity memory exhaustion on oversized constrained collections).
  - Upgraded `vitest` (`^5.1.2`, MIT) in the root workspace and `vite` (`^6.4.6`, MIT) in `@eventvote/frontend` to remediate the `tinypool` / `@vitest/mocker` / `vitest` advisories (2 critical, 1 moderate).
- **Microsoft Entra ID federation redirect URIs, secret provisioning, and identity claim mapping**:
  - Corrected the Entra ID OIDC App Registration Web Redirect URI to `https://<CognitoDomain>/oauth2/idpresponse` and exported it directly as `EntraOidcRedirectUri` alongside `CognitoCallbackUrl` (`<CloudFrontUrl>/auth/callback`) from `EventVotingStack`.
  - Added `ENTRA_OIDC_SECRET_ARN` (`entraOidcSecretArn`) support in `packages/infra` and `deploy/staging.env.example` so live staging deployments import a pre-provisioned AWS Secrets Manager secret rather than wiring Cognito to an auto-generated placeholder secret. Half-configured Entra parameters (`ENTRA_TENANT_ID` without `ENTRA_CLIENT_ID` or vice versa) now fail closed at synth/deploy time.
  - Added `cognitoIdentityProvider` to `FrontendRuntimeConfig` (`/config.json`) so the SPA only passes `identity_provider=MicrosoftEntraID` when Entra federation is actually enabled on the stack.
  - Hardened `verifyCognitoToken` and `mapCognitoClaimsToIdentity` (`packages/backend/src/auth/cognito.ts`) to require Cognito ID tokens (`token_use === 'id'`), normalize `email` / `preferred_username` / `upn`, `custom:entra_oid` / `oid`, and `custom:employee_id` / `employeeid`, and map `cognito:groups` (`event-handlers`, `event-admins`).
- **Employee identity matching, handler permissions, and ballot privacy**:
  - Hardened `matchEmployeeIdentity` (`packages/shared/src/voting-rules.ts`) with case-insensitive Entra OID normalization and identity-conflict guards so a token carrying an Entra OID (or employee ID) that contradicts a roster row's bound Entra OID / employee ID will not match even if an email collides.
  - Added duplicate `entraObjectId` detection in both CSV import preview (`packages/shared/src/csv.ts`) and `EmployeeService`.
  - Fixed case-insensitive handler assignment matching in `canHandlerAccessEvent` across Cognito `subject`, `corporateEmail`, and `entraObjectId`.
  - Decoupled anonymous ballot timestamps from voter participation timestamps by coarsening `AnonymousBallot.submittedAt` to the UTC minute (`YYYY-MM-DDTHH:MM:00.000Z`) while keeping `VoterParticipation.votedAt` exact, eliminating millisecond timestamp correlation in DynamoDB.
- **Staging configuration, IAM least privilege, and deployment hardening**:
  - Scoped `apiFn`'s `iam:PassRole` policy with `Condition: { StringEquals: { 'iam:PassedToService': 'scheduler.amazonaws.com' } }`.
  - Fixed `/api/me` `whatsappConfigured` detection so it recognizes `WHATSAPP_SECRET_ARN` (since `phoneNumberId` lives inside `WhatsAppCloudSecret`).
  - Updated `scripts/deploy-staging.mjs` to validate `ENTRA_OIDC_SECRET_ARN` when Entra federation is enabled, upload root static assets (such as `favicon.svg`) alongside `assets/`, `index.html`, and `/config.json`, and print `EntraOidcRedirectUri` and `CognitoCallbackUrl` post-deploy.
- **WhatsApp & Teams failure handling**:
  - Hardened `WhatsAppCloudAdapter` and `TeamsProactiveAdapter` to classify invalid/unpopulated JSON secrets as non-retryable `failed` (avoiding wasted SQS retries), catch network/timeout errors as retryable `failed`, and invalidate cached secrets/tokens on `401`/`403` so rotated credentials recover cleanly.
  - Wrapped `adapter.send` inside `NotificationProcessor.processEnvelope` so unexpected adapter exceptions always transition jobs from `sending` to `failed` and return `retryable: true` instead of stranding jobs in `sending`.
- **Frontend route-based code splitting & CI browser journey automation**:
  - Converted all route pages in `packages/frontend/src/App.tsx` to `React.lazy` + `Suspense`. The initial JS bundle dropped from `556.70 kB` (`169.63 kB` gzip, with Vite size warning) to `311.90 kB` (`99.41 kB` gzip, zero warnings), and `/vote/:pollId` loads a dedicated `7.21 kB` `VotePage` chunk without downloading handler portal code.
  - Added `--no-screenshots` and `--with-servers` modes to `scripts/capture-screenshots.mjs` (`npm run test:e2e`) and added a `browser-journeys` job to `.github/workflows/ci.yml` that installs Playwright Chromium and runs all 41 journey, mobile layout, tap-target, and accessibility checks automatically on every push/PR.

### Verification results (Phase 5)

| Check | Result |
|---|---|
| `npm audit` | **0 vulnerabilities** |
| `npm run build` | passed (core frontend bundle `311.90 kB` / `99.41 kB` gzip; `VotePage` `7.21 kB`; 0 Vite size warnings; 3 Lambda bundles) |
| `npm run typecheck` | passed (all 4 workspaces) |
| `npm run lint` | passed (0 errors, 0 warnings) |
| `npm run test` | **51 tests in 7 files passed** |
| `npm run test:e2e` | **41 of 41 browser journey & accessibility checks passed** |
| `npm run teams:validate` | passed |
| `npm run deploy:staging:dry-run` | passed (staging CDK synth only; nothing deployed) |
| `npm run cdk:synth` | passed (production CDK synth only; nothing deployed) |

## AWS Staging Deployment Instructions, External Configuration & Rollback

> **Live integration verification status:** `Cognito + Microsoft Entra ID OIDC`, `Meta WhatsApp Cloud API`, and `Microsoft Teams proactive app` are implemented behind provider adapters, CDK constructs, and packaging scripts, **not yet verified against live corporate credentials or a live AWS staging account**. Complete the steps below and run live smoke tests before opening staging to users.

### 1. Pre-deployment external configuration

1. **AWS account bootstrap**: Run `npx cdk bootstrap aws://<AWS_STAGING_ACCOUNT_ID>/<REGION>` in the target staging account/region.
2. **Pre-provision Entra OIDC client secret in AWS Secrets Manager** (before deploying with Entra enabled):
   - Create a secret in AWS Secrets Manager in the target staging region containing the raw Entra ID App Registration client secret string (no JSON wrapper).
   - Export its full ARN as `ENTRA_OIDC_SECRET_ARN`.
3. **Configure Microsoft Entra ID App Registration**:
   - Register the Cognito OIDC callback as the **Web Redirect URI**:
     `https://<COGNITO_DOMAIN_PREFIX>.auth.<REGION>.amazoncognito.com/oauth2/idpresponse`
     (also printed as `EntraOidcRedirectUri` after deploy; do **not** register `<CloudFrontUrl>/auth/callback` in Entra ID — that URL belongs to the Cognito App Client).
   - Enable ID token issuance and configure optional/mapped claims so the ID token includes `email` (or `preferred_username`/`upn`), `oid`, and `employeeid` (via Entra ID Token Configuration / Enterprise Application Attributes & Claims).
4. **Export staging parameters**: Copy values from `deploy/staging.env.example` into your shell environment (`STAGE`, `STACK_NAME`, `CDK_DEFAULT_ACCOUNT`, `CDK_DEFAULT_REGION`, `COGNITO_DOMAIN_PREFIX`, `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_OIDC_SECRET_ARN`, `WHATSAPP_TEMPLATE_NAME`, `TEAMS_APP_INSTALLED`, `TEAMS_APP_ID`, optional `PUBLIC_APP_URL`). Never commit secrets.

### 2. Deploy to AWS staging

```bash
npm run deploy:staging:dry-run   # verifies build + CloudFormation synthesis
npm run deploy:staging           # deploys CDK stack, uploads S3 assets + /config.json, invalidates CloudFront, checks /api/health
```

### 3. Post-deployment external configuration

1. **Cognito handler access & SSO smoke test**:
   - Add authorized staging event handlers to the Cognito `event-handlers` group (and platform admins to `event-admins`).
   - Sign in at `<CloudFrontUrl>/events` and verify `GET /api/me` returns the expected `corporateEmail`, `entraObjectId`, `employeeId`, and `role`.
   - Test `/vote/:pollId` as a non-handler employee and confirm `/events` is blocked (`403`).
2. **Meta WhatsApp Cloud API** (optional until enabled):
   - Populate `WhatsAppSecretArn` out-of-band with JSON: `{"accessToken":"...","phoneNumberId":"...","appSecret":"...","webhookVerifyToken":"..."}`.
   - Register the `WhatsAppWebhookUrl` output (`<ApiEndpoint>/api/webhooks/whatsapp`) in Meta Developers with the same verify token and subscribe to the `messages` webhook field (delivery statuses arrive in it). The IT team's step-by-step guide for both WhatsApp and Teams is [`docs/INTEGRATIONS_SETUP_GUIDE.md`](docs/INTEGRATIONS_SETUP_GUIDE.md).
   - Obtain Meta template approval for `WHATSAPP_TEMPLATE_NAME` (`event_poll_invite`, 4 body text parameters: event title, poll title, vote URL, poll deadline) and record explicit recipient `whatsappOptIn` consent.
3. **Microsoft Teams proactive notifications** (optional until enabled):
   - Populate `TeamsSecretArn` out-of-band with JSON: `{"clientId":"...","clientSecret":"...","tenantId":"...","teamsAppId":"..."}`.
   - Package the Teams app: `TEAMS_APP_ID=<UUID> TEAMS_ENTRA_CLIENT_ID=<UUID> PUBLIC_APP_URL=<CloudFrontUrl> npm run teams:package`.
   - Upload `teams/dist/eventvote-teams-app.zip` to the Microsoft Teams Admin Center, grant tenant admin consent for the Microsoft Graph Application permissions in `teams/entra-permissions.json` (`TeamsActivity.Send`, `TeamsAppInstallation.ReadForUser.All`, `User.Read.All`), install the app for target employees, then redeploy with `TEAMS_APP_INSTALLED=true`.
4. **Custom HTTPS domain (optional)**: Attach a custom domain + ACM certificate (in `us-east-1`) to CloudFront and set `PUBLIC_APP_URL`.

### 4. Rollback procedures

- **Frontend rollback (fast, zero-downtime)**: every `npm run deploy:staging` keeps previous hashed `/assets/*` files (no `--delete`) and snapshots `index.html`, `config.json` and an asset manifest under `releases/<releaseId>/` (private: CloudFront is denied read access). Run `npm run frontend:releases` to list releases, then `npm run frontend:rollback -- --release <releaseId> [--with-config] [--dry-run]`. The rollback verifies that every asset of the target release still exists, restores `index.html` (and optionally `config.json`), updates `releases/current.json` and invalidates CloudFront.
- **Frontend asset retention**: `npm run frontend:prune` (dry run by default; add `-- --apply`) removes release snapshots older than the newest 10 (`--keep <n>`) and assets that no retained or live release references. The live release is always kept. Deleted objects stay recoverable as S3 noncurrent versions for 90 days (bucket lifecycle rule; the newest 5 noncurrent versions of each object are always kept).
- **Backend / Infrastructure rollback**: Check out the last known good Git commit and re-run `npm run deploy:staging` (CloudFormation automatically rolls back failed stack updates; stateful resources — DynamoDB, S3, Cognito User Pool, Secrets Manager, CloudWatch Logs — have `RemovalPolicy.RETAIN` to prevent accidental data loss).
- **Messaging kill-switch**: To immediately halt outbound Teams notifications without rolling back the app, redeploy with `TEAMS_APP_INSTALLED=false`; for WhatsApp, rotate or clear the token in `WhatsAppSecretArn` (cache expires within 5 minutes, or immediately on `401`/`403`).
- **Database recovery**: `EventVotingTable` has DynamoDB Point-in-Time Recovery (PITR) enabled for restoring to a prior timestamp into a new table if needed.

## Phase 6: Release readiness (completed)

- **Frontend asset retention and rollback**: deployments no longer delete previous hashed assets (which broke open sessions loading lazy route chunks and made S3-version rollbacks point at missing files). Each deployment records an immutable release snapshot and a live-release pointer; `scripts/frontend-release.mjs` lists, rolls back (with an asset-presence check) and prunes releases. The frontend bucket gained lifecycle rules (noncurrent versions expire after 90 days, incomplete multipart uploads after 7 days) and a bucket-policy deny that keeps `releases/*` out of CloudFront. Real deployments refuse to run from an uncommitted working tree (`--allow-dirty` to override) or when the active AWS credentials (`aws sts get-caller-identity`) belong to a different account than `CDK_DEFAULT_ACCOUNT` (the CDK CLI always deploys to the credentials' account).
- **Entra secret validation at the CDK level**: `resolveEntraFederationConfig` (`packages/infra/lib/entra-config.ts`) requires `entraTenantId`, `entraClientId` and `entraOidcSecretArn` together, checks both IDs are GUIDs, and requires a complete Secrets Manager ARN in the stack's own account and region. The stack no longer generates a placeholder Entra secret, and outputs `EntraFederation: enabled|disabled`. `WHATSAPP_TEMPLATE_LANGUAGE` is now passed through to the Lambdas (it was hard-coded to `en`) and validated.
- **Dependency security in CI**: new `Dependency Security & Licence Policy` job runs `npm audit --omit=dev --audit-level=low`, `npm audit --audit-level=high`, `npm audit signatures` and `npm run deps:check` on every push, PR and weekly schedule. `.github/dependabot.yml` opens grouped weekly npm and GitHub Actions update PRs.
- **Staging deployment and UAT checklist**: [`docs/STAGING_RELEASE_CHECKLIST.md`](docs/STAGING_RELEASE_CHECKLIST.md) covers release gates, prerequisites, deployment, smoke tests, 37 UAT cases, the rollback drill and sign-off.

## Phase 7: AWS staging deployment (Cognito-only)

- First staging deployment to `ap-south-1`, without Entra federation and with unpopulated messaging secrets. Results for every row are recorded in [`docs/STAGING_RELEASE_CHECKLIST.md`](docs/STAGING_RELEASE_CHECKLIST.md). Voting security, privacy and the frontend rollback drill passed against the live stack.
- **Fixed on staging**:
  - SPA routing now uses a viewer-request CloudFront Function on the static site behavior (`packages/infra/lib/spa-routing.ts`) instead of distribution-wide custom error responses, which had turned `/api/*` 403/404 responses into `200` HTML.
  - The WhatsApp webhook fails closed (`403` / `503`) instead of returning `500` while its secret is unpopulated.
- **Non-interactive deploys**: CDK cannot prompt for IAM-change approval without a terminal, so `deploy-staging.mjs` stops in that case. After reviewing `cd packages/infra; npx cdk diff EventVotingPlatformStagingStack`, run `node scripts/deploy-staging.mjs --approve-reviewed-diff`.

### Remaining tasks

- **Live integration verification**: Entra ID OIDC login and claim mapping, real WhatsApp Cloud API delivery and webhook status updates, and real Microsoft Teams activity feed notifications, using corporate credentials (prerequisites P1 and P5–P11 in the checklist).
- **Manual accessibility & physical device pass**: Screen-reader walkthrough (NVDA and VoiceOver), keyboard-only pass, 200% zoom, measured colour-contrast review (or IT Security-approved `axe-core` run), and physical iOS Safari / Android Chrome testing.
- **Design review**: Confirm visual fidelity against `ui-references/`.
