# EventVote – Microsoft Teams and WhatsApp Integration Setup (IT Team Guide)

**Audience:**
- Microsoft 365 / Entra administrators and the Teams administrator.
- Meta (WhatsApp Business) account owner.
- AWS administrator for the staging account.

**Environment:** AWS staging, account `996122083346`, region `ap-south-1`, stack `EventVotingPlatformStagingStack`.

**Status:** both integrations are built but **disabled**. Their AWS secrets exist but still hold placeholder values. Until IT completes this guide, no Teams or WhatsApp message can be sent.

> **Security rules for everyone following this guide**
> - Put secret values (client secrets, access tokens, app secret, verify token) **only** into AWS Secrets Manager. Never send them by email, chat or ticket, and never put them in Git, `.env` files or screenshots.
> - Send the development team only the **non-secret** values listed in section 4.
> - Record the expiry date of every secret and token, and assign a rotation owner.

---

## 0. Reference values (staging)

| Item | Value |
|---|---|
| App URL (vote links point here) | `https://d2k41picwjh9h.cloudfront.net` |
| WhatsApp webhook callback URL | `https://7pqwmzmwxi.execute-api.ap-south-1.amazonaws.com/api/webhooks/whatsapp` |
| WhatsApp secret (Secrets Manager) | `arn:aws:secretsmanager:ap-south-1:996122083346:secret:WhatsAppCloudSecret4E65CD9B-Kryuvx7yxekp-ZOEGCZ` |
| Teams secret (Secrets Manager) | `arn:aws:secretsmanager:ap-south-1:996122083346:secret:TeamsProactiveSecretAFB2C0E-qTJ7gBJej2sb-qFSEJW` |
| WhatsApp template name | `event_poll_invite` |
| WhatsApp template language | `en` (deploy setting `WHATSAPP_TEMPLATE_LANGUAGE`; must match the approved template exactly) |

If the stack is redeployed to another account, take the new values from the CloudFormation outputs `CloudFrontUrl`, `WhatsAppWebhookUrl`, `WhatsAppSecretArn` and `TeamsSecretArn`.

---

## 1. Microsoft Teams notifications

**How it works.**
- The backend uses an Entra app registration with **application** permissions (client credentials; no user sign-in).
- It looks up the employee in Microsoft Graph, checks that the EventVote Teams app is installed for that employee, then sends a Teams **activity feed** notification that links to the poll.
- Microsoft SSO sign-in alone never grants Teams messaging. Employees without the app installed are skipped (`skipped_no_teams_consent`), not errored.

### 1.1 Create the notification app registration (Entra admin)

Use a **dedicated** app registration, separate from the SSO (Cognito OIDC) registration, so the SSO app holds no application permissions.

1. Go to **Entra admin center → App registrations → New registration**.
   - Name: `EventVote Teams Notifications (staging)`.
   - Supported account types: **Single tenant**.
   - No redirect URI.
2. Record the **Application (client) ID** and the **Directory (tenant) ID**.
3. Go to **API permissions → Add a permission → Microsoft Graph → Application permissions** and add exactly these three (also listed in `teams/entra-permissions.json`):

   | Permission | Why the code needs it |
   |---|---|
   | `TeamsActivity.Send` | `POST /v1.0/users/{id}/teamwork/sendActivityNotification` |
   | `TeamsAppInstallation.ReadForUser.All` | `GET /v1.0/users/{id}/teamwork/installedApps`: confirms the app is installed before sending |
   | `User.Read.All` | Resolves the employee's Entra object ID from corporate email or `employeeId` when the roster lacks it |

4. Click **Grant admin consent for <tenant>**. All three must show *Granted*.
5. Go to **Certificates & secrets → New client secret**. Set an expiry that follows policy (24 months at most) and record the **expiry date**. You will paste the secret value in step 1.4; it is shown only once.

### 1.2 Build the Teams app package (developer or IT, on a workstation with the repo)

1. Generate a new GUID for the Teams app (for example, PowerShell `[guid]::NewGuid()`). This is the **Teams App ID**. It is not a secret.
2. Build the package. `TEAMS_ENTRA_CLIENT_ID` **must be the client ID from step 1.1**, the same app that sends the notifications:

   ```powershell
   $env:TEAMS_APP_ID = '<Teams App ID GUID>'
   $env:TEAMS_ENTRA_CLIENT_ID = '<client ID from 1.1>'
   $env:PUBLIC_APP_URL = 'https://d2k41picwjh9h.cloudfront.net'
   $env:ORGANIZATION_NAME = 'Minfy Technologies'
   npm run teams:package
   ```

3. The output is `teams/dist/eventvote-teams-app.zip`. It contains the manifest (activity types `pollPublished` and `pollReminder`) and the two icons.

### 1.3 Publish and install the Teams app (Teams admin)

1. Go to **Teams admin center → Teams apps → Manage apps → Upload new app** and upload `eventvote-teams-app.zip`.
2. Make sure the app is **Allowed** in the app permission policy that covers the pilot users (and that custom apps are allowed for them).
3. Go to **Teams apps → Setup policies**. Add *EventVote* to **Installed apps** in a setup policy assigned to the pilot group, starting with the UAT participants. Propagation can take up to 24 hours.
4. Check with one pilot user: *EventVote* appears under **Apps → Built for your org** and is installed.

### 1.4 Populate the Teams secret (AWS admin)

1. Go to **AWS console (ap-south-1) → Secrets Manager →** `TeamsProactiveSecretAFB2C0E-qTJ7gBJej2sb` **→ Retrieve secret value → Edit → Plaintext**.
2. Replace the whole value with this JSON. All four keys are required.

   ```json
   {
     "clientId": "<client ID from 1.1>",
     "clientSecret": "<client secret value from 1.1>",
     "tenantId": "<tenant ID from 1.1>",
     "teamsAppId": "<Teams App ID GUID from 1.2>"
   }
   ```

3. Save. Use the console rather than a CLI command that takes the JSON from a file, so the secret never lands on disk or in shell history.

### 1.5 Turn Teams on (development team redeploys)

Teams sending stays off until the stack is redeployed with:

```powershell
$env:TEAMS_APP_INSTALLED = 'true'
$env:TEAMS_APP_ID = '<Teams App ID GUID from 1.2>'
```

Kill switch: redeploy with `TEAMS_APP_INSTALLED=false`.

### 1.6 Roster requirements for Teams

For each employee who should get Teams notifications, the event roster CSV needs:
- `teams_authorized` = `yes` (also accepted: `true`, `1`, `y`). The default is **no**.
- `corporate_email`, or `employee_id` (must match the Entra `employeeId` attribute exactly), or `entra_object_id`.

---

## 2. WhatsApp (Meta WhatsApp Cloud API)

**How it works.**
- The backend sends the **approved template** `event_poll_invite` via `POST https://graph.facebook.com/v21.0/<phoneNumberId>/messages`.
- It sends only to employees marked as opted in.
- Meta then calls the webhook with delivery statuses (`sent`, `delivered`, `read`, `failed`). The webhook checks every call with the app secret (`X-Hub-Signature-256`) and rejects anything unsigned.

### 2.1 Meta account prerequisites (Meta account owner)

1. You need a Meta Business portfolio with **business verification** completed. Unverified businesses can only message a small set of registered test numbers.
2. Go to **developers.facebook.com → Create app → Business type**, then add the **WhatsApp** product and link the WhatsApp Business Account (WABA).
3. Register and verify the **sending phone number**, and get the display name approved. Record the **Phone number ID**, which is a number, not the phone number itself.

### 2.2 Create the message template (Meta account owner)

In **WhatsApp Manager → Message templates → Create template**:

| Field | Value |
|---|---|
| Category | **Utility** |
| Name | `event_poll_invite` (exact) |
| Language | **English** (code `en`). If you choose *English (US)* (`en_US`) instead, tell the development team: `WHATSAPP_TEMPLATE_LANGUAGE` must match |
| Body | Exactly **4 variables, in this order**: `{{1}}` event title, `{{2}}` poll title, `{{3}}` vote URL, `{{4}}` poll deadline |
| Buttons / header | None (the code sends body parameters only) |

Example body (adjust the wording, keep the variable order):

> You're invited to vote in {{2}} for {{1}}. Vote here: {{3}}. Voting closes {{4}}.

Submit it, and wait for the status to become **Active – Approved**.

### 2.3 Create the credentials (Meta account owner)

1. **Access token.** Go to **Business settings → Users → System users**. Create a system user (role *Admin* or *Employee*), assign it the app and the WABA, then **Generate token** with permissions `whatsapp_business_messaging` and `whatsapp_business_management`. Choose a non-expiring token, or record its expiry date.
2. **App secret.** Go to **App dashboard → App settings → Basic → App secret** (Show).
3. **Webhook verify token.** Generate a random string of at least 32 characters (for example, PowerShell `[guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')`). Paste it straight into the secret (2.4) and into the Meta webhook form (2.5). Do not store it anywhere else.

### 2.4 Populate the WhatsApp secret (AWS admin)

1. Go to **Secrets Manager →** `WhatsAppCloudSecret4E65CD9B-Kryuvx7yxekp` **→ Edit → Plaintext**.
2. Replace the whole value with this JSON. All four keys are required.

   ```json
   {
     "accessToken": "<system user token>",
     "phoneNumberId": "<Phone number ID>",
     "appSecret": "<App secret>",
     "webhookVerifyToken": "<verify token from 2.3>"
   }
   ```

3. Save, then **wait 5 minutes** before step 2.5. The backend caches secrets for up to 5 minutes.

### 2.5 Register the webhook (Meta account owner)

1. Go to **App dashboard → WhatsApp → Configuration → Webhook → Edit**.
   - Callback URL: `https://7pqwmzmwxi.execute-api.ap-south-1.amazonaws.com/api/webhooks/whatsapp`
   - Verify token: the same value as `webhookVerifyToken`.
   - Click **Verify and save**. Meta should report success.
2. Under **Webhook fields**, **subscribe to `messages`**. Delivery statuses arrive inside this field.
3. If verification fails, check that the secret was saved as valid JSON, that 5 minutes have passed, and that the token matches exactly.

### 2.6 Roster requirements for WhatsApp

- `whatsapp_opt_in` = `yes` **only** for employees whose WhatsApp consent is recorded. The default is **no**, and opted-out employees are skipped.
- Write `mobile_number` in international format, for example `+91 98xxxxxxxx`. Numbers without a country code get the import's default code, which is **+1** unless the importer chooses another. For Indian numbers, include `+91` in the CSV.

Kill switch: replace `accessToken` in the secret with an invalid value. Sends then fail as non-retryable within 5 minutes, or immediately on the first `401`/`403` from Meta.

---

## 3. Verification (run together with the development team)

These are the matching rows in `docs/STAGING_RELEASE_CHECKLIST.md`. Use real pilot accounts and test numbers.

| # | Test | Expected result | Checklist row |
|---|---|---|---|
| V1 | Meta webhook **Verify and save** (2.5) | Success | D6 |
| V2 | Unsigned `POST` to the webhook URL (development team runs it) | `401 INVALID_WEBHOOK_SIGNATURE` (today it is `503` because the secret is unpopulated) | UAT-28 |
| V3 | Publish a poll with **WhatsApp** to 2 opted-in test numbers and 1 opted-out row | Template message arrives with a working vote link. The delivery status in the app moves to sent, delivered, read. The opted-out row is *skipped* | UAT-26, UAT-27 |
| V4 | Publish a poll with **Teams** to 2 pilot users with the app installed and 1 without | Activity feed notification opens the poll. The user without the app is *skipped* | UAT-29, UAT-30 |
| V5 | Send a manual reminder after one pilot user has voted | Only non-voters are notified | UAT-31 |
| V6 | Temporarily invalidate the WhatsApp token, publish, then restore | Jobs fail without crashing and recover after the restore. DLQ alarm behaviour as expected | UAT-33 |

Also subscribe an SNS topic or on-call channel to the alarms `ApiLambdaErrorsAlarm` and `NotificationDlqDepthAlarm` before V6. Today they have no notification target.

### Known risks to confirm on the first live test

The code follows the documented APIs, but these points can only be confirmed against the live services. If any of them fails, the development team needs a small code change before UAT.
1. **Meta Graph API version.** The code calls `graph.facebook.com/v21.0`. Meta retires versions about two years after release. Check in the app dashboard that v21.0 is still available. If it is not, the development team bumps the version.
2. **Teams notification link.** The notification uses a text topic whose `webUrl` is the EventVote vote link. If Graph rejects the send with `400` (for example, if it requires a Teams deep link), the development team will switch the link to a Teams deep link.
3. **Teams app package.** The manifest declares only activity types, with no tab or bot. If the Teams admin center rejects the upload or blocks personal installation for that reason, the development team will add a minimal personal tab.

---

## 4. What to send back to the development team

Send only these **non-secret** values, through the ticket:

| Value | From step |
|---|---|
| Notification app **client ID** and **tenant ID** | 1.1 |
| **Teams App ID** (GUID) | 1.2 |
| Confirmation that admin consent was granted, the app was uploaded and installed for the pilot group, and the Teams secret was populated | 1.1, 1.3, 1.4 |
| Teams client secret **expiry date** and rotation owner | 1.1 |
| WhatsApp **Phone number ID**, template name and **language code** as approved | 2.1, 2.2 |
| Confirmation that the WhatsApp secret was populated, the webhook was verified and `messages` subscribed | 2.4, 2.5 |
| WhatsApp access token expiry (or "non-expiring") and rotation owner | 2.3 |
| Pilot user list (corporate emails) and the opted-in test mobile numbers, shared through the approved channel for personal data | 1.6, 2.6 |

Microsoft SSO through Entra is a separate setup: prerequisites P5–P7 in the staging checklist, which need their own app registration, redirect URI and client secret.
