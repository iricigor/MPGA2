# MPGA2

My Photo Gallery App, attempt two

## Deploy to Azure Static Web Apps

1. [Create an Azure Static Web App](https://learn.microsoft.com/azure/static-web-apps/get-started-portal) in your chosen subscription and resource group, using either the Azure portal or Azure CLI. Select the **Free** [hosting plan](https://learn.microsoft.com/azure/static-web-apps/plans).
2. When available, select a source such as **Other** so Azure does not generate a competing deployment workflow. The workflow committed to this repository owns the deployment.
3. Open the new Static Web App, select **Manage deployment token**, and [copy the deployment token](https://learn.microsoft.com/azure/static-web-apps/deployment-token-management).
4. In the GitHub repository, create an Actions secret named `AZURE_STATIC_WEB_APPS_API_TOKEN` containing the token. Do not put the token in source files or workflow YAML.
5. Open **Actions** in GitHub, select **Deploy to Azure Static Web Apps**, and choose **Run workflow**.

The workflow builds the app and deploys `index.html`, the local `assets/`, and the generated `dist/` directory; Azure's internal app build is disabled as described in the [Static Web Apps build configuration](https://learn.microsoft.com/azure/static-web-apps/build-configuration).

The Free plan has an expected Azure hosting cost of $0, but it has no SLA and currently limits an app to 250 MB, two custom domains, and three staging environments. Evaluate the hourly billed Standard plan if you need an SLA, private endpoints, custom authentication registration, or higher limits.
