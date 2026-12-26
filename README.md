# MPGA2

My Photo Gallery App, attempt two

> **Separate authentication environments**
> Localhost and Azure PR previews use **PhotoGalleryApp Development**.
> Production deployment builds use **PhotoGalleryApp Production**.
> Development users and sessions do not migrate to production; users must
> sign in to create a production account. Development instances are not
> production-grade and must never be used as a production fallback.

The full product is described in the [product requirements](docs/PRD.md).

## Galleb public policies

The homepage and policies distinguish today's browser-only gallery (demo and
signed in) from planned cloud albums and per-album sharing. Update these
disclosures when cloud storage goes live. Policy and support links remain visible without JavaScript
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
Public policy pages remain independent of Clerk-key configuration.

### Welcome layout

At default zoom, the normal welcome state fits without scrolling at mobile
360x640, 375x667, 390x844 and 414x896; tablet 768x1024; and desktop 1024x768,
1280x720 and 1366x768 CSS-pixel viewports. Desktop uses two columns; mobile
uses a compact card and omits the decorative illustration on short screens.
The demo disclosure, all three login controls and public policy/support links
remain visible. Smaller viewports, enlarged text, browser zoom and expanded
errors can scroll naturally; content is not clipped to enforce a fixed height.

Run `npx playwright install chromium` once, then `npm run test:welcome` for
browser checks of these sizes, keyboard access, loading/error states and
small-screen/enlarged-text scrolling. These checks isolate the welcome document
from live Clerk authentication.

## Favicon

The app and standalone policy pages use the spectrum-aperture favicon.
`public/` contains 16px, 32px, 128px and 256px PNG versions, plus `favicon.ico`
with 16px, 32px, 48px and 256px entries. Vite copies these assets unchanged
to the build output; they do not require authentication or JavaScript.
The 16px PNG and ICO entry use simplified optical-size artwork with flat
colors and a stronger central lens, rather than shrinking the detailed icon.

## Current state

### Sign-in

**Log in with Microsoft** and **Log in with Google** open the gallery with a welcome message on top, showing your name, avatar, email and sign-in provider. Choose **Go to gallery**, click the message or its backdrop, or press Escape to dismiss it without changing your session or gallery. Log out remains in the gallery header, not in the welcome message. Reloading the page keeps you logged in and opens the gallery without the welcome message.

**Continue as demo admin** opens the same gallery without an account, and works without Clerk being configured.

Click the name in the gallery header (or activate it with Enter or Space) to open
**Your profile**, showing your name, email, avatar or initials, sign-in provider
and per-album memberships. Missing account information is labeled as unavailable.
**Return to gallery** and the browser Back button retain the current gallery view,
albums and photos without signing you out. This works in demo mode too; it does
not edit your account or introduce an application-wide role.

### Session-only gallery

After logging in, you can:

- Create albums and edit their title, description, location and date.
- Add photos from your device, view them large, and move between them with the arrows or arrow keys.
- See a photo's properties, such as camera, exposure and GPS location, when the file contains them.
- Manage the users and roles of each album.

Current limits, for every login:

- Everything is kept in memory in the browser tab. Nothing is uploaded or saved, and refreshing or logging out clears it all.
- User roles are recorded per album but not enforced. New local albums give their creator an Admin membership; this is not an application-wide role or admission policy.

## Authentication overview

Sign-in is implemented with [Clerk](https://clerk.com/) using the `@clerk/clerk-js` SDK.
The app supports **Microsoft** and **Google** social sign-in. Development uses
Clerk's shared provider credentials; production uses the operator-owned
Google and Microsoft connections configured in PhotoGalleryApp Production.

`VITE_CLERK_PUBLISHABLE_KEY` is a **browser-side, environment-specific** key
(it begins with `pk_test_…` or `pk_live_…`). It is safe to embed in the built JavaScript
bundle but must **not** be committed to source control because it is tied to a
specific Clerk instance. Both the build and frontend validate the key's class
and encoded hostname. Missing, malformed or wrong-class configuration fails
the build before deployment and shows a configuration error at runtime.
`VITE_CLERK_ENVIRONMENT` selects `development` (the default) or `production`;
Vite's own build mode does not select the authentication environment.

## Development

### API health

The small circle to the left of the gallery's Log out button is hidden on the
welcome screen. The app checks public `GET /api/health` immediately and every
15 seconds, independently of sign-in. It is gray while checking, green for HTTP
200 JSON `{"status":"ok"}`, and red for failure (including a five-second timeout).
Hover over it or use its accessible label for the status. Each result triggers a
one-second pulse unless reduced motion is enabled. This is API liveness only,
not a storage-readiness check, and exposes no user or infrastructure details.

The API uses Azure Static Web Apps managed Functions (Node.js 22); no separate
Function App or application storage is needed for health. Clerk remains
responsible for authentication. Future gallery APIs must verify Clerk tokens
and album permissions server-side; the health endpoint intentionally stays public.

For local API development, install Node.js 22 and
[Azure Functions Core Tools v4](https://learn.microsoft.com/azure/azure-functions/functions-run-local).
Run `npm ci --prefix api`, copy `api/local.settings.json.example` to
`api/local.settings.json`, and run `npm run dev:api` in a separate terminal.
`npm run dev` proxies `/api` to port 7071. Without the API running, the indicator
correctly turns red; authentication and the browser-local demo still work.
The health function needs no Azurite or application-storage connection.
`npm run preview` does not proxy the API; use the Vite dev server for local
full-stack checks, or an Azure deployment for the production routing.

### Frontend

```sh
npm ci          # install dependencies
npm run dev     # start Vite dev server at http://localhost:3000 (opens browser automatically)
npm run build   # type-check and bundle into dist/; defaults to development auth
npm run preview # preview the production build locally
npm test        # run the unit tests (needs a Node.js version that runs TypeScript directly, such as 24)
```

`npm run dev` needs a valid `.env.local` file (see the user-setup section
below) for Microsoft and Google login. Without one, the dev server displays a
configuration error and only the demo admin login works. A build without valid
configuration fails; demo login does not bypass deployment validation.

## Production authentication deployment

| Use | `VITE_CLERK_ENVIRONMENT` | GitHub repository variable |
|---|---|---|
| Localhost | `development` (default) | None; use `.env.local` |
| PR preview build | `development` | `CLERK_DEVELOPMENT_PUBLISHABLE_KEY` (`pk_test_...`) |
| Production build on `main` | `production` | `CLERK_PRODUCTION_PUBLISHABLE_KEY` (`pk_live_...`) |

1. Open [Clerk Dashboard](https://dashboard.clerk.com), select **PhotoGalleryApp**,
   then **Production -> API keys**. Copy the public publishable key, not a secret
   key. Verify the configured production domain and provider connections.
2. In GitHub **Settings -> Secrets and variables -> Actions -> Variables**,
   set `CLERK_PRODUCTION_PUBLISHABLE_KEY` to that `pk_live_...` value.
   Set `CLERK_DEVELOPMENT_PUBLISHABLE_KEY` from **PhotoGalleryApp ->
   Development -> API keys** to its `pk_test_...` value. Provider client secrets
   remain only in Clerk; no `sk_live_...` key or backend API is needed.
3. For localhost, copy `.env.local.example` and fill in the same PhotoGalleryApp
   development key. Earlier builds used **My Application** development instead:
   its users and sessions do not transfer. Existing testers must sign in again
   and create a PhotoGalleryApp development account as needed. Preview testers
   share that development pool, not the production pool.
4. Review a PR preview before merging. The workflow explicitly selects
   development auth even though `vite build` defaults to Vite production mode.
   It never injects the live repository variable into preview builds.
5. Merge the reviewed change to `main` to deploy production, or dispatch the
   workflow with **Branch: main**. Dispatching from another branch fails before
   checkout/build/deployment. Production builds require the live key; there is
   no fallback to the development variable.
6. Verify both providers, profile display, linking, session restoration, visible
   errors/retry and logout on the owned HTTPS domain. Confirm preview users appear
   only in Development and production users only in Production. Build validation
   does not prove DNS, provider credentials or interactive sign-in are working.

To replace a publishable key, copy the replacement from the same application's
correct instance, update its repository variable and rebuild that environment.
Changing a variable alone does not update an already deployed bundle. If a
production promotion fails, restore a reviewed production-capable revision on
`main` and rebuild with the valid live key. Never roll back to a development-key
production deployment or change preview keys to live keys.

See [Clerk environments](https://clerk.com/docs/guides/development/managing-environments),
[production deployment](https://clerk.com/docs/guides/development/deployment/production),
and [GitHub Actions variables](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-variables).

## User setup required outside the repository

For ongoing production operations, start with the
[Google and Microsoft OAuth maintenance runbook](docs/OAUTH-MAINTENANCE.md).
It covers provider consoles, branding, secret renewal, smoke checks, incident
handling and free-plan guardrails, including checks still awaiting confirmation.

For owned Microsoft credentials in the Clerk **production** instance, see the
[Microsoft OAuth script and operator guide](docs/MICROSOFT-OAUTH.md).
Provider registration is separate from the frontend key and deployment.
Google production configuration remains manual.

> **Who performs these steps:** the repository operator (human).
> The developer (AI agent) does not create Clerk accounts, copy real keys, or
> run interactive OAuth flows.

Complete every step below before testing authentication on localhost or a PR
preview. Use the production deployment section for the live environment.

### Step 1 — Create or select a Clerk application

1. Go to [https://dashboard.clerk.com](https://dashboard.clerk.com) and sign in or create a free account.
2. Open the existing **PhotoGalleryApp**, rather than creating or selecting a
   different application.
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

This makes the key available only to PR-preview builds in GitHub Actions.

1. In the GitHub repository, go to **Settings → Secrets and variables →
   Actions → Variables** tab.
2. Click **New repository variable**.
3. Name: `CLERK_DEVELOPMENT_PUBLISHABLE_KEY`  
   Value: your `pk_test_…` key (same value as `.env.local`).
4. Click **Add variable**.

**Expected result:** the next PR-preview workflow build succeeds
and the deployed site accepts sign-in.

> **Note:** This is a **repository variable** (`vars.`), not a secret.
> Variables are visible in workflow logs.  Because the publishable key is
> browser-public by design this is acceptable.  Do not store the Clerk secret
> key (if you ever have one) as a variable.

### Interactive verification checklist (user-owned)

After completing steps 1–6, perform these checks and report results.

- [ ] Google sign-in on localhost: first sign-up, close the welcome message, then
  reload to verify session restoration, then log out.
- [ ] Microsoft sign-in on localhost: same sequence.
- [ ] Declined/cancelled login on localhost: error message shown with retry
  option.
- [ ] Google sign-in on PR preview (after developer confirms deployment).
- [ ] Microsoft sign-in on PR preview.
- [ ] After production promotion: Google and Microsoft sign-in on the owned
  domain, using PhotoGalleryApp Production and the live key.
- [ ] Verify that all users appear in **Clerk Dashboard → Users** under the
  PhotoGalleryApp Development instance for localhost/previews, and Production
  for the owned production domain.
- [ ] Confirm Clerk remains on Hobby with no billing or payment method added.

Report results to the developer without sharing tokens, raw provider error
messages, or the key itself.

### Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| "VITE_CLERK_PUBLISHABLE_KEY is missing" on page load | `.env.local` not created or key not set | Create `.env.local` from `.env.local.example` and add your key |
| Wrong-class key error | Key does not match `VITE_CLERK_ENVIRONMENT` | Use `pk_test_...` for development and `pk_live_...` only for production |
| OAuth redirect fails or loops | Clerk Dashboard origin not auto-detected | In Development mode Clerk accepts all localhost/preview origins automatically; if still failing confirm you are using a `pk_test_…` key |
| Page not found (404) at `/sso-callback` | The host does not serve the app at the OAuth callback path | Confirm `staticwebapp.config.json` was deployed; it is copied from `public/` into `dist/` |
| 100-user limit reached | Clerk Development instance cap | Remove test users in Clerk Dashboard → Users |
| GitHub Actions build fails with "key missing" | Environment's repository variable not set | Set the development or production variable according to the environment table |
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
| Push to `main` | `index.html`, `assets/**`, `public/**`, `src/**`, `api/**`, `package.json`, `package-lock.json`, `tsconfig.json`, `vite.config.ts`, or the workflow file itself | Production deployment |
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

The workflow type-checks with `tsc` and bundles with Vite, then deploys the complete `dist/` output; Azure's internal app build is disabled as described in the [Static Web Apps build configuration](https://learn.microsoft.com/azure/static-web-apps/build-configuration). The frontend artifact contains `index.html` and all referenced JavaScript and image assets — no source files, `node_modules`, or unrelated repository files.

Both production and same-repo previews also install the API's locked runtime
dependencies and deploy the ready-to-run `api/` directory with `skip_api_build`.
The managed API runs Node.js 22 as selected in `public/staticwebapp.config.json`.
API-only changes trigger the same deployment and preview lifecycle as frontend
changes. After deployment, `/api/health` must return HTTP 200 JSON without sign-in;
the status circle must also work for demo and authenticated users.

The Free plan has an expected Azure hosting cost of $0, but it has no SLA and currently limits an app to 250 MB, two custom domains, and three staging environments. Evaluate the hourly billed Standard plan if you need an SLA, private endpoints, custom authentication registration, or higher limits.
