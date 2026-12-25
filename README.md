# MPGA2

My Photo Gallery App, attempt two

> ⚠️ **Temporary development-instance notice**
> Localhost, Azure PR previews, and the public **production** deployment all
> currently use a single Clerk **Development** instance.  
> Clerk development instances have a relaxed security posture, a **100-user
> cap**, a shared identity pool across all three environments, **non-migratable
> users**, shared provider credentials, and cannot be treated as
> production-grade.  
> This setup is intentional and temporary; it will be replaced in a future
> issue.

The full product is described in the [product requirements](docs/PRD.md).

## Galleb public policies

The public homepage identifies Galleb and describes the current browser-local
gallery. Its privacy, terms and support links remain visible without JavaScript
or working authentication.

The owner-reviewed policies cover Google sign-in, Microsoft sign-in and demo
use. The standalone pages do not load Clerk or require a session:

| Page | Intended production URL |
|---|---|
| Privacy policy | https://galleb.iric.online/privacy |
| Terms of service | https://galleb.iric.online/terms |

Vite copies `public/privacy.html`, `public/terms.html` and `public/legal.css` to
the build output. `public/staticwebapp.config.json` maps the extensionless policy
paths to those files and preserves the OAuth callback rewrite. Vite preview does
not emulate Azure routing; use the `.html` paths for a local static-page preview.

Before publishing substantive policy changes, verify actual application data
handling and obtain owner approval of the text. Do not invent provider retention
periods or account-deletion services. The monitored support group is public;
users must not post credentials, private photos or sensitive account information.

After the reviewed changes reach `main`, verify the deployment workflow succeeds
and the production homepage and both policy URLs return the correct content over
HTTPS without a session. These intended URLs are not proof of deployment.
Record verified URLs and any remaining blockers in #21. The owner then manually
updates Google Auth Platform Branding and retries publishing; policy publication
alone does not establish provider verification or working production sign-in.
Production Clerk-key support remains separate from these public pages.

## Current state

### Sign-in

**Log in with Microsoft** and **Log in with Google** open the gallery with your profile in a popup on top. Click the popup, or anywhere outside it, to close it. Reloading the page keeps you logged in and opens the gallery without the popup.

**Continue as demo admin** opens the same gallery without an account, and works without Clerk being configured.

### Session-only gallery

After logging in, you can:

- Create albums and edit their title, description, location and date.
- Add photos from your device, view them large, and move between them with the arrows or arrow keys.
- See a photo's properties, such as camera, exposure and GPS location, when the file contains them.
- Manage the users and roles of each album.

Current limits, for every login:

- Everything is kept in memory in the browser tab. Nothing is uploaded or saved, and refreshing or logging out clears it all.
- User roles are recorded per album but not enforced, because everyone who logs in is an Admin.

## Authentication overview

Sign-in is implemented with [Clerk](https://clerk.com/) using the `@clerk/clerk-js` SDK.
The app supports **Microsoft** and **Google** social sign-in via Clerk's
shared development credentials — no custom Google Cloud or Microsoft Entra
registration is required during this phase.

`VITE_CLERK_PUBLISHABLE_KEY` is a **browser-side, environment-specific** key
(it begins with `pk_test_…`).  It is safe to embed in the built JavaScript
bundle but must **not** be committed to source control because it is tied to a
specific Clerk instance.  The app validates at startup that the key is present
and is a development key, and otherwise shows a configuration error.

## Development

```sh
npm ci          # install dependencies
npm run dev     # start Vite dev server at http://localhost:3000 (opens browser automatically)
npm run build   # type-check and build a production bundle into dist/
npm run preview # preview the production build locally
npm test        # run the unit tests (needs a Node.js version that runs TypeScript directly, such as 24)
```

`npm run dev` needs a valid `.env.local` file (see the user-setup section
below) for Microsoft and Google login.  Without one, the page displays a
configuration error and only the demo admin login works.

## User setup required outside the repository

For owned Microsoft credentials in the Clerk **production** instance, see the
[Microsoft OAuth script and operator guide](docs/MICROSOFT-OAUTH.md).
This is separate from the development-instance setup below and does not change
the frontend key or deployment. Google production configuration remains manual.

> **Who performs these steps:** the repository operator (human).
> The developer (AI agent) does not create Clerk accounts, copy real keys, or
> run interactive OAuth flows.

Complete every step below before testing authentication on localhost, a PR
preview, or production.

### Step 1 — Create or select a Clerk application

1. Go to [https://dashboard.clerk.com](https://dashboard.clerk.com) and sign in or create a free account.
2. Create a new application (or open an existing one).
3. Clerk automatically creates a **Development** instance.  Confirm you are
   viewing the Development instance in the top-left environment switcher.
4. **No credit card or paid plan is required.**  Stay on the **Hobby** tier.

### Step 2 — Add Google and Microsoft social connections

1. In the Clerk Dashboard, open **Configure → SSO connections**.
2. Enable **Google** for all users.  
   - Select **Use Clerk credentials** (shared development credentials — no
     Google Cloud project or OAuth client ID is required).
3. Enable **Microsoft** for all users.  
   - Select **Use Clerk credentials** (shared development credentials — no
     Microsoft Entra app registration is required).
4. Under **Configure → Restrictions → Sign-in and sign-up**, confirm that
   social sign-up is allowed.

### Step 3 — Configure account linking

1. Open **Configure → User & Authentication → Social connections**.
2. Under **Automatic account linking**, enable linking only for
   **verified matching email addresses**.
3. Under **Profile requirements**, select only the fields needed by this
   app (name, email address).

### Step 4 — Copy the publishable key

1. In the Clerk Dashboard, open **Configure → API keys**.
2. Copy the **Publishable key** — it begins with `pk_test_`.
3. **Do not share this key in chat, an issue, a PR, or a tracked file.**

### Step 5 — Create your local environment file

1. In the repository root, copy the example file:

   ```sh
   cp .env.local.example .env.local
   ```

2. Open `.env.local` and replace the placeholder with your real key:

   ```
   VITE_CLERK_PUBLISHABLE_KEY=pk_test_YOUR_REAL_KEY_HERE
   ```

3. Save.  `.env.local` is listed in `.gitignore` and will never be committed.

**Expected result:** `npm run dev` starts without a configuration error and both
provider buttons are visible.

### Step 6 — Add the key as a GitHub repository variable

This makes the key available to PR-preview and production builds in GitHub
Actions.

1. In the GitHub repository, go to **Settings → Secrets and variables →
   Actions → Variables** tab.
2. Click **New repository variable**.
3. Name: `CLERK_DEVELOPMENT_PUBLISHABLE_KEY`  
   Value: your `pk_test_…` key (same value as `.env.local`).
4. Click **Add variable**.

**Expected result:** the next PR-preview or production workflow build succeeds
and the deployed site accepts sign-in.

> **Note:** This is a **repository variable** (`vars.`), not a secret.
> Variables are visible in workflow logs.  Because the publishable key is
> browser-public by design this is acceptable.  Do not store the Clerk secret
> key (if you ever have one) as a variable.

### Interactive verification checklist (user-owned)

After completing steps 1–6, perform these checks and report results.

- [ ] Google sign-in on localhost: first sign-up, close the profile popup, then
  reload to verify session restoration, then log out.
- [ ] Microsoft sign-in on localhost: same sequence.
- [ ] Declined/cancelled login on localhost: error message shown with retry
  option.
- [ ] Google sign-in on PR preview (after developer confirms deployment).
- [ ] Microsoft sign-in on PR preview.
- [ ] After merge: Google sign-in on production URL.
- [ ] After merge: Microsoft sign-in on production URL.
- [ ] Verify that all users appear in **Clerk Dashboard → Users** under the
  Development instance.
- [ ] Confirm Clerk remains on Hobby with no billing or payment method added.

Report results to the developer without sharing tokens, raw provider error
messages, or the key itself.

### Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| "VITE_CLERK_PUBLISHABLE_KEY is missing" on page load | `.env.local` not created or key not set | Create `.env.local` from `.env.local.example` and add your key |
| "not a development key" error | Using a `pk_live_` production key | Use only a `pk_test_…` key during this phase |
| OAuth redirect fails or loops | Clerk Dashboard origin not auto-detected | In Development mode Clerk accepts all localhost/preview origins automatically; if still failing confirm you are using a `pk_test_…` key |
| Page not found (404) at `/sso-callback` | The host does not serve the app at the OAuth callback path | Confirm `staticwebapp.config.json` was deployed; it is copied from `public/` into `dist/` |
| 100-user limit reached | Clerk Development instance cap | Remove test users in Clerk Dashboard → Users |
| GitHub Actions build fails with "key missing" | GitHub repository variable not set | Follow Step 6 above |
| Sign-in modal shows an error about the strategy | Social connection not enabled in Clerk | Follow Step 2 above |

## Deploy to Azure Static Web Apps

### One-time setup

1. [Create an Azure Static Web App](https://learn.microsoft.com/azure/static-web-apps/get-started-portal) in your chosen subscription and resource group, using either the Azure portal or Azure CLI. Select the **Free** [hosting plan](https://learn.microsoft.com/azure/static-web-apps/plans).
2. When available, select a source such as **Other** so Azure does not generate a competing deployment workflow. The workflow committed to this repository owns the deployment.
3. Open the new Static Web App, select **Manage deployment token**, and [copy the deployment token](https://learn.microsoft.com/azure/static-web-apps/deployment-token-management).
4. In the GitHub repository, create an Actions secret named `AZURE_STATIC_WEB_APPS_API_TOKEN` containing the token. Do not put the token in source files or workflow YAML.

### Automatic triggers

The **🚀 Deploy to Azure Static Web Apps** workflow runs automatically when deployment-relevant paths change:

| Event | Paths | Result |
|---|---|---|
| Push to `main` | `index.html`, `assets/**`, `public/**`, `src/**`, `package.json`, `package-lock.json`, `tsconfig.json`, `vite.config.ts`, or the workflow file itself | Production deployment |
| PR opened / reopened / synchronised targeting `main` (same-repo only) | same paths | Ephemeral preview deployment |
| PR closed targeting `main` (same-repo only) | same paths | Preview environment removed |

Changes only to documentation or developer tooling (e.g. `README.md`, `.vscode/`) do not trigger a build or deployment.

### PR preview lifecycle

When a same-repository pull request targeting `main` changes a deployment-relevant file:

1. A new ephemeral Azure Static Web Apps staging environment is created and a **Preview URL** comment is posted to the PR.
2. Each subsequent relevant commit updates the existing preview and edits the comment in place — no duplicate comments are created.
3. Concurrent runs for the same PR are automatically cancelled so only the newest deployment proceeds.
4. When the PR is closed (merged or abandoned) the staging environment is removed and the Preview URL comment is marked as inactive.

After a PR merges, the resulting push to `main` triggers a production deployment. A **Production URL** comment is then added to the merged PR.

> **Note (Free plan limit):** The Azure Static Web Apps Free plan supports at most **three concurrent staging environments**. If four or more PRs with active previews exist simultaneously, a fourth preview deployment may fail until another PR is closed and its preview removed.

### Fork PRs

Fork-based pull requests do not receive preview deployments. Repository secrets must not be exposed to untrusted fork code, so the preview job is skipped for any PR whose head branch originates from a fork.

### Manual production deployment

To redeploy the current `main` branch to production without waiting for a new commit, open **Actions → 🚀 Deploy to Azure Static Web Apps → Run workflow**.

### What is deployed

The workflow type-checks with `tsc` and bundles with Vite, then deploys the complete `dist/` output; Azure's internal app build is disabled as described in the [Static Web Apps build configuration](https://learn.microsoft.com/azure/static-web-apps/build-configuration). The deployed artifact contains `index.html` and all referenced JavaScript and image assets — no source files, `node_modules`, or unrelated repository files.

The Free plan has an expected Azure hosting cost of $0, but it has no SLA and currently limits an app to 250 MB, two custom domains, and three staging environments. Evaluate the hourly billed Standard plan if you need an SLA, private endpoints, custom authentication registration, or higher limits.
