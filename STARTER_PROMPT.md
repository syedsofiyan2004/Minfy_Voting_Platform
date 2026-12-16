# Build an Internal Event Voting Platform

Build a simple, secure employee voting web application hosted on AWS. Read the two UI reference images in `ui-references/` before implementing the frontend. Use the first image for the consistent event-first navigation and visual system; use the second for poll creation, results, and mobile voting page layouts. Treat the sample branding, names, dates, and numbers as illustrative, not requirements.

## Business workflow

Event handlers sign in using corporate Microsoft SSO. They create a dated event with a title, description, and closing time, then upload its employee list once. Each event supports multiple independently published polls, each with its own deadline (not later than the event closing time), link, participation, results, and reminders. Employees only access the shared voting page and never the event management portal.

## Core requirements

- Event management: draft, active, closed; event detail tabs for Overview, Employees, Polls, and Results.
- CSV import: employee name, mobile number, and corporate email or employee ID. Preview, validate, normalize numbers, identify duplicate identities, and manage the list. Match voters to authoritative corporate identities, never by name or phone alone.
- Poll builder: WhatsApp-simple question creation; Yes/No, single choice, multiple choice, multiple questions, options from the employee list or custom text, optional nomination notes, and preview. Prevent edits to published questions that would invalidate ballots.
- Voting: mobile-first /vote/:pollId route; sign in with Microsoft Entra ID through Cognito and return to the poll. Enforce event eligibility, deadline, valid selections, self-vote prevention for linked employee options, and one ballot per employee per poll using atomic conditional writes. Restrict management APIs to authorised handlers and their own/assigned events.
- Results: aggregate option counts, turnout, pending voters, CSV export and reminders. Do not expose individual choices in handler reports.
- Notifications: official Meta WhatsApp Cloud API and Microsoft Teams proactive notification app; choose WhatsApp, Teams or both at publish time. Both send the same poll link. Process delivery asynchronously with retries, duplicate-message prevention and provider status tracking where available. Support manual and scheduled reminders only for eligible non-voters. Respect WhatsApp opt-in and approved templates. Teams personal notifications require the app installed/authorised by the tenant and a verified Microsoft Entra object ID. Do not assume SSO grants Teams messaging permission.

## Stack and architecture

React, Vite, TypeScript, Tailwind CSS and shadcn/ui; API Gateway HTTP API, AWS Lambda (Node.js/TypeScript), DynamoDB, Cognito federated with Microsoft Entra ID, S3 + CloudFront (private origin), SQS, EventBridge Scheduler, Secrets Manager, CloudWatch and AWS CDK (TypeScript). Use a small monorepo with frontend, backend, shared domain models and infrastructure.

Keep the UI minimal and consistent. Match the supplied reference compositions using an original interface, clear typography, neutral surfaces and blue actions. No unnecessary global Polls module: polls belong to events.

## Implementation plan

1. Scaffold the repository and shared domain models, validation, and infrastructure.
2. Build event management, employee import, poll creation and mobile poll preview.
3. Implement secure authentication mapping, eligibility, and transactional vote submission.
4. Add results, export, notifications and reminders via provider adapters.
5. Run integration and end-to-end tests; validate responsive layouts, security, and AWS deployment readiness.

Start with a functional event-to-vote vertical slice. Use isolated local development auth and fake messaging adapters where live credentials are unavailable; production must fail closed and tests must never send real messages. Keep documentation concise and run lint, type checks, tests and builds, resolving errors. Test duplicate/concurrent submissions, self-voting, forwarded links, unlisted employees, closed polls, and handler authorization. Do not claim live integrations are complete until they are tested with real configuration.
