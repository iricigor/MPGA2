# Your own Galleb: a plan for self-hosting

> **Status: a plan, not a finished feature.** There is no installer yet, and nobody has installed a second
> Galleb from a fork. Where this document describes something that does not exist, it says **proposed**.
> Facts about other services were checked on 29 December 2026 and can change.

## Contents

1. [Introduction](#1-introduction)
2. [Words used here](#2-words-used-here)
3. [What one Galleb is made of](#3-what-one-galleb-is-made-of)
4. [Example: Ana's family gallery](#4-example-anas-family-gallery)
5. [What works today, and what does not](#5-what-works-today-and-what-does-not)
6. [Requirements](#6-requirements)
7. [What an admin needs before starting](#7-what-an-admin-needs-before-starting)
8. [Possible paths](#8-possible-paths)
9. [How an installation would go](#9-how-an-installation-would-go)
10. [Phone and Windows apps](#10-phone-and-windows-apps)
11. [Where the photos are stored](#11-where-the-photos-are-stored)
12. [Living with your own Galleb](#12-living-with-your-own-galleb)
13. [Suggested order of work](#13-suggested-order-of-work)
14. [Open questions](#14-open-questions)
15. [Sources](#15-sources)

## 1. Introduction

Today there is one Galleb, at `galleb.iric.online`, run by one person. The idea is that anybody can have their own:

1. Fork this repository.
2. Fill in a few settings, and give the installer access to a few accounts.
3. Get a separate Galleb, at their own address, with their own photos and their own users.

"Distributed" here means **many independent copies**. They do not talk to each other. An account or an
album in one Galleb does not exist in another, and the maintainer of this project cannot see any of them.

**The short answer: this is possible, but not with zero manual steps.** An installer can do most of the work.
Three things stay with a person: signing in to the accounts, adding DNS records, and setting up Google sign-in.
So the honest promise is *"one command, with a few clear stops"*, not *"one click"*.

This document is for two readers:

- **You want your own Galleb.** Read chapters [4](#4-example-anas-family-gallery),
  [7](#7-what-an-admin-needs-before-starting) and [9](#9-how-an-installation-would-go).
- **You want to help build this.** Read chapters [5](#5-what-works-today-and-what-does-not),
  [8](#8-possible-paths), [13](#13-suggested-order-of-work) and [14](#14-open-questions).

## 2. Words used here

| Word | Meaning |
|---|---|
| **Admin** | The person who installs and runs a Galleb. Not the same as an *Album Admin*, who manages one album. |
| **Instance** | One installed Galleb, with its own address, photos and users. |
| **Upstream** | The original repository, `iricigor/MPGA2`. Forks get new versions from here. |
| **Clerk** | The service that handles sign-in and user accounts. |
| **Provider** | A company whose account people sign in with: Google or Microsoft. |
| **DNS record** | A line in the settings of your domain that says "this name leads to that server". |
| **Variable / secret** | Settings stored in GitHub. Variables are readable; secrets are hidden after you save them. |
| **OIDC** | Lets GitHub sign in to Azure without a stored password. Azure trusts one repository, and only that one. |

## 3. What one Galleb is made of

| Part | Service | What it does | Who owns it in a new instance |
|---|---|---|---|
| Code and deployment | GitHub | Holds the fork, builds it and sends it to Azure | Admin |
| Website | Azure Static Web Apps | The pages people open | Admin |
| API (server) | Azure Functions | Checks permissions, stores photos | Admin |
| Photo files | Azure Blob Storage | Originals, previews and thumbnails | Admin |
| Albums, members, comments | Azure Table Storage | Everything that is not a file | Admin |
| Accounts and sign-in | Clerk | Who you are | Admin |
| Sign-in buttons | Google, Microsoft | Confirm the person to Clerk | Admin |
| Address | Any DNS company | `photos.example.com` | Admin |
| Android app | GitHub Releases | The app on phones | Maintainer (recommended, see [chapter 10](#10-phone-and-windows-apps)) |

Every admin needs their **own Clerk application**. Sharing the maintainer's would put everybody's users in one
list, controlled by the maintainer.

## 4. Example: Ana's family gallery

Ana is comfortable with computers but is not a developer. She owns `example.com` and wants a gallery
for her family at `photos.example.com`. The rest of this document uses her names:

| Setting | Ana's choice |
|---|---|
| Fork | `ana/galleb` |
| Website | `https://photos.example.com` |
| Azure resource group | `rg-galleb` |
| Azure region | West Europe |
| API name | `func-ana-galleb`, which gives `https://func-ana-galleb.azurewebsites.net` |
| Sign-in | Microsoft first, Google later |
| First user | Her own email address |

**The result she should get:** she opens `https://photos.example.com`, signs in, finds an empty album called "First album"
in which she is the Admin, uploads a photo and invites her brother. Until all of this works, the installation is not finished.

## 5. What works today, and what does not

**Good news:** the deployment workflows already read almost everything from GitHub settings, and use the
fork's own name. A **website-only** Galleb can probably be installed by hand today. This has not been tried.

**Already there:**

| What | Where |
|---|---|
| Description of the API, storage and permissions in Azure | [`infra/gallery.bicep`](../infra/gallery.bicep) |
| Script that prepares Azure storage and permissions | [`scripts/Set-GalleryDelegation.ps1`](../scripts/Set-GalleryDelegation.ps1) |
| Script that sets up Microsoft sign-in | [`scripts/Set-ClerkMicrosoftOAuth.ps1`](../scripts/Set-ClerkMicrosoftOAuth.ps1) |
| Creation of the first album and its Admin | [`api/bootstrap.js`](../api/bootstrap.js) |
| Build and deployment | [`deploy-azure-static-web-app.yml`](../.github/workflows/deploy-azure-static-web-app.yml), [`gallery-api.yml`](../.github/workflows/gallery-api.yml) |

**Not done by any script today:** creating the Static Web App, the identity that GitHub uses in Azure,
the GitHub settings, the Clerk application, and the DNS records.

**Fixed to the maintainer's instance**, and so in the way of a fork:

| Where | Fixed value | What to do |
|---|---|---|
| `scripts/Set-ClerkMicrosoftOAuth.ps1` | Callback `https://clerk.galleb.iric.online/…` and the app's marker | Make it a parameter |
| `public/privacy.html`, `public/terms.html`, `index.html` | The maintainer's texts and support group | Take the contact from the settings; each admin approves their own texts |
| `index.html`, `src/main.ts` | Both the Google and the Microsoft button | Show only the providers that are set up |
| `scripts/recognition-models.mjs` | Falls back to `galleb.iric.online` for the face models | Use another shared source |
| `vite.config.ts` | Development key and development API | Only matters for local development |
| Android: `GalleryLink.kt`, `AndroidManifest.xml`, `RecognitionFiles.kt`, `SignInScreen.kt`, `MapScreen.kt` | `galleb.iric.online` and the support group | See [chapter 10](#10-phone-and-windows-apps) |
| Android: `UpdateClient.kt`, `scripts/prepare-android-update.mjs` | Updates from `iricigor/MPGA2` | Correct for one shared app; wrong for an app built by a fork |
| `android-release.yml` | Starts by itself when Android files change on `main` | Must be skipped in forks, or it fails there without the signing key |

Another limit: the website accepts an API only at `https://….azurewebsites.net`. The API cannot have an
address on the admin's own domain. That is fine for a first version.

## 6. Requirements

**Must have**

| # | Requirement | How we know it is met |
|---|---|---|
| R1 | An instance does not depend on the maintainer's accounts | It keeps working if `galleb.iric.online` is switched off |
| R2 | An admin changes settings, not code | A new fork needs one settings file and no other edits |
| R3 | The installer can be run again after any failure | A second run continues, and creates nothing twice |
| R4 | The installer never deletes or resets production data | There is no such option |
| R5 | It shows what it will create, and asks, before doing anything that costs money or gives permissions | A list with an approval |
| R6 | Secrets never reach the repository, the screen or a log | They go straight to GitHub secrets or Clerk |
| R7 | "Finished" means that a person can sign in and upload a photo | A final check, not just a green deployment |
| R8 | A fork can take new versions without conflicts | Merging upstream does not touch the admin's settings |
| R9 | The admin's own privacy policy and terms are published before real use | The API already refuses to start in the cloud until `GALLERY_POLICY_APPROVED` is `true` |

**Nice to have:** the Android app works with any instance; a "remove everything" guide; a check that warns before a
Microsoft secret expires; photos in storage outside Azure.

**Not a goal for now:** albums shared between instances, moving users between instances, running without any cloud, and
hosting other people's Gallebs as a service.

## 7. What an admin needs before starting

### Accounts

| Account | Needed for | Notes |
|---|---|---|
| **GitHub** | The fork and its deployment | The free plan is enough for a public fork |
| **Azure** with an active subscription | Website, API, photos | Needs a payment method. Free of charge for a small gallery is likely for some parts, not for all: see [costs](#costs) |
| **Clerk** | Sign-in | The free Hobby plan is what Galleb uses today |
| **A domain** and access to its DNS | The address | Clerk requires a domain you own for real use. A subdomain such as `photos.example.com` is fine |
| **Google Cloud** *(optional)* | Google sign-in | A project, no billing account |

> **A fork of a public repository is always public**, and you cannot change that. Your settings
> file is therefore public too. This is fine as long as it holds no secrets and no private email addresses. If you
> want a private repository, copy this one instead of forking it. On GitHub's free plan, private
> repositories have no environment secrets, which the deployment uses, so you would need a paid plan.

### Permissions

This is where an installation is most likely to stop, so check it first.

| Where | You need | Why |
|---|---|---|
| Azure resource group | **Owner**, or **Contributor** plus **User Access Administrator** | Contributor alone cannot give permissions to the API |
| Microsoft Entra ID | The right to register an application (often allowed; a company may block it) | Microsoft sign-in. **Being Owner in Azure does not include this** |
| GitHub | Admin of the fork | Secrets, variables and environments |
| Clerk | Admin of the workspace | Creating the application |
| DNS | The right to add CNAME records | Website and sign-in addresses |

With a personal Azure account you normally have all of this. With a **company** account, ask the IT department first.

### Tools on your computer

[Git](https://git-scm.com), [GitHub CLI](https://cli.github.com) (`gh`), [Azure CLI](https://learn.microsoft.com/cli/azure/install-azure-cli) (`az`),
[PowerShell 7](https://learn.microsoft.com/powershell/scripting/install/installing-powershell) (`pwsh`) and [Node.js](https://nodejs.org) 24.
Today the script that creates the Microsoft secret needs Windows; the rest of it does not.

### Decisions to make first

- [ ] The final address. Changing it later means changing DNS, Clerk, Google, Microsoft and GitHub together.
- [ ] The Azure region. It decides where the photos are kept.
- [ ] The email address of the first user. It must be the one you will sign in with.
- [ ] Microsoft only, or Google as well.
- [ ] Who will renew the Microsoft secret when it expires.

## 8. Possible paths

### 8.1 How to install

| | A. Written guide | B. Installer script | C. Website with a "Deploy" button |
|---|---|---|---|
| **What the admin does** | Follows a long list by hand | Runs one command, answers questions, stops for DNS and Google | Clicks through pages |
| **Good** | Little to build; shows what is really needed | Repeatable, checks its own work, can continue after a failure | Easiest for the admin |
| **Bad** | Easy to make a mistake | Needs building, and testing with fresh accounts | We would run a service that holds other people's cloud access |
| **Verdict** | **First** | **Second, and the goal** | Not now |

A and B are steps of the same path: the guide written for A becomes the list of things that B automates.

### 8.2 How people sign in

| | A. Clerk, one per admin | B. Accounts built into Galleb |
|---|---|---|
| **How** | As today | Galleb stores users and passwords itself, as Home Assistant and Immich do |
| **Good** | Already works; Clerk looks after security | No Clerk, Google or Microsoft setup, which is the hardest part to automate |
| **Bad** | Another account and more DNS records | We become responsible for passwords, recovery emails and attacks |
| **Verdict** | **Use this** | Think again only if many people want to self-host |

Start with **Microsoft only**. An admin with Azure already has what it needs, and a script exists. Google can only
be set up in its web console, so it is a later, optional step.

### 8.3 Where the settings live

| | A. File in the fork + GitHub secrets | B. Only GitHub variables and secrets | C. Azure Key Vault |
|---|---|---|---|
| **Good** | Easy to read, compare and reuse | Exists today | Strong control over secrets |
| **Bad** | The file is public | Scattered over several pages | More to set up and to pay for |
| **Verdict** | **Goal** | Works until then | More than this project needs |

## 9. How an installation would go

> **Proposed.** `Install-Galleb.ps1` and `galleb.config.json` do not exist yet.

```mermaid
flowchart TD
    A["Fork the repository"] --> B["Fill in galleb.config.json"]
    B --> C["Run the installer.<br/>Sign in to GitHub,<br/>Azure and Clerk"]
    C --> D{"Permissions and<br/>names all right?"}
    D -- "No: explains what is missing" --> B
    D -- Yes --> E["Shows what it will create.<br/>Admin approves"]
    E --> F["Prepares Azure, Clerk<br/>and GitHub"]
    F --> G["STOP: admin adds<br/>the DNS records"]
    G --> H{"DNS and HTTPS<br/>working?"}
    H -- "Not yet: run again later" --> G
    H -- Yes --> I["Sets up Microsoft sign-in"]
    I --> J["STOP, optional:<br/>Google console"]
    J --> K["Deploys the API<br/>and the website"]
    K --> L["STOP: admin signs in<br/>and uploads a photo"]
    L --> M["Finished"]
```

The order matters. The address is chosen first, but the DNS records can only be added after Azure and Clerk have said
where the names should lead. All records are collected so that Ana visits her DNS company once.

### Step 1. Fork and describe the instance

```powershell
gh repo fork iricigor/MPGA2 --fork-name galleb --clone
cd galleb
```

GitHub copies the code, but **not** the secrets, variables or environments, and workflows stay off until
she opens the **Actions** tab of the fork and turns them on.

She then fills in the settings file (**proposed**):

```json
{
  "version": 1,
  "name": "Ana's photos",
  "website": "https://photos.example.com",
  "support": "https://example.com/contact",
  "azure": {
    "subscription": "00000000-0000-0000-0000-000000000000",
    "resourceGroup": "rg-galleb",
    "region": "westeurope",
    "functionApp": "func-ana-galleb"
  },
  "signIn": ["microsoft"],
  "allowMobileApp": true
}
```

Her email address and all keys are missing on purpose, because the file is public. The installer asks for the email and stores it
as a secret.

### Step 2. Run the installer

```powershell
pwsh ./scripts/Install-Galleb.ps1 -Check   # only looks, changes nothing
pwsh ./scripts/Install-Galleb.ps1          # installs, or continues where it stopped
```

It could look like this:

```text
Signed in     GitHub: ana   Azure: Ana's subscription   Clerk: Ana's workspace
Permissions   resource group: Owner (ok)   register applications: allowed (ok)
Name          func-ana-galleb is free (ok)

Will create   1 website, 1 API, 2 storage accounts, 2 identities, 1 Clerk application
Will allow    GitHub repository ana/galleb, branch main, to deploy to rg-galleb
May cost      storage, API use and traffic; the website plan is free

Continue? [y/N]
```

What it does in the background, and what exists for each part today:

| Part | What happens | Today |
|---|---|---|
| Azure | Creates the resource group and website, the storage and the runtime identity | Storage and identity: script. Website: by hand |
| GitHub to Azure | Creates a deployment identity that trusts only this fork's `main` branch | By hand |
| Permissions | Lets that identity give the API access to the photos and album data, but not to anybody else | Script |
| Clerk | Creates the application and its production instance | By hand; Clerk has a command-line tool for this |
| GitHub | Creates the `production` environment, variables and secrets | By hand |

<details>
<summary>Some of the same steps by hand, with today's tools</summary>

These commands have not been tested together as a full installation.

```powershell
az login
az group create --name rg-galleb --location westeurope
az staticwebapp create --name swa-ana-galleb --resource-group rg-galleb --location westeurope --sku Free
az identity create --name id-galleb-deploy --resource-group rg-galleb

# Prepare storage and permissions: first a preview, then for real.
$principal = az identity show --name id-galleb-deploy --resource-group rg-galleb --query principalId -o tsv
$subscription = az account show --query id -o tsv
pwsh scripts/Set-GalleryDelegation.ps1 -Environment production -SubscriptionId $subscription `
  -ResourceGroup rg-galleb -DeploymentPrincipalId $principal -Apply -WhatIf
pwsh scripts/Set-GalleryDelegation.ps1 -Environment production -SubscriptionId $subscription `
  -ResourceGroup rg-galleb -DeploymentPrincipalId $principal -Apply

# "gh secret set" asks for the value, so it does not stay in the command history.
gh variable set AZURE_RESOURCE_GROUP --body rg-galleb --repo ana/galleb
gh secret set CLERK_SECRET_KEY --env production --repo ana/galleb
```

Still missing here: Contributor on the resource group for the deployment identity, and its trust in GitHub (a *federated
credential*). The trusted name must match exactly what GitHub sends. New repositories send a name with
ID numbers in it, such as `repo:ana@123/galleb@456:…`, and because the deployment uses an environment, the name ends
with `environment:production` unless the fork is set to use the branch, as upstream is. An installer must read this from GitHub, not guess it.

</details>

### Step 3. Add the DNS records

The installer prints the records and waits. For Ana it would be roughly this list. The real values always come from Azure
and from Clerk's **Domains** page:

| Name | Type | Leads to | For |
|---|---|---|---|
| `photos` | CNAME | `<generated-name>.azurestaticapps.net` | Website |
| `clerk.photos` | CNAME | Given by Clerk | Sign-in |
| `accounts.photos` | CNAME | Given by Clerk | Account pages |
| Usually three more | CNAME | Given by Clerk | Emails sent by Clerk |

Two common problems, both described by Clerk: with **Cloudflare**, the record must be "DNS only"; and a domain with **CAA** records may
block the HTTPS certificate. DNS can take up to 48 hours. Ana can close the window and run the installer again later.

### Step 4. Set up sign-in

**Microsoft.** The installer registers an application in Ana's directory. The secret has to get from Microsoft to Clerk without being shown
or saved in a readable file. Today a person copies it; whether this can be automated safely must be tested. The secret expires, so the
installer also prints the date.

**Google (optional).** Google's console has to be used by hand. The installer prints exactly what to paste:

```text
Application type    Web application
JavaScript origin   https://photos.example.com
Redirect address    https://clerk.photos.example.com/v1/oauth_callback
Privacy policy      https://photos.example.com/privacy
Terms               https://photos.example.com/terms
Permissions         openid, email, profile   (nothing else)
```

### Step 5. Settings in GitHub

The deployment reads these names today:

| Name | Kind | Ana's value |
|---|---|---|
| `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_CLIENT_ID`, `AZURE_PRINCIPAL_ID` | Variable | IDs from Azure |
| `AZURE_RESOURCE_GROUP` | Variable | `rg-galleb` |
| `CLERK_PRODUCTION_PUBLISHABLE_KEY` | Variable | `pk_live_…` (public by design) |
| `GALLERY_FUNCTION_APP` | Variable in `production` | `func-ana-galleb` |
| `CLERK_ISSUER` | Variable in `production` | `https://clerk.photos.example.com` |
| `CLERK_AUTHORIZED_PARTIES` | Variable in `production` | `https://photos.example.com` |
| `CLERK_ALLOW_NATIVE` | Variable in `production` | `true` to allow the Android app |
| `GALLERY_POLICY_APPROVED` | Variable in `production` | `true`, after Ana has approved her own policy texts |
| `AZURE_STATIC_WEB_APPS_API_TOKEN` | Secret | From the website in Azure |
| `GALLERY_PRODUCTION_ADMIN_EMAIL` | Secret | Ana's email address |
| `CLERK_SECRET_KEY` | Secret in `production` | `sk_live_…` |
| `CLERK_WEBHOOK_SIGNING_SECRET` | Secret in `production`, optional | Keeps the provider labels of new users up to date |

A second, *development* instance is not needed to run a gallery. It is needed only for changing the code and previewing pull requests.

### Step 6. Deploy and check

The installer starts the existing workflow, **🚀 Deploy to Azure Static Web Apps**, on `main`. Then it checks what it can, and asks Ana for the rest:

- [ ] `https://photos.example.com` opens with a valid certificate.
- [ ] `/privacy` and `/terms` show Ana's texts and contact.
- [ ] The API answers, and refuses people who are not signed in.
- [ ] Ana signs in and sees "First album" as its Admin.
- [ ] She uploads a photo, reloads the page, and the photo is still there.
- [ ] A second person, invited by email, can sign in and sees only that album.

## 10. Phone and Windows apps

### Android: one app for everybody, or one per fork?

| | A. Each fork builds its own app | B. One shared app, you enter the address |
|---|---|---|
| **Like** | A separate product | Home Assistant, Immich |
| **Admin's work** | Own app name, signing key and releases. A lost key means that people must uninstall and start again | Allow the Galleb app in Clerk |
| **User's work** | Finds the right app | Installs Galleb, types `photos.example.com` |
| **Links to photos** | Can open the app | Open the browser, except for the maintainer's own address |
| **Work for us** | Make the build configurable | Change the app, and keep it working with older servers |

**Recommendation: B.** It asks far less of the admin. A fork that changes the app itself can still choose A.

```mermaid
flowchart LR
    P["One Galleb app<br/>published by the maintainer"]
    P -- "1. user types the address" --> S["photos.example.com<br/>public settings file"]
    S -- "2. where to sign in,<br/>which API" --> P
    P -- "3. signs in" --> C["Ana's Clerk"]
    P -- "4. albums and photos" --> F["Ana's API"]
    F --> D[("Ana's photos")]
    P -. "or another address" .-> O["Somebody else's Galleb<br/>separate users and photos"]
```

The app needs one small public file from every website (**proposed**), for example `https://photos.example.com/galleb.json`:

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

All of this is already visible to anybody who opens the website, so it reveals nothing new. The app should accept only HTTPS, always show
which gallery it is connected to, and send a sign-in only to the gallery that it belongs to.

**What the admin does in Clerk:** turn on the *Native API* and add an Android app with the package name `online.iric.galleb`. Clerk's own tools can do both,
so the installer probably can too. The API also needs `CLERK_ALLOW_NATIVE=true`.

**Test first:** today the Clerk key is built into the app. Clerk's documentation shows the key being passed when the app starts, but does
not say whether it can be changed later without a restart. If it cannot, the app could allow one gallery at a time, and restart to change it.

**Google's new rules:** Android is introducing *developer verification*, also for apps installed outside the Play Store. It began on 30 September 2026 in
four countries, for participating stores, and is planned for all certified devices in 2027. With B only the maintainer has to
deal with it. With A, every fork does. Google offers a free account for hobbyists, limited to 50 devices.

### Windows

A Windows app is only an idea so far. It should use the same model: one shared app, the address of a gallery, and the same settings file. People would sign in through
their normal browser and return to the app. Whether Clerk and the API can support this without extra work for each admin has not been checked. It should not hold up self-hosting.

## 11. Where the photos are stored

Galleb stores two kinds of data, and they are not equally easy to move:

| Data | Today | Moving it elsewhere |
|---|---|---|
| **Photo files** | Azure Blob Storage | Fairly easy: the code uses it through one small part, `api/media.js` |
| **Albums, members, comments** | Azure Table Storage | Hard: about 20 files of the API depend on how it works |

A good first extension is therefore optional photo storage with an **S3-compatible** service, such as Amazon S3 or Cloudflare R2, while the rest stays in Azure.
Ana's settings file could then contain (**proposed**):

```json
{
  "photoStorage": {
    "default": "family-r2",
    "connections": {
      "family-r2": { "type": "s3", "endpoint": "https://<account>.r2.cloudflarestorage.com", "bucket": "ana-photos" }
    }
  }
}
```

The keys for the bucket would be GitHub secrets, and a deployment would apply the change. Existing photos would stay where they are. Azure would still be
needed for the API and the album data, so this can lower the cost of photos but does not remove Azure.

**For the first version: Azure only.** One kind of storage means one thing to install, test and explain.

## 12. Living with your own Galleb

### Costs

| Part | What to expect |
|---|---|
| Website | $0 on the Free plan, without a guarantee of availability |
| API | Depends on use |
| Photos | Depends on size and traffic. In a real gallery with about 150 photos (0.9 GB), storage was estimated at about 0.42 CZK (2 US cents) a month, without traffic and API use |
| Clerk | $0 on Hobby. The limit is far above a family's needs |
| Domain | What your domain company charges each year |

These are examples, not an offer. Check the current prices, and **set a budget alert in Azure** on the first day.

### New versions

Settings live in their own file, so an update should be simple:

1. The admin presses **Sync fork** on GitHub, or merges a chosen version.
2. The change on `main` starts the deployment.
3. The admin checks that sign-in and photos still work.

There is a risk: every sync puts the newest code of `main` straight into production. Forks should instead follow **numbered releases** with notes that say what changed and
whether the admin must do something. Galleb has none for the website and API yet; its GitHub releases are for the Android app.

### Who can reach the photos

Whoever can change `main` in the fork can change what runs in the gallery, and the deployment identity is powerful enough to open the way to the photos.
So give write access to the fork only to people you would trust with every photo, protect the `main` branch, and turn on
two-step sign-in for GitHub, Azure, Clerk and the domain company.

### Regular care

| What | When | If you forget |
|---|---|---|
| Microsoft secret | Before its expiry date | New Microsoft sign-ins stop |
| Domain | Every year | Everything stops |
| Google contact address | When it changes | You miss Google's warnings |
| Backup of the photos | Your choice | Azure keeps several copies, but a mistaken deletion deletes them all |

The Azure setup in this repository does not turn on backups or recovery of deleted files. Galleb's own recycle bin keeps photos for 30 days.

### Removing it

Download the photos first. Then delete the resource group in Azure, the application in Clerk, the registrations at Microsoft and Google, the DNS records and the fork.
Deleting only the fork leaves the photos, and the costs, in Azure.

## 13. Suggested order of work

| Step | Result | Finished when |
|---|---|---|
| **0. Decide** | Licence and audience ([questions 1 and 2](#14-open-questions)) | There is a `LICENSE` file |
| **1. Try it by hand** | One real installation with separate accounts, and notes about every obstacle | A second Galleb works, and [chapter 9](#9-how-an-installation-would-go) is corrected |
| **2. Remove fixed values** | The settings file replaces the values in [chapter 5](#5-what-works-today-and-what-does-not) | A fork needs no code changes |
| **3. Installer** | Checks first, then Azure, GitHub, Clerk and DNS | Somebody who did not write it can finish an installation |
| **4. Versions** | Numbered releases and an upgrade guide | A fork has been updated without conflicts |
| **5. Shared Android app** | Address screen and public settings file | One app opens two different Gallebs |
| **6. Extras** | Google help, other photo storage, Windows app | Each one separately |

Step 1 comes before the installer on purpose: it is the cheapest way to find out what this document got wrong.

## 14. Open questions

### Decide before inviting anybody

1. **Which licence?** The [product requirements](PRD.md) call Galleb open source, but the repository has **no licence**. GitHub lets people view and
   fork a public repository, but without a licence they have no general right to change, run or share the code. *Suggestion:* choose one first. MIT or Apache 2.0 allow almost anything; AGPL-3.0
   asks people who run a changed version for others to share their changes.
2. **Who is it for?** A few technical friends, or anybody? *Suggestion:* friends first. For them Clerk and a script are fine. For everybody, built-in accounts would be worth another look.
3. **Who helps when an installation fails?** *Suggestion:* say clearly that there is no promise of support, and add an issue form that asks for the installer's report without secrets.
4. **Who is responsible for the privacy policy?** Every admin runs their own service with other people's photos, and optionally their face data. The current texts were approved only for `galleb.iric.online`.
   *Suggestion:* provide a template, and require the admin to read and approve it. This is not legal advice.

### Find out by testing

5. **Can Clerk be set up completely by a script?** Its command-line tool can create applications and production instances. Not tested for Galleb.
6. **Can the Microsoft secret go to Clerk automatically** without appearing on the screen or in a file?
7. **Does Google ask small private galleries for extra checks** of the name and the domain? Galleb asks only for name, email and profile.
8. **Can the Android app change to another Clerk** while it is installed?
9. **Do all Azure regions work?** The website and the API are not offered in the same regions.
10. **What does a new, empty Galleb really cost** in a month?

### Decide while building

11. **Where does the maintainer keep his own settings?** If upstream contains a filled-in `galleb.config.json`, every fork gets a conflict. *Suggestion:* upstream has only
    `galleb.config.example.json`, and the original instance keeps using GitHub variables or becomes a fork itself.
12. **How do old servers and new apps work together?** *Suggestion:* the server reports a version number, and the app politely asks for an update when they do not match.
13. **Should forks deploy by themselves after a sync,** or only when the admin starts it? *Suggestion:* only when started, until there are numbered releases.
14. **Should backups be on by default?** They protect against mistakes, but cost more.
15. **May a fork call itself "Galleb"?** Important if somebody publishes a changed app under the same name.
16. **Should the API get an address on the admin's domain?** It would look nicer and make it possible to move the API later, but needs one more DNS record.

## 15. Sources

**In this repository:** [README](../README.md) (setup of Azure, GitHub and Clerk), [Microsoft sign-in setup](MICROSOFT-OAUTH.md),
[sign-in maintenance](OAUTH-MAINTENANCE.md), [product requirements](PRD.md).

**Elsewhere:**

- Clerk: [going to production](https://clerk.com/docs/guides/development/deployment/production), [command-line tool](https://clerk.com/docs/cli),
  [Android settings](https://clerk.com/docs/android/reference/native-mobile/configuration)
- GitHub: [visibility of forks](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/working-with-forks/about-permissions-and-visibility-of-forks),
  [environments and plans](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments),
  [licences](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/licensing-a-repository),
  [names sent to Azure](https://github.blog/changelog/2026-04-23-immutable-subject-claims-for-github-actions-oidc-tokens/)
- Azure: [own domain for a website](https://learn.microsoft.com/en-us/azure/static-web-apps/custom-domain-external),
  [website plans](https://learn.microsoft.com/azure/static-web-apps/plans)
- Android: [developer verification](https://developer.android.com/developer-verification)
