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
npm run build
npm run typecheck
npm run lint
npm run test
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

## Remaining Prerequisites for Next Iteration / Live Staging Rollout

Live integrations (`Cognito + Microsoft Entra ID OIDC`, `Meta WhatsApp Cloud API`, and `Microsoft Teams proactive app`) are implemented behind provider adapters, CDK constructs, and packaging scripts, **not yet verified against live corporate credentials**. Before live staging or production deployment:

1. Bootstrap the target AWS staging account/region (`npx cdk bootstrap`), export non-secret parameters from `deploy/staging.env.example`, and run `npm run deploy:staging`.
2. Configure Microsoft Entra ID OIDC app registration (redirect URI `<CloudFrontUrl>/auth/callback`) and populate the Secrets Manager `EntraOidcSecretArn`, `WhatsAppSecretArn`, and `TeamsSecretArn` values out-of-band.
3. Assign event handlers to the Cognito `event-handlers` group and confirm Entra `email`, `oid`, and `employeeid` claim mapping against a real sign-in.
4. Register the `WhatsAppWebhookUrl` output with Meta WhatsApp Cloud API, obtain template approval for `WHATSAPP_TEMPLATE_NAME`, and record recipient opt-in consent.
5. Package the Teams app (`npm run teams:package`), upload `teams/dist/eventvote-teams-app.zip` to the Microsoft Teams Admin Center, grant admin consent for the Graph application permissions in `teams/entra-permissions.json`, install the app for target employees, and set `TEAMS_APP_INSTALLED=true`.
6. Optionally attach a custom domain + ACM certificate to CloudFront (which also activates TLS 1.2+ custom security policy in place of the default CloudFront certificate).
