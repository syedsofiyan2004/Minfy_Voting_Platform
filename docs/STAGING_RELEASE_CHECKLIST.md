# EventVote – AWS Staging Deployment & UAT Checklist

Use this checklist for every staging release. Work through the sections in order and record the result, date and initials in each table. A release is ready for UAT only when every **Gate** row passes. It is ready for production only when UAT sign-off (section 7) is complete.

Live integrations (Entra ID sign-in, WhatsApp Cloud API, Teams notifications) are **not verified** until the matching rows below have been executed against real configuration.

| Release field | Value |
|---|---|
| Git commit (`git rev-parse --short=12 HEAD`) | `06985a02bde6` (branch `phase7/staging-deployment`, not yet merged to `main`) |
| Frontend release ID (printed by `npm run deploy:staging`) | `20261216T180157Z-06985a02bde6` (live) |
| Previous frontend release ID (rollback target) | `20261216T174744Z-75803e39821b` |
| AWS account / region | `996122083346` / `ap-south-1` (shared account; see P1) |
| Deployed by / date | Agent run on behalf of the deployer, 2026-12-16 (Phase 7, Cognito-only) |

> **Phase 7 run (2026-12-16).** First staging deployment, made **without Entra federation** (Cognito-only), with the WhatsApp and Teams secrets **unpopulated**. Rows marked *automated* were verified by a scripted run against the live stack, using temporary Cognito users that were deleted afterwards. Rows that need Entra, Meta, Teams, real devices or people are still open. Result codes: **PASS**, **FAIL**, **OPEN** (not yet run), **BLOCKED** (missing prerequisite).

---

## 1. Release gates (before deploying)

| # | Gate | How to check | Result |
|---|---|---|---|
| G1 | CI is green on the release commit | GitHub Actions: `Dependency Security & Licence Policy`, `Lint, Typecheck, Test, Build & CDK Synth`, `DynamoDB Local Integration Tests`, `Browser Journey & Accessibility Checks` | PASS for `main` `9333041` (all 4 jobs). OPEN for `06985a0`: push the branch and let CI run. Local typecheck, lint, 112 tests and build pass |
| G2 | No known vulnerable dependencies | `npm audit` reports 0 vulnerabilities; `npm audit signatures` passes | PASS on `main` CI (`Dependency Security & Licence Policy`). Phase 7 added no dependencies |
| G3 | Lockfile and licence policy pass | `npm run deps:check` (new copyleft or unknown licences need IT Security approval in `scripts/dependency-policy.json`) | PASS on `main` CI |
| G4 | Release is traceable | Working tree is clean; the commit is on `main` and was reviewed through a PR by the delivery lead | PARTIAL: clean tree, but commits `75803e3` and `06985a0` are on `phase7/staging-deployment` and still need a PR |
| G5 | Synthesis succeeds with real staging values | `npm run deploy:staging:dry-run` with the staging env exported (Entra values are validated at synth time) | PASS (Cognito-only values; Entra not configured) |
| G6 | Infrastructure changes reviewed | `cd packages/infra; npx cdk diff EventVotingPlatformStagingStack`: no unexpected replacement of DynamoDB, Cognito User Pool, S3 bucket or secrets | PASS. First deploy: 59 new resources, IAM scoped to the stack's own resources. Redeploy: only the new `SpaRoutingFunction`, a distribution update and Lambda code. No replacements |

## 2. One-time prerequisites (per AWS account / tenant)

| # | Prerequisite | Owner | Done |
|---|---|---|---|
| P1 | Client is not on the AI opt-out register; `AGENTS.md` engagement profile filled in | Delivery lead | OPEN: `AGENTS.md` placeholders are unfilled. Account `996122083346` is shared with other projects; confirm it is approved for EventVote staging |
| P2 | AWS staging account bootstrapped: `npx cdk bootstrap aws://<ACCOUNT_ID>/<REGION>` | Cloud admin | PASS (CDKToolkit version 31). The CDK deploy/lookup/publishing roles are not assumable by the deployer, so CDK fell back to the deployer's own credentials |
| P3 | Deployer IAM role/user has CloudFormation, S3, CloudFront, Cognito, Lambda, API Gateway, DynamoDB, SQS, Scheduler, Secrets Manager, CloudWatch and IAM permissions (least privilege, no long-lived keys on laptops) | Cloud admin | PARTIAL: permissions sufficient, but the deploy used an IAM user's long-lived keys. Move to a role / SSO session |
| P4 | AWS CLI v2 and Node.js 22 installed on the deploy machine | Deployer | PARTIAL: the deploy machine has Node 26, whose Windows build intermittently crashes `vite build` with a libuv assertion (re-run works). Use Node 22 LTS |
| P5 | Entra ID App Registration created (Web platform). Redirect URI `https://<COGNITO_DOMAIN_PREFIX>.auth.<REGION>.amazoncognito.com/oauth2/idpresponse` registered | Entra admin | BLOCKED: register `https://eventvote-staging-083346.auth.ap-south-1.amazoncognito.com/oauth2/idpresponse` |
| P6 | ID token configured to include `email` (or `preferred_username` / `upn`), `oid` and `employeeid` | Entra admin | BLOCKED |
| P7 | Entra client secret stored in Secrets Manager as a **plain string**, in the same account and region as the stack; full ARN (with the 6-character suffix) recorded as `ENTRA_OIDC_SECRET_ARN`; expiry date recorded for rotation | IT Security | BLOCKED. Do **not** reuse unrelated secrets that already exist in the shared account |
| P8 | `deploy/staging.env.example` values exported in the deploy shell (`STAGE`, `STACK_NAME`, `CDK_DEFAULT_ACCOUNT`, `CDK_DEFAULT_REGION`, `COGNITO_DOMAIN_PREFIX`, `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_OIDC_SECRET_ARN`, `WHATSAPP_TEMPLATE_NAME`, `WHATSAPP_TEMPLATE_LANGUAGE`, `TEAMS_APP_INSTALLED`, `TEAMS_APP_ID`, optional `PUBLIC_APP_URL`). No secrets in env files | Deployer | PARTIAL: Cognito-only set (`COGNITO_DOMAIN_PREFIX=eventvote-staging-083346`, `WHATSAPP_TEMPLATE_NAME=event_poll_invite`, `WHATSAPP_TEMPLATE_LANGUAGE=en`, `TEAMS_APP_INSTALLED=false`); Entra and Teams values missing |
| P9 | (WhatsApp) Meta Business account, phone number and approved `event_poll_invite` template (4 body parameters: event title, poll title, vote URL, deadline) in the language set in `WHATSAPP_TEMPLATE_LANGUAGE` | Messaging owner | BLOCKED |
| P10 | (Teams) Graph application permissions `TeamsActivity.Send`, `TeamsAppInstallation.ReadForUser.All`, `User.Read.All` granted with tenant admin consent; Teams app package uploaded in Teams Admin Center | Teams admin | BLOCKED |
| P11 | UAT participants identified: at least 2 handlers, 1 admin, 4 employees (including one not on the roster) with real corporate accounts and test mobile numbers that opted in to WhatsApp | Delivery lead | OPEN |

## 3. Deploy

| # | Step | Command / action | Result |
|---|---|---|---|
| D1 | Record the current live frontend release (rollback target) | `npm run frontend:releases` (skip on first deploy) | PASS (first deploy skipped; redeploy target recorded above) |
| D2 | Deploy | `npm run deploy:staging` (refuses to run with uncommitted changes; uses `--require-approval broadening` for IAM changes). In a non-interactive shell (CI, agent), review `npx cdk diff` first and run `node scripts/deploy-staging.mjs --approve-reviewed-diff`; without a TTY the script otherwise stops, because CDK cannot prompt | PASS: deployed twice (233 s and 229 s) with `--approve-reviewed-diff` after diff review |
| D3 | Record outputs | Frontend release ID, `CloudFrontUrl`, `EntraFederation` (must be `enabled`), `EntraOidcRedirectUri`, `CognitoCallbackUrl`, `WhatsAppWebhookUrl`, secret ARNs | PASS with exception: `CloudFrontUrl` `https://d2k41picwjh9h.cloudfront.net`, API `https://7pqwmzmwxi.execute-api.ap-south-1.amazonaws.com`, User Pool `ap-south-1_5DIxsl70I`, distribution `E2M187U2BXX7GF`. `EntraFederation` = `disabled` (approved Cognito-only deploy) |
| D4 | Confirm Entra redirect URI | `EntraOidcRedirectUri` output matches the URI registered in P5 | BLOCKED (P5) |
| D5 | Populate messaging secrets (if enabling) | `WhatsAppSecretArn`: `{"accessToken","phoneNumberId","appSecret","webhookVerifyToken"}`; `TeamsSecretArn`: `{"clientId","clientSecret","tenantId","teamsAppId"}`, set in the console or via `aws secretsmanager put-secret-value` from a secure workstation | BLOCKED (P9, P10). Both secrets still hold the CDK placeholder |
| D6 | Register WhatsApp webhook | Meta Developers: callback `WhatsAppWebhookUrl`, same verify token, subscribe to the `messages` webhook field (delivery statuses arrive in it). Step-by-step: [`INTEGRATIONS_SETUP_GUIDE.md`](INTEGRATIONS_SETUP_GUIDE.md) | BLOCKED (P9) |
| D7 | Assign roles | Add handlers to Cognito group `event-handlers`, admins to `event-admins` | PASS for temporary test users only; real handlers OPEN |
| D8 | Health check | Script checks `<CloudFrontUrl>/api/health` automatically; confirm HTTP 200 | PASS (`authMode` `cognito`, `storageBackend` `dynamodb`) |

## 4. Post-deploy smoke tests

| # | Check | Expected | Result |
|---|---|---|---|
| S1 | Open `<CloudFrontUrl>/events` | Redirects to Microsoft sign-in (Cognito Hosted UI with `identity_provider=MicrosoftEntraID`) | PARTIAL: redirects to the Cognito Hosted UI (no `identity_provider`, because Entra is disabled). Microsoft redirect BLOCKED (P5–P7) |
| S2 | Handler signs in | Returns to `/events`; `GET /api/me` shows the expected `corporateEmail`, `entraObjectId`, `employeeId`, role `handler` | PASS for a Cognito test user (Hosted UI and PKCE, role `handler`, `corporateEmail`). `entraObjectId` / `employeeId` claims BLOCKED (Entra) |
| S3 | Security headers | Response has `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` | PASS (automated) |
| S4 | Static caching | `index.html` and `config.json` served with `no-store`; `/assets/*` with `max-age=31536000, immutable` | PASS (automated) |
| S5 | Release snapshots are private | `<CloudFrontUrl>/releases/current.json` does **not** return the JSON (HTTP 403) | PASS (403) |
| S6 | Alarms exist | CloudWatch alarms `ApiLambdaErrorsAlarm` and `NotificationDlqDepthAlarm` in `OK` state; subscribe an SNS topic or on-call channel to them | PARTIAL: both `OK`, but **no alarm actions**. Subscribe an SNS topic before UAT |
| S7 | API errors reach clients unchanged | An employee token calling `GET <CloudFrontUrl>/api/events` gets `403` JSON `HANDLER_ROLE_REQUIRED`, not `200` HTML; a missing `/assets/*` file returns 403, not `index.html` | PASS after fix `06985a0` (failed on the first deploy) |

## 5. UAT test cases

Run on the staging URL with real corporate accounts. Test on desktop (Edge/Chrome) and on physical phones (iOS Safari, Android Chrome) for the voting flow.

### 5.1 Authentication and access control

| ID | Scenario | Steps | Expected result | Result |
|---|---|---|---|---|
| UAT-01 | Handler SSO | Handler opens `/events` and signs in with Microsoft | Portal opens; name and email shown | |
| UAT-02 | Employee blocked from portal | Non-handler employee opens `/events` | Access refused (`403`), no event data shown | API PASS (automated: `403 HANDLER_ROLE_REQUIRED` on list and event read); UI OPEN |
| UAT-03 | Handler isolation | Handler B opens Handler A's event URL | Refused unless assigned to the event | |
| UAT-04 | Sign-out | Sign out, press browser Back | Session ended; portal requires sign-in again | |
| UAT-05 | Vote link sign-in return | Signed-out employee opens `/vote/<pollId>` | Microsoft sign-in, then returns to the same poll | |

### 5.2 Event management and roster

| ID | Scenario | Steps | Expected result | Result |
|---|---|---|---|---|
| UAT-06 | Create event | Create an event with title, description and closing time | Saved as draft; validation messages for missing fields | |
| UAT-07 | CSV import preview | Import `sample_employees.csv` style file with a duplicate and an invalid row | Preview shows ready / duplicate / invalid counts with reasons; numbers normalised | API PARTIAL (automated: 2 valid, 1 duplicate); UI OPEN |
| UAT-08 | Duplicate identities | CSV with the same corporate email, employee ID or Entra object ID twice | Duplicates flagged and not imported twice | API PASS for duplicate email (automated: 2 of 3 rows imported); OPEN for employee ID and Entra OID |
| UAT-09 | Replace list | Re-import with "replace" | Confirmation states exactly what will be removed | |

### 5.3 Polls

| ID | Scenario | Steps | Expected result | Result |
|---|---|---|---|---|
| UAT-10 | Poll types | Build Yes/No, single choice, multiple choice (with max selections) and multi-question polls; options from roster and custom text | All types preview correctly on the mobile preview | |
| UAT-11 | Deadline rule | Set a poll deadline after the event closing time | Rejected with an explanation | |
| UAT-12 | Publish | Publish with channels: link only, WhatsApp, Teams, both | Confirmation lists recipients per channel; exactly one poll created | PARTIAL: link-only publish PASS (automated, staging vote URL returned). WhatsApp / Teams BLOCKED |
| UAT-13 | Locked questions | Try to edit a published poll's questions | Edits that would invalidate ballots are blocked | |

### 5.4 Voting (mobile-first)

| ID | Scenario | Steps | Expected result | Result |
|---|---|---|---|---|
| UAT-14 | Eligible vote | Listed employee votes on a phone | Vote recorded; confirmation says the vote is final and anonymous | API PASS (automated, `201`); phone OPEN |
| UAT-15 | Duplicate vote | Same employee submits again (second tab, second device, double tap) | Refused with `ALREADY_VOTED`; only one ballot counted | API PASS (automated: 10 concurrent submissions gave one `201` and nine `409 ALREADY_VOTED`) |
| UAT-16 | Forwarded link | Listed employee forwards the link to an unlisted colleague, who opens it | Colleague is refused (`NOT_ON_LIST` / `NOT_ELIGIBLE`) | API PASS (automated: `NOT_ON_LIST` view, vote `403 NOT_ELIGIBLE`, no ballot stored) |
| UAT-17 | Self-vote | Employee whose name is a roster option tries to pick themselves | Option disabled with explanation; server refuses `SELF_VOTE_FORBIDDEN` | API PASS (automated: own option flagged in `selfOptionIds`, vote `403 SELF_VOTE_FORBIDDEN`); UI OPEN |
| UAT-18 | Closed poll / deadline | Vote after closing the poll and after the deadline | Refused (`POLL_CLOSED` / `DEADLINE_PASSED`) | `POLL_CLOSED` PASS (automated); deadline OPEN |
| UAT-19 | Closed event | Close the event, then open an active poll link | Polls closed automatically; voting refused | |
| UAT-20 | Validation | Submit with an unanswered question / too many selections | Inline message, focus moves to the first problem | |
| UAT-21 | Identity match | Employee whose corporate email differs in case from the roster votes | Matched by corporate identity (Entra OID / email / employee ID), never by name or phone | |

### 5.5 Results, privacy and export

| ID | Scenario | Steps | Expected result | Result |
|---|---|---|---|---|
| UAT-22 | Results | Open poll results after several votes | Aggregate counts and turnout only; no individual choices visible | API PASS (automated: no voter identities in results; employee gets `403`) |
| UAT-23 | Pending voters | Check pending list | Lists only non-voters; never shows who voted for what | |
| UAT-24 | CSV export | Export results | File contains aggregates and turnout, no per-voter choices | PASS (automated) |
| UAT-25 | Data check (IT Security) | Inspect DynamoDB items for one ballot | Ballot items contain no voter identity; ballot timestamp is rounded to the minute | PASS (automated: exactly 2 ballots; attributes `PK, SK, answers, entityType, eventId, id, pollId, submittedAt`; minute-rounded) |

### 5.6 Notifications and reminders (live integrations)

| ID | Scenario | Steps | Expected result | Result |
|---|---|---|---|---|
| UAT-26 | WhatsApp invite | Publish with WhatsApp to opted-in test numbers | Template message received with the correct poll link; delivery status moves to sent / delivered / read | |
| UAT-27 | WhatsApp opt-out | Include a roster row without WhatsApp opt-in | No message sent; job marked skipped | |
| UAT-28 | Webhook security | Send a webhook POST without a valid `X-Hub-Signature-256` | Rejected; no status change | PARTIAL: with the secret unpopulated, a wrong verify token gets `403` and an unsigned POST gets `503 WEBHOOK_SECRET_NOT_CONFIGURED` (fail closed; returned `500` before fix `06985a0`). Re-test after D5: expect `401 INVALID_WEBHOOK_SIGNATURE` |
| UAT-29 | Teams notification | Publish with Teams to employees with the app installed | Activity feed notification opens the poll link | |
| UAT-30 | Teams without consent | Employee without the app installed / without Entra OID | Skipped (`skipped_no_teams_consent`), no error | |
| UAT-31 | Manual reminder | Send a reminder after some employees voted | Only non-voters contacted | |
| UAT-32 | Scheduled reminder | Schedule a reminder 10 minutes ahead | Sent at the scheduled time to non-voters only; skipped if poll closed | |
| UAT-33 | Failure handling | Temporarily put an invalid token in the WhatsApp secret, publish, then restore | Jobs fail without crashing; DLQ alarm behaviour as expected; recovery after restoring the secret | |

### 5.7 Accessibility and devices

| ID | Scenario | Expected result | Result |
|---|---|---|---|
| UAT-34 | Screen reader (NVDA on Windows, VoiceOver on iOS) on voting and poll creation | All controls announced with names and states | |
| UAT-35 | Keyboard only | Every flow completable; visible focus | |
| UAT-36 | 200% zoom and 390 px width | No horizontal scrolling; sticky submit bar does not hide inputs with the on-screen keyboard | |
| UAT-37 | Physical iOS Safari and Android Chrome | Voting flow works end to end, including sign-in return | |

## 6. Rollback drill (must be rehearsed once on staging before UAT sign-off)

| # | Step | Command | Result |
|---|---|---|---|
| R1 | Deploy a second release (any committed change) | `npm run deploy:staging` | PASS (`20261216T180157Z-06985a02bde6`, 2026-12-16) |
| R2 | List releases | `npm run frontend:releases`: two releases, newest marked `<- live` | PASS |
| R3 | Dry-run rollback | `npm run frontend:rollback -- --release <previous-id> --dry-run`: reports all assets present | PASS (all 23 assets present) |
| R4 | Roll back | `npm run frontend:rollback -- --release <previous-id>` | PASS (to `20261216T174744Z-75803e39821b`) |
| R5 | Verify | Hard-refresh the app; previous UI version loads, lazy routes (vote page, poll builder) open without errors | PASS (scripted): `current.json` pointed at the previous release, a `/vote/<pollId>` route served its `index.html`, the entry asset returned 200, API health 200. Both releases had identical frontend builds, so no visible UI change. Manual browser check OPEN |
| R6 | Roll forward | `npm run frontend:rollback -- --release <newer-id>` | PASS (back to `20261216T180157Z-06985a02bde6`; health 200) |
| R7 | Backend rollback (if needed) | Check out the last known good commit and run `npm run deploy:staging`. Frontend rollback alone is only safe when the API contract is unchanged | Not exercised (not needed) |
| R8 | Asset retention | `npm run frontend:prune` (dry run) lists only releases older than the newest 10 and assets they alone used; run with `-- --apply` only after review | PASS (dry run: keeps both releases, prunes 0) |

Other recovery options: DynamoDB point-in-time recovery restores into a new table. Messaging kill switches: redeploy with `TEAMS_APP_INSTALLED=false`, or rotate or clear the WhatsApp token.

## Phase 7 defect log (2026-12-16)

| ID | Severity | Defect | Status |
|---|---|---|---|
| STG-01 | High | CloudFront's distribution-wide custom error responses (403/404 mapped to `/index.html` with status 200) also applied to `/api/*`. Authorization failures (`HANDLER_ROLE_REQUIRED`, `NOT_ELIGIBLE`, `SELF_VOTE_FORBIDDEN`, results `403`) reached clients as `200` HTML, so the UI could not show refusal messages and missing assets returned HTML. Backend enforcement was unaffected: no unauthorized ballot was stored and no data was returned | Fixed in `06985a0`: replaced with a viewer-request CloudFront Function on the static site behavior only. Verified on staging |
| STG-02 | Medium | WhatsApp webhook returned `500` while the secret held the unpopulated CDK placeholder (not JSON) | Fixed in `06985a0`: the secret is parsed defensively and the webhook fails closed (`403` / `503`). Verified on staging |
| STG-03 | Low | `deploy-staging.mjs` could not deploy from a non-interactive shell (CDK `--require-approval broadening` needs a TTY) | Fixed in `75803e3`: fails fast with guidance; `--approve-reviewed-diff` after a reviewed `cdk diff` |

Test data left in the staging table by the automated runs (anonymous, synthetic, polls closed): events `evt_0485bd87-071` and `evt_514cbae2-8a8`, and polls `poll_89742d16-103` and `poll_7da3cf2f-449`. The temporary Cognito users were deleted after each run.

## 7. Sign-off

| Role | Name | Decision (approve / reject) | Date |
|---|---|---|---|
| Delivery lead | | | |
| Client product owner | | | |
| IT Security (Minfy) | | | |
| Client security contact | | | |

Open defects found during UAT must be logged with severity. Production go-live requires no open Critical or High defects and a passed rollback drill (section 6).
