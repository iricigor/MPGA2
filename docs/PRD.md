# Product requirements: photo gallery app

Working name: **Galeb** / **Galleb** (see [Open questions](#open-questions)).

An open-source, serverless photo gallery app.

This document describes the product as a whole. It does not track what has been built; GitHub issues do that.

## Core concept and architecture

- **Hosting and stack:** serverless deployment on Azure, using Azure Static Web Apps and Azure Functions.
- **Storage:** cost-efficient setup using Azure Table Storage and Azure Blob Storage to manage users, albums and media assets.
- **Authentication:** pre-registered accounts with third-party sign-in support, such as Google and Microsoft via Clerk.

## Access control and administration

- **Mandatory initial role confirmation:** new or pre-registered users go through role confirmation upon initial access.
- **Role-based permissions:** a restrictive access model.

  | Role | View albums | Create or add albums |
  |---|---|---|
  | Admin | Yes | Yes |
  | Contributor | Yes | Yes |
  | Reader | Yes | No |

- **Management pages:** dedicated admin views for assigning and updating user roles (Contributors and Readers).

## User workflow and interface

- **Gallery-centric UI:** centers around an album list view with a prominent primary action to create a new album.

## Planned for a future version (v2+)

- **Installation flexibility:** ability to decouple and separately host the storage and API components.
- **Advanced features:**
  - EXIF metadata filtering
  - Social interactions
  - Built-in image editing tools

## Open questions

- Is the product name Galeb or Galleb?
- Who confirms a user's role on initial access: the user or an Admin?
- Do Readers see all albums, or only albums shared with them?
