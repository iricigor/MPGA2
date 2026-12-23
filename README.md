# MPGA2

My Photo Gallery App, attempt two

The full product is described in the [product requirements](docs/PRD.md).

## Current state: session-only demo

Choose **Continue as demo admin** on the welcome page to try the app:

- Create albums and edit their title, description, location and date.
- Add photos from your device, view them large, and move between them with the arrows or arrow keys.
- See a photo's properties, such as camera, exposure and GPS location, when the file contains them.
- Manage the users and roles of each album.

Limits of the demo:

- There is no real authentication. Microsoft and Google login are not available yet.
- Everything is kept in memory in the browser tab. Nothing is uploaded or saved, and refreshing or logging out clears it all.
- User roles are recorded per album but not enforced, because only the demo admin can log in.

## Development

```sh
npm ci          # install dependencies
npm run dev     # start Vite dev server at http://localhost:3000 (opens browser automatically)
npm run build   # type-check and build a production bundle into dist/
npm run preview # preview the production build locally
npm test        # run the unit tests (needs a Node.js version that runs TypeScript directly, such as 24)
```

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
| Push to `main` | `index.html`, `assets/**`, `src/**`, `package.json`, `package-lock.json`, `tsconfig.json`, `vite.config.ts`, or the workflow file itself | Production deployment |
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
