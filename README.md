# EventVote — Internal Event Voting Platform

A minimal, secure internal employee voting platform built as a TypeScript monorepo hosted on AWS.

## Architecture & Monorepo Layout

- `packages/shared` (`@eventvote/shared`) — Domain types, Zod validation schemas, E.164 phone normalization, CSV import validator & formula-safe results exporter, identity matching, self-vote prevention, and published-poll immutability rules.
- `packages/backend` (`@eventvote/backend`) — API Gateway HTTP API v2 Lambda handler, SQS notification worker Lambda (partial batch failure), EventBridge Scheduler reminder Lambda, DynamoDB single-table atomic `TransactWriteItems` repository, Cognito/Entra JWT verifier, WhatsApp Cloud API & Microsoft Teams proactive adapters, and an isolated local development server.
- `packages/frontend` (`@eventvote/frontend`) — React, Vite, TypeScript, Tailwind CSS, and shadcn/ui primitives implementing the event-first navigation (`Events`, `Settings`), CSV roster preview/import, WhatsApp-simple poll builder with mobile preview, aggregate results dashboard, and standalone mobile-first `/vote/:pollId` route.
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

Captured from the running local app (dev auth, fictional seed data). Files live in [`docs/screenshots/`](docs/screenshots/).

### Event handler workflow (desktop)

| Step | Screen |
|---|---|
| Events list | ![Events list](docs/screenshots/01-events-list.png) |
| Create event | ![Create event dialog](docs/screenshots/02-create-event-dialog.png) |
| Event overview | ![Event overview](docs/screenshots/03-event-overview.png) |
| Employee roster | ![Employee roster](docs/screenshots/04-employees-roster.png) |
| CSV import preview (duplicates and invalid rows flagged) | ![CSV import preview](docs/screenshots/05-csv-import-preview.png) |
| Event polls | ![Event polls](docs/screenshots/06-event-polls.png) |
| Poll builder | ![Poll builder](docs/screenshots/07-poll-builder.png) |
| Mobile preview of the poll | ![Mobile preview](docs/screenshots/08-poll-mobile-preview.png) |
| Published poll (questions locked) | ![Published poll settings](docs/screenshots/09-published-poll-settings.png) |
| Poll results (aggregate only) | ![Poll results](docs/screenshots/10-poll-results.png) |
| Remind pending voters | ![Remind pending voters](docs/screenshots/11-remind-pending-dialog.png) |

### Employee voting (mobile `/vote/:pollId`)

| Step | Screen |
|---|---|
| Identity picker (local dev) | ![Identity picker](docs/screenshots/12-vote-identity-picker.png) |
| Unlisted employee blocked | ![Not eligible](docs/screenshots/13-vote-not-eligible.png) |
| Self-vote option disabled | ![Self-vote disabled](docs/screenshots/14-vote-self-option-disabled.png) |
| Option selected with anonymous note | ![Option selected](docs/screenshots/15-vote-option-selected.png) |
| Ballot recorded | ![Vote recorded](docs/screenshots/16-vote-recorded.png) |
| Repeat vote prevented | ![Already voted](docs/screenshots/17-vote-already-recorded.png) |
| Employee blocked from the management portal | ![Portal restricted](docs/screenshots/18-employee-blocked-from-portal.png) |

## Verification Commands & Latest Results

```bash
npm run build
npm run typecheck
npm run lint
npm run test
npm run teams:validate
npm run deploy:staging:dry-run
```

### Real DynamoDB Local validation

The DynamoDB integration suite (`packages/backend/src/dynamodb.integration.test.ts`) runs against an in-process wire-protocol server by default and switches to real `amazon/dynamodb-local` whenever `DYNAMODB_LOCAL_ENDPOINT` is set:

```bash
docker run -d --rm -p 8000:8000 amazon/dynamodb-local:latest -jar DynamoDBLocal.jar -inMemory -sharedDb
DYNAMODB_LOCAL_ENDPOINT=http://localhost:8000 npx vitest run packages/backend/src/dynamodb.integration.test.ts
```

### Completed in this iteration (verified)

- **Delivery-time revalidation**: `NotificationProcessor.processEnvelope` re-reads event, poll, and employee records from storage after claiming each job, skipping with `skipped_poll_closed`, `skipped_not_eligible`, `skipped_opt_out`, `skipped_no_teams_consent`, or `skipped_already_voted` before invoking any channel adapter.
- **Concurrent roster-modification guards on atomic voting**: `submitBallotAtomic` verifies the matched employee's `updatedAt` timestamp and authoritative corporate identity attributes (`entraObjectId`, `corporateEmail`, `employeeId`) inside the DynamoDB `TransactWriteItems` `ConditionCheck`, rejecting concurrent identity reassignments with `403 NOT_ELIGIBLE` and concurrent metadata modifications with `409 ROSTER_MODIFIED`.
- **WhatsApp webhook resilience & notification status reporting**: `extractWhatsAppStatusEvents` orders multi-event batches by provider timestamp; `applyWhatsAppDeliveryStatus` tracks `providerStatusTimestamp`, deduplicates repeated webhooks, blocks out-of-order regressions (including `failed -> sent` and `delivered/read -> failed`), and returns `{ received, updated, duplicates, outOfOrder, unknown }`. `DeliverySummary` now exposes `read`, `byStatus`, and `skipReasons` alongside per-channel totals.
- **Microsoft Teams app manifest & permissions**: Added `teams/manifest.json` (v1.19 with `pollPublished` and `pollReminder` activity types), `teams/color.png`, `teams/outline.png`, `teams/entra-permissions.json` (`TeamsActivity.Send`, `TeamsAppInstallation.ReadForUser.All`, `User.Read.All`), and `scripts/package-teams-app.mjs` (`npm run teams:validate` / `npm run teams:package`).
- **Reproducible AWS staging deployment**: Parameterized `packages/infra` with `STAGE` / `STACK_NAME`, added `CloudFrontDistributionId` and Secrets Manager ARN outputs, pinned `aws-cdk` CLI (`2.1151.0`), and added `deploy/staging.env.example` plus `scripts/deploy-staging.mjs` (`npm run deploy:staging:dry-run` / `npm run deploy:staging`).
- **CI workflow**: Added `.github/workflows/ci.yml` running build + Lambda bundling, ESLint, TypeScript checks, unit/integration tests, Teams manifest validation, production & staging CDK synthesis, and real `amazon/dynamodb-local` integration tests.
- **Verification results**: `npm run build`, `npm run typecheck`, `npm run lint`, `npm run test` (6 test files / 26 tests passed), `npm run teams:validate`, `npm run deploy:staging:dry-run` (staging CDK synth), `npm run cdk:synth` (production CDK synth), and `packages/backend/src/dynamodb.integration.test.ts` against real `amazon/dynamodb-local:latest` (9/9 tests passed) all succeeded.

## Remaining Prerequisites for Next Iteration / Live Staging Rollout

Live integrations (`Cognito + Microsoft Entra ID OIDC`, `Meta WhatsApp Cloud API`, and `Microsoft Teams proactive app`) are implemented behind provider adapters, CDK constructs, and packaging scripts, **not yet verified against live corporate credentials**. Before live staging or production deployment:

1. Bootstrap the target AWS staging account/region (`npx cdk bootstrap`), export non-secret parameters from `deploy/staging.env.example`, and run `npm run deploy:staging`.
2. Configure Microsoft Entra ID OIDC app registration (redirect URI `<CloudFrontUrl>/auth/callback`) and populate the Secrets Manager `EntraOidcSecretArn`, `WhatsAppSecretArn`, and `TeamsSecretArn` values out-of-band.
3. Assign event handlers to the Cognito `event-handlers` group and confirm Entra `email`, `oid`, and `employeeid` claim mapping against a real sign-in.
4. Register the `WhatsAppWebhookUrl` output with Meta WhatsApp Cloud API, obtain template approval for `WHATSAPP_TEMPLATE_NAME`, and record recipient opt-in consent.
5. Package the Teams app (`npm run teams:package`), upload `teams/dist/eventvote-teams-app.zip` to the Microsoft Teams Admin Center, grant admin consent for the Graph application permissions in `teams/entra-permissions.json`, install the app for target employees, and set `TEAMS_APP_INSTALLED=true`.
6. Optionally attach a custom domain + ACM certificate to CloudFront (which also activates TLS 1.2+ custom security policy in place of the default CloudFront certificate).
