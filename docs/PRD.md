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
- **Pending invitations:** a member who has not signed in since being added is shown as invited, with the date. The gallery sends no email and says so; an Admin can copy a ready-made message with the album link to send it personally, or cancel the invitation. The first sign-in turns the invitation into a normal membership.
- **Easy invitations:** only an email address and a role are needed. The email address stands in for a missing name in the member list until the first sign-in brings the account's name; a name typed by an Admin is never overwritten. An Admin of several albums can add one person to some or all of them at once, with one role, after a confirmation and with a result for each album. Existing memberships and roles never change this way, and albums created later are not included.
- **Role-based permissions:** a restrictive access model.

  | Role | View and download albums | Create or add albums | Delete photos | Delete the album |
  |---|---|---|---|---|
  | Admin | Yes | Yes | Any photo | Yes |
  | Contributor | Yes | Yes | Own uploads only | No |
  | Reader | Yes | No | No | No |

  Whoever can delete a photo can also see it in the recycle bin, restore it and delete
  it permanently. Only an Admin can empty the bin. Moving a photo to another album needs
  the right to delete it in the first and to add photos to the second.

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
  per album, an estimate for Table records, and optional estimated monthly costs in total
  and per album. A browser-saved setting defaults to None (costs hidden), or
  selects USD ($), EUR (€) or CZK (Kč); costs show only the short symbol.
  Rates in the selected currency are obtained online with a clearly marked saved estimate as
  fallback. The page explains Azure's published capacity guidance rather than
  showing a percentage against an unknown account limit. This grants no album role, and
  album Admins do not have it.

## User workflow and interface

- **Gallery after sign-in:** a successful sign-in by an album member opens the album list directly, with only a short greeting above the page heading, and moves focus to that heading. The name, picture, email and sign-in provider are on the **Your profile** page, together with logout. Reloading the page while signed in also opens the album list.
- **Gallery-centric UI:** centers around the albums, with a prominent primary action to create a new album. People choose between a list, a grid and a timeline of the same albums, and the choice is remembered.
- **Navigation:** a sidebar, or a menu on small screens, holds all albums, a timeline of years and months, and the user's own albums. Photos get the rest of the screen.
- **Album page:** photos come first, grouped by month and in their own proportions. People, activity and details have pages of their own, and deleting the album is kept apart from everyday actions.
- **Links:** every album and photo has an address of its own that can be copied, shared, opened in a new tab and refreshed. A link gives nobody access: a non-member sees only that they have no access. Someone who is signed out reaches the linked album or photo after signing in. On Android these links open in the app when it is installed.
- **Dates:** every photo and album gets the best date available: set by an editor, recorded by the camera, the album date, the file date, the upload date, or when the album was created. The app says where a date came from. "No date yet" is only for items with none of these.
- **Date format:** full dates are shown as dd.mm.yyyy unless the person chooses yyyy-mm-dd or the format of their browser or phone. Dates known only by month or year keep that precision. Stored dates never change.
- **Settings:** one page holds the lasting choices of a person on a device: theme, accent color, date format, greeting, On this day, who uploaded a photo and, for the global administrator, the currency of storage costs. It also shows the version that is running or installed, without a connection too. Choices that concern one view, such as the order of albums, stay in that view.
- **Greeting:** "Hello", "Welcome back" or, only in the local morning, "Good morning" is shown above the albums. It is picked at random once per visit and does not change while the person uses the gallery. People can choose a fixed one or none. There are no custom texts.
- **Look:** the dark theme is near-black with separate tones for the page, sidebar and cards, and the page has a barely visible glow. On the web an album has a pale, blurred imprint of its cover behind it, and albums with several photos look like a small stack. Text stays readable with every accent color in both themes, and nothing moves when the person prefers reduced motion.
- **Date correction:** Admins and Contributors can set a year, month or day for one or many photos. This never changes the original file.
- **Album management:** albums can be renamed and have a description, location and date.
- **Deletion:** a deleted photo moves to the recycle bin of its album. Whole albums are permanently deleted, including their recycle bin, after a confirmation that names what will be lost. The last album in the gallery cannot be deleted, because nobody could then enter or create another.
- **Recycle bin:** a deleted photo disappears from the album, its cover and its counts at once, and can be restored for 30 days to the same position with all its details. The bin shows who deleted each photo, when, and when it will be permanently deleted. Permanent deletion on request needs a confirmation. Photos in the bin still take up storage and are part of the storage totals.
- **Selecting photos:** people select photos one by one, as a range, or all at once: with Shift or the keyboard on the web, and by touching, holding and dragging on Android. The selection can be downloaded, moved, deleted and tagged, or given another date. Each action offers only what the person may do, has one confirmation at most, says how many photos were left out and why, and lets them retry what failed.
- **Download:** every member can download selected photos or a whole album as one ZIP file with the unchanged originals. Photos with the same name get distinct names. Progress is shown and the download can be cancelled. The file is put together on the person's device. A browser that cannot handle its size says so before it starts and offers smaller parts. On Android people choose where the file goes, and the download continues in the background. The information of an edited photo offers both the edited version and the original.
- **Moving photos:** a photo can move to another album, where all members then see it. It keeps the original file, its edit, dates, caption, tags, uploader and upload time; reactions, comments, favorites, the names of people in the photo and its face data stay behind and are removed, which the confirmation says. A photo is never in both albums or in none, also when a move is interrupted. Photos that the other album already has are left out by default. Nobody learns the name of an album through a move without being a member of it. A photo cannot be in two albums.
- **Adding photos:** on the web, people choose files, drop them anywhere on an album where they may add photos, or click the empty area of an album without photos. A progress bar shows how many photos are being prepared, are done and have failed, on every page until the upload is over. Failed photos can be tried again.
- **Duplicates:** before an upload, people are told which files are exact copies of a photo in the album or of another chosen file. They can skip them, which is the default, restore the copy from the recycle bin if they may, or upload them anyway. A view of the album groups identical photos and lets people move the extra copies to the recycle bin; nothing is removed automatically. The check never reveals anything about other albums.
- **Album cover:** the album card shows the first photo until an Admin or Contributor chooses another one in the photo viewer.
- **Large photo view:** a photo opens in a dark viewer with a filmstrip, photo information, and arrows for the next and previous photo. It can be opened full size, or full screen with nothing but the photo. On the web it grows out of its thumbnail and shrinks back into it, photos slide when people move between them, and neighboring photos are loaded ahead. Nothing moves for people who prefer reduced motion.
- **Web and Android:** both offer the same views, dates and permissions, adapted to each platform.
- **Who uploaded a photo:** members see the name and picture of the person who uploaded a photo, on the photo and in its information, where the upload time is shown too. Each person chooses per device whether the photo shows it on hover or focus, always or never, and whether their own photos show it. People who left the album are still named, without their email address. When nobody was recorded, the information says "Unknown".
- **Captions and tags:** a photo can have a caption of up to 500 characters and up to 20 tags, which all members of the album see in the photo information. Admins can edit any photo, Contributors the photos they uploaded, and Readers only read. Tags that differ only in letter case or extra spaces are the same tag, and tags already used in the album are suggested while typing. When two people edit the same photo, the later one is told and sees the other version instead of overwriting it. Neither is written into the original file.
- **Photo editing:** people can rotate a photo by 90 degrees, straighten it in steps of one degree up to 45 degrees each way, crop it freely or to a fixed shape, and change its brightness, contrast and color strength, by hand or with one button that enhances them automatically. Straightening never leaves empty corners. Every change shows at once, and people can compare it with the original, undo, redo, reset, cancel or save it. Admins can edit any photo and Contributors the photos they uploaded. An edit is shared: all members see it, also in older versions of the app, and the editor says so before saving. The original file is never changed. The gallery keeps the steps, not only their result, so editing again loses no quality and anyone who may edit the photo can return to the original at any time, on any device. Edited photos are marked in their information. When two people edit the same photo, the later one is told and chooses instead of overwriting. Boxes around faces stay on the right faces; those outside the crop are hidden and come back with the original. The edited version is at most as large as the large photo view, 2,048 pixels. There are no filters, drawing, text, retouching or AI changes, no editing of several photos at once, and no private edits.
- **People in photos:** Admins can tag people in any photo and Contributors in photos they uploaded, by drawing a box around a face and naming it, or by adding a name without a box. All members see the names; boxes appear only when someone asks for them. Drawing, moving, resizing and removing a box works with mouse, touch and keyboard. The **Faces** page of an album shows each person with a face, the name and the number of photos, and leads to their photos. Admins can rename a person, merge two, and delete one, after a confirmation that says how many photos are affected. Names belong to one album and are not linked to members or accounts. Nobody is named automatically. Faces are cut out of the private previews for people who may see the photo, and are not stored.
- **Face recognition:** optional, and off until an Admin turns it on for an album after reading what is calculated, where it is stored, who can see it and how to remove it. Admins and Contributors scan photos on their own device, Contributors the photos they uploaded; photos are never sent to a recognition service. A scan says first how much it downloads, shows its progress, and can be paused, continued and cancelled without holding up anything else; photos are scanned once. Similar faces are grouped, and naming a group names its faces. Faces that resemble somebody with a name become suggestions, which look different from names and can be confirmed, rejected or corrected, one by one or together. A rejected suggestion does not return, and a name that somebody gave is never replaced. Every device uses the same verified models and steps, so results from different people's devices match, and results of different versions are never compared. The numbers that describe a face stay in their album, are given only to its Admins and Contributors, and are never shown, logged, linked to accounts or compared with other albums. Turning recognition off deletes them and keeps confirmed names; deleting a photo, person or album deletes the matching ones. A device that cannot do it says so. Nothing else is estimated from faces, such as age, sex or mood.
- **Favorites:** every member can mark any photo they can see as a personal favorite. The mark is a star, unlike the shared like, which is a heart. Nobody else can see it, it follows the account between web and Android, and a page collects the favorites of all albums. A photo leaves that page when the person loses access to the album or the photo is deleted, and returns with the access or when it is restored.
- **Search:** people find photos in one album or in all albums they are a member of, by words in album titles, file names, captions, tags and camera models, ignoring letter case and accents. They can filter by date range, album, uploader, tagged person, tag, camera, having a location, and their own favorites, and combine filters, which are shown as labels to remove. Dates are the same best dates as elsewhere. Results never include, count or hint at albums of other people, or photos in a recycle bin. They appear while the search is still running, open in the normal viewer, and stay in place when the person comes back. On the web a search has an address. This is the only search: it also finds the albums themselves. Text or objects inside pictures and comments are not searched.
- **Map:** people see where the photos of one album, or of all their albums, were taken. Nearby photos are grouped, and a group opens its photos in the normal viewer. Everything on the map is also a list. Photos without a location are counted and can be seen. The map comes from an open and free service without a key or account, with visible credit. The service sees a person's IP address and the area shown, but never photos, names or exact locations; the app says so and loads nothing from there before the person agrees. Locations are not added, changed or given names.
- **Calendar:** a month shows a picture and a number on every day with photos, in one album or in all of them, and a day opens its photos. It uses the same best dates as elsewhere. Photos known only by month or year are listed as such and never put on a day.
- **On this day:** the start page shows photos from the person's albums taken on the same day in earlier years, by the local date and only with a date known to the day. Without any there is no such section, and people can hide it on each device. On 28 February of a year without a 29th, photos from 29 February are included.
- **Slideshow:** starts from an album or the current photo and fills the screen. People can pause, go back and forth, choose 3, 5 or 10 seconds per photo, shuffle, repeat, and show or hide captions; the choices are remembered on the device. It works with mouse, touch and keyboard and always shows a way out. It waits while the tab or app is in the background, keeps the screen on while playing, and has no animation for people who prefer reduced motion. There is no music, video export or casting.
- **Reactions and comments:** every member of an album, including Readers, can give a photo one reaction, a like or one of a few fixed emoji, and write comments of up to 1,000 characters. Choosing the same reaction again removes it. Members see the totals and who reacted. Comments are plain text in one list, oldest first. People can edit and delete their own comments, and an edited comment says so. Admins can delete any comment but not change it. Both are in the photo information; the album shows only small totals on photos that have any, and full screen stays free of them. They stay with a photo in the recycle bin and return when it is restored. Comments and reactions of people who left the album stay with their name.
- **Album activity:** members see what happened in an album in the last 90 days, newest first: photos added, deleted, restored or moved between albums, people added, joined, removed or given another role, and changes of the album's title or date. A whole upload is one entry with a few thumbnails. Entries never show a photo that the reader cannot see, nor anybody's email address. Albums are marked when others did something since the person last looked. There are no notifications and no list across albums.
- **Photo properties:** people can see a photo's properties, such as EXIF camera details and location.

## Planned for a future version (v2+)

- **Installation flexibility:** ability to decouple and separately host the storage and API components.
- **Advanced features:**
  - Search by other EXIF metadata than the camera model and location
  - People across several albums
  - Replies, mentions and notifications for comments

## Open questions

- Is the product name Galeb or Galleb?
