# Your own Galleb: a plan for self-hosting

> **Status: design plan, not a finished feature.** There is no installer yet, and nobody has installed a second
> Galleb from a fork. Everything that does not exist yet is marked **proposed**.
> Facts about external services were checked on 29 December 2026 and may change.

## Contents

1. [Introduction & at a glance](#1-introduction--at-a-glance)
2. [Plain-language glossary](#2-plain-language-glossary)
3. [What one Galleb is made of](#3-what-one-galleb-is-made-of)
4. [Concrete example: Ana's family gallery](#4-concrete-example-anas-family-gallery)
5. [What works today, and what must change](#5-what-works-today-and-what-must-change)
6. [Requirements](#6-requirements)
7. [Prerequisites for admins](#7-prerequisites-for-admins)
8. [Implementation paths & recommendations](#8-implementation-paths--recommendations)
9. [Proposed installation workflow](#9-proposed-installation-workflow)
10. [Mobile and Windows companion apps](#10-mobile-and-windows-companion-apps)
11. [Photo storage options](#11-photo-storage-options)
12. [Operating your own Galleb](#12-operating-your-own-galleb)
13. [Suggested implementation roadmap](#13-suggested-implementation-roadmap)
14. [Open questions](#14-open-questions)
15. [Sources](#15-sources)

## 1. Introduction & at a glance

Today there is one Galleb, at `galleb.iric.online`, operated by one person. The goal is to turn Galleb into a
**self-hostable, distributed app** so anyone can run their own copy:

1. Fork this repository on GitHub.
2. Add instance configuration and connect their own cloud accounts.
3. Get a completely independent Galleb at their own domain, with their own photos and users.

Here, "distributed" means **many independent installations**, not a federated network. Instances do not talk to each
other, accounts and albums never cross instances, and the project maintainer has zero access to anyone else's gallery.

### At a glance

| Question | Short answer |
|---|---|
| **Is one-click install realistic?** | No. The honest promise is **"one guided, resumable command with a few clear human stops"** (account sign-in, DNS records, and optional Google OAuth). |
| **Recommended setup path** | Validate one manual install first, then build a resumable PowerShell bootstrap script (`Install-Galleb.ps1`). |
| **Recommended sign-in** | Each admin runs their own **Clerk** app, starting with **Microsoft sign-in** (Google is optional later). |
| **Recommended client apps** | **One shared Android app** (and later Windows app) where users type their gallery address, rather than every fork building and signing its own app. |
| **Recommended storage** | **Azure-only** for v1; optional S3-compatible photo storage (Amazon S3, Cloudflare R2) later while album metadata stays on Azure Tables. |
| **License** | [Apache License 2.0](../LICENSE) — permissive for forks and self-hosting, with explicit patent and trademark rules. |

**Where to start reading:**

- **Want to run your own Galleb?** Focus on sections [4](#4-concrete-example-anas-family-gallery),
  [7](#7-prerequisites-for-admins), [9](#9-proposed-installation-workflow) and [12](#12-operating-your-own-galleb).
- **Want to build self-hosting support?** Focus on sections [5](#5-what-works-today-and-what-must-change),
  [6](#6-requirements), [8](#8-implementation-paths--recommendations), [13](#13-suggested-implementation-roadmap) and [14](#14-open-questions).

## 2. Plain-language glossary

| Term | Meaning |
|---|---|
| **Admin** | The person who installs, pays for, and operates a Galleb instance. Distinct from an *Album Admin*, who manages one album inside the app. |
| **Instance** | One independent Galleb deployment, with its own domain, photos, database, and users. |
| **Upstream** | The original repository, `iricigor/MPGA2`. Forks pull new versions from here. |
| **Clerk** | The managed authentication service that handles sign-in and user accounts. |
| **OAuth provider** | The account service people sign in with: Microsoft or Google. |
| **DNS record** | A line in your domain settings that points a hostname (such as `photos.example.com`) to a cloud service. |
| **Variable / secret** | Settings stored in GitHub Actions. Variables are readable; secrets are encrypted and hidden once saved. |
| **OIDC** | Passwordless trust between GitHub Actions and Azure. Azure trusts tokens issued for one specific GitHub repository and branch/environment. |

## 3. What one Galleb is made of

| Component | Service | Purpose | Owner in a self-hosted instance |
|---|---|---|---|
| Code & CI/CD | GitHub | Holds the fork, builds artifacts, deploys to Azure | Admin |
| Website (frontend) | Azure Static Web Apps | Serves the web UI and policy pages | Admin |
| API (backend) | Azure Functions | Enforces permissions, generates upload/view links, optional photo search | Admin |
| Photo files | Azure Blob Storage | Originals, previews, and thumbnails | Admin |
| Album metadata | Azure Table Storage | Albums, memberships, tags, comments, recycle bin | Admin |
| Authentication | Clerk | User directory, sessions, login flows | Admin |
| Sign-in buttons | Microsoft / Google | Identity providers connected to Clerk | Admin |
| Custom domain | Any DNS provider | `photos.example.com` and `clerk.photos.example.com` | Admin |
| Android app | GitHub Releases | Mobile client | Maintainer (recommended; see [section 10](#10-mobile-and-windows-companion-apps)) |

Every admin must create their **own Clerk application**. Sharing the maintainer's Clerk instance would place everyone's
users into a single directory controlled by the maintainer.

## 4. Concrete example: Ana's family gallery

Throughout this guide, we follow **Ana**. She is comfortable following instructions on a computer, owns `example.com`,
and wants a private gallery for her family at `photos.example.com`.

| Choice | Ana's value |
|---|---|
| GitHub fork | `ana/galleb` |
| Website address | `https://photos.example.com` |
| Azure resource group | `rg-galleb` |
| Azure region | West Europe (supports Static Web Apps, Functions, and Storage) |
| Function App name | `func-ana-galleb` → API at `https://func-ana-galleb.azurewebsites.net` |
| Sign-in providers | Microsoft first; Google added later |
| First admin | Ana's own email address |
| Profile | **Production-only** (no development or PR preview environment) |

**Definition of done for Ana:** she opens `https://photos.example.com`, signs in with Microsoft, sees an empty
"First album" where she is Album Admin, uploads a photo, reloads the page to confirm it persisted, and invites her
brother by email. A green GitHub workflow alone is not enough.

## 5. What works today, and what must change

**Good news:** the deployment workflows already read almost all configuration from GitHub variables/secrets and use
`github.repository` instead of hardcoding `iricigor/MPGA2`. A **website-only** Galleb can likely be installed manually
today, though nobody has tested a clean fork end-to-end yet.

### Building blocks already in the repository

| Capability | File |
|---|---|
| Azure API, storage accounts, managed identity, CORS, and RBAC | [`infra/gallery.bicep`](../infra/gallery.bicep) |
| Optional AI photo-search infrastructure | [`infra/photo-search.bicep`](../infra/photo-search.bicep) |
| Storage foundation & scoped RBAC delegation script | [`scripts/Set-GalleryDelegation.ps1`](../scripts/Set-GalleryDelegation.ps1) |
| Microsoft Entra OAuth app registration & secret rotation script | [`scripts/Set-ClerkMicrosoftOAuth.ps1`](../scripts/Set-ClerkMicrosoftOAuth.ps1) |
| First-album and first-admin seeding (safe on non-empty galleries) | [`api/bootstrap.js`](../api/bootstrap.js) |
| Web and API deployment workflows | [`deploy-azure-static-web-app.yml`](../.github/workflows/deploy-azure-static-web-app.yml), [`gallery-api.yml`](../.github/workflows/gallery-api.yml) |

**Not automated yet:** creating the Azure Static Web App, creating the GitHub OIDC deployment identity and its federated
credential, populating GitHub environments/variables/secrets, provisioning the Clerk app/production instance, and
guiding DNS setup.

### Values currently hardcoded to the maintainer's instance

These items block clean, conflict-free forks and need to be parameterized or isolated:

| Location | Hardcoded value | Needed change |
|---|---|---|
| `scripts/Set-ClerkMicrosoftOAuth.ps1` | Callback `https://clerk.galleb.iric.online/v1/oauth_callback` and app marker | Accept the instance hostname as a parameter |
| `public/privacy.html`, `public/terms.html`, `index.html` | Maintainer's legal text and `iric-apps-support` Google Group | Read support contact from config and allow per-fork policy overrides in a dedicated `instance/` folder |
| `index.html`, `src/main.ts` | Both Microsoft and Google buttons always shown | Render only the sign-in providers enabled for this instance |
| `scripts/recognition-models.mjs` | Fallback face-model download from `galleb.iric.online` | Use an upstream-neutral release/CDN fallback |
| `vite.config.ts` | Development API origin and dev Clerk key | Affects local development only |
| Android (`GalleryLink.kt`, `AndroidManifest.xml`, `RecognitionFiles.kt`, `SignInScreen.kt`, `MapScreen.kt`, `build.gradle.kts`) | `galleb.iric.online`, package `online.iric.galleb`, support link | Move to runtime server discovery (see [section 10](#10-mobile-and-windows-companion-apps)) |
| Android updates (`UpdateClient.kt`, `scripts/prepare-android-update.mjs`) | Update feed from `iricigor/MPGA2` | Fine for one shared app; must be parameterized if a fork builds its own APK |
| `.github/workflows/android-release.yml` | Runs automatically on pushes to `main` touching `android/` | Gate behind an opt-in variable (e.g., `vars.GALLEB_BUILD_ANDROID == 'true'`) so forks do not fail without signing keys |

**Current API domain constraint:** `src/api-origin.ts` only accepts API origins matching `https://*.azurewebsites.net`,
so the API does not use a custom domain. That avoids extra DNS/TLS setup for v1 and is acceptable initially.

## 6. Requirements

### Must-have

| # | Requirement | Acceptance check |
|---|---|---|
| R1 | **Zero dependency on the maintainer** | Switching off `galleb.iric.online` and the maintainer's Clerk/Azure accounts does not affect any fork's instance |
| R2 | **Configure, don't patch code** | A standard self-hoster adds an `instance/` config folder and GitHub settings without editing source files |
| R3 | **Idempotent & resumable setup** | Re-running the installer after a DNS wait, timeout, or permission error picks up safely without duplicating resources |
| R4 | **No destructive production path** | The installer has no option to wipe or reset production storage or tables |
| R5 | **Explicit preflight & approval** | Before creating billable resources or granting roles, the installer checks permissions/names and asks for confirmation |
| R6 | **Safe secret handling** | Secrets are never committed to Git, printed to stdout, or written to logs; they go straight to GitHub secrets or Clerk |
| R7 | **End-to-end verification** | Setup ends with a working sign-in and photo upload check, not just a green deployment job |
| R8 | **Conflict-free upstream updates** | Syncing a fork with upstream never clashes with the admin's config or legal pages |
| R9 | **Admin-owned legal policies** | Each admin publishes and explicitly approves their own privacy policy and terms (`GALLERY_POLICY_APPROVED=true` is already enforced by the API) |

### Nice to have

- Shared Android app connecting to any Galleb instance.
- Clean teardown / "remove everything" script or checklist.
- Automated reminders before the Microsoft OAuth client secret expires.
- Optional S3-compatible photo storage (Amazon S3, Cloudflare R2).
- Optional AI photo search (`GALLERY_PHOTO_SEARCH`) documented as an opt-in add-on.

### Explicitly out of scope for now

- Federation or cross-instance album sharing.
- Migrating users or albums between instances.
- Fully local / zero-cloud hosting (no Docker/SQLite rewrite).
- Multi-tenant SaaS hosting run by the maintainer on behalf of other admins.

## 7. Prerequisites for admins

### Two admin profiles

- **Self-hoster (production-only — recommended for most admins):** sets up only the `production` environment. No
  `development` environment, no PR previews, and no Android build pipeline needed.
- **Contributor / customizer:** additionally creates a `development` environment and Clerk dev instance to test changes
  in pull request previews.

### Accounts

| Account | Used for | Practical notes |
|---|---|---|
| **GitHub** | Fork + GitHub Actions deployment | Free plan works for **public** forks |
| **Azure** (active subscription) | Website, API, storage | Requires a payment method; Static Web Apps has a Free tier, while Functions and Storage are pay-as-you-go (see [costs](#costs)) |
| **Clerk** | Authentication & user accounts | Free Hobby plan (50,000 monthly retained users, up to 3 dashboard seats, 7-day sessions) is what Galleb uses today |
| **Custom domain + DNS access** | `photos.example.com` and Clerk CNAMEs | Clerk requires an owned domain for production; a subdomain of an existing domain works fine |
| **Google Cloud** *(optional)* | Google sign-in button | Free project, no billing account required |

> **Public fork vs. private copy:** On GitHub, a fork of a public repository is **always public** and cannot be made
> private. That is safe as long as you never commit secrets or private emails into the repository (keep them in GitHub
> secrets). If you require a private repository, duplicate/import the repo instead of forking — note that GitHub
> **environment secrets** on private repositories require a paid GitHub plan (Pro/Team).

### Permissions (check these first — most blockers happen here)

| System | Required permission | Why |
|---|---|---|
| Azure resource group | **Owner**, or **Contributor + User Access Administrator** | Contributor alone cannot create the role assignments declared in `infra/gallery.bicep` |
| Microsoft Entra ID | Permission to register an application (e.g., **Application Developer**, or tenant default allows user registrations) | Needed for Microsoft sign-in. **Azure subscription Owner does not imply Entra app-registration rights** |
| GitHub | Admin on the fork | Create environments, variables, secrets, and enable Actions |
| Clerk | Admin of the workspace | Create application and production instance |
| DNS provider | Edit CNAME records | Point website and Clerk subdomains to Azure and Clerk |

Personal Azure accounts usually have all of these. On a **work or school** tenant, check with IT before starting.

### Local tools (for running the installer or manual scripts)

[Git](https://git-scm.com), [GitHub CLI](https://cli.github.com) (`gh`), [Azure CLI](https://learn.microsoft.com/cli/azure/install-azure-cli) (`az`),
[PowerShell 7](https://learn.microsoft.com/powershell/scripting/install/installing-powershell) (`pwsh`), and [Node.js](https://nodejs.org) 22+ (workflows use Node 22 for the API and Node 24 for tooling).
Today, `scripts/Set-ClerkMicrosoftOAuth.ps1` uses Windows DPAPI when saving a secret to disk; the rest of the scripts are cross-platform.

### Decisions to make before starting

- [ ] **Final hostname** (e.g., `photos.example.com`). Changing it later requires updating DNS, Azure, Clerk, Microsoft, Google, and GitHub together.
- [ ] **Azure region(s).** Note that Azure Static Web Apps is only available in 5 regions (West US 2, Central US, East US 2, West Europe, East Asia). If your preferred data region is elsewhere, put the Static Web App in the nearest SWA region and keep your Function App and Storage accounts in your preferred region.
- [ ] **First admin email.** Must match the verified email of the account you will sign in with first.
- [ ] **Sign-in providers.** Start with Microsoft only, or also configure Google?
- [ ] **AI photo search (`GALLERY_PHOTO_SEARCH`).** Keep off initially (simpler, smaller API package) or enable later via `infra/photo-search.bicep`?
- [ ] **Secret renewal owner.** Someone must rotate the Microsoft OAuth secret before it expires (default 180 days, max 365 days).

## 8. Implementation paths & recommendations

Self-hosting involves four largely independent design choices.

### 8.1 Provisioning & setup UX

| | A. Written manual guide | B. Guided CLI installer *(recommended)* | C. Web-based "Deploy" service |
|---|---|---|---|
| **Admin experience** | Follows a multi-page checklist by hand | Runs one resumable command; pauses cleanly at DNS and optional Google steps | Clicks through a hosted wizard |
| **Pros** | Lowest upfront effort; immediately reveals real-world edge cases | Repeatable, runs preflight checks, safe to re-run, keeps credentials on the admin's own machine | Lowest technical barrier |
| **Cons** | Error-prone across 4 different portals | Must be built and tested against fresh accounts | Requires the maintainer to host a service handling other people's cloud credentials |
| **Verdict** | **Milestone 1** (proves the flow) | **Target design** | Out of scope |

Options A and B build on each other: proving the manual checklist once creates the exact specification that B automates.

### 8.2 Authentication & user accounts

| | A. One Clerk app per instance *(recommended)* | B. Built-in Galleb accounts |
|---|---|---|
| **How it works** | Same auth architecture as today, owned by each admin | Galleb stores users, passwords, sessions, and recovery itself (like Home Assistant or Immich) |
| **Pros** | Production-tested today; Clerk handles MFA, sessions, OAuth quirks, and security patches | Eliminates Clerk, extra DNS records, and OAuth app setup — the hardest parts to automate |
| **Cons** | Extra vendor account, extra CNAME records, OAuth secret rotation | Maintainer becomes responsible for password storage, email delivery, brute-force protection, and account recovery |
| **Verdict** | **Use for now** (Microsoft-only first; Google optional) | Revisit only if broad non-technical adoption justifies owning auth security |

Starting with **Microsoft sign-in only** is the most pragmatic first milestone: every Azure admin already has an Entra
tenant and `scripts/Set-ClerkMicrosoftOAuth.ps1` already exists, whereas Google OAuth requires a manual Google Cloud
Console step (`gcloud` does not expose Web OAuth client creation).

### 8.3 Configuration & secrets architecture

To satisfy **R2** (no code edits), **R6** (no leaked secrets), and **R8** (conflict-free upstream sync), split settings
cleanly into **three tiers**:

| Tier | Where it lives | What goes here | Why |
|---|---|---|---|
| **1. Public instance overrides** *(proposed)* | `instance/` folder in the fork (never committed in upstream; upstream ships `instance.example/`) | `galleb.config.json` (gallery name, website URL, support link, enabled providers, feature flags) plus custom `privacy.html` and `terms.html` | Public by nature; isolated from upstream files so `Sync fork` never triggers merge conflicts |
| **2. Infrastructure variables** | GitHub repository & `production` environment variables | Azure Tenant/Subscription/Client/Principal IDs, Resource Group, Function App name, Clerk Publishable Key, Clerk Issuer | Keeps cloud tenant/subscription identifiers out of public Git history while remaining easy to inspect and update |
| **3. Secrets** | GitHub repository & `production` environment secrets | `CLERK_SECRET_KEY`, `AZURE_STATIC_WEB_APPS_API_TOKEN`, `GALLERY_PRODUCTION_ADMIN_EMAIL`, webhook secret, future S3/R2 keys | Encrypted at rest in GitHub; avoids the extra setup and cost of Azure Key Vault |

## 9. Proposed installation workflow

> **Proposed.** `scripts/Install-Galleb.ps1` and the `instance/` override folder do not exist yet.

```mermaid
flowchart TD
    A["Fork repository & enable Actions"] --> B["Add instance/ config & policies"]
    B --> C["Run Install-Galleb.ps1<br/>Sign in to GitHub, Azure, Clerk"]
    C --> D{"Preflight checks pass?<br/>(permissions, names, regions)"}
    D -- "No: report exact blocker" --> B
    D -- Yes --> E["Show planned resources & costs<br/>Admin confirms"]
    E --> F["Provision Azure, Clerk app,<br/>OIDC trust & GitHub settings"]
    F --> G["CHECKPOINT 1: Admin adds<br/>Azure + Clerk DNS records"]
    G --> H{"DNS & HTTPS verified?"}
    H -- "Not yet: re-run later" --> G
    H -- Yes --> I["Configure Microsoft OAuth"]
    I --> J["CHECKPOINT 2 (optional):<br/>Manual Google Cloud Console"]
    J --> K["Trigger Deploy workflow<br/>& seed First album"]
    K --> L["CHECKPOINT 3: Admin signs in<br/>& uploads a test photo"]
    L --> M["Instance ready"]
```

**Why DNS happens in the middle, not first:** you must *choose* the hostname up front (Azure CORS, Clerk, and OAuth
callbacks depend on it), but you can only *create* the DNS records after Azure Static Web Apps and Clerk generate their
target hostnames. Grouping all DNS records into one checkpoint lets Ana visit her DNS dashboard once.

### Step 1. Fork and add instance overrides

```powershell
gh repo fork iricigor/MPGA2 --fork-name galleb --clone
cd galleb
```

GitHub copies the repository code, **not** secrets, variables, or environments, and leaves GitHub Actions disabled
until Ana opens the fork's **Actions** tab and enables workflows.

She copies `instance.example/` to `instance/`, updates `instance/privacy.html` and `instance/terms.html` with her own
contact details, and fills in `instance/galleb.config.json` (**proposed**):

```json
{
  "version": 1,
  "name": "Ana's photos",
  "website": "https://photos.example.com",
  "support": "https://example.com/contact",
  "signIn": ["microsoft"],
  "allowMobileApp": true,
  "photoSearch": false
}
```

Notice what is **not** in this public file: no Azure Subscription or Tenant IDs, no personal email address, and no API
keys. Those live in GitHub variables and secrets.

### Step 2. Run preflight and provision

```powershell
pwsh ./scripts/Install-Galleb.ps1 -Check   # read-only preflight, changes nothing
pwsh ./scripts/Install-Galleb.ps1          # provisions, or resumes from last checkpoint
```

Example preflight summary before any billable or privileged change:

```text
Accounts      GitHub: ana/galleb   Azure: Ana's subscription   Clerk: Ana's workspace
Permissions   rg-galleb: Owner (ok)   Entra app registration: allowed (ok)
Names         func-ana-galleb is available (ok)   Region: westeurope (SWA + Functions ok)

Will create   1 Static Web App (Free), 1 Function App (FC1), 2 Storage accounts,
              2 managed identities, 1 Clerk production app, GitHub 'production' env
Will trust    GitHub OIDC for ana/galleb (environment:production) -> rg-galleb
Costs         Static Web App is Free; Functions, Storage and egress are pay-as-you-go

Continue? [y/N]
```

What gets provisioned behind the scenes, and what already exists today:

| Area | Action | Status today |
|---|---|---|
| Azure foundation | Resource group, Static Web App (source: **Other**, Free SKU), Storage accounts, runtime identity | Storage & runtime identity: scripted; RG & SWA: manual |
| GitHub → Azure OIDC | User-assigned deployment identity with Contributor on the RG + federated credential trusting only this fork | Manual |
| Scoped RBAC delegation | Conditional RBAC Administrator on the storage accounts so the deployer can grant the API access to photos/tables without broad group RBAC | Scripted (`Set-GalleryDelegation.ps1`) |
| Clerk | Create Clerk app and production instance for `photos.example.com` | Manual today; Clerk CLI (`npx clerk@latest deploy --domain <host> --mode agent`) looks scriptable (untested on fresh accounts) |
| GitHub settings | Create `production` environment, set repository/environment variables and secrets | Manual today (`gh variable set` / `gh secret set`) |

<details>
<summary>Manual preview using today's real CLI tools (untested end-to-end on a clean fork)</summary>

```powershell
az login
az group create --name rg-galleb --location westeurope
az staticwebapp create --name swa-ana-galleb --resource-group rg-galleb --location westeurope --sku Free
az identity create --name id-galleb-deploy --resource-group rg-galleb

$principal = az identity show --name id-galleb-deploy --resource-group rg-galleb --query principalId -o tsv
$subscription = az account show --query id -o tsv

# Preview, then apply conditional RBAC delegation (allow up to 10 minutes to propagate).
pwsh scripts/Set-GalleryDelegation.ps1 -Environment production -SubscriptionId $subscription `
  -ResourceGroup rg-galleb -DeploymentPrincipalId $principal -Apply -WhatIf
pwsh scripts/Set-GalleryDelegation.ps1 -Environment production -SubscriptionId $subscription `
  -ResourceGroup rg-galleb -DeploymentPrincipalId $principal -Apply

# Set GitHub variables and secrets (gh secret set prompts securely without echoing to shell history).
gh variable set AZURE_RESOURCE_GROUP --body rg-galleb --repo ana/galleb
gh secret set CLERK_SECRET_KEY --env production --repo ana/galleb
```

**Important OIDC detail for forks:** You must also grant the deployment identity **Contributor** on `rg-galleb` and add
a federated identity credential matching the exact `sub` claim GitHub sends. Watch out for two subtleties:

1. Forks do **not** inherit upstream's custom `repo,ref` OIDC subject template. Because `gallery-api.yml` uses
   `environment: production`, a fork's default OIDC subject ends with `:environment:production` — binding Azure's
   federated credential directly to `environment:production` is actually tighter and requires no OIDC template override
   for production-only forks.
2. Repositories created after 15 July 2026 include immutable numeric IDs in their OIDC `sub` claim
   (`repo:<owner>@<owner_id>/<repo>@<repo_id>:environment:production`). An installer should query the fork's numeric
   owner/repository IDs from GitHub rather than guessing a name-only subject.

</details>

### Step 3. Checkpoint 1 — DNS records

The installer prints the exact records returned by Azure and Clerk and pauses. For Ana, the table looks roughly like
this (always copy the exact targets from Azure and Clerk's **Domains** page):

| Host / Name | Type | Target | Purpose |
|---|---|---|---|
| `photos` | CNAME | `<generated-name>.azurestaticapps.net` | Website (Azure SWA) |
| `clerk.photos` | CNAME | Provided by Clerk | Clerk frontend API & OAuth callback |
| `accounts.photos` | CNAME | Provided by Clerk | Clerk hosted account pages |
| 3 additional records | CNAME | Provided by Clerk | Clerk email delivery (DKIM/return path) |

**Common DNS gotchas:**
- On **Cloudflare**, set these records to **DNS only** (grey cloud), not proxied.
- Existing **CAA** records on `example.com` can block automatic TLS certificates from Azure or Clerk.
- Propagation can take minutes or up to 48 hours. Ana can close her terminal and re-run `Install-Galleb.ps1` later.

### Step 4. Sign-in providers (Microsoft, then optional Google)

- **Microsoft (automated / semi-automated):** Registers an Entra app via `Set-ClerkMicrosoftOAuth.ps1` with callback
  `https://clerk.photos.example.com/v1/oauth_callback`. Today an admin copies the generated client secret into Clerk's
  **"Use custom credentials"** screen; whether the installer can push it straight into Clerk without exposing it on
  screen must be verified. Record the secret's expiry date (default 180 days) and set reminders at 30 and 7 days before.
- **Google (Checkpoint 2 — optional, manual):** Google Cloud Console does not support CLI creation of Web OAuth clients.
  The installer prints the exact values to copy:

```text
Application type    Web application
JavaScript origin   https://photos.example.com
Redirect URI        https://clerk.photos.example.com/v1/oauth_callback
Homepage URL        https://photos.example.com
Privacy policy      https://photos.example.com/privacy
Terms of service    https://photos.example.com/terms
Audience            External -> In production
Scopes              openid, email, profile   (basic scopes only)
```

### Step 5. GitHub settings reference

These are the exact names the existing deployment workflows read today:

| Name | Scope | Ana's value |
|---|---|---|
| `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_CLIENT_ID`, `AZURE_PRINCIPAL_ID` | Repo variable | IDs from Azure |
| `AZURE_RESOURCE_GROUP` | Repo variable | `rg-galleb` |
| `CLERK_PRODUCTION_PUBLISHABLE_KEY` | Repo variable | `pk_live_…` (public by design) |
| `GALLERY_FUNCTION_APP` | `production` env variable | `func-ana-galleb` |
| `CLERK_ISSUER` | `production` env variable | `https://clerk.photos.example.com` |
| `CLERK_AUTHORIZED_PARTIES` | `production` env variable | `https://photos.example.com` (exact origin, never `*`) |
| `GALLERY_POLICY_APPROVED` | `production` env variable | `true` (only after Ana approves her own policy pages) |
| `CLERK_ALLOW_NATIVE` | `production` env variable (optional) | `true` to allow the Android app |
| `GALLERY_PHOTO_SEARCH` | `production` env variable (optional) | `false` or omitted unless AI photo search is enabled |
| `AZURE_STATIC_WEB_APPS_API_TOKEN` | Repo secret | Deployment token from Azure Static Web Apps |
| `GALLERY_PRODUCTION_ADMIN_EMAIL` | Repo secret | Ana's verified login email (seeds First album + global storage admin) |
| `CLERK_SECRET_KEY` | `production` env secret | `sk_live_…` |
| `CLERK_WEBHOOK_SIGNING_SECRET` | `production` env secret (optional) | Verifies `POST /api/clerk/webhook` for provider badges |

### Step 6. Deploy and Checkpoint 3 — end-to-end verification

Run **🚀 Deploy to Azure Static Web Apps** manually (`workflow_dispatch`) on `main` to deploy infrastructure, API, and
website together (subsequent pushes deploy only changed components, and variable-only changes always require a manual
run).

Verify every item before calling the installation complete:

- [ ] `https://photos.example.com` loads over HTTPS with a valid certificate.
- [ ] `/privacy` and `/terms` display Ana's own policy text and contact information.
- [ ] `GET https://func-ana-galleb.azurewebsites.net/api/health` returns `ok`, and anonymous `GET /api/albums` returns `401`.
- [ ] Ana signs in and sees **"First album"** with the Album Admin role.
- [ ] Ana uploads a photo, refreshes the browser, and confirms it loads.
- [ ] A second user invited by email can sign in and sees only the shared album.

## 10. Mobile and Windows companion apps

### Android: shared app vs. one APK per fork

| | A. Each fork builds its own APK | B. One shared app + server address *(recommended)* |
|---|---|---|
| **Mental model** | Separate branded app per admin | Like Home Assistant or Immich |
| **Admin burden** | Own application ID, keystore backup (losing it forces uninstall/reinstall for all users), `assetlinks.json`, signing secrets, release management | Enable Clerk Native API and register `online.iric.galleb` |
| **End-user flow** | Must find and sideload the right fork's APK | Installs Galleb once, types `https://photos.example.com` |
| **Universal / App Links** | Direct photo links open the fork's app | Photo links for other domains open in the browser |
| **Android developer verification** | Every fork admin must deal with Google's developer verification rules | Only the maintainer verifies once |
| **Engineering effort** | Parameterize Gradle/manifest/release workflow | Add server picker, discovery manifest, API version compatibility |

**Recommendation: Option B** (while keeping Gradle configurable enough that a power user who truly wants a custom app
can still build Option A).

```mermaid
flowchart LR
    App["Shared Galleb app<br/>published by maintainer"]
    App -- "1. user enters domain" --> Config["photos.example.com<br/>public /galleb.json"]
    Config -- "2. returns API URL,<br/>Clerk key, version" --> App
    App -- "3. signs in" --> Clerk["Ana's Clerk"]
    App -- "4. albums & photos" --> API["Ana's Azure Functions"]
    API --> Storage[("Ana's Blob & Table storage")]
    App -. "or connect to another server" .-> Other["Another Galleb instance<br/>isolated users & photos"]
```

**How server discovery works (proposed):** every Galleb website serves a tiny public JSON manifest, e.g.
`https://photos.example.com/galleb.json`:

```json
{
  "version": 1,
  "name": "Ana's photos",
  "api": "https://func-ana-galleb.azurewebsites.net",
  "apiVersion": 1,
  "clerkPublishableKey": "pk_live_…",
  "signIn": ["microsoft"]
}
```

None of these values are secret (they are already shipped to every browser visitor). Security rules for the client app:
accept **HTTPS only**, clearly display which gallery the user is signed into, and strictly isolate tokens per server.

**Admin setup for Android:** enable Clerk's **Native API**, register Android package `online.iric.galleb` (both actions
are exposed by Clerk's automation/MCP tools, so the installer should be able to automate them), and set
`CLERK_ALLOW_NATIVE=true` on the API.

**First prototype check required:** Clerk's Android SDK initializes via `Clerk.initialize(context, publishableKey = …)`.
Passing a runtime key looks feasible, but switching between two different Clerk publishable keys without restarting the
app is undocumented. Test this first; if switching live is unsupported, allow one active server at a time and restart
the app when changing servers.

**Google's Android developer verification rules:** Android is rolling out developer verification even for apps installed
outside Google Play (started 30 September 2026 in Brazil, Indonesia, Singapore, and Thailand for participating stores;
global certified-device rollout planned for 2027; free hobbyist accounts are limited to 50 devices). Option B shields
every self-hosting admin from dealing with this individually.

### Windows companion app

A native Windows app (planned around C#/.NET and WinUI 3, with features like folder import, durable transfers, and
offline albums) should follow the exact same **shared app + server address + `/galleb.json`** model.

The main unresolved question for Windows is sign-in: either a **system-browser OAuth flow** returning a token to the
app (likely requiring a Clerk OAuth application client ID per instance) or a **QR / "approve on phone" pairing** flow.
Neither has been verified against Clerk's docs yet, and Windows should not block web or Android self-hosting.

## 11. Photo storage options

Galleb separates binary files from structured metadata, and the two have very different portability:

| Data kind | Current backend | Portability |
|---|---|---|
| **Photo files** (originals, previews, thumbnails) | Azure Blob Storage | **High** — isolated behind a small interface in `api/media.js` (write, copy, delete, signed URL) |
| **Metadata** (albums, members, comments, faces) | Azure Table Storage | **Low** — ~20 `api/*.js` files rely directly on Azure Table queries and batch transactions |

Because of that split, the natural next step after Azure-only v1 is **optional S3-compatible photo storage** (such as
Amazon S3 or Cloudflare R2, which offers 10 GB/month free storage per account) while keeping Azure Functions and Azure
Table Storage for the API and metadata.

A future `instance/galleb.config.json` could declare non-secret bucket targets (**proposed**), with credentials stored
in GitHub secrets and applied on redeploy:

```json
{
  "photoStorage": {
    "default": "family-r2",
    "connections": {
      "family-r2": {
        "type": "s3",
        "endpoint": "https://<account>.r2.cloudflarestorage.com",
        "bucket": "ana-photos"
      }
    }
  }
}
```

Admins could assign a storage connection per album without migrating existing photos. **For v1, stay Azure-only** so
there is only one storage stack to install, secure, and troubleshoot.

## 12. Operating your own Galleb

### Costs

| Component | Expected cost |
|---|---|
| Azure Static Web Apps | **$0** on the Free plan (250 MB, up to 2 custom domains, no SLA) |
| Azure Functions (Flex Consumption FC1) | Pay-as-you-go based on requests and execution time |
| Azure Storage (Blob + Table) | Pay-as-you-go for capacity, transactions, and egress. In a real gallery of ~150 photos (~0.9 GB), estimated storage capacity was ~0.42 CZK (~$0.02)/month — **not an invoice** (excludes API execution, operations, and egress) |
| Clerk | **$0** on the Hobby plan (50,000 monthly retained users) |
| Domain name | Annual registrar renewal fee |

These are rough illustrations, not guarantees. **Configure an Azure Budget alert on day one.**

### Updating from upstream

Because instance files live in `instance/` (untouched by upstream), updates should stay conflict-free:

1. Sync your fork with a chosen upstream **release tag** (or click **Sync fork** on GitHub).
2. Run the deployment workflow (or let a push to `main` deploy, depending on fork policy).
3. Smoke-test sign-in and photo viewing.

**Important:** Galleb currently tags GitHub Releases only for the Android app, not the web/API stack. Before inviting
self-hosters, upstream should adopt **numbered web/API releases with upgrade notes** so forks do not blindly pull
in-progress `main` commits straight into production.

### Security & access hygiene

Anyone with push access to `main` in your fork controls what code runs in your Azure Functions app, and the deployment
identity has Contributor on the resource group (which could re-enable storage shared keys if abused). Therefore:

- Give write access to the fork **only** to people you trust with every photo in the gallery.
- Enable **branch protection** on `main` and **two-factor authentication (2FA)** on GitHub, Azure, Clerk, and your DNS registrar.
- Review upstream release notes before syncing.

### Routine maintenance

| Task | Cadence | Impact if missed |
|---|---|---|
| Rotate Microsoft OAuth secret | Before expiry (default 180 days, max 365 days) | New Microsoft sign-ins fail |
| Renew domain name | Yearly | Website, DNS, and Clerk auth all stop |
| Keep Google Cloud contact email current | On email change | You miss Google verification/compliance notices |
| Back up photos | Admin's choice | Azure LRS protects against hardware failure, not accidental permanent deletion |

`infra/gallery.bicep` does not enable Azure Blob soft-delete or point-in-time backups by default. Galleb's in-app
recycle bin retains deleted photos for 30 days.

### Clean teardown ("remove everything")

Download/export any photos you want to keep first. Then delete:

1. The Azure resource group (removes Static Web App, Function App, storage accounts, and identities).
2. The Clerk application.
3. The Microsoft Entra app registration (and Google Cloud OAuth client, if created).
4. The custom DNS records.
5. The GitHub fork.

Deleting only the GitHub fork leaves your Azure resources running and billing.

### License & naming

Galleb is licensed under the **[Apache License 2.0](../LICENSE)**. Anyone is free to fork, modify, self-host, and
redistribute the software with an explicit patent grant and without network-copyleft compliance overhead. Under
Section 6 (Trademarks), the license does **not** grant permission to use the "Galleb" name or branding to imply
official endorsement of a modified product or third-party app.

## 13. Suggested implementation roadmap

| Phase | Deliverable | Exit criteria |
|---|---|---|
| **0. Foundation** | License ([Apache 2.0](../LICENSE) added) & target-audience decision | Target audience and support policy agreed |
| **1. Prove manually** | One real end-to-end install on separate GitHub/Azure/Clerk accounts, logging every friction point | A second independent Galleb works; sections [5](#5-what-works-today-and-what-must-change) and [9](#9-proposed-installation-workflow) updated with real findings |
| **2. Decouple instance config** | Introduce `instance/` override folder (`galleb.config.json`, `privacy.html`, `terms.html`), parameterize `Set-ClerkMicrosoftOAuth.ps1`, provider-aware login buttons, opt-in `android-release.yml` | A clean fork deploys with zero edits to upstream source files |
| **3. Guided installer** | `scripts/Install-Galleb.ps1` with `-Check` preflight, Azure + GitHub + Clerk provisioning, DNS checkpoint, and verification checklist | Someone other than the author completes an install from scratch |
| **4. Release hygiene** | Numbered web/API releases, changelog with migration notes, fork upgrade guide | An existing fork upgrades across a release with zero merge conflicts |
| **5. Shared Android app** | Runtime server discovery (`/galleb.json`), server picker, API version handshake, Clerk SDK test | One published APK connects to two independent Galleb instances |
| **6. Optional extensions** | Google setup helper, optional S3/R2 photo storage, Windows companion app, optional `photo-search` toggle | Each shipped independently without complicating v1 |

**Why Phase 1 comes before Phase 3:** doing one real manual install on fresh accounts is the fastest, cheapest way to
catch hidden assumptions (OIDC claims, Clerk CLI quirks, Azure region limits, DNS timing) before encoding them into an
installer script.

## 14. Open questions

### Product & governance decisions

1. **Who is the primary audience?** A handful of technical friends, or general self-hosters? *Recommendation:* optimize
   for technical friends first (Clerk + PowerShell installer). Revisit built-in auth only if wider adoption demands it.
2. **Are we happy with Apache 2.0 long-term?** Apache 2.0 maximizes self-hosting freedom and gives explicit patent and
   trademark boundaries. If preventing closed-source commercial SaaS forks ever becomes a priority, compare against
   AGPL-3.0 before accepting external contributions (which would otherwise require relicensing agreements).
3. **What is the support boundary?** *Recommendation:* state clearly that self-hosted instances are community/best-effort
   only, and add a GitHub issue template that captures a redacted preflight report (never secrets).
4. **How should we help admins with legal pages?** Every admin is the data controller for their users' photos and
   optional face/search data. *Recommendation:* provide a clearly marked template in `instance.example/` with obvious
   placeholders, and keep `GALLERY_POLICY_APPROVED=true` mandatory. (Not legal advice.)
5. **Naming guidelines for modified forks/apps:** Apache 2.0 Section 6 reserves trademarks, and a short branding note
   would clarify when a fork may say "powered by Galleb" vs. calling a modified APK "Galleb".

### Technical hypotheses to verify by testing

6. **Clerk CLI on a fresh account:** Does `npx clerk@latest deploy --domain <host> --mode agent` (and Clerk's native
   Android registration APIs) work reliably end-to-end on a brand-new Hobby account?
7. **Zero-exposure Microsoft secret handoff:** Can `Set-ClerkMicrosoftOAuth.ps1` pass the generated client secret directly
   to Clerk's API without printing it or writing it to disk?
8. **Google OAuth verification in practice:** Do small private galleries requesting only `openid email profile` avoid
   Google's 100-user cap and app-verification review, or does Google still require Search Console domain verification?
9. **Clerk Android SDK runtime switching:** Can one installed APK switch between two different Clerk publishable keys at
   runtime, or must it restart (or limit itself to one server per installation)?
10. **Real monthly cost of a small instance:** What is the actual Azure bill for an idle gallery and a 1,000-photo family
    gallery on Flex Consumption FC1?

### Engineering decisions while building

11. **Where should the maintainer's own instance config live?** Upstream must not ship a populated
    `instance/galleb.config.json` or forks will conflict. *Recommendation:* upstream ships only `instance.example/`;
    `galleb.iric.online` reads from GitHub variables/overrides or deploys from its own instance branch/fork.
12. **Client/server version compatibility:** *Recommendation:* expose `apiVersion` in `/api/health` and `/galleb.json` so
    the shared Android/Windows app can warn cleanly when a server is too old or too new.
13. **Auto-deploy vs. manual deploy on fork sync:** *Recommendation:* default forks to manual `workflow_dispatch` (or
    release tags) until numbered web/API releases exist.
14. **Default Azure Blob soft-delete:** Should `infra/gallery.bicep` turn on a short blob soft-delete window (e.g., 7–14
    days) by default, trading a small storage increase for protection against accidental purges?
15. **Custom domain for the API later?** Adding e.g. `api.photos.example.com` would hide the `.azurewebsites.net` URL
    and make backend migrations easier, at the cost of one more DNS record and TLS binding.

## 15. Sources

**In this repository:** [README](../README.md) (Azure, GitHub, and Clerk setup), [Microsoft OAuth setup](MICROSOFT-OAUTH.md),
[OAuth maintenance](OAUTH-MAINTENANCE.md), [product requirements](PRD.md), [Apache License 2.0](../LICENSE).

**External documentation:**

- Clerk: [deploying to production](https://clerk.com/docs/guides/development/deployment/production),
  [Clerk CLI](https://clerk.com/docs/cli),
  [Android configuration](https://clerk.com/docs/android/reference/native-mobile/configuration)
- GitHub: [permissions and visibility of forks](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/working-with-forks/about-permissions-and-visibility-of-forks),
  [deployments and environments](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments),
  [licensing a repository](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/licensing-a-repository),
  [immutable OIDC subject claims](https://github.blog/changelog/2026-04-23-immutable-subject-claims-for-github-actions-oidc-tokens/)
- Azure: [Static Web Apps custom domains](https://learn.microsoft.com/en-us/azure/static-web-apps/custom-domain-external),
  [Static Web Apps hosting plans](https://learn.microsoft.com/azure/static-web-apps/plans)
- Android: [developer verification](https://developer.android.com/developer-verification)
