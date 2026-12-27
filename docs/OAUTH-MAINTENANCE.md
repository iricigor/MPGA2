# Google and Microsoft OAuth maintenance

Use this runbook to maintain Galleb's operator-owned social connections in
**PhotoGalleryApp -> Production**. For the optional Development connection,
use only [Development Microsoft consent](#development-microsoft-consent).
This runbook is not a record that every acceptance
check has passed. Provider configuration, website deployment and interactive
sign-in are separate checks.

Last reviewed: **26 December 2026**. Recheck provider instructions and pricing
before changing settings; console labels and free-plan limits can change.

## Production configuration inventory

| Item | Production value or location |
|---|---|
| Website | https://galleb.iric.online/ |
| Privacy policy | https://galleb.iric.online/privacy |
| Terms | https://galleb.iric.online/terms |
| Clerk application | PhotoGalleryApp, Production instance |
| Google Cloud project | `galleb-production` |
| Google client type | Web application |
| Google JavaScript origin | `https://galleb.iric.online` |
| Google and Microsoft provider callback | `https://clerk.galleb.iric.online/v1/oauth_callback` |
| Microsoft application/client ID | `b1e9ede3-bc0b-4f24-bec3-c430e502717d` |
| Microsoft audience | Work/school accounts in any directory and personal Microsoft accounts |
| Microsoft credential name | `Clerk Login` |
| Microsoft credential expiry, checked in Entra | `2028-12-24T16:02:44.004Z` |

The provider callback is supplied by Clerk. It is **not** the website's
`/sso-callback`, an Azure hostname, a PR-preview URL or an Account Portal URL.
If the domain changes, copy the new callback from Clerk and review all affected
provider, DNS and website settings together.

Client IDs and expiry metadata are not secrets. Do not put client-secret values,
Clerk secret keys, access tokens, OAuth downloads or private user information in
this document, issues, GitHub variables, frontend code or logs. Enter provider
secrets directly into Clerk; use approved secure storage for any recovery copy.
GitHub holds only the environment-specific **publishable** keys described in the
[production deployment instructions](../README.md#production-authentication-deployment).

## Operator consoles and responsibilities

| Service | Console |
|---|---|
| Clerk | [Dashboard](https://dashboard.clerk.com): PhotoGalleryApp -> Production -> SSO connections, Account Portal and Application Logs |
| Google | [Clients](https://console.cloud.google.com/auth/clients?project=galleb-production), [Branding](https://console.cloud.google.com/auth/branding?project=galleb-production), [Audience](https://console.cloud.google.com/auth/audience?project=galleb-production), [Data Access](https://console.cloud.google.com/auth/scopes?project=galleb-production) |
| Microsoft | [Application overview](https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationMenuBlade/~/Overview/appId/b1e9ede3-bc0b-4f24-bec3-c430e502717d): Certificates & secrets, Authentication and Token configuration |
| Google domain ownership | [Search Console](https://search.google.com/search-console) |

Assign an operator with continuing access to each provider project/application
and Clerk. Record the Google client ID, operator role responsible for renewal,
approved secret-storage location, last rotation and smoke-test dates in an
access-controlled maintenance record. Do not rely on chat history or a single
temporary local export as the only operational record.

The following items were **not confirmed** when this runbook was written:

- Google branding verification status and any remaining approval requirements.
- Named renewal responsibility and whether reminders have been scheduled.
- Current Clerk/Google billing configuration.
- Microsoft work/school sign-in, full reload/logout/cancel-and-retry checks,
  linked-account checks and an actual credential-rotation rehearsal.

The operator reported working production sign-in with Google and personal
Microsoft accounts. Both connections report production credentials configured,
and the public policy pages are reachable. These observations do not settle the
unconfirmed items above. Record new evidence and replace this dated checklist
when the outstanding checks are completed; do not record users' email addresses.

## Routine review

Review monthly, after a provider notice, and after changing authentication,
domains, permissions, credentials or policy content:

1. Check the website, `/privacy` and `/terms` over HTTPS without signing in.
   Keep public links and Google Branding URLs aligned. Obtain owner approval
   before publishing substantive policy changes; update policies when actual
   data handling changes.
2. Confirm both Clerk **Production** connections still use custom credentials
   for the intended owned applications. Keep Development and production user
   pools separate; do not replace preview credentials with live credentials.
3. Review provider notices, project/application ownership, Google publishing
   and branding status, and Microsoft credential expiry and tenant restrictions.
4. Run the smoke checks below and record the date, environment, account type
   and outcome, without credentials, tokens or personal identifiers.
5. Review the free-plan guardrails and existing permissions. Do not add data
   API scopes, paid products or billing accounts as an authentication workaround.

## Google maintenance and secret rotation

Google's ordinary sign-in Web clients are maintained through **Google Auth
Platform**, not `gcloud iam oauth-clients`: those commands and the corresponding
API are for Workforce Identity Federation, not this social connection.
`gcloud` can manage the Cloud project, but do not substitute an IAP/Workforce
client or use portal scraping for this client.

In `galleb-production`, keep the intended application name, monitored contacts,
homepage and policy URLs in **Branding**, with `iric.online` as the authorized
domain. Complete Search Console ownership/branding review if Google requests it.
**Audience -> In production** and **branding verification** are different
statuses: record both rather than assuming publishing proves verification.
Use the external audience for intended Google users and only sign-in scopes
`openid`, `email` and `profile`; do not enable Photos, Drive or Gmail access.

For a planned rotation, follow Google's
[current client-secret instructions](https://support.google.com/cloud/answer/15549257#rotating-secrets):

1. Open **Clients**, select the existing Web client and choose **Add Secret**.
   Save the new value securely when shown; it is not retrievable later.
   Google allows at most two secrets. If two already exist, identify which is
   actually used before disabling/deleting an obsolete one; never guess.
2. Keep the old secret enabled while entering the new secret, with the same
   client ID, into Clerk's **Production -> Google** connection, then save.
3. Test a fresh production sign-in and sign-out/sign-in. A session that was
   already logged in does not prove the new secret works.
4. Disable the old Google secret and repeat fresh sign-in. For a planned
   migration, if this fails, re-enable the still-existing old secret and restore
   the old Clerk value from approved storage while investigating.
5. Once the new configuration is verified, delete the disabled old secret.
   Deletion is irreversible. Record rotation and verification dates.

Do not invent a Microsoft-style expiry date for Google. Rotate periodically
under the operator's security policy and immediately after suspected exposure.
Monitor Google's inactive-client notices: current documentation says clients
unused for six months can be deleted, with advance notification. Keep contacts
current and verify continued use of clients the application still needs.

## Production Microsoft expiry and rotation

The current `Clerk Login` secret expires **24 December 2028 at 16:02:44 UTC**.
Create renewal reminders for **24 November 2028** and **17 December 2028**
(30 and 7 days beforehand). This document and the setup script **do not schedule
reminders**. After rotation, replace these dates with the new credential's actual
expiry and update the reminders. Expiry interrupts new Microsoft sign-ins.

Follow the [Microsoft script and operator guide](MICROSOFT-OAUTH.md) for the
required tenant selection, `-WhatIf`, read-back verification, secure handoff and
explicit `-RotateSecret` procedure. Ordinary reconciliation does not rotate
secrets. Append a new credential; do not reset or remove the active credential
before testing the replacement.

1. Create the replacement in the existing registration, recording its credential
   ID and UTC expiry. Use a new protected output path if using the script.
2. Enter the new **secret value**, not the Secret ID, in Clerk's **Production ->
   Microsoft** connection with the existing application/client ID, then save.
3. Test fresh personal-account and, where available, work/school-account sign-in.
   Tenant consent restrictions may prevent some organizational accounts even
   when the app supports the correct audience.
4. Only after successful verification, retire the old credential in Entra.
   For a planned migration, retain the old valid credential briefly for rollback;
   restore its Clerk value from approved storage if the replacement fails.
5. Update expiry, reminder, ownership and verification records. Remove obsolete
   recovery copies according to the approved storage policy.

Keep Clerk's documented authentication and verified-email settings. Do not
weaken account-linking checks or add Graph data permissions to work around a
sign-in failure. The Microsoft guide explains the provider-specific settings;
do not generalize them to unrelated applications.

## Smoke checks and incident handling

Use a normal browser or private window, not an embedded in-app browser:

1. On `https://galleb.iric.online`, sign in with Google, then Microsoft. Include
   a personal Microsoft account and a work/school account when available.
2. Verify the profile/provider display, reload restoration and logout.
   Start another sign-in, cancel it, then confirm the visible error/retry flow.
3. Confirm users and sessions appear in **Clerk Production**. Test an active
   PR preview separately and confirm its users appear only in **Development**.
   Different provider email addresses can legitimately create separate users;
   linking requires matching verified addresses.
4. If diagnosing the provider independently of the website, open **Account
   Portal -> Sign in** from the production Clerk Dashboard. Copy the displayed
   URL rather than guessing it. Portal success does not prove website behavior.

If new sign-in fails, first check provider status, credential expiry/disabled
state, the exact callback and Clerk's selected client ID. Inspect
`oauth_callback.failed` in Clerk Application Logs promptly. Keep tokens and
private provider messages out of public support threads. If Portal works but
the website fails, check the domain, deployed publishable-key class and workflow
using the README's deployment/rollback instructions.

Credential-only changes in Clerk normally need no website redeployment.
Changing a GitHub publishable-key variable requires rebuilding the affected
environment. Never roll production back to a development key.

For suspected secret compromise, rotate immediately and revoke the exposed
credential promptly; do not use or retain it as a rollback credential. Review
provider/Clerk activity privately and record the incident without secret values.

## Free-plan guardrails

This is a maintenance baseline, not confirmation of current billing settings:

| Service | Agreed baseline and review trigger |
|---|---|
| Clerk | Hobby, no payment card or paid add-ons. Published limits checked 26 December 2026: 50,000 monthly retained users per app, up to 3 dashboard seats, fixed 7-day sessions and 1-day Application Logs retention. Review capacity or feature needs before approaching a limit. |
| Google | No attached billing account or paid APIs; basic sign-in scopes only. Review provider approval notices, not paid API enablement, for branding issues. |
| Microsoft | Existing Entra ID Free directory/application registration; no P1/P2 purchase or new Azure subscription for this sign-in flow. Review organizational consent restrictions with the tenant administrator. |
| Azure | Existing Static Web Apps Free plan. No SLA and at most 3 staging environments; remove only confirmed obsolete previews when slots are exhausted. Review the README and current service limits before any paid upgrade. |

Limits and pricing can change. Confirm the actual account/plan dashboards and
obtain explicit approval before enabling billable services or purchasing a plan.
Google brand verification and Microsoft social sign-in are not invitations to
enable unrelated enterprise SSO or data APIs.

## Development Microsoft consent

Clerk's shared development app is a possible cause of repeated permission
requests, not a confirmed diagnosis. A dedicated client is optional and needs
live verification. Microsoft account selection is not permission consent;
changing the account selector does not resolve repeated consent.

### Manual setup

1. In [Clerk Dashboard](https://dashboard.clerk.com), open **PhotoGalleryApp ->
   Development -> SSO connections -> Microsoft**. Keep sign-up and sign-in
   enabled. Select **Use custom credentials** and copy the exact **Redirect URI**
   shown there. Leave the working connection unchanged until ready to save.
2. In [Microsoft Entra ID](https://entra.microsoft.com) -> **App registrations ->
   New registration**, create `PhotoGalleryApp Clerk development` for **Accounts
   in any organizational directory and personal Microsoft accounts**. Select
   **Web** and paste that URI exactly. Microsoft returns to Clerk first, not to
   localhost, a PR preview or the gallery's `/sso-callback`. Never reuse the
   production registration or script: its callback and ownership marker are
   fixed to Production even with a different display name.
3. Follow [Clerk's Microsoft guide](https://clerk.com/docs/guides/configure/auth-strategies/social-connections/microsoft)
   for custom credentials, staying in Development. Set the front-channel logout
   URL to the same URI, enable access and ID token issuance as directed, and
   verify `email` and `xms_edov` on both token types. Keep account linking
   restricted to verified matching addresses. Use only sign-in permissions;
   do not add mail, files, directory access or broad admin consent.
4. Under **Certificates & secrets**, create a client secret with an explicit
   expiry. Enter the **Application (client) ID** and secret **Value** (not
   Secret ID) directly in the Development Microsoft connection and save.
   Keep recovery copies only in approved secure storage, never in chat, issues,
   source, frontend settings or CI logs.

Reuse the existing Development instance, publishable key and matching backend
configuration to preserve user and membership bindings. Leave Production and
Google unchanged. A provider-only change normally needs no redeployment.

### Verification and troubleshooting

Test first through **Development -> Account Portal -> Sign in**, then on
localhost and an active PR preview. Use an existing personal Microsoft account
and a work/school account where policy permits. Record any tenant restriction.

1. Confirm the dedicated app appears when first granting consent. Sign out and
   sign back in twice with the same account and unchanged scopes. Expect no
   repeated approval under normal policy. A new client, added permissions,
   revoked grant or [tenant policy](https://learn.microsoft.com/en-us/entra/identity-platform/consent-types-developer)
   can legitimately require consent.
2. On both gallery sites, confirm the same Development user retains the expected
   gallery membership and role, reload restores the session, cancellation shows
   a visible retry path, and Google still works. Confirm no Production user or
   session was created.
3. If approval repeats, inspect the Microsoft authorization request locally for
   `prompt=consent`, compare client ID and scopes across attempts, check whether
   the prior grant persists and review Development Application Logs. Escalate
   forced consent with owned credentials to Clerk support. Record only sanitized
   outcomes in [#67](https://github.com/iricigor/MPGA2/issues/67), not full URLs,
   codes, tokens, cookies or personal identifiers. Keep the issue open until
   provider behavior is verified.

### Development renewal

Record the owner, client and credential IDs, UTC expiry and verification date
separately in the access-controlled maintenance record. Schedule reminders
30 and 7 days before expiry. Manually add a replacement secret to the same
Development registration, update only Clerk Development and repeat the fresh
sign-in checks above. For planned rotation, keep the old valid secret available
for rollback until verification passes, then retire it and refresh the record
and reminders. Revoke exposed credentials promptly; never reuse them.

## Official references and completion records

- [Clerk Google connection](https://clerk.com/docs/guides/configure/auth-strategies/social-connections/google)
- [Clerk Microsoft connection](https://clerk.com/docs/guides/configure/auth-strategies/social-connections/microsoft)
- [Google client management and rotation](https://support.google.com/cloud/answer/15549257)
- [Google branding](https://support.google.com/cloud/answer/15549049)
- [Google audience](https://support.google.com/cloud/answer/15549945)
- [Workforce OAuth API boundary](https://docs.cloud.google.com/iam/docs/workforce-manage-oauth-app)
- [Microsoft application credentials](https://learn.microsoft.com/en-us/entra/identity-platform/how-to-add-credentials)
- [Clerk pricing](https://clerk.com/pricing)
- [Azure Static Web Apps plans](https://learn.microsoft.com/en-us/azure/static-web-apps/plans)

Record provider configuration, branding/approval status, expiry responsibility,
reminders and production sign-in results in
[#21](https://github.com/iricigor/MPGA2/issues/21). Record the wider deployment,
environment isolation, behavioral checks, cost confirmation and rotation
rehearsal required by [#15](https://github.com/iricigor/MPGA2/issues/15) there.
This documentation does not close either issue or waive unperformed checks.
