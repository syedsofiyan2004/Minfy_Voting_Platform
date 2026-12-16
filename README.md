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

## Verification Commands

```bash
npm run typecheck
npm run lint
npm run test
npm run build
```

## External Prerequisites Before Production Rollout

Live integrations (`Cognito + Microsoft Entra ID OIDC`, `Meta WhatsApp Cloud API`, and `Microsoft Teams proactive app`) are implemented behind provider adapters and CDK constructs, **not yet verified against live corporate credentials**. Before production deployment:

1. Configure Microsoft Entra ID app registration & populate the Secrets Manager `EntraOidcClientSecret`, `WhatsAppCloudSecret`, and `TeamsProactiveSecret` secrets out-of-band.
2. Assign event handlers to the Cognito `event-handlers` group and confirm Entra `email`, `oid`, and `employeeid` claim mapping.
3. Obtain Meta WhatsApp Business approved template approval and recipient opt-in records.
4. Install and tenant-authorize the Microsoft Teams notification app and verify Entra Object IDs for recipients.
5. Deploy with CDK (`cd packages/infra && npx cdk deploy`) and upload `packages/frontend/dist` to the private S3 bucket behind CloudFront.
