# Owned Microsoft OAuth for Clerk production

`scripts\Set-ClerkMicrosoftOAuth.ps1` reconciles an Entra registration for
PhotoGalleryApp's Clerk production instance, using supported Azure CLI token
acquisition and Microsoft Graph v1.0 APIs. It does not scrape portals.
Google remains manual and is outside this script.

**Production only:** changing `-DisplayName` does not change the hardcoded
production callback or ownership marker. For Development setup and renewal,
use the [manual Microsoft procedure](OAUTH-MAINTENANCE.md#development-microsoft-consent)
instead of this script.

For both providers' configuration inventory, current Microsoft expiry,
Google maintenance, recurring checks and incident handling, use the
[Google and Microsoft OAuth maintenance runbook](OAUTH-MAINTENANCE.md).
This guide remains the reference for script execution and secure handoff.

## Prerequisites and boundaries

- Install PowerShell 7 and Azure CLI. Secret export requires Windows.
- Choose your **directory tenant GUID**, not a subscription ID. An operator must
  explicitly sign in beforehand, for example
  `az login --tenant <tenant-guid> --allow-no-subscriptions`.
  The script never signs in, installs tools, changes clouds, or provisions live
  resources until you run it. Only the public `AzureCloud` is supported.
- Your directory must permit application registration and modification.
  Graph application management requires operator permissions (for delegated
  access, `Application.ReadWrite.All` and a supported directory role or ownership).
  These are **operator** permissions, not permissions requested by the OAuth app.
  Application Developer can manage owned registrations; tenant policy may require
  an administrator. Review and assign responsible application owners in Entra.
- Confirm the Microsoft social connection in the **PhotoGalleryApp production**
  Clerk Dashboard is enabled for sign-up/sign-in, and its exact redirect is
  `https://clerk.galleb.iric.online/v1/oauth_callback`.
  The script deliberately fixes this callback; do not use preview URLs or the
  gallery's frontend `/sso-callback` as provider callbacks.
- Run one operator at a time. Graph display names are not unique and creation
  has no atomic name lock. Do not run parallel copies.

## Reconcile the registration (no secret creation)

From the repository root, in PowerShell:

```powershell
.\scripts\Set-ClerkMicrosoftOAuth.ps1 -TenantId '<tenant-guid>' -WhatIf
.\scripts\Set-ClerkMicrosoftOAuth.ps1 -TenantId '<tenant-guid>'
```

`-WhatIf` reads the tenant and registration but makes no mutations. The default
display name is `PhotoGalleryApp Clerk production`. A new registration is tagged
`MPGA2:Clerk:production:Microsoft`. Subsequent runs reuse that exact-name,
tagged registration and only patch missing settings. Save the reported **AppId**
and use it for later maintenance; ObjectId is a different identifier.

If a same-name unmarked registration exists, the script fails without adopting
it. If multiple registrations match, it fails rather than guessing. Explicit
adoption selects the reviewed application/client GUID in the selected tenant:

```powershell
.\scripts\Set-ClerkMicrosoftOAuth.ps1 -TenantId '<tenant-guid>' -AppId '<client-guid>'
```

An unknown explicit AppId never creates a replacement. `-DisplayName` chooses a
different dedicated registration name when no AppId is supplied. Explicit AppId
selection does not rename or retag existing registrations.

The script follows the current [Clerk Microsoft guide](https://clerk.com/docs/guides/configure/auth-strategies/social-connections/microsoft):

- Work/school **and** personal accounts (`AzureADandPersonalMicrosoftAccount`).
- Web redirect and front-channel logout URL equal to the exact Clerk callback.
- Access-token and ID-token implicit/hybrid issuance enabled, as Clerk instructs.
- `api.requestedAccessTokenVersion = 2`, `api.acceptMappedClaims = true`, and
  optional `email` and `xms_edov` claims in both ID and access tokens.
- Only delegated Graph `openid`, `profile`, and `email` permissions are added.
  No photo, mail, directory, or other data-access permissions, admin consent,
  or service-principal provisioning is performed.

Existing redirects, claims, permissions, credentials, and other application
configuration are preserved. Existing broader permissions generate a warning;
review them manually or use a dedicated registration, rather than removing
unrelated configuration. Logout URL and the listed audience/token settings are
intentionally reconciled, so review before adopting a shared app. Clerk's
`acceptMappedClaims` and implicit-flow requirements are provider-specific;
do not generalize them to unrelated multitenant applications. Clerk still
enforces verified-email checks; do not weaken account-linking restrictions.

## Explicit secret creation and safe rotation

Ordinary reruns **never** create, reset, remove, or rotate a secret.
For the first secret, create a private directory **outside all repositories**:

```powershell
$secretDirectory = Join-Path $env:LOCALAPPDATA 'MPGA2-OAuth'
New-Item -ItemType Directory -Path $secretDirectory -Force | Out-Null
.\scripts\Set-ClerkMicrosoftOAuth.ps1 -TenantId '<tenant-guid>' -AppId '<client-guid>' `
  -CreateSecret -SecretLifetimeDays 180 `
  -SecretOutputPath (Join-Path $secretDirectory 'microsoft-initial.clixml')
```

`-CreateSecret` fails if any existing password credential is present, including
expired credentials. For renewal, explicitly use `-RotateSecret` and a **new**
output filename. Rotation calls Graph
[`addPassword`](https://learn.microsoft.com/en-us/graph/api/application-addpassword?view=graph-rest-1.0),
appending a credential without deleting or resetting any old credential.
The lifetime is explicitly bounded to 1-365 days (default 180).

The export contains a DPAPI-encrypted `SecureString`, plus nonsecret client ID,
credential ID, tenant ID and UTC expiry. It can be decrypted only by the same
Windows user on the same machine. No plaintext secret is printed or written.
The file is reserved without overwrite before the one-time credential request;
existing files are never overwritten. The script rejects paths in its checkout,
but the operator must also avoid other worktrees, shared/synced directories, and
tracked files. Do not use transcription, debugging, HTTP tracing, CI logs, or
untrusted wrappers while handling secrets. Tokens and secret values exist briefly
in process memory; DPAPI protects the saved file, not a compromised machine.

For the manual Clerk entry, use a trusted local PowerShell session:

```powershell
$credential = Import-Clixml -LiteralPath (Join-Path $secretDirectory 'microsoft-initial.clixml')
$credential.AppId
$localCredential = [pscredential]::new('MicrosoftOAuth', $credential.Secret)
Set-Clipboard -Value $localCredential.GetNetworkCredential().Password
# Paste into Clerk's Client Secret field, then clear the clipboard:
Set-Clipboard -Value ''
Remove-Variable credential, localCredential
```

Clipboard transfer briefly exposes plaintext locally. Disable clipboard history
and cross-device sync first, never print the password, and clear any retained
history manually. Prefer your organization's approved secret manager for ongoing
custody; the local encrypted export is a bootstrap handoff, not a shared vault.
Never paste a secret into chat, source code, an issue, or frontend configuration.
Clerk supports a client **secret**, not a certificate, for this connection.

Any request/read-back failure terminates clearly. Mutations are not retried.
If creation or export is unconfirmed, inspect Entra and the reserved file first:
the provider may already have created the credential. An empty file is not
success. Do not blindly rerun or assume rollback; existing credentials remain
untouched. Configuration read-back must match before any secret is created.

## Clerk handoff and expiry maintenance (manual)

1. In the production Microsoft social connection, enable **Use custom credentials**,
   enter the reported AppId and the **secret value**, not the credential/Secret ID,
   then save. This script does not update Clerk.
2. Record the UTC expiry and credential ID in an approved nonsecret maintenance
   record. Create calendar reminders at least **30 days and 7 days before expiry**.
   Ordinary runs report credential expiries and warn within 30 days, but do not
   schedule reminders. Expired secrets interrupt sign-in.
3. Before expiry, append a new secret with `-RotateSecret`, store it securely,
   update Clerk, and test both account types. Only after successful verification,
   manually retire the old credential in Entra. The script never removes it.
4. Use the **Account Portal** sign-in URL shown in the Clerk production Dashboard
   (Account Portal -> Sign in), rather than guessing a hostname. Test first
   sign-up, sign-out/sign-in, and restored sessions with a work/school account
   and a personal Microsoft account. Confirm users/sessions belong to production.
   Check Clerk Application Logs for `oauth_callback.failed` privately on failure.
5. Review branding, publisher verification, tenant consent policy and any
   administrator approval blockers manually. An app registration alone does
   not guarantee every tenant will permit sign-in.

Frontend production publishable keys, deployment, DNS, and end-to-end gallery
testing are outside this script's scope. Follow the README's production
authentication deployment instructions to configure the live frontend key.
Production-key support alone does not prove working gallery sign-in.
Account Portal testing does not require changing that frontend.

## Offline verification

Run `node --test tests\microsoft-oauth.test.ts` with Node.js 24+ and PowerShell 7,
or `pwsh -NoProfile -File .\tests\microsoft-oauth.tests.ps1`.
The focused checks mock Azure CLI and Graph; they never authenticate or provision
resources. They cover rerun idempotency, configuration preservation, selection
failures, tenant mismatch, read-back failure, WhatIf, and (on Windows) encrypted
handoff, explicit expiry, append-only rotation and non-retried secret failures.
The Node test reports an explicit skip when PowerShell is unavailable; Azure CLI
is not needed for these mocked checks.
Real tenant authorization, provider policy and interactive sign-in still require
operator verification.
