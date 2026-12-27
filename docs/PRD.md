# Product requirements: photo gallery app

Working name: **Galeb** / **Galleb** (see [Open questions](#open-questions)).

An open-source, serverless photo gallery app.

This document describes the product as a whole. It does not track what has been built; GitHub issues do that.

## Core concept and architecture

- **Hosting and stack:** serverless deployment on Azure, using Azure Static Web Apps and Azure Functions.
- **Storage:** cost-efficient setup using Azure Table Storage and Azure Blob Storage to manage users, albums and media assets.
- **Authentication:** pre-registered accounts with third-party sign-in support, such as Google and Microsoft via Clerk.

## Access control and administration

- **Initial role confirmation:** an album Admin's membership assignment confirms
  that role. The creator of an album is automatically confirmed as its Admin.
- **Users per album:** each album has its own users, and a role applies to one album only.
- **Role-based permissions:** a restrictive access model.

  | Role | View albums | Create or add albums | Delete photos | Delete the album |
  |---|---|---|---|---|
  | Admin | Yes | Yes | Any photo | Yes |
  | Contributor | Yes | Yes | Own uploads only | No |
  | Reader | Yes | No | No | No |

- **Management pages:** dedicated admin views in each album for assigning and updating user roles (Contributors and Readers).
- **Album creation:** requires an existing Admin or Contributor membership in an
  album. An operator seeds the first album and Admin membership; there is no
  automatic first-user creation bypass.
- **Application access:** a signed-in user can enter only with a membership in at
  least one album. Adding someone to an album also admits them; removing them from
  their last album closes the application to them. Others see an access-denied page.
- **Non-members of an album:** members of another album can see its ID and
  title only. Other details, photos, counts, covers and users require membership.
- **Identity binding:** album memberships bind to a verified Clerk identity.
- **Global administrator:** one operator-configured user, identified by verified
  email, can view storage usage for the whole application: exact photo file sizes
  per album and an estimate for Table records. This grants no album role, and
  album Admins do not have it.

## User workflow and interface

- **Welcome message after sign-in:** a successful sign-in by an album member opens the album list with a welcome greeting, picture, name, email, sign-in provider and a short gallery-oriented message. The **Go to gallery** button, clicking the message or its backdrop, and Escape dismiss it without logging out or changing gallery state. Initial focus stays on the greeting. No login or logout action appears in the message; logout remains in the gallery header. Reloading the page while signed in opens the album list without the welcome message.
- **Gallery-centric UI:** centers around an album list view with a prominent primary action to create a new album.
- **Album management:** albums can be renamed and have a description, location and date.
- **Deletion:** photos and whole albums can be permanently deleted after a confirmation that names what will be lost. The last album in the gallery cannot be deleted, because nobody could then enter or create another.
- **Album cover:** the album card shows the first photo until an Admin or Contributor chooses another one in the photo viewer.
- **Large photo view:** a photo can be opened full size or full screen, with arrows for the next and previous photo.
- **Photo properties:** people can see a photo's properties, such as EXIF camera details and location.

## Planned for a future version (v2+)

- **Installation flexibility:** ability to decouple and separately host the storage and API components.
- **Advanced features:**
  - EXIF metadata filtering
  - Social interactions
  - Built-in image editing tools

## Open questions

- Is the product name Galeb or Galleb?
