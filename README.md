# MPGA2

My Photo Gallery App, attempt two

> **Separate authentication environments**
> Localhost and Azure PR previews use **PhotoGalleryApp Development**.
> Production deployment builds use **PhotoGalleryApp Production**.
> Development users and sessions do not migrate to production; users must
> sign in to create a production account. Development instances are not
> production-grade and must never be used as a production fallback.

The full product is described in the [product requirements](docs/PRD.md).
[Your own Galleb](docs/SELF-HOSTING.md) is a plan for letting others fork this repository and run their own copy.

Use the sun/moon button on the homepage or in [**Settings**](#settings) to switch
between **Light** and **Dark**. Your device's theme sets the initial choice only.
The choice is saved in this browser and also applies to the policy pages.
The photo viewer is always dark.

## Galleb public policies

The homepage and policies distinguish the account-free demo from signed-in
cloud albums and per-album sharing. Policy and support links remain visible without JavaScript
or working authentication.

The owner-reviewed policies cover Google sign-in, Microsoft sign-in and demo
use. The standalone pages do not load Clerk or require a session:

| Page | Intended production URL |
|---|---|
| Privacy policy | https://galleb.iric.online/privacy |
| Terms of service | https://galleb.iric.online/terms |

Vite copies `public/privacy.html`, `public/terms.html` and `public/legal.css` to
the build output. `public/staticwebapp.config.json` maps the extensionless policy
paths to those files and preserves the OAuth callback rewrite. It also answers
`/a/*` and `/albums/*` with the gallery page, for [links to albums and photos](#links-to-albums-and-photos).
There is no fallback for other addresses, so an unknown file stays a 404. Vite preview
does not emulate Azure routing; use the `.html` paths for a local static-page preview.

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

Signed-in service startup keeps Log out available while waiting. Try again
appears only after startup fails and hides again during a retry. Both actions
use full-width, single-column labels; icon columns are reserved for provider
sign-in buttons.

Run `npx playwright install chromium` once, then `npm run test:welcome` for
browser checks of these sizes, keyboard access, loading/error states and
small-screen/enlarged-text scrolling. These checks isolate the welcome document
from live Clerk authentication. `npm run test:access` checks the "You don't have
access" page, links, album activity, invitations, reactions, comments, captions, favorites, the featured album,
tagged people, face recognition, the slideshow, the search, the map, the calendar, bulk actions, photo editing and the settings in the
same browser, also without Clerk.

## Favicon

The app and standalone policy pages use the spectrum-aperture favicon.
`public/` contains 16px, 32px, 128px and 256px PNG versions, plus `favicon.ico`
with 16px, 32px, 48px and 256px entries. Vite copies these assets unchanged
to the build output; they do not require authentication or JavaScript.
The web favicon uses the regenerated option 3: the artwork is scaled
proportionally to an 18px canvas at 16px tab size, then cropped by 1px per edge.
All sizes are resampled from the original full-size artwork using premultiplied
alpha so their antialiased edges do not carry a white background fringe.
All PNG and ICO sizes have transparent backgrounds, preserving the aperture
artwork and its internal white separators on light and dark browser tabs.
The [original files and sizing comparisons](docs/icon-options/) are kept in the
repository outside the deployed assets.
The same application artwork appears at the top left of the sign-in card and
gallery header in both the web and Android apps, beside the application name.

## Current state

### Sign-in

**Log in with Microsoft** and **Log in with Google** open the gallery directly. Your name, avatar, email, sign-in provider and **Log out** are on the **Your profile** page. Reloading the page keeps you logged in and reopens the gallery.

**Continue as demo admin** opens the same gallery without an account, and works without Clerk being configured.

Click your name at the bottom of the sidebar, or in the top bar on narrow screens, to open
**Your profile**, showing your name, email, avatar or initials, sign-in provider
and per-album memberships. Missing account information is labeled as unavailable.
Accounts with matching names can show a compact colored **G** or
**Microsoft four-square badge** beside the name without showing the email there.
Badges are hidden unless Clerk public metadata has `providerBadgeNeeded: true`.
The backend maintains this display-only flag for users with the same full name
(ignoring case and extra spaces) and different Google/Microsoft provider sets.
It updates all affected accounts and clears flags when a match disappears, without
merging accounts, changing access, or replacing other metadata. Blank names and
unknown providers do not qualify. Reload the app to pick up changed metadata.
Hover over the badge for the provider name; screen readers announce it too.
When the active provider is unknown and both accounts are linked, both badges appear.
Demo and unavailable providers have no badge. Accounts using the same provider still
need the profile email to distinguish them.

To enable automatic maintenance, configure a separate Clerk **Webhooks** endpoint
in each instance (Development and Production):

1. Deploy the gallery API containing `POST /api/clerk/webhook`.
2. In Clerk, point the endpoint at that environment's Function App HTTPS origin
   plus `/api/clerk/webhook`, subscribing to `user.created`, `user.updated`, and
   `user.deleted`.
3. Set the endpoint's signing secret as `CLERK_WEBHOOK_SIGNING_SECRET` in that
   Function App and in the corresponding protected GitHub environment secret.
   Keep the Development and Production signing secrets separate.
4. Use Clerk's delivery retry/replay controls after configuration or failures.

The endpoint verifies Clerk signatures before reading or updating users, scans
all user pages in its own instance, and only writes changed flags. Metadata update
events therefore settle without an event loop. Failed reconciliation returns 500
so Clerk can retry; missing configuration returns 503. The webhook must be configured
in Clerk as well as deployed for new-user checks to run automatically.
**Return to gallery** and the browser Back button retain the current gallery view,
albums and photos without signing you out. This works in demo mode too; it does
not edit your account or change any role.

### Browsing albums and photos

- **Sidebar:** all albums, a timeline of years and months, and your albums. It
  collapses with the menu button. On narrow screens it is a menu that opens over
  the page.
- **All albums** starts with how many albums and photos you can open. It has three views:
  **List**, **Grid** and **Timeline**, which groups albums by month along a line, with a
  circle at each month and larger numbers where a new year starts. Albums without a date
  follow after the line. Sorting applies to all views. Albums that others have not shared
  with you are listed below by title only and are not part of these numbers.
  Empty covers show one of six decorative outline icons (frames, album book, landscape,
  camera, filmstrip or people), with **No photos** only in the metadata. Icons cycle in
  that order; assignments are saved in this browser and survive sorting, filtering,
  reloads and adding/removing photos, including when featured. Clearing browser storage
  resets them; with storage blocked they last for the current gallery session.
  They do not describe the album's contents. A nonempty album whose cover cannot load
  says **Cover unavailable** instead.
- **Search** looks for photos in all your albums, or in one. It opens from the sidebar, the
  album list, and **Search this album** in an album. Every word you type must be in the
  album title or in the photo's file name, caption, tags or camera model. Letter case and
  accents make no difference, so "sarac" finds "Šarac". **Filters** narrow the results by
  date, album, uploader, tagged person, tag, camera, **Has a location** and **My favorites**,
  alone or together, and each one is a label that you can remove. A person connected
  across albums appears once with all albums selected and finds their photos in every
  connected album you can open. With one album selected, the filter uses that album's
  name; people who are not connected stay separate and their names include the album.
  Only this filter finds people; typing a name does not. Albums whose own text matches are
  listed above the photos. The page shows results while it is still searching and how many
  photos it has looked at. After 100 photos it waits for **Show more results**. Photos open
  in the normal viewer and stay within the results. Photos in a recycle bin are not found,
  comments are not searched, and albums of other people are never mentioned.
  Where the server has [photo search](#photo-search), **Photos that may match** below the
  results shows photos by what is in them, for albums that have it turned on. These are
  guesses, the best first, 12 at a time with **Show more**. Each photo says whether it is a
  **strong**, **possible** or **weak match**. Weak ones come last and stay hidden until
  **Show weak matches**, which takes the place of **Show more** once there are no others. Some
  photos that do show it are only weak matches, so the page says when there are no strong ones or
  only weak ones. They appear for text without filters,
  or with just the **Album** filter, and then come only from that album. With any other filter a
  short note says why there are none. The page says how many photos are still being processed. Words can be combined with
  `AND`, `OR`, `NOT` or `!`, and brackets, such as `(child OR dog) AND !cat`, and the page says
  how it understood them. The Android app has the same section and the same
  setting of an album.
- **Map** shows where photos were taken, for all your albums from the sidebar or for one with
  **Map** in the album. Photos close to each other share a picture with their number, and open
  together. The same places are in the list below, also for the keyboard and screen readers.
  The map itself loads only after you choose **Show the map** for the selected provider;
  see [Map service](#map-service). Photos without a location are counted, and **Show them**
  opens them. Places have no names, and locations cannot be added or changed.
- **Calendar** shows a month with a picture and a number on each day that has photos, for all
  your albums or for one. A day opens its photos. Photos known only by month or year are
  below the month, not on a day. The arrows go to the next month with photos.
- **On this day** on the start page shows photos taken on today's date in earlier years, in
  your albums. It uses only dates known to the day: set by an editor, recorded by the camera
  or given to the album. On 28 February of a year without a 29th it also shows photos from
  29 February. It is absent when there are none. **Hide** removes it in this browser, and
  [**Settings**](#settings) brings it back.
- **Featured album** puts one album of your choice in a wide banner at the top of **All albums**.
  Choose **Feature album**, the pin on a card or beside a row, or the button on the album's own
  page. Featuring another album replaces it, and **Remove from featured** takes it away. Every
  member can do this, including Readers. Only you see it, it follows your account to other
  browsers, and the album also stays in its usual place below. The banner disappears when you
  lose access to the album, and returns with it. The Android app does not show it.
- **An album** has **Photos**, **People**, **Activity** and **Details**. Photos are grouped by month,
  oldest first, in their own proportions or as squares, at the size you choose.
  Inside an album the sidebar timeline shows the months of that album.
- **The photo viewer** has a filmstrip and a photo information panel. **Full screen**
  leaves only the photo; the buttons return when you move the mouse, touch or press
  a key. Where a browser cannot fill the screen, the photo fills the window. On the website
  a photo grows out of its thumbnail, shrinks back into it, and slides to the next one;
  with reduced motion it only changes.
- **Who uploaded a photo** is shown on the photo in an album, as a small picture or
  initials with the name, and always in the photo information panel together with the
  upload time. **Show who uploaded a photo** in [**Settings**](#settings) offers **On hover or
  focus** (the default), **Always** and **Never**. **Only for other people's photos** is
  on by default. Touch screens have no hover, so there only **Always** shows uploaders
  in the album. Photos without a known uploader show nothing in the album, and
  "Unknown" in the panel.
- **Captions and tags** are at the top of the photo information panel, for all members of the
  album. Admins can edit those of any photo, Contributors those of photos they uploaded. A
  caption is plain text of up to 500 characters. A photo has up to 20 tags of up to 50
  characters each; letter case and extra spaces make no difference between two tags, and
  tags already used in the album are suggested while you type. If someone else saved first,
  you see their version and choose which one to keep. The original file never changes.
- **Edit photo** in the photo viewer of an album rotates by 90 degrees, straightens by up to 45
  degrees without empty corners, crops freely or to a shape, and changes brightness, contrast
  and color strength. **Auto enhance** sets these three for you. Hold **Compare** to see the
  original; **Undo**, **Redo** and **Reset all changes** work until you save. With the
  keyboard, the arrow keys move the crop and the sliders, Shift and an arrow key change the
  size of the crop, and Ctrl makes small steps. Admins can edit any photo, Contributors those
  they uploaded, and everybody in the album sees the result. The original file is kept:
  editing again continues from the last steps, and **Revert to original** in the photo
  information panel undoes the edit at any time, on any device. The panel marks edited photos
  and offers both versions to download. The edited version is up to 2,048 pixels long. If
  someone else edited the photo meanwhile, you choose whose version to keep.
- **People in photos** are named by people, never automatically. **Tag people**
  in the photo information panel lets you draw a box around a face and name it, or enter a
  name without a box. Admins and Contributors can tag in any photo of the album, and
  everybody in the album sees the names. The boxes stay hidden until you choose
  **Show boxes**. People already named in the album are suggested while you type. With the
  keyboard, **Add a box** makes a box that the arrow keys move; Shift and an arrow key change
  its size, Ctrl makes small steps, and Enter goes to the name.
- **Faces** in an album shows everybody tagged there, with a face, the name and the number of
  photos. Open a person for their photos. Admins can rename a person and delete one from all photos.
  Admins and Contributors can merge two people who are the same. Merging and deleting say
  first how many photos change, and a merge cannot be undone in one step. If a photo shows
  somebody else, **Select** it on the page of the person, alone or with others, and choose
  **This is someone else** or **Remove from this person**. A name belongs to one album and is
  not connected to any account or member. A person without any tag left disappears.
- **The same person in several albums** can be connected with **Connect with another album** on
  the page of the person, or while tagging, by choosing a suggestion such as "Igor, also in A1".
  Typing the same name does not connect anybody. The **Faces** page also asks, for example
  **Is this the same Anna?**, when faces of two albums look similar or two people have the same
  name. **Yes** connects them, **No** is remembered for everybody, and **Later** asks again
  another time. You need to be a Contributor or an Admin in
  every connected album. The page then shows the photos from all connected albums that you can
  open, by year, under the name used on most of them. Each album keeps its own name.
  Everybody sees only what is in their own albums, and nothing hints at others. **Not the same
  person** separates them again and changes no names or tags. Two people in the same album
  have to be merged first.
- **Face recognition** can help with that. It is off until an Admin turns it on for an album,
  under **Details**, where Galleb first explains what is calculated and stored and who can see
  it. Admins and Contributors then choose **Scan photos** on the **Faces** page; Contributors
  scan the photos they uploaded. The scan runs on your own device and never sends photos to a
  recognition service. It downloads about 40 MB once, after telling you, and can be paused,
  continued and cancelled. On the website, keep the page open meanwhile. Photos that are
  already scanned are skipped.
  **Faces** then shows similar faces together, so that one name tags all of them, and marks
  every guess with a question mark, as in **Mira?**. Confirm it, reject it or give another
  name, for a group or for one face; a rejected guess does not come back, and names that
  people gave are never replaced. A guess can also come from another of your albums, which it
  names; confirming it connects the two people. Your device compares only albums that use face
  recognition and where you are a Contributor or an Admin. Admins and Contributors do this in
  all photos. Readers see only confirmed names. Turning it off deletes all face data of the album and
  keeps the names. Without a suitable browser or phone, tagging by hand works as before.
- **Favorites** are photos you marked with the star in the photo viewer. They are private,
  follow your account to other devices, and are together on the **Favorites** page, across
  albums. A photo leaves the page when you lose access to its album or it is deleted, and
  returns when you get access back or it is restored.
- **Slideshow** starts from an album or the photo you are looking at and fills the screen.
  Move the mouse, touch or press a key for its buttons: **Exit slideshow**, previous, pause,
  next, 3, 5 or 10 seconds per photo, **Shuffle**, **Repeat** and **Captions**. The keys are
  the arrows, the space bar and Escape. It waits while the tab is in the background, keeps
  the screen on where the browser can, and has no animation for people who prefer reduced
  motion.
- **Reactions and comments** are at the end of the photo information panel, for every
  member including Readers. You have one reaction per photo: the like ❤️ or 😂 😮 👏 🎉 😢.
  Choosing it again removes it, choosing another replaces it, and **Who reacted** lists
  the names. Comments are plain text of up to 1,000 characters, oldest first. You can edit
  and delete your own; Admins can delete any. Photos in an album show small totals when
  there are any. Opening the panel or returning to a photo loads what others have added.

- **Select** in an album chooses several photos: click them, hold Shift to take everything
  up to another photo, or use **Select all**. On Android, touch and hold a photo and drag
  over others. Then download, move, delete or tag them, or change their date. A result that
  is not complete says how many photos were left out and why, and what failed can be retried.
- **Download** puts the selected photos, or everything with **Download album**, into one ZIP
  file with the unchanged originals, also of edited photos. Every member can do this, also
  for a single photo. The file is written on your device while the photos arrive. A browser
  that cannot write files directly keeps the ZIP in memory first; above 500 MB, or 250 MB on
  a phone, Galleb says so and offers it in parts. If photos cannot be read, the ZIP has the
  others, and the missing ones can be downloaded as another ZIP.
- **Move** takes photos to another album. You need the right to delete them here and to add
  photos there. Everyone in the other album then sees them, and people who are only in this
  one no longer do. The file, its edit, dates, caption, tags, uploader and upload time stay with the
  photo; its reactions, comments, favorites, the names of people in it and its face data are removed.
  Photos that the other album already has are left out unless you decide otherwise.
- **Recycle bin:** deleting a photo moves it to the bin of its album, for 30 days.
  Admins and Contributors open it from **Details**. Admins see all deleted photos,
  Contributors only their own, and Readers have no bin. **Restore** puts a photo back
  in its place with its details. **Delete permanently** needs a confirmation, as does
  **Empty recycle bin**, which is for Admins. Deleting an album is still permanent and
  includes its bin.
- **Adding photos:** use **Add photos**. On the website you can also drop files anywhere on
  the album, or click the empty area of an album without photos. Folders cannot be dropped.
  Uploading starts right away, also with many photos. A progress bar shows how many photos are
  done, how much of their size has been sent, and how many failed. With more than 20 photos it
  also shows the speed, the photos per minute and about how long the rest will take. In the
  Android app, uploads can pause while the screen is off or another app is open. They go on
  when you return.
- **Duplicates:** files that are exact copies of a photo in the album or its bin, or of
  another chosen file, are not just added. They are set aside while the others are uploaded,
  and you are asked about all of them at the end; if you cancel, they are left out and the
  uploaded photos stay. You can skip them, upload them
  anyway, or restore the copy from the bin if you may. **Find duplicates** in **Details**
  groups identical photos and moves extra copies to the bin when you ask it to. Similar
  photos are not found, and photos from before fingerprints were stored cannot be compared.
- **Activity** lists what happened in the album in the last 90 days, newest first, for all
  its members: photos added, moved to the recycle bin or to another album, or restored;
  people added, joined,
  removed or given another role; and the album renamed or given another date. A whole
  upload is one entry with up to four thumbnails, which open the photos. A dot next to an
  album and its **Activity** means that others did something since you last looked there;
  this is remembered with your account, not in the browser. Cover choices and corrected
  photo dates are not listed, and what happened before this feature existed is not either.
- **Invitations:** **People** shows members who have not signed in since they were added as
  **Invited**, with the date where it is known. Galleb sends no email. Admins can copy a
  ready-made message with the album link and send it themselves, or cancel the invitation.
  The first sign-in makes them a normal member and adds "joined" to the activity.
  Only an email address and a role are needed. Without a name, the email address is shown
  until the first sign-in brings the name of the account; a name that an Admin typed stays.
- **Several albums at once:** Admins of more than one album can use **Add to several albums…**
  in **People** to give one person the same role in some or all of them. The gallery asks for
  confirmation, then shows what happened in each album and can retry the ones that failed.
  Admins can copy a single invitation with sign-in instructions and one link per newly shared
  album. Albums created later are not included.
- **Inviting somebody again:** a person who is already in the album gets the newly chosen role,
  even if it is lower, and stays in the list once. This works the same with **Give access** and
  with **Add to several albums…**. The gallery shows the current and the new role and asks before
  it changes anything, and **Activity** lists a changed role, not a new member. An empty name
  keeps the known one. Nobody can change their own role this way.
- **Who has access:** see access to the albums where you are a Contributor or Admin.
  **By person** lists each person once (matched by email) with their albums and roles.
  **By album** shows the people, roles and invitations for each album. Both views share
  the name or email, album, role and **Invited only** filters. Open an album's **People**
  page to see the full list or change access if you're an Admin. Albums where you are
  only a Reader are not listed. If an album's people cannot be loaded, the page names
  the album and offers to retry.

This browser remembers the sidebar, view, sorting, thumbnail size and shape, when to
show uploaders, the slideshow settings, whether you want the map, whether **On this day**
is hidden, and the other choices in [**Settings**](#settings).

Dates come from the best information available, in this order:

1. The date set by an Admin or Contributor of the album.
2. The date recorded by the camera.
3. The album date.
4. The date of the file on the device it was uploaded from.
5. The upload date.
6. The date the album was created.

An album without a date uses the date of its cover photo. The photo information
panel shows where a date came from, and months with estimated dates say so.
Admins and Contributors can correct one photo with **Edit date**, or many with
**Select** and **Change date**, giving a year, a month or a full day. Corrections
never change the original files or the date the camera recorded, and **Use automatic
date** removes them. Files uploaded before file dates were kept have none.

### Settings

**Settings** is the last item of the sidebar, which is a menu on narrow screens. **Your profile**
has a link to it. Choices apply at once and are saved in this browser only, not in your account.
The page also opens while the gallery service cannot be reached. On the web, Settings shares
its content width with **Storage overview** and **Who has access**. Settings uses side-by-side
groups when there is room and stacks them on narrower screens.

| Group | Choices |
|---|---|
| Appearance | Light or dark theme; accent color: Blue (default), Teal, Green, Amber, Rose or Violet; background effects: on (default) or off; [map style](#map-service) (web only) |
| Dates | Date format |
| Photos | On this day; who uploaded a photo |
| Storage | Currency of the storage costs and a link to the storage overview, for the global administrator only |
| About Galleb | The version of the website that is running |

The accent color sets the whole palette of the gallery: page, sidebar, cards, borders, headings,
buttons and what is selected. Every color has its own light and dark palette. The palettes are
the tokens at the top of `src/gallery.css`, built from the two hues that each accent sets in
`src/look.css`.

**Background effects** are broad, soft pools of light and a few pale, blurred lights behind the
gallery, in the colors of the accent. They stand still. Turning them off leaves a plain background
in the same colors, also behind an open album, which otherwise has a blurred imprint of its cover.
Devices set to more contrast, less transparency or forced colors never show them. How bright they
can be is limited by the contrast of the text over them, which `tests/settings.spec.ts` measures
for every accent and theme.

Headings use Playfair Display and all other text Manrope. Both are under the SIL Open Font
License 1.1 and are served by Galleb itself, not by a font service. Their licences are in
`public/font-licenses.txt`. Where a font cannot load, Georgia and the font of the system are used.

The theme, **On this day**, uploader and currency choices were on **Your profile** before. They kept
their saved values and are now only here. **Your profile** keeps what concerns the account. The
storage overview is a report, not a setting, so it keeps its own page and sidebar item.

Choices about one view stay in that view, where their effect is visible: the view and order of
the albums, thumbnail size and shape, the sidebar, the photo information panel, the slideshow
options, and permission to load the map.

- **Date format** offers **dd.mm.yyyy** (the default, such as 28.12.2026), **yyyy-mm-dd** and
  **Browser language**. It changes only how full dates are shown, never what is stored. Dates
  known only by month or year keep that precision, such as "December 2026".

The greeting above the **All albums** heading is not a setting. Galleb picks "Hello" or "Welcome
back" at random, and from 5:00 to 12:00 local time also "Good morning", and adds the first name
from your profile, such as "Hello Igor!". Without a first name it is just "Hello!"; your email
address is never used instead. It is picked once per visit and stays while you move around the
gallery. A new one is picked when you reload the page, or when the morning ends while "Good
morning" is shown. A greeting chosen in Settings before, also **Off**, no longer has any effect.

#### Running version

**About Galleb** describes the files that are running, not the latest deployment. The build
writes the identity into the JavaScript bundle, so it needs no request, works offline, and is
right for a cached copy and after a rollback to an earlier artifact.

| Build | Shown |
|---|---|
| Production | Version from `package.json`, commit with its linked pull request number when available, workflow run and build time |
| Pull request preview | The same with the pull request number. The commit is the head of the pull request, not GitHub's temporary merge commit |
| Local | "Local development" and the build time |

The deployment workflow supplies `GALLEB_BUILD_ENVIRONMENT` (`production` or `preview`),
`GALLEB_BUILD_COMMIT`, `GALLEB_BUILD_RUN`, `GALLEB_BUILD_RUN_URL` and
`GALLEB_BUILD_PULL_REQUEST`. Previews use the current PR number. Production resolves the
merged PR targeting `main` whose merge commit matches the exact build commit. A direct push
without a matching PR shows only the commit; a failed lookup fails the build explicitly.
The PR link appears beside the commit and is saved with the artifact, without a browser
request to GitHub. A build that names an environment without a valid commit and run
fails. These values are public; never add secrets to them.

### Links to albums and photos

| Opens | Address |
|---|---|
| An album | `/a/{alias}`; existing `/albums/{albumId}` links still work |
| A photo in its album | `/albums/{albumId}/photos/{photoId}` |
| Your own favorites | `/favorites` |
| A search | `/search?q={words}`, with `album`, `from`, `to`, `uploader`, `person`, `tag`, `camera`, `location=1` and `favorite=1` |
| The map | `/map`, with `album` for one album and `photos` for the photos of a place |
| The calendar | `/calendar`, with `album`, `month={yyyy-mm}` and `date` for the photos of a day |

The address bar follows what is open, so Back, Forward, Refresh and a new tab work.
**Copy link** in an album and album invitations use the short address. Photo links retain
the album UUID. Existing albums get an alias the first time a member opens or lists them.
The page finds the alias in the list of albums, which it loads anyway. It asks
`/api/a/{alias}` only about an alias that isn't there.

Aliases start at four random characters, using `23456789abcdefghjkmnpqrstuvwxyz`.
Once about 1% of the aliases of a given length have been reserved (9,236 at four
characters), new aliases are one character longer. Renaming does not change an alias.
Reservations remain after deletion, so an old link cannot open a different album.

- **A link gives no access.** Only members can resolve a short link. An old UUID link
  still shows an admitted gallery user the album title if they aren't a member of it.
- **Signed out:** the sign-in page says what the link needs, and the album or photo opens
  after sign-in, also after going through Google or Microsoft. Only the addresses above
  are remembered.
- **Deleted or missing:** a message says so, with a way back to the album or the albums.
  A photo in the [recycle bin](#browsing-albums-and-photos) counts as deleted for everyone.
- **Moved:** an old link to a photo leads members of both albums to its new place. Others
  learn only that it is no longer in this album.
- **Demo:** albums and photos have addresses while the demo is open. They are never used
  again, so opening one later explains that demo content is temporary.

The [Android app](#android-app) opens the links to albums and photos. `public/.well-known/assetlinks.json`
tells Android that the published app may do so; it holds the SHA-256 fingerprint of the
release certificate and must change if that certificate ever does.

### Map service

On the website, **Settings → Appearance → Map style** applies to all albums and the gallery map.
Neither provider needs an account or API key. Both use OpenStreetMap data.

- **OpenFreeMap Colourful** (default) uses Liberty in light mode and Fiord in dark mode.
- **OpenFreeMap Minimal** uses Positron in light mode and Dark in dark mode.
  Both [OpenFreeMap](https://openfreemap.org/) styles use MapLibre with WebGL 2, show fewer labels,
  and omit ferry routes and maritime borders. Keep the OpenMapTiles and OpenStreetMap credits visible.
- **OpenStreetMap Standard** is the detailed map, with a color filter for dark mode. It works without WebGL.

Android and the web's Standard option use the [OpenStreetMap Foundation's tiles](https://www.openstreetmap.org/copyright)
under its [usage policy](https://operations.osmfoundation.org/policies/tiles/):

- The credit "© OpenStreetMap contributors" is always on the map. Do not cover or remove it.
- Tiles are cached as their HTTP headers say and are never loaded in advance or for offline use.
- The website sends its origin as the referrer, never the address of an album. The Android app
  names itself and the address of the website in the `User-Agent` header.
- The service promises no availability. When it fails, the list of places still works. For
  heavy use, choose another provider: the address is in one place on each platform, `tiles` in
  `src/map.ts` and `TILE_ADDRESS` in `MapTiles.kt`.

The selected provider learns a person's IP address and which part of the world is on the screen,
not photo names or exact locations. The map starts zoomed out and never zooms further than level 14.
The browser remembers permission for one provider at a time. Switching between OpenFreeMap styles
keeps that permission; permission for OpenStreetMap alone never enables OpenFreeMap. **Stop using
the map** withdraws permission. The list of places works even when the map cannot load.

### Storage overview

The global administrator sees **Storage overview** in the sidebar. It lists the originals,
previews and thumbnails stored for each album in a compact table, with search and sorting.
Each album name includes its current photo count, excluding recycle-bin photos; stored sizes
still include recycle bins and unfinished uploads. Older services show an unavailable count
rather than a misleading zero. An edited photo has
a second preview and thumbnail, which are included. Files left by deleted albums and
awaiting cleanup are shown separately.

- Blob sizes are the exact sizes of all stored files, including unfinished uploads
  and photos in the recycle bins.
  Sizes use binary units: 1 GiB = 1,073,741,824 bytes.
- The size of Table records is an estimate from their contents, for the whole
  application. It is not physical Azure allocation and is not assigned to albums.
- In [**Settings**](#settings), **Storage costs → Currency** defaults to **None**, which
  hides all cost summaries, columns and pricing details and skips the price lookup.
  The global administrator can choose **USD ($)**, **EUR (€)** or **CZK (Kč)**.
  This preference is saved in this browser only; costs display only the short symbol.
- **Costs per month/year** share one column and currency symbol and cover all blobs and estimated Table data. Each album's
  cost is its share of the blob total, including the account-wide volume discount;
  Table costs remain application-wide. Yearly estimates use 12 months before rounding,
  assuming unchanged sizes and rates. These are estimates at the measured size,
  not actual billed usage. Transactions, transfer, overhead, taxes, negotiated discounts
  and other Azure services are excluded.
- Concise notes below the table explain counts, application-wide Table usage and pricing.
  Pricing warnings stay visible; **How this is measured** holds the full estimate assumptions.
- The API reads public Azure Retail Prices for Hot LRS Blob Storage and Standard LRS
  Tables in `GALLERY_STORAGE_REGION` (set by Bicep), requesting the selected currency
  directly from Azure (not merely relabelling USD), caching each currency for 24 hours.
  If the region is missing or pricing cannot be read within five seconds, the page
  explicitly shows a saved **West Europe estimate**, captured on 2026-12-28:
  blob tiers starting at 0 / 51,200 / 512,000 GiB cost
  $0.0196 / $0.018816 / $0.018032, €0.0179 / €0.0172 / €0.0164,
  or 0.4362 / 0.4187 / 0.4013 Kč per GiB-month.
  Tables cost $0.045, €0.041 or 1.0014 Kč per GiB-month.
  Failed lookups are retried after 15 minutes. Keep these assumptions in sync if
  the provisioned account's tier or redundancy changes.
- The collapsed measurement details link to [Azure capacity guidance](https://learn.microsoft.com/azure/storage/common/scalability-targets-standard-account)
  instead of inventing a maximum or a percentage used.
  It does not retrieve account-specific quota increases or usage outside the gallery.
- Storage is measured when the page opens and on **Refresh measurement**; the time
  is shown. A failed measurement is an error, never a zero or a partial total.

The global administrator is the user whose verified email matches the server's
`GALLERY_GLOBAL_ADMIN_EMAIL`. This grants only the storage overview: album
roles still come from memberships, and an album Admin does not get this view.

### Demo and persistent galleries

After logging in, you can:

- Create albums and edit their title, description, location and date.
- Add photos from your device, also by dragging them onto an album, view them large, and move between them with the arrows or arrow keys.
- See a photo's properties, such as camera, exposure and GPS location, when the file contains them.
- Edit photos and return to the original.
- Manage the users and roles of each album.

The account-free demo remains session-only:

- Everything is kept in memory in the browser tab. Nothing is uploaded or saved, and refreshing or logging out clears it all.
- It opens with three albums of drawn pictures, uploaded by several fictional people, with sample captions, tags, people to tag, activity, reactions and comments, one favorite and one pending invitation. Search works across all of them. **Trips over the years** has photos from several places, and from today's date in earlier years whenever the demo is opened. No album is featured until you choose one, and that choice is also only kept in memory.
- A fourth album, **Sprite Fright**, is for trying [face recognition](#face-recognition). Its pictures are from the animated film of that name by Blender Studio, licensed under CC BY 4.0, so they show no real person. The demo really scans them on your device with the same recognition files, and keeps the results in memory.
- Its map loads OpenStreetMap Standard after the same question.
- The [Android app](#android-app) has the same demo in the app's memory; logging out or closing the app clears it.
- It cannot call the API, so your browser or phone creates the pictures of edited photos,
  with the same calculations.
- Its fictional user is an Admin; demo roles never authorize persistent API access.

Google/Microsoft sign-in now loads the server-backed gallery. Albums, memberships
and photo metadata are stored in Azure Table Storage and survive reload
and logout. Missing server configuration or denied access is shown as an error,
never silently replaced by demo data. Admins and Contributors can upload still
JPEG, PNG, WebP and HEIC files (25,000,000 bytes and 50,000,000 pixels maximum per file).
Only single HEVC stills are supported for HEIC, not sequences, video or other HEIF codecs.
The server decodes the image and stores the original
unchanged in private Blob Storage. It applies EXIF orientation and strips
metadata for WebP thumbnails (512 px, quality 80) and viewer previews (2048 px,
quality 85), preserving aspect ratio without enlarging smaller photos.
All album members can view original files and saved camera/GPS properties.
A photo that decodes but has unreadable EXIF is accepted without those properties.
Downloaded originals retain embedded metadata, including location.

For HEIC the viewer shows the WebP preview and offers **Download original**,
so the browser needs no HEIC codec. The API checks dimensions with sharp before
decoding pixels in a disposable `libheif-js` WebAssembly worker. It processes
one HEIC at a time per Node process to bound memory use (one 50 MP RGBA buffer
alone takes about 191 MiB). This adds about 9 MB unpacked and trades some speed
for avoiding custom native libvips builds on Linux and Windows. Review bundled
LGPL notices when updating or distributing the decoder; open-source licensing
does not establish HEVC patent clearance.

A bar above the page shows the progress of the current upload; photos added meanwhile
count towards it, and duplicates do not. It disappears after a success and stays after a
failure until it is dismissed. When an upload is over, its album asks about the duplicates
that were set aside, separately for each selection of files. Anywhere else the bar stays
and offers **Review duplicates**, so nothing interrupts what you are doing.

The bar counts photos and the size of their original files:

```text
Uploading 420 of 989 photos · 4.2 of 9.9 GB
12.4 MB/s · 74 photos/min · about 8 min remaining
2 uploading · 1 processing · 566 queued · 11 duplicates
```

A photo that is tried again starts from zero and still counts once. One that failed for good
counts as done, but not as sent. The second line and the numbers of photos being sent,
processed by the server and waiting appear only for more than 20 photos. Speed, photos per
minute and time remaining need 10 finished photos and 15 seconds first. They follow the last
two minutes and are smoothed. The time covers sending and processing, but not the duplicates
that wait for an answer. Screen readers hear when an upload starts, fails and ends, and for 10
or more photos also a summary after each quarter.

At first, three photos upload at the same time. The number then adapts to the connection, between
one and five: it goes up while that makes the whole upload clearly faster, and down when photos
take too long or the server is busy. HEIC photos upload one after the other, because the server
also converts only one at a time. Other photos go past those that wait.

Upload results appear in a collapsed footer below the gallery, with live totals
such as `1 failed · 4 succeeded · 2 duplicates`. Expand it for each file's album, status, error
and Retry button. The status says how much of a photo has been sent, and when the server is
processing it. Each selected file counts once, however often it is retried.
Totals cover all albums in the current tab and are never saved: reloading,
signing out, switching accounts or losing access clears them.

The API issues read-only links for one blob at a time after checking membership.
Unlike links to albums and photos, these are bearer credentials: anyone holding one may use it for up to five
minutes from issue, even after removal. Copies already saved cannot be revoked.
A photo in the recycle bin gets no new links, except for people who may restore it.
Deleting it permanently removes its files, so all its links stop working once cleanup
finishes.
The browser reuses links in memory until 30 seconds before expiry, reauthorizes
once on image failure, and displays failures rather than falling back to originals.
It asks for the links of at most six thumbnails at a time (`src/thumbnails.ts`), and skips
photos that were scrolled past before their turn. So a quick look through a large album
does not hold up other requests, even while photos upload.

The page holds only the photos near the screen (`src/photo-window.ts`): the rows in view and
about one screen above and below, or up to two in the direction of quick scrolling. This goes
for albums, favorites, people, the map, the calendar and search results. The filmstrip of the
viewer does the same sideways (`src/viewer-strip.ts`). So the number of elements does not grow
with the album. The page is still as long as with all photos, and month jumps, links, selection
and the keyboard reach every photo. Code that needs the button of a photo asks the grid for it
(`buttonOf`), because it may not be on the page yet. The last 300 photos that left the page
stay in memory, so scrolling back does not download them again.

An album opens with the [short list](#short-list-of-an-albums-photos) of its photos. This is enough
for their order, the months, the selection and the place of each photo on the page. Names, rights,
stars and counts follow for photos near the screen, 50 at a time and together with the links of
their thumbnails (`src/nearby-details.ts`). Whatever needs all photos first loads the details that
are missing: bulk actions, the download, and the pages for duplicates (`loadPhotos` in
`src/store.ts`). `src/photo-details.ts` adds the details to the list, shares requests that are
already running, and never undoes a change made meanwhile. A photo that is gone by then leaves the
album without an error. A link to a photo opens it while the list is still loading.

The approved #29 policy is:
- Only users with an existing Admin or Contributor membership may create albums.
  A creator becomes Admin of the new album. An operator seeds the first album
  and its Admin membership; there is no first-user HTTP bypass.
- An Admin's assignment confirms the member's album role; no self-confirmation
  or application-wide role over albums is introduced.
- A signed-in user may enter the gallery only with a membership in at least one
  album (#32). Members of any album may see the **IDs and titles** of all albums,
  including those they do not belong to. Descriptions, dates, locations, counts, cover IDs, photos and users
  require membership. Admins and Contributors may edit details and choose the cover; only Admins may
  add users, change another member's role or remove another member.
- Adding a user sends no email and creates no Clerk account; Admins can copy a message
  with the album link and send it themselves. The server
  binds an unassigned membership once to a matching **verified** Clerk email.
  Bound memberships follow the Clerk user ID when email changes and cannot be
  taken over by a different account that later acquires the same email.
- Adding someone to an album therefore also admits them to the application, and
  removing them from their last album closes it from their next API request.
  There is no block list or approval request, and the global administrator's
  only extra right is the [storage overview](#storage-overview).
  Unknown users can still create a Clerk account, but see "You don't have access"
  with options to sign out or try the demo.

### Table and Blob API operation and setup

Before running the deployment workflow, the
operator must approve updated public privacy/terms text reflecting durable
gallery records, identity-bound membership access and title-only visibility
for members of other albums, original and GPS sharing, and the five-minute link window.

Use a standard general-purpose v2 account shared with private Blob
containers, not Cosmos DB Table API. Table capacity, read/write/list transactions
and applicable transfers are billable separately from Static Web Apps Free.
At the illustrative rates discussed for #29, 1 GB and one million operations
are about US$0.081/month (about 1.85 CZK at 22.85 CZK/USD), excluding transfer,
Blob usage and taxes; confirm region/redundancy pricing before provisioning.
Before deploying, budget for three blob writes per photo, storage for all three
variants, one read of the original and two writes for each saved edit,
read transactions, outbound transfer, Table operations, and Functions
memory and execution time for decoding, signing, retries and hourly cleanup.
For example, 1,000 originals averaging 5 MB with 0.5 MB of derivatives each
require about 5.5 GB and at least 3,000 writes. Check [Blob pricing](https://azure.microsoft.com/pricing/details/storage/blobs/)
and [Functions pricing](https://azure.microsoft.com/pricing/details/functions/) for each environment.
Azurite is free for local development.

Static Web Apps hosts the frontend only. The built-in managed Functions do not
support managed identity, so `infra/gallery.bicep` deploys standalone Node 22
Flex Consumption Function Apps, one per environment. Servers have 4 GB of memory
in production and 2 GB in development. Each app has a dedicated
user-assigned managed identity, gallery account and separate host/package
storage. Shared keys are disabled. The app gets Storage Table Data Contributor
on its gallery table only and Storage Blob Data Owner on its own host account.
It also needs Storage Blob Data Contributor on the private `photos` container
and Storage Blob Delegator on the gallery account for user delegation SAS.
Cloud credentials stay server-side; no account keys or preconfigured SAS are needed.
A CORS rule on the Blob service of the gallery account lets the website read originals
through their signed links, which the ZIP download needs. It allows GET and HEAD from the
website's own addresses only and grants no access by itself: the container stays private.

In GitHub Settings -> Environments, create `development` and `production`,
restrict deployments to `main`, and protect production with approval where
available. Both environments use one deployment identity. GitHub's repository-wide
OIDC template uses `repo,ref` with the immutable repository prefix and
`:ref:refs/heads/main`. Any main job with `id-token: write` can manage both
environments. Scope Contributor to the group. Deployment grants the
deployer table access for seeding. Runtime identities remain separate.

Contributor cannot create the role assignments in `infra/gallery.bicep`. An
operator who can (Owner, or Contributor plus User Access Administrator on the
group) must delegate them once per environment. Sign in with `az login` and use
PowerShell 7, first with `-WhatIf` to preview:

```powershell
pwsh scripts/Set-GalleryDelegation.ps1 -Environment development `
  -SubscriptionId <AZURE_SUBSCRIPTION_ID> -ResourceGroup <AZURE_RESOURCE_GROUP> `
  -DeploymentPrincipalId <AZURE_PRINCIPAL_ID> -Apply -WhatIf
```

Repeat without `-WhatIf` to apply, then for `production`. The script creates
missing accounts and runtime identities. Each environment needs two conditional
Role Based Access Control Administrator assignments **on the accounts**, not
on the resource group. They deny deletion and allow only these recipients:

| Account | Recipient | Roles the deployer may assign |
|---|---|---|
| Functions host | This environment's runtime | Storage Blob Data Owner |
| Gallery | This environment's runtime | Storage Blob Data Contributor, Storage Blob Delegator, Storage Table Data Contributor |
| Gallery | Deployment identity | Storage Table Data Contributor |

These are account boundaries, not container or table restrictions. Bicep grants
Blob Data Contributor on `photos` and Table Data Contributor on the gallery
table. The deployment identity cannot grant itself a Blob role through these
delegations. Group Contributor remains a separate risk: it can re-enable shared
keys. Treat the deployment identity as trusted for photo data until that
permission is restricted separately.

**Migrating existing grants (operator only):**

1. Run the preview and apply commands above for **both** environments before
   the next infrastructure deployment. The script upgrades the existing runtime
   Blob-only delegation in place and ignores inherited permissions. It never
   deletes assignments. If a condition differs (including a stale runtime ID),
   review the reported assignment and expected condition manually rather than
   combining permissions. No gallery reset is needed.
2. Allow up to 10 minutes for propagation. Repeat both commands without `-Apply`
   or `-WhatIf`. This is the workflow's read-only preflight. Both must pass
   independently of the broad grant. Warnings about additional grants mean
   coverage is established only by the account policies, not that access is safe.
3. In Azure Portal, open the resource group's **Access control (IAM) > Role
   assignments**. Verify the deployment principal ID, group scope and legacy
   RBAC Administrator condition (Blob Data Owner and Table Data Contributor for
   any service principal). Remove only that assignment, not Contributor or the
   account grants. Review other effective grants, including inherited, group and
   custom roles, for additional role-assignment permissions. Never run `-Apply`
   or remove delegations in CI or as the deployment identity.
4. After propagation, confirm the group grant is absent and recheck both
   environments. Run Gallery API on `main` with reset blank for development,
   then manually run Deploy to Azure Static Web Apps on `main` for production.
   Verify both infrastructure jobs succeed before closing the migration.

Set `AZURE_*` as repository variables and the other variables per environment:

| Setting | Required value |
|---|---|
| `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` | Deployment directory and subscription |
| `AZURE_CLIENT_ID`, `AZURE_PRINCIPAL_ID` | Deployment managed identity client and principal IDs |
| `AZURE_RESOURCE_GROUP`, `GALLERY_FUNCTION_APP` | Existing resource group and globally unique Function App name |
| `CLERK_ISSUER` | Exact JWT issuer URL for that instance |
| `CLERK_AUTHORIZED_PARTIES` | Comma-separated exact trusted frontend origins; local example `http://localhost:3000`, never `*` |
| `CLERK_ALLOW_NATIVE` | `true` to accept sign-ins from the mobile app; off when unset or `false`. Development only until the owner approves production |
| `GALLERY_PHOTO_SEARCH` | `true` turns on the server part of [photo search](#photo-search); off when unset. On in development and production |
| `GALLERY_POLICY_APPROVED` | `true` for cloud activation, only after owner approval/publication of current persistent-gallery privacy and terms text; not required locally |

In Clerk Dashboard -> PhotoGalleryApp -> select the matching instance -> API
keys -> Secret keys, copy or create a dedicated **backend secret key**. In
GitHub Settings -> Environments -> select the matching environment -> Environment
secrets -> Add environment secret, use `CLERK_SECRET_KEY` in both environments:
`sk_test_...` in development and `sk_live_...` in production. This lets the API
look up verified emails in Clerk, not access Azure. Never put this key in
`VITE_*`, variables, logs or commits. The Clerk SDK fetches rotating public
signing keys. Local tests can supply `CLERK_JWT_KEY` for offline verification.

Both environments use the existing `GALLERY_PRODUCTION_ADMIN_EMAIL` Actions secret.
The workflow creates "First album" and its initial Admin for an empty gallery
only. The first matching verified Clerk identity claims that membership.
A full deployment also stores this email as `GALLERY_GLOBAL_ADMIN_EMAIL`, which opens the
[storage overview](#storage-overview) to that user. If it is empty, nobody has access.

Run **Actions -> Gallery API -> Run workflow** on `main` for development.
Leave reset blank for a normal deployment. Copy the HTTPS API origin from
the job summary into the repository **variable** `GALLERY_DEVELOPMENT_API_ORIGIN`.
All trusted PR frontends use this one API and persistent `Mpga2Development`
table. Add the exact approved preview URLs to development `CLERK_AUTHORIZED_PARTIES`
and rerun Gallery API to update CORS and Clerk origin checks. Remove expired
origins. PRs do not deploy backend code or get cloud deployment identities.
Use fictional data: all approved previews share it. Closing a PR removes only
the frontend preview. Only full production deployments apply Bicep and seed
an empty `Mpga2Production` gallery. API-only changes update the existing Function App.
After changing production variables or secrets, run the main site workflow
manually; configuration changes are not detected automatically.

To wipe the development gallery, stop testing and run **Gallery API** with
`RESET DEVELOPMENT`. This clears development records in batches, retaining
only cleanup pointers for the hourly removal of associated blobs, then
recreates the initial album and Admin; the table, permissions, Clerk users
and production data remain intact. A reset is not atomic across batches; if
interrupted, rerun the confirmed reset before resuming testing. There is no
production reset input.

Alternatively, for manual seeding, verify the target environment and an existing Clerk
user's ID and verified email in that environment. Set `BOOTSTRAP_USER_ID`,
`BOOTSTRAP_EMAIL`, `BOOTSTRAP_NAME`, `BOOTSTRAP_ALBUM_TITLE` and
`MPGA2_BOOTSTRAP_CONFIRM=yes` in the operator process. Set `GALLERY_ENVIRONMENT=local`
for Azurite or the cloud mode and `GALLERY_STORAGE_ACCOUNT` for an authorized
Azure CLI session. Run `node api/bootstrap.js`. This explicitly seeds records, does not
provision the account/table or create an authentication account, and refuses an
already populated gallery. Do not put actual identities in committed scripts.

All records use partition `gallery` within the isolated table. Album rows are
`a!{albumId}`; membership rows are
`m!{SHA256(lowercase-email)}!{albumId}`, which gives case-insensitive uniqueness
and indexed point lookups for verified email binding. The immutable membership
ID is returned to clients; email hashes/partition keys stay server-side.
Activity entries are `e!{albumId}!{reversed time}`, so the newest comes first, and
`s!{account hash}!{albumId}` holds the time up to which a person has seen the activity.
Favorites are `f!{account hash}!{albumId}!{photoId}`, with a hash of their own.
`h!{account hash}`, again with a hash of its own, holds the album that a person features.
People tagged in an album are `n!{albumId}!{personId}`, with the same `sharedId` for the same
human in several albums, and their tags `t!{albumId}!{photoId}!{tagId}`. `x!{personId}!{personId}`,
with the smaller ID first, says that two people of different albums are not the same. [Face recognition](#face-recognition) uses `d!!{albumId}`,
`d!{albumId}!{photoId}!scan` and `d!{albumId}!{photoId}!{faceId}`.
`l!{albumId}!list` is the [short list](#short-list-of-an-albums-photos) of its photos, which the
[map and the calendar](#overview-of-dates-and-places) read too. `g!{albumId}!{photoId}` is the fingerprint
of a photo for [photo search](#photo-search), and `g!!{albumId}` exists while it is on for an album.
Bound-subject fallback and creation-eligibility queries are filtered partition
scans; there is no falsely advertised cross-partition index. Album queries use
the `a!` RowKey range. A single partition permits atomic membership/permission
guard transactions but limits scale to one partition's throughput; reassess the
design before high-volume use.

The standalone API exposes:

| Route | Methods |
|---|---|
| `/api/albums` | GET paginated summaries and creation eligibility; POST create |
| `/api/storage` | GET storage usage in bytes; optional `currency=USD`, `EUR` or `CZK` includes price estimates; omitted or `none` skips pricing (global administrator only) |
| `/api/albums/{albumId}` | GET role-aware details; PATCH edit details; DELETE album (Admin) |
| `/api/a/{alias}` | GET `{id}` for a live album the signed-in user is a member of |
| `/api/albums/{albumId}/cover` | PUT `{photoId}` to choose the album cover |
| `/api/albums/{albumId}/cover-framing` | GET an adjustment snapshot; PUT `{photoId,editVersion,focus}` with its `If-Match` to save positioning, or `focus:null` to reset |
| `/api/albums/{albumId}/photos` | GET ordered, paginated ready metadata; POST one binary file; PATCH `{photoIds,date}` to correct dates |
| `/api/albums/{albumId}/photo-list` | GET a [short entry](#short-list-of-an-albums-photos) for every photo, in steps; POST `{photoIds}` for the details of up to 50 |
| `/api/albums/{albumId}/photos/{photoId}/{variant}` | GET `{url,expiresOn}` for `thumbnail`, `preview`, `unedited` or `original` |
| `/api/albums/{albumId}/photos/{photoId}` | GET persisted properties, without Blob access; DELETE moves the photo to the recycle bin |
| `/api/albums/{albumId}/photos/{photoId}/description` | PUT `{caption,tags,version}` |
| `/api/albums/{albumId}/photos/{photoId}/edit` | PUT `{version,edit}` to edit; `edit: null` reverts to the original |
| `/api/albums/{albumId}/photos/{photoId}/favorite` | PUT to mark your favorite; DELETE to unmark it |
| `/api/favorites` | GET your own favorites in all albums, paginated |
| `/api/featured` | GET your own featured album; PUT `{albumId}` to choose or replace it; DELETE to remove it |
| `/api/search` | GET photos of your own albums that match, in steps; with `choices=1` the tags, cameras and people to choose from |
| `/api/photo-search` | GET photos of your own albums, or of one with `album`, by what is in them, the best first, each with how well it matches; only with [photo search](#photo-search) |
| `/api/overview` | GET dates and locations of the photos in your own albums, in steps; with `onThisDay={yyyy-mm-dd}` only those from that day in earlier years; POST `{photos:[{albumId,photoId}]}` for the details of up to 50 |
| `/api/albums/{albumId}/bin` | GET paginated deleted photos; DELETE `?until={time}` to empty (Admin) |
| `/api/albums/{albumId}/bin/{photoId}` | DELETE permanently |
| `/api/albums/{albumId}/bin/{photoId}/restore` | POST to restore |
| `/api/albums/{albumId}/bin/{photoId}/{variant}` | GET `{url,expiresOn}`, as for other photos |
| `/api/albums/{albumId}/duplicates` | POST `{digests}` to find identical photos (Admin or Contributor) |
| `/api/albums/{albumId}/move` | POST `{photoIds,targetAlbumId}` to move photos to another album |
| `/api/albums/{albumId}/reactions/{photoId}` | GET who reacted; PUT `{reaction}`; DELETE your own |
| `/api/albums/{albumId}/comments/{photoId}` | GET paginated comments, oldest first; POST `{text,requestId}` |
| `/api/albums/{albumId}/comments/{photoId}/{commentId}` | PATCH `{text}` (author); DELETE (author or Admin) |
| `/api/albums/{albumId}/faces` | GET the people tagged in the album |
| `/api/albums/{albumId}/people` | GET people of other albums who can be connected with somebody here, or with `?person={personId}` (Admin or Contributor) |
| `/api/albums/{albumId}/faces/{personId}` | GET a person with `photoIds` and `connected`; PATCH `{name}` (Admin); DELETE (Admin) |
| `/api/albums/{albumId}/faces/{personId}/merge` | POST `{into}` to merge two people (Admin or Contributor) |
| `/api/albums/{albumId}/faces/{personId}/join` | POST `{albumId,personId}` of the same human in another album (Contributor in every connected album) |
| `/api/albums/{albumId}/faces/{personId}/separate` | POST to separate the person from other albums (the same right) |
| `/api/albums/{albumId}/faces/{personId}/different` | POST `{albumId,personId}` to remember that the two are not the same human (the same right) |
| `/api/people` | GET everybody whom you may connect with others, from all albums, and who is known to be different |
| `/api/albums/{albumId}/faces/{personId}/correct` | POST `{photoIds,to}` for up to 50 photos, where `to` is `{name,join}` or absent to remove the person (Admin or Contributor) |
| `/api/albums/{albumId}/face-tags/{photoId}` | GET the people in a photo; POST `{name,area,requestId,join}` |
| `/api/albums/{albumId}/face-tags/{photoId}/{tagId}` | PATCH `{name,area,join}`; DELETE |
| `/api/albums/{albumId}/recognition` | PUT `{enabled,version}` to turn face recognition on or off (Admin); GET scanned photos with face data, in pages with `?after={photoId}` (Admin or Contributor) |
| `/api/albums/{albumId}/recognition/pending` | GET the photos you may scan and that are not scanned yet; `canScan` tells whether you may scan any photo of the album, also one that is scanned already |
| `/api/albums/{albumId}/recognition/photos/{photoId}` | PUT `{version,faces:[{area,data}]}` to store a scan |
| `/api/albums/{albumId}/recognition/names` | POST `{name,faces:[{photoId,id}]}` to name up to 50 faces |
| `/api/albums/{albumId}/recognition/rejections` | POST `{personId,faces,albumId}` to say who they are not, where `albumId` is that of a person in another album |
| `/api/albums/{albumId}/photo-search` | PUT `{enabled}` to turn [photo search](#photo-search) on or off (Admin); GET `{total,done,failed}`, how many photos are processed. Only while the server setting is on |
| `/api/albums/{albumId}/users` | GET paginated memberships; POST `{email,role,name}` to add, where `name` is optional |
| `/api/albums/{albumId}/users/{membershipId}` | PATCH role; DELETE membership |
| `/api/albums/{albumId}/activity` | GET paginated activity, newest first; PUT `{seen}` to remember what was seen |

POST uses `application/octet-stream`, a percent-encoded `X-Photo-Name`, and
`?batch={uuid}&index={zero-based-index}`. An optional `modified` gives the file's
own date as an ISO timestamp; an unusable or future one is ignored. The browser puts all
selections in one queue (`src/upload-queue.ts`), and tries a photo up to twice more after a
transient failure. Photos are sent with `XMLHttpRequest` (`src/upload-request.ts`),
because `fetch` does not report how much has been sent. `src/upload-progress.ts` turns the changes
of single photos into totals, speed and time remaining without going through the whole queue.
The queue reads one file at a time for its digest, at most 12 HEIC and 12 other photos ahead of
the uploads, so the first photo uploads while most of a large selection is still unread.
Files over the limit are refused unread. A copy of a file that is still uploading waits for
it: the copy is a duplicate if that upload succeeds, and is uploaded instead if it fails.
If `/duplicates` cannot be reached, uploads go on without it. Manual
retries keep the same batch and position. `b!{albumId}!{uuid}` binds the batch to
its uploader and a server-assigned sequence. A ready replay checks filename
and content digest and returns the existing `{id}`. Positions sort by batch
then selection index, so the earliest successful photo becomes the cover
until someone chooses one.

All selections and retries share the number of simultaneous uploads (`src/upload-limit.ts`):

- It starts at 3. In the demo it is always 1.
- After at least 15 seconds and 4 photos per simultaneous upload, one more is tried. It stays if
  photos then arrive at least 10% faster, measured by their size. Otherwise the number goes back,
  and the next try is at least a minute later.
- A photo that is not done within 180 seconds halves the number. Any other transient failure,
  such as a 503, takes one away. Errors of the photo itself, such as an unsupported file, do not
  count.
- One more is tried only if even the largest photo left would then take at most half of the
  180 seconds. Otherwise a slow connection would send photos again and again.
- At most one HEIC uploads at a time, within the same number. The browser recognizes it by its
  first bytes (`src/heic.ts`), like the server.
- The maximum is 5 (`mostUploads`). The API answers only over HTTP/1.1, and a browser opens at most
  six connections to one server that way. With six uploads, nothing else would get an answer.
  The tests of the rule go up to 8.

Admins and Contributors choose a cover with **Set as album cover** in the photo
viewer. PUT accepts only a ready photo of that album (404 otherwise) and returns
the updated album. It needs no `If-Match`: the server retries when uploads change
the album concurrently, and the last choice wins. Repeating a choice writes nothing.
An automatic cover stores its sort position in `coverPosition`; a chosen cover
leaves it empty, so later or out-of-order uploads never replace it. Deleting the
cover, chosen or not, returns the album to an automatic cover: the same guarded
transaction sets both fields to the first remaining photo, or empties both.

On the web, **Adjust cover** in the album actions or the cover photo's information
lets Admins and Contributors drag with a pointer or touch, use arrow keys (Shift
for larger steps), or use labeled position and zoom sliders. Zoom in/out buttons
adjust from 25% to 300% of the full-bleed fit. Position sliders range from -100%
to 200%, allowing movement beyond the photo edges. An enlarged, blurred copy of
the same authorized image fills exposed space with matching colors; no photo
content is generated and no canvas pixel access or extra authorization is needed.
The magnifying-glass button beside the Card, Timeline card and List previews shows the existing hover
zoom only while held (pointer, touch, Space or Enter); releasing it restores the
normal preview. Live List, Card, Timeline card and Featured
previews keep the existing full-bleed shapes, overlays, stacks and 1.03 hover zoom.
Each tab has its corresponding collection shape. Card previews use the actual
Grid/Timeline track widths, including narrow cards whose text makes them taller.
The Featured preview lays out at the actual collection width before scaling to
fit the dialog, so its aspect ratio and crop match All albums rather than the
narrower dialog.
Save shares one normalized position and zoom across cover presentations; Cancel changes
nothing. Positioning never changes photo bytes, derivatives, or explicit photo edits.

Album summaries add `coverFraming:{x,y,mode,zoom?}`; missing zoom means 1x.
Manual PUT focus accepts finite `x,y` from -1 to 2 and optional finite `zoom`
from 0.25 to 3; Reset also resets zoom to 1x.
The separate stored `coverFraming` JSON is image alignment, **not** the upload-order `coverPosition`. GET
`cover-framing` returns `{photoId,editVersion,etag,framing,automatic}` only to cover
editors. PUT requires that exact album ETag and photo version: a concurrent change
returns 412 without overwriting it. Reopen the album/dialog after a conflict.
For Reset, PUT includes `focus:null` and `automatic:{x,y}` from the preview; changed
face hints also cause 412 instead of applying an unpreviewed position. Saving an
unchanged dialog simply closes it without changing a previous automatic snapshot.
Older services omit the field and the web hides adjustment without changing browsing.

Automatic-framing feasibility: confirmed face tags already expose normalized regions
to album members, and `faces.js`/`edits.js` can map those to the edited photo.
Choosing a different cover or explicitly resetting positioning reads only its tags
and the album's existing people index, combines all visible confirmed regions into
a group bounding box, and stores its center as a compact, non-identifying alignment
hint. The collection needs no extra requests, photo lists, recognition datasets,
models, scans, or post-paint crop changes. No names, person IDs, embeddings or raw
recognition results are added to summaries; opt-in and recognition roles are unchanged.
Manual positioning wins. Existing/automatic-upload covers and missing regions start
centered. Hints are snapshots, not ongoing tracking: adding/removing tags does not
silently move a cover; Reset reads current tags again. The demo resets to center.
Face regions cannot locate whole bodies, toys, illustrations or arbitrary subjects,
and a fixed frame cannot always show a whole group. Reset is optional, not a promise
of universally correct subject detection.

Replacing/deleting/moving the cover or editing/reverting that photo clears its old
alignment, avoiding stale coordinates after crop/rotation; unrelated photo edits
preserve it. Reset can then use regions mapped to the new appearance. Cover image
cache identity changes for photo edits; position-only saves update render/cache keys
without regenerating or reauthorizing media. First-paint framing comes from the same
summary as the cover, also for Readers. Failed loads disable saving and failed saves
remain visible in the dialog.

Photos also return `date` (set by an editor), `fileDate` and `uploadedAt`, and albums
`createdAt`; clients choose the best one. PATCH on the photos of an album takes 1 to 50
different `photoIds` and a `date` of `yyyy`, `yyyy-mm`, `yyyy-mm-dd` or an empty string
to remove the correction, and needs the Admin or Contributor role. It returns
`{items,album}`. All photos change in one transaction: if any is missing, the
response is 404 and nothing changes. Photos uploaded before `uploadedAt` was stored
report the timestamp of their Table record instead.

Photos also return `uploader`: `{id,name,imageUrl,isSelf}`, or `null` when nobody is
known. `id` is a hash of the account ID, the same in all albums; the email address is
not returned. New photo rows store `uploadedBy` (the Clerk account ID) and
`uploaderName`. Older photos use the account of their upload batch, and photos without
a batch have no uploader. The name comes from the membership, then from the photo, so
people who left the album are still named, then from the Clerk account. A name that is
an email address is used only while that person is a member, because members see each
other's addresses anyway. `imageUrl` is the Clerk profile picture of current members,
or empty. The API reads names and pictures from Clerk once per page of photos and
remembers them for five minutes. If that lookup fails, photos still arrive, with the
names stored in the gallery and no pictures.

All three writes use a unique attempt prefix. Publication updates `photoCount`,
`coverPhotoId` and the ready photo atomically under album and photo ETags.
Failed attempts claim cleanup conditionally; a lost commit response cannot
delete published blobs. An hourly timer reclaims pending or cleaning rows
older than one hour. Photo rows are
`p!{albumId}!{zero-padded-sort-key}!{photoId}`; chronological/explicit sort order
is lexical. Records contain `kind=photo`, `albumId`, `id`, `name`, `contentType`,
`size`, `width`, `height`, `state=ready` and `properties` as a JSON array of
`[label,value]` pairs for supported persisted EXIF/GPS details. Pending uploads
are excluded from list/property endpoints. No seed photos are created.

Admins can delete any photo in their album; Contributors only photos whose batch
they uploaded, reported as `canDelete` on each photo. Older photos without a batch
are Admin-only. The same rule decides who sees, restores and permanently deletes a
photo in the recycle bin. Deleting a photo returns `{cleanupPending,album}`. One
transaction updates `photoCount`, falls back to the first remaining photo if the
cover was deleted, and moves the row to `state=binned` with `deletedAt` and
`deletedBy`, the name of the person or empty if only an email address is known. The
rest of the row and the files stay. Ordinary photo routes answer 404 for it. Repeating
the DELETE changes nothing, so app versions from before the bin never delete a photo
permanently.

The bin lists `deletedAt`, `deletedBy` and `expiresAt` with each photo. Restoring
returns `{photo,album}` and moves the row back to `ready`, together with the count; a
repeat does not count twice. A chosen cover is not chosen again. Permanent deletion
moves the row to `state=deleting` without its details. The files are then removed and
an ID-only `state=deleted` row remains, so a late upload retry gets 410 instead of
restoring the photo. The hourly timer does the same with photos that have been in the
bin for 30 days. Emptying the bin needs `until`, the latest `deletedAt` the person saw,
so photos deleted since then stay; repeat it while the response has `remaining`.
Albums return `binDays` for members; clients that do not receive it describe deletion
as permanent.

Photos return `digest`, the SHA-256 of the original, which clients use to group
identical photos. POST `/duplicates` takes 1 to 200 digests and returns
`{items:[{digest,id,name,inBin}]}` for that album only. A photo in the bin is reported
only to people who may restore it. Digests that match nothing are not stored. An upload
asks about a few photos at a time, so the API keeps the digests of up to 10 albums in
memory for 10 minutes, and meanwhile reads only the photos that changed
(`api/duplicates.js`).

POST `/move` takes 1 to 20 different `photoIds`; albums announce that number as
`movePhotos`, and clients hide the action without it. The API checks both albums on every
request: `canDelete` for each photo here, and the Admin or Contributor role there. It
returns `{items,cleanupPending,album,target}` with one item per photo: `moved` with its
`newId`, `skipped` because it is `forbidden` or `gone`, or `failed`, to be sent again.
The files are first copied within the Storage account to new, hidden rows in the
target album. One transaction then publishes these rows, turns the originals into
`state=deleting` and updates both albums, so each photo is in exactly one album at any
time. Files are removed only afterwards, and only those of the original, whose path is
its own. An interrupted request leaves hidden copies or files that the hourly timer
removes. The old row keeps `movedTo` and `movedId`, so repeating the request returns the
same `newId` instead of moving twice, and an old link gets 404 with `code: "photo_moved"`
and, for members of both albums, `movedTo`. A photo's ID leads to its upload batch, so the
move creates one batch per uploader in the target album; they keep their rights there.
Activity names the other album only to people who are members of it.

Photos return `caption`, `tags`, `descriptionVersion` and `canDescribe`, which follows the
same rule as `canDelete`. PUT on `/description` replaces caption and tags together and
returns `{photo,album}`. `version` is the `descriptionVersion` the edit started from. If
someone else has saved since, the response is 412 with `code: "description_changed"`. This
counter is separate from the row's ETag, which also changes with the date, a favorite or
the recycle bin; those do not get in the way of a caption. Tags keep the spelling they were
entered with, and of two that differ only in letter case or spacing the first stays. Both
values are on the photo row, so they survive the recycle bin and vanish with the photo.
Clients must show them as text, never as HTML.

An edit is a set of steps that always starts from the original:
`{turns,angle,crop,brightness,contrast,saturation}`. The order is fixed: EXIF rotation,
`turns` of 90 degrees to the right (0 to 3), straightening by `angle` (-45 to 45 degrees,
positive to the right), `crop`, then the colors (-100 to 100). Straightening keeps the largest
part with the shape of the photo that has no empty corners, and `crop` is
`{x,y,width,height}` in fractions of that part. All are whole numbers except the crop, whose
sides are at least 0.05. `api/edit-math.mjs` is the only definition of this: the API, the
editor on the website and its demo use the same file, and the app repeats it in Kotlin. Both
are tested with the values in `android/app/src/test/resources/photo-edits.json`.

- **Reading:** photos return `edit`, or `null`, and `editVersion`, which counts the edits and
  reverts; edited photos also return `shownWidth` and `shownHeight`. `width` and `height` stay
  those of the original. `preview` and `thumbnail` lead to the edited picture, so clients that
  do not know about edits show it too. `unedited` is the preview of the original, for every
  photo, and `original` is always the uploaded file. Clients cache pictures together with
  `editVersion`; `coverVersion` on an album rises with every edit in it, because its cover may
  look different.
- **Writing:** follows `canDescribe` and returns `{photo,album}`. `version` is the
  `editVersion` the edit started from; if someone else saved since, the response is 412 with
  `code: "photo_edited"`. Saving the steps that are already stored changes nothing. Albums
  return `editPhotos: true` for members; clients that do not receive it hide the editor. Clients
  should wait up to two minutes: the API reads the original and creates a new preview and
  thumbnail, with the sizes and quality of an upload.
- **Files:** a new edit goes to a folder of its own, and one transaction then switches the
  photo to it. Until then, and whenever something fails, the previous version stays. The original
  and its first preview and thumbnail are never written again, so a revert only needs to
  forget the edit. A row `v!{albumId}!{photoId}!{uuid}` names the files that are not yet, or
  no longer, in use. The hourly timer removes them after an hour, so links that others
  just received still work. Permanent deletion removes these files and rows as well, and a
  photo keeps its edit in the recycle bin and when it moves to another album.

`favorite` on a photo is about the person asking, and nothing in the API tells whether
someone else marked it. The first page of albums returns `favorites: true`; clients that do
not receive it hide the star and the page. `/api/favorites` returns photos with `albumId`
and `albumTitle`, and checks on every read that the person is a member of the album and the
photo is not in the bin. Rows of an album someone no longer belongs to stay, unseen, until
the photo or album is deleted, so favorites return with the membership. Marking a photo
writes its row in the same transaction, unchanged, so that a photo being deleted cannot
leave a favorite behind. Permanent deletion of a photo or album removes the favorites of
everybody, and the hourly timer finishes interrupted cleanup.

The album a person features works in the same way. The first page of albums returns
`featured: {albumId}`, with `null` for none, or `featured: {}` if only that could not be read;
clients then offer to retry with GET `/api/featured`, and clients that receive no `featured`
hide the feature. An album that is gone, or that the person may no longer open, is given as
`null`, never by its ID. PUT needs a membership in any role. Deleting an album removes it from
everybody who featured it, and removing a member leaves that person's row, unseen.

`/api/search` takes `q`, `album`, `from`, `to`, `uploader` (the public `id`), `person` (the `id`
of somebody [tagged](#browsing-albums-and-photos) in one of the albums), `tag`, `camera`,
`location=1`, `favorite=1` and `zone`, the time zone for dates that come from a timestamp. All
of them must match. It returns `{items,checked,cursor}`: photos with `albumId` and
`albumTitle`, how many photos this step looked at, and where the next step continues, or
`null` at the end. A step can be empty and still have a cursor, so clients keep asking with
the same parameters. The first page of albums returns `search: true`; clients that do not
receive it filter albums only.

- **Access:** each step reads the person's memberships again and opens only those albums. An
  album of someone else gives the same answer as one that does not exist. A cursor holds a
  position and no rights, and works only with the query it came from.
- **Cost:** Table Storage has no text index, so a search reads the photo rows of the person's
  albums, about one row per photo. Rows in the recycle bin and the small rows left by deleted
  photos are read and skipped. In addition each step reads one row per album of that person,
  and all membership rows of the gallery when it looks for memberships under an earlier email
  address. **My favorites** also reads that person's favorites, and skips albums without any;
  the filter for a tagged person does the same with the tags of people in each album.
  So the total grows with the photos in the person's own albums, and other people's photos
  add nothing; only the membership rows grow with the whole gallery. A search for `album`
  reads neither those nor any other album.
- **Limits:** a step ends after about 2,000 rows, 4 seconds or 50 results, whichever is first.
  A search for something rare in 10,000 photos takes about five steps.
- Searching writes nothing, and the API does not log the words.

#### Short list of an album's photos

GET `/photos` returns every photo with all its details, 25 for each request, so opening a large
album with it takes many requests. `/photo-list` splits this into a short list of all photos and
the details of those that somebody looks at. Albums announce it to members with `photoList`, the number
of photos whose details one request returns. Clients that do not receive it use `/photos`, which stays
for older versions of the Android app.

GET returns `{items,cursor}`. The items are in the order of the upload, as in `/photos`, and a
`cursor` means that more follow. Values that are empty are left out:

| Field | Value |
|---|---|
| `id` | ID of the photo |
| `date` | Date set by an editor |
| `captured` | "Date taken" from the camera with its time, such as `2026-07-01 18:30` |
| `fileDate`, `uploadedAt` | As in `/photos` |
| `width`, `height` | Stored size. A portrait photo from a phone can be stored as a landscape, so its shape is certain only when its thumbnail has loaded |
| `editVersion` | Number of times the picture was edited or reset. Another number means another thumbnail |
| `shownWidth`, `shownHeight` | Upright size of the edited picture, only while the photo has an edit |
| `location` | `[latitude,longitude]` |
| `tags` | Texts of its tags |

Clients choose the best date and sort the photos themselves. The day of a timestamp depends on the
time zone of the person, and photos with the same date keep the order of the list.

POST takes 1 to 50 different `photoIds` and returns `{items}` with the same details as `/photos`, in
the order of the request. Each has `thumbnail` as well, the `{url,expiresOn}` of its thumbnail; if it is
missing, clients ask for it as usual. Photos that are not in the album any more are left out, and
clients remove them from their list.

- **Access:** members only. The list is the same for all of them, so it has no rights, stars, counts, names
  or captions. Those come with the details, as each person may see them.
- **Cost:** the list comes from the row that the [overview](#overview-of-dates-and-places) uses, whatever
  the number of photos. Only the first request after a change reads all photo rows, in steps of about
  20,000 rows or 6 seconds. The details need a point lookup for each photo. Reactions and comments are
  counted with one query for the range of the photos. If this range has more than 1,000 rows of a kind,
  the rest is counted for each photo.

#### Overview of dates and places

The map, the calendar and "On this day" read `/api/overview`. GET takes `zone`, as for the
search, and returns `{albums,cursor}`: albums with `id`, `title` and `photos` of
`{id,date,location,editVersion}`. `date` is the best date in its known precision, and `location`, `[latitude,longitude]`,
is absent when unknown. `editVersion` is absent until the photo is edited; clients ask for a new thumbnail when it
changes. Albums come newest first, and one can continue in the next step. POST
returns the details of the photos that somebody opens, as in `/api/favorites`. The first page of
albums returns `overview: true`; clients that do not receive it hide all three. For one album,
clients use the photos they have loaded anyway.

- **Access:** as for the search, each request reads the memberships again and opens only those
  albums. Photos of other albums, in a recycle bin or deleted are left out, without a hint.
- **Cost:** reading all photo rows on every visit of the start page would be slow, so the first
  request for an album stores the [short list](#short-list-of-an-albums-photos) of its photos, compressed, in one row
  `l!{albumId}!list` with the revision of the album. Later requests read this row and the
  album's row, whatever the number of photos. Every change to an album's photos changes its
  revision, and the next request writes the row again. It holds nothing that is not on the photo
  rows. No migration is needed.
- **Limits:** a step ends after about 20,000 rows, 6 seconds or 3,000 photos, whichever is first.
- Deleting a photo permanently, or its album, removes the row, and so does the hourly timer when
  it finishes interrupted cleanup. The timer also removes rows in the format of an earlier version.

Every member of an album can react to its ready photos and comment on them; for photos in
the bin these routes answer 404. Albums return `responses`, `{reactions,commentLength}`,
for members: the emoji the API accepts, the like first, and the length limit. Clients that
do not receive it show neither reactions nor comments. Photos return `reactionCount` and
`commentCount`, counted when they are read. Nothing is written to the album or photo rows,
so a reaction or comment never makes someone else's edit fail with 412.

The reaction routes all return `{mine,items}` with `items` of `{reaction,person}`. A row
`r!{albumId}!{photoId}!{person}` holds the reaction, where `person` is the hash that is also
`uploader.id`, so one person cannot have two. A comment is a row
`c!{albumId}!{photoId}!{commentId}`, whose ID starts with the time so that comments sort by
age. It returns `{id,text,createdAt,editedAt,author,canEdit,canDelete}`; `editedAt` is empty
until the text changes. `requestId` is a UUID chosen by the client: repeating a POST after a
lost response returns the first comment instead of adding another. `person` and `author` have
the form of `uploader`. Both rows keep the account ID and name, so people who left the album
are still named, and `null` means that no name is known. Comments need no `If-Match`: only
the author can change one, and the last edit wins. Clients must show the text as text, never
as HTML.

Reactions and comments stay in place while a photo is in the bin. Permanent deletion of the
photo or album removes them with the files, and the hourly timer finishes interrupted
cleanup. A write that meets a deletion is taken back and answers 404.

Members can read who is tagged in an album's ready photos. Admins and
Contributors write tags in every photo and merge people; renaming and deleting people is for Admins.
Albums return `faces`, `{nameLength,connect,compare}`, for members; clients that do not receive it hide
everything about it. `connect` says that the service knows these rights and people in several albums, and
`compare` that it has the routes for suggesting them. Nothing
about people is on the photo row. The people routes return `{id,name,photoCount,face}`, where
`face` is `{photoId,area}` with the largest box of the person, for clients to cut the face out
of the thumbnail or preview they may see anyway. The tag routes return
`{items:[{id,person,area}]}`, and writes also the `album`. `requestId` is a UUID that becomes
the tag's ID, so a repeated POST adds nothing.

An `area` is `{x,y,width,height}` in fractions of the photo as it is shown, that is after its
EXIF rotation and its edit, from the top left corner; it is `null` for a name without a box.
Rows keep the area in the unedited photo, and the API converts it when it reads and writes, so
an edit changes no tag and a revert brings every box back exactly. A face outside the crop is
returned with `area: null` and `hidden: true`: its name stays, without a box. When a box is
added or moved, `editVersion` can tell which version of the picture it was drawn on; if
that is no longer the current one, the response is 412 with `code: "photo_edited"`. `face` has
an `editVersion` if the photo was edited. A tag row also has `state=confirmed` and
`source`: `manual`, or `recognition` when somebody named a found face or confirmed a
suggestion. Reads skip tags that are not confirmed or have no person.

A name is unique in its album, regardless of letter case and extra spaces: tagging with a
known name uses that person, and renaming to one answers 409 with `code: "name_taken"`.
Merging changes one row: the first person's row then points to the second, and reads follow
it, so a merge is never half done, however many photos it affects. Deleting a person hides
the name at once and then removes the tags; the response has `cleanupPending` if some remain,
and the hourly timer removes those.

**In several albums.** The rows of the same human have the same random `sharedId`; nothing else
connects them. IDs, names, tags and face data stay per album, so separating restores what was
there. Joining and separating change the rows of all connected albums in one transaction, which
limits a human to 45 albums, and need at least Contributor in each of them. Otherwise the answer is
403 with `code: "connect_refused"`, whatever the reason; it never names an album. If a human would be
two people of one album, the answer is 409 with `code: "connect_conflict"`. Merging keeps the
connections of both people. `join`, `{albumId,personId}`, does the same while tagging or correcting:
the tag goes to whoever is connected with that person in this album, or else to the given name, who
is then connected. A name without `join` never connects.

`/api/people` is for suggesting such connections, and returns `{items,different}`. An item is a human,
`{albumIds,people}`, where `people` are `{albumId,albumTitle,id,name,photoCount,face}`. It lists only
humans all of whose albums the caller may change, so it leaves out somebody who is connected to
another album without saying so. `different` has pairs of positions in `items` who are not the same,
as somebody said with `different` or by separating them. These answers follow a merge, are deleted
with either person or album, and do not prevent a later `join`.

`connected` is `{name,photoCount,face,people}` for the human as the caller may see them: `people` has
an entry with `albumId`, `albumTitle`, `photoIds` and `mayChange` for each album the caller is a
member of, `name` is the one on most of these photos, and `face` has an `albumId`. It is there for
everybody, also for somebody who is not connected, so that it gives no hint of an album the caller
cannot open.

Corrections answer with `items`, `{photoId,status,reason}`: `changed`, or `skipped` because the photo
is `gone` or the person is `untagged` there. A corrected face is remembered as not being the person.

Tags stay in place while a photo is in the bin, but are not returned or counted. A person
whose photos are all in the bin is listed for Admins only, with 0 photos, so that the name can
still be removed. Permanent deletion of a photo or album removes the tags with the files, and
people nobody is tagged as any more; the hourly timer finishes interrupted cleanup. Moving a
photo to another album does the same here, and the photo arrives there without tags, because
names belong to one album.

#### Face recognition

Members' devices find the faces and calculate the face data; the API only stores the results.
Albums return `recognition`, `{version,on}`, for members, and clients that do not receive it
hide the feature. Everything else is for Admins and Contributors, checked on every request:
Readers get 403, and face data is never logged or sent anywhere else. Contributors get the face
data of all scanned photos, to recognize the people in theirs, name and reject faces in all of them, but scan
only photos they uploaded. While recognition is off, these routes answer 409 with
`code: "recognition_off"`.

- **Rows:** `d!!{albumId}` exists while recognition is on or its data is being deleted.
  `d!{albumId}!{photoId}!scan` marks a scanned photo, and `d!{albumId}!{photoId}!{faceId}` holds
  a face: its area in the unedited photo, `data` (128 numbers from -127 to 127 as Base64), the
  `version`, and in `rejected` the people it is not. A photo has up to 90 faces.
- **Names:** the tags described above alone say who is in a photo. A face counts as named when a tag
  covers it, whether that was drawn by hand or not. Naming faces adds tags and never changes one:
  the answer says for each face whether it was named or skipped, and why. Removing or correcting
  a name also rejects it for that face. Suggestions are not stored; each device calculates
  the same ones from the face data.
- **Edited photos:** devices scan the `unedited` variant, so an edit or a revert needs no new scan.
  The API converts the areas as it does for tags, and `area: null` is a face outside the crop.
- **Version:** `version` stands for both models and all steps that prepare a photo. The API
  rejects others with 409 and `code: "recognition_version"`, returns only face data of its own
  version, and lists photos with another one as not scanned.
- **Deletion:** turning recognition off deletes the face data of the album, and `cleanupPending`
  says that the hourly timer will delete the rest. Deleting a photo for good, moving it or deleting an
  album deletes its face data, and deleting a person deletes that of their named faces. Photos
  in the bin keep it.

**Models.** [YuNet](https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_detection_yunet)
(MIT) finds faces and [SFace](https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_recognition_sface)
(Apache 2.0) describes them, both from OpenCV Zoo. Do not use InsightFace models: they are for
non-commercial research only. `npm run models` downloads them (39 MB) into `public/recognition/`,
which Git ignores, together with the compressed ONNX Runtime from `node_modules`. `npm run build`
does this too; for `npm run dev`, run it once. The website publishes the files under
`/recognition/`, and the Android app downloads the models from there. `src/recognition/models.ts` and
`FaceModels.kt` hold the SHA-256 of each file, and a device uses only files that match. The licences are in
`public/third-party-notices.txt`.

**Same results everywhere.** `src/recognition/pipeline.ts` and `FacePipeline.kt` do the same steps
with the same numbers, including the resizing, because browsers and Android resize pictures
differently. The tests of the website, the API and the app read the pictures and values in
`recognition/tests/`, and fail when the cosine similarity of the same face is not above 0.999.
Before a scan, each device also calculates one known face. The website finds faces on the CPU and
describes them with WebGPU where that is available, otherwise on the CPU as well, in one thread.
`src/recognition/match.ts` and `FaceMatching.kt` compare faces: a suggestion needs a similarity of 0.42
to the average of the named faces of a person, a group of unnamed faces more than 0.5.
`src/recognition/across.ts` and `AcrossAlbums.kt` do the same between albums, for the caller's albums
where recognition is on with the same version, and need 0.5: all albums together have more people, so
more strangers look alike. Measured with 5,749 people of the public
[LFW](https://en.wikipedia.org/wiki/Labeled_Faces_in_the_Wild) pictures, two people known by 3 faces
each were recognized as the same in 99.9 of 100 cases, and somebody was mistaken for one of 200 others in
at most 1 of 100, instead of up to 8 with 0.42. People whose faces cannot be compared are suggested
by the same name. Nothing of this is sent to the API before the user answers.

To change a model or a step, change it on both platforms together with the version in
`api/recognition.js`, `src/recognition/models.ts`, `FaceModels.kt` and
`recognition/tests/expected.json`. Every album then needs a new scan; confirmed names and
rejections stay. A new `onnxruntime-web` needs new values in `runtimeFiles` in
`src/recognition/models.ts`, and `npm run models` fails until they are there.

#### Photo search

On in development and production, see [#179](https://github.com/iricigor/MPGA2/issues/179). The server describes each photo and each
search text with 768 numbers, a fingerprint; photos whose fingerprint fits that of the text best are found. It is off in every
album until an Admin turns it on in the album details.

`GALLERY_PHOTO_SEARCH` is the only setting. Unless it is `true`, the API has no queue trigger, loads no model and
its package has neither the model library nor the queue extension. Only deletion works without it, so that nothing is left
behind when the setting is turned off after it was used. `api/photo-search.js` has the queue and the fingerprint format,
`api/photo-search-model.js` the model, and `api/photo-search-albums.js` the setting of an album and the processing.

- **Model:** [SigLIP 2 base](https://huggingface.co/onnx-community/siglip2-base-patch16-224-ONNX/tree/dedd1e35000301332db9d8d769b3c0f9d5af72ad)
  (Apache 2.0). Its files are in the private `models` container of the storage account of the Functions host, not in the
  repository or the package. The API copies them to its temporary disk and checks their SHA-256 each time it loads them. The
  script moves the weights of the text model to a file of their own, `text_model.data`, so that the server does not need all
  of them in memory. The photo model is the official 4-bit version, whose results are closer to the unreduced model than those
  of the 8-bit version. `api/photo-search-tokenizer.js` turns a search text into the numbers for the model. The
  script makes its file, `tokenizer.bin`, from the tokenizer.json of the model.
  `describePhoto` takes the stored 2048 px copy of a photo and `describeText` a search text; compare the two with a dot
  product.
- **Setting of an album:** albums return `photoSearch`, `{on}`, for members, and clients that do not receive it hide the
  setting. It is off by default. `g!!{albumId}` exists while it is on or its data is being deleted, as for face recognition;
  see `api/album-switch.js`. Turning it off deletes the fingerprints of the album, and `cleanupPending` tells that the
  hourly timer has to finish that.
- **Queue:** `photoSearchQueue()` puts `{"version":1,"albumId":…,"photoId":…}` on the queue `photo-search` as Base64: for
  every photo that is uploaded to, moved to or restored in an album that is on. Turning an album on sends one message without
  `photoId`, whose handler asks for all its photos. Each server takes one message at a time. A message can arrive more than
  once; photos that are processed already are skipped.
- **Failures:** the fifth attempt on a photo is its last one and marks it as failed, with a row of the kind
  `fingerprint-failed` instead of `fingerprint`. The hourly timer asks for failed photos again after a day, at most twice. While
  the queue is empty, it also asks for photos that have no row of the current version, for example because a message was lost.
- **Photos:** fingerprints are made from the unedited photo, so edits need nothing. Photos in the recycle bin keep
  theirs. Deleting a photo or an album for good deletes them, and a moved photo is processed again in its new album.
- **Fingerprint:** one table row per photo, `g!{albumId}!{photoId}`, with `version` and `data`, written by `saveFingerprint`
  and read by `listFingerprints`. `data` is 1,536 bytes, 768 signed 16-bit numbers, little-endian, each the value times 32,767.
  `fingerprintVersion` stands for the model, the picture given to it and this format. A change of any of them needs a new
  version, and every photo then has to be processed again.

**Searching.** GET `/api/photo-search?q=` returns `{items,waiting,cursor,nextMatch}`: 12 photos with `albumId`,
`albumTitle` and `match`, the best first, how many photos are still being processed, where the next 12 start, or `null` at
the end, and the `match` of the first of those. Every photo has some likeness to every text, so the list ends only after all
photos. The answer has no scores and no fingerprints. Without the setting the address gives 404. The code is in
`api/photo-content-search.js`.

**How well a photo matches.** `match` is `strong`, `possible` or `weak`. Weak photos come after all others, also for
clients that do not know `match`. Clients show the match in words, and hide weak photos until the person asks for them.
They must accept answers without `match` and `nextMatch`, and then show everything without a match.

- The limits are at the top of `api/photo-search-query.js`. A photo is strong from a likeness of 0.09 and weak below 0.065.
  With `NOT`, one that is 0.09 or more like an unwanted text is weak, and from 0.08 it is not strong. With `OR` the side
  that fits best counts.
- The limits belong to the model. When `fingerprintVersion` changes, measure them again with
  `scripts/photo-search-quality.mjs`, which also prints how many right and wrong photos get each match.
- They are rules of thumb, not certainty. In albums of 11 public photos of which 3 were right, 10% of the right photos were
  weak and 0.8% of the wrong ones strong. In a private collection of 200 varied photos, 20% of the right ones were weak.
  [#279](https://github.com/iricigor/MPGA2/issues/279) has all results, and why there is no percentage.

With `&album={albumId}` only that album takes part, exactly as if the person had no other albums. A cursor continues only
the same text in the same album. An album that is unknown, closed to the person or without photo search gives the same
empty answer, so nothing tells whether it exists.

**Combining words.** `api/photo-search-query.js` reads `AND`, `OR` and `NOT` in capitals, `!` in front of a word or
bracket, and brackets. `NOT` comes before `AND`, and `AND` before `OR`; between two parts without an operator, `AND` is
meant. A search without operators is one phrase, exactly as typed. The search of names, captions and tags has no operators.

- A combined search also returns `understood`, such as `(child or dog), without cat`, to show to the person. Clients must
  accept answers without it.
- A search that cannot be understood, has more than 8 words or phrases, or says only what not to show, gives 400 with
  `code: "unclear_search"` and an `error` to show as it is. Trying again does not help. It is found before any photo is read.
- `AND` compares photos with one text, "a and b". For `NOT`, half of the fingerprint of the unwanted text is taken off. This
  moves photos down, and those that look much like the unwanted text become weak matches.
- For `OR`, the scores of each side are measured against the average and spread of that side, and the best one counts. The two
  best photos of each side are among the first 12, or fewer with many sides, unless they are weak matches. Only photos that
  the person can open count. This order does not depend on the scores of a certain model; only `match` does.

- **Access:** only albums that the person can open and whose row has `photoSearch: true` take part, also in the number of
  photos still being processed. Albums and memberships are read again before the answer, and each photo in it too, so a lost
  membership or a photo moved to the recycle bin counts at once. A cursor holds a position and no rights.
- **Cost:** each call, also for the next 12, reads the photo rows and fingerprint rows of those albums, about 2 KB per photo,
  and compares them all. At most 8 pages of 1,000 fingerprints are in memory per search, and none are kept.
- After a quiet period the server first loads the text model, which takes most of the time of the first search. Meanwhile the
  website and the Android app show the other results.
- Searching writes nothing, and the API logs neither the words nor the fingerprints.

**Setup of an environment.** An operator does this once, in this order; `<environment>` is `development` or `production`.
The person who uploads the model needs the role Storage Blob Data Contributor on that account, only until the four files are
there. In the first minutes after the role is given, the upload can still be refused; then run it again.

```sh
az deployment group create --resource-group <group> --template-file infra/photo-search.bicep --parameters mode=<environment>
node scripts/photo-search-models.mjs --upload <gallebhost account>
gh variable set GALLERY_PHOTO_SEARCH --env <environment> --body true
```

Then deploy. For development, run the Gallery API workflow and leave its reset field blank. For production, run "Deploy to
Azure Static Web Apps" on `main`; the Gallery API workflow deploys only development when it is run by hand. To turn photo
search off, set the variable to `false` and deploy the same way.

**Locally:** `node scripts/photo-search-models.mjs` downloads and prepares the model (381 MB) into `api/models/`, which Git
ignores. Create the queue `photo-search` in Azurite, set `GALLERY_PHOTO_SEARCH` to `true` in
`api/local.settings.json`, and copy `api/host.photo-search.json` over `api/host.json` without committing it.

**Quality:** `node scripts/photo-search-quality.mjs <folder>` measures plain and combined searches on a folder of labelled
photos, with the model in `api/models/` and the code of the server. It prints only totals and sends nothing. Its first
comment describes the files of the folder. Run it before and after a change of the model or of the rules.

GET `/activity` returns `{items,cursor,latest}` to members of the album. An item has
`type`, `at`, `actor` and, depending on the type, `person`, `role`, `previousRole`,
`title`, `previousTitle`, `date`, `count` and `photoIds`. People
have the same form as an `uploader`, never with an email address. Entries store IDs, not
photos: they are checked against the current photos on every read, `photoIds` holds at most
four that are in the album now, and entries whose photos are all gone are left out. PUT
`{"seen": latest}` clears `newActivity` on the album. Albums return `activityDays` for
members; clients that do not receive it hide the activity.

An entry is written in the same Table transaction as the change it describes, so repeated
requests add none. If only the entry cannot be stored, the change is made without it. The
first published photo of a batch creates the entry of the upload, and the others are counted
when it is read. Bin and restore entries by one person within ten minutes are shown as one.
The hourly timer removes entries after 90 days; permanently deleting a photo or an album
removes its entries at once.

Memberships return `pending`, which is true until a Clerk account is bound, and `addedAt`,
which is empty for memberships from before that date was stored. A membership without a name
returns its email address as `name`, so that older apps can show it. The first sign-in stores
the name of the account when none was given. Activity calls people without a name "someone",
because it never shows an email address. Adding someone to several albums is one request per
album; there is no permission beyond the single album.

Adding an email address that is already a member updates that membership: the new role applies,
and a new name replaces the known one unless it is empty. The response then also has
`previousRole`, which equals `role` if only the name changed; it is missing for a new member.
Older apps ignore it and report the person as added. Only a changed role is recorded, as
`member-role`. Adding your own membership again returns 400.

Only an Admin can delete an album, and never the last one in the gallery (409,
`last_album`), because nobody could then enter or create another. The album row
becomes a `kind=deleted-album` marker in one transaction, so the album is gone for
all members at once. Its photos, files, batches, reactions, comments, favorites, featured
choices, tagged people, face data, list of dates and places, and memberships are removed next, then the marker. The response is 204, or 200 with
`{"cleanupPending":true}` if files remain. Photos in the bin are removed with their album. The hourly timer
finishes interrupted photo and album cleanup.

Every album/membership mutation updates the album's revision using its current
ETag in the same Table transaction. This guards authorization against concurrent
demotion/removal. Album PATCH/DELETE and membership PATCH/DELETE require the record's
ETag in `If-Match` (428 if missing, 412 if stale). Adding a member who
already has the same role and name returns 409 (`already_member`) and changes nothing.
Batch deletes are protected by the conditional album guard because the SDK
does not support conditional deletes within its batch action API. Operator and
future ingestion tools must also honor the album guard when editing memberships.
List endpoints return `{items,cursor}` (`GET /api/albums` also returns
`canCreate` and `canViewStorage`), accept `limit=1..50` (without it, 50 albums or 25 other items),
and use query-scoped continuation cursors.
Clients must follow non-null cursors even when a page is empty. Pagination is
not a snapshot across concurrent writes.

The API verifies a Bearer session JWT's signature, expiry, issuer and authorized
party (`azp`), then retrieves the Clerk user to use only verified emails and reject
banned/locked users. Clerk omits `azp` for mobile apps because it comes from the
browser's `Origin` header, so those tokens get 401 unless `CLERK_ALLOW_NATIVE` is
`true`. A token with an unapproved `azp` is always rejected. No browser-supplied
identity/role, demo token or SWA identity header is trusted. Before any routing, every
gallery request requires a membership bound to the Clerk user, or an unassigned
one matching a verified email; otherwise it returns 403 with
`code: "no_membership"` and no album data. This adds one query per verified
email, and one through all memberships only when no email matches. Membership changes take
effect on the next API request; Clerk sessions themselves are not revoked.
Do not cache these private responses.

Session JWTs are valid for 60 seconds, but Azure starts the API only when a request has arrived
completely, and a photo can take longer on a slow connection. So `POST /api/albums/{albumId}/photos`
also accepts a JWT that expired at most 3 minutes ago, if Clerk says that its session is still
active. The website and the Android app stop an upload after 3 minutes. No other request accepts
an expired JWT.

All rows are in one partition, so every query needs a range of row keys (`withPrefix` in
`api/gallery.js` and `api/photos.js`). Without one it reads every photo of the gallery, and gets
slower with each import. The memberships alone start with `m!`.

For local storage, run `npm ci --prefix api` and then
`npx --prefix api azurite --inMemoryPersistence --skipApiVersionCheck`
in a separate terminal. Create table `Mpga2Local` and private blob container
`photos` using a local storage explorer. Azurite alone uses emulator-signed
links over loopback HTTP. Set `AzureWebJobsStorage=UseDevelopmentStorage=true`,
configure the ignored API settings, seed the operator's initial album, then
run the API and Vite as described below. The in-memory emulator discards its
data when stopped; omit that option and choose an explicit local data directory
if cross-restart persistence is needed. Downloading photos as a ZIP file needs a CORS rule
in the emulator, as in Azure:
`az storage cors add --services b --methods GET HEAD --origins http://localhost:3000 --connection-string UseDevelopmentStorage=true`.

`node --test tests/table-api.test.ts tests/responses-api.test.ts tests/gallery-api.test.ts`
starts an isolated set of in-memory Azurite services on available local ports, uses real Table
transactions, Blob reads and signed test JWTs, and stops them afterwards. It does not
access Azure or real Clerk users. API dev dependencies are required for these
tests; deployment continues installing only runtime dependencies.

## Authentication overview

Sign-in is implemented with [Clerk](https://clerk.com/) using the `@clerk/clerk-js` SDK
on the website and Clerk's Android SDK in the [Android app](#android-app).
The app supports **Microsoft** and **Google** social sign-in. Development defaults
to Clerk's shared credentials, with an optional dedicated Microsoft registration.
Production uses the operator-owned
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

Run `npm ci` and then `npm run dev`. Vite opens `https://localhost:3000`
with PhotoGalleryApp development sign-in and the deployed development API.
No local API or environment file is needed. **Signed-in edits, uploads and
deletions affect the shared development gallery.** Use the browser-local demo
for isolated experiments.

Vite automatically generates a self-signed certificate and caches it with its
private key under ignored `node_modules/.vite`. Expect a browser warning:
verify the address is `https://localhost:3000` before accepting the local
exception. Both dev commands stop if port 3000 is busy; free that port rather
than changing the trusted origin.

To override the public development defaults, set `VITE_CLERK_PUBLISHABLE_KEY`
(`pk_test_...`) or `VITE_GALLERY_API_ORIGIN` (HTTPS Function App origin) in
`.env.local` and restart Vite. Never put secrets in `VITE_*` variables.

### API health

The small circle to the left of the gallery's Log out button is hidden on the
welcome screen. The app checks public `GET /api/health` once on page entry, and every
15 seconds only while an API-backed signed-in gallery is visible. Anonymous and
browser-local demo views do not poll; hidden tabs pause polling, and returning to
a visible signed-in gallery checks immediately. It is gray while checking, green for HTTP
200 JSON `{"status":"ok"}`, and red for failure (including a five-second timeout).
Hover over it or use its accessible label for the status. Each result triggers a
one-second pulse unless reduced motion is enabled. This is API liveness only,
not a storage-readiness check, and exposes no user or infrastructure details.

Clicking either provider sign-in button also sends a small best-effort health
request with `keepalive`, without delaying or blocking authentication. After
sign-in or session restoration, the app waits up to 30 seconds for valid health
before requesting gallery data, showing orange **Starting the service...**.
If a check from the last ten seconds succeeded, no other is needed. So a person who
is already signed in usually waits only for the check on page entry. If that has no
answer yet, the app starts another one and opens after the first success.
After a few minutes without requests no server runs, and Azure can need more than 5 seconds
to start one. So these checks wait for up to 30 seconds. Another one starts after 6
seconds without an answer, or 1 second after a failure, but the earlier ones still count.
If startup times out, **Try again** retries without ending the session; **Log out**
remains available. This is best-effort HTTP-host pre-warming, not Always Ready,
storage readiness, or photo-search model initialization.

The health endpoint runs on the same standalone Function App as the gallery,
without accessing application storage. Clerk remains
responsible for authentication. Gallery APIs verify Clerk tokens
and album permissions server-side; the health endpoint intentionally stays public.

For local API development, install Node.js 22 and
[Azure Functions Core Tools v4](https://learn.microsoft.com/azure/azure-functions/functions-run-local).
Run `npm ci --prefix api`, copy `api/local.settings.json.example` to
`api/local.settings.json`, and run `npm run dev:api` in a separate terminal.
Run `npm run dev:local` for `http://localhost:3000`. This ignores the deployed
origin and proxies only `/api/health`, `/api/albums`, `/api/favorites`, `/api/featured`, `/api/search` and `/api/overview` routes to
`http://localhost:7071`. Without the API running, the indicator
correctly turns red; authentication and the browser-local demo still work.
The health function needs no Azurite or application-storage connection.
`npm run preview` does not proxy the API; use the Vite dev server for local
full-stack checks, or an Azure deployment for the production routing.

### Frontend

```sh
npm ci          # install dependencies
npm run dev     # HTTPS with the shared development API
npm run dev:local # HTTP with the local Functions API
npm run models  # download the face recognition files once, to try a scan with npm run dev
npm run build   # type-check and bundle into dist/; defaults to development auth
npm run preview # preview the production build locally
npm ci --prefix api  # install API dependencies, including Azurite
npm test        # run unit, storage and offline PowerShell checks with Node.js 24 and PowerShell 7
```

Dev server defaults do not apply to builds. Set `VITE_GALLERY_API_ORIGIN`
and `VITE_CLERK_PUBLISHABLE_KEY` for `npm run build`; missing settings fail
the build even when using demo login.

The **Pull request tests** workflow runs `npm test`, `npm run test:access` and
`npm run test:welcome` on every pull request targeting `main`, regardless of
which files changed. It uses Chromium for the browser suites and needs no
Azure sign-in or deployment secrets. It does not build or test the Android app.

### Load test with 3 × 1,000 photos

`scripts/load-test/` imports three albums of 1,000 generated photos, about 30 GB, from one browser
into a temporary copy of the API in Azure, and browses and searches meanwhile. It measures the
speed, failures, the memory and number of servers, how albums open and scroll, and the cost. It
starts only by hand, never in a workflow. It uses the website and API of this checkout, but
neither real photos nor Clerk: `page.js` and `server.js` replace the sign-in with made-up people,
whose tokens are valid for 60 seconds like Clerk's.

You need Node.js 24, Python with `numpy`, `pillow` and `pillow-heif`, and the Azure CLI, signed in as
an owner of the subscription. `LOAD_TEST_FOLDER` names a private folder outside the repository
for the key, the photos and the results.

```sh
npm ci && npm ci --prefix api && npx playwright install chromium
node scripts/load-test/azure.mjs create       # resource group MPGA2-load-test, with memory and scaling like production
python scripts/load-test/photos.py "$LOAD_TEST_FOLDER/photos"  # 40 photos, which the page copies with other dates
node scripts/load-test/import.mjs --albums 1 --photos 50       # few photos first
node scripts/load-test/azure.mjs usage        # what the last hour has cost
node scripts/load-test/import.mjs --search    # all 3,000 photos, with photo search in their albums
node scripts/load-test/open.mjs ALBUM_ID      # opens an album; --scroll scrolls, --idle 15 opens it after quiet minutes
node scripts/load-test/memory.mjs             # keeps all servers busy with the largest photos for 25 minutes
node scripts/load-test/azure.mjs publish      # after a change in api/
node scripts/load-test/azure.mjs delete       # at the end: the resource group with everything in it
```

The first lines of each script name its other options, such as `--up 5` for a line of 5 Mbit/s.
The import checks by their fingerprints that every photo is stored once, was set aside as a copy, or
failed with a reason. It then compares ten downloaded originals of each album, and with `--search`
waits until photo search knows all photos. Each script saves its result in `results` of the private
folder. Memory is that of a server without the file cache, which the system can free at any time.

All 3,000 photos need almost an hour with 100 Mbit/s. A temporary Linux computer in the same resource
group can import them instead, so that your own line stays free: `tc` limits its line to a speed and
delay like at home, and `delete` removes it too. Deallocate it whenever no run needs it.

Nothing of the test may be in `api/`, because the deployment packs every file from there.

### Load test of the Android app

`scripts/load-test/phone.mjs` lets the Android app on an emulator upload 1,000 of the same photos,
about 10 GB, to see whether it manages with little memory. The app reads them from another app, as
from the phone's photo picker, and sends them through its own queue. Instead of the gallery API, a
small server on this computer takes them, so the test needs neither Azure nor Clerk. The server
needs one to two seconds for each photo, like the real one, and refuses a photo that is damaged, that
it already has, or that the app didn't compare with the album first.

You need an emulator image without Google Play, because only there `adb root` works.

```sh
npm ci
python scripts/load-test/photos.py "$LOAD_TEST_FOLDER/photos"  # as above, unless the photos are already there
(cd android && ./gradlew :app:assembleDebug :app:assembleDebugAndroidTest)
adb install -r -t android/app/build/outputs/apk/debug/app-debug.apk
adb install -r -t android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb root
adb shell "setprop dalvik.vm.heapgrowthlimit 96m; stop; start"  # little memory for each app, until the emulator restarts
node scripts/load-test/phone.mjs emulator-5554                 # --photos 100 for fewer
```

The script prints how much memory the app had and used, how long the uploads took and how many ran at
once. On 31 December 2026, with Android 15 and 96 MB for the app, the 1,000 photos took 14 minutes, up
to four of them at once, and the app never ran out of memory. The same test, `ManyUploadsTest`, always
runs with the other UI tests, but with 120 small photos and without the server.

### Android app

`android/` holds a native Kotlin and Jetpack Compose app that resembles the
website and uses the same Clerk accounts, gallery API and album permissions.
People sign in with Google or Microsoft, browse albums and photos, and read
photo properties. The app now creates and edits albums, manages members and
roles, selects covers, deletes photos/albums and uploads phone photos using the
same server permissions as the website. Readers cannot edit or upload.
**Create album** (or **Create your first album** for an empty gallery) keeps the last
confirmed permission while albums refresh, even when the list is unchanged.
A new server answer updates it, and signing out clears it with the user's gallery.
Contributors can delete only photos the server marks as their own; Admins can
delete any photo and manage other members, never their own membership.
Updates and membership removal send the record ETag, so concurrent changes are
reported rather than overwritten. Deletion requires confirmation and reports
pending file cleanup separately from removal from the gallery. **Details** has the
same recycle bin and **Find duplicates** as the website, and exact copies among the chosen
files are set aside while the others are uploaded. **Activity** and pending invitations work as
on the website; the invitation message can also be sent with Android's share sheet. Names are optional and
one person can be added to several albums at once there too, and inviting somebody again changes
their role after a question. **Who has access** is in the menu.
Reactions and comments are in the photo information as on the website. While you write
with the phone's keyboard open, the photo makes way for the comments. Captions and tags are
there too and open in a dialog for editing. **Edit photo** in the **More** menu of a photo has
the same tools as on the website: drag the crop or its corners, or use TalkBack's actions. The
edited picture and the original can be saved to a place you choose.
**Faces** and **Tag people** work as on the
website: draw the box with a finger, mouse or stylus, or choose **Add a box** and move it with
a keyboard or TalkBack's actions. While you tag, one finger draws, two fingers enlarge the
photo, and the arrows next to **Done** lead to other photos. The same person can be connected
across albums as on the website; touch and hold a photo of a person, or choose **Select**, to say
that it shows somebody else. The **Faces** tab asks the same questions about people of other albums. **Face recognition** works as on the
website, with the same models and results. A scan goes on in the background, with its progress in a
notification that can pause or cancel it. The app downloads the models, about 39 MB, from the website
when a scan starts. The star is in the photo viewer
and **Favorites** in the menu. **Search** is in the menu, the album list and each album, with
the same filters as on the website. **Map**, **Calendar** and **On this day** work as on the
website, with a map view of the app's own; two fingers or the buttons zoom it. The slideshow has the same controls as on the website; on a narrow phone, start
it from the album or the **More** menu of the photo. It keeps the screen on while it plays,
waits while you touch or enlarge a photo or use another app, and changes photos without
animation when animations are off in Android's settings. Back leaves it.
[Selected photos](#browsing-albums-and-photos) can be downloaded, moved, deleted and tagged
as on the website; **Edit tags** and **Change date** are in the menu of the selection bar.
A download asks where to save the ZIP file and then goes on in the background, with its
progress in a notification that can also cancel it. The app asks for permission to show
notifications before the first download and works without it. Android allows six hours a
day for such work; after that the ZIP is completed with the photos it has. Signing out
cancels a download and removes its file.
As on the website, the sun/moon button on the sign-in page and in the gallery
header switches between Light and Dark. The phone's theme sets the initial
choice only, also for installations that used the former System option.
**Settings** in the menu has the same [choices](#settings) as the website except for map style, saved on the phone only,
with **Like this phone** as the third date format and examples as the names of the other two. It shows the installed version name and code,
apart from any newer version that is available. The cover in the page background and the stacked
album covers are only on the website.
The menu button opens the same albums and timeline as the website's sidebar, with
**Settings**, **Your profile** and **Log out** below. Albums have the same three views. In **Timeline**, a line runs
along the albums with a circle at each month, larger and in the accent color where another year begins;
albums without a date are not on the line. Albums show
photos by month with the same dates, order, corrections and uploader settings, and the dark
photo viewer has a filmstrip and a full screen that also hides the system bars.
The previous and next arrows fade after five seconds. Tap the middle third of the photo
to hide them, then tap anywhere on the photo to bring them back without changing photos.
Touching the screen brings back the full-screen controls; Back leaves full screen first. Unlike the
website, the menu always opens over the page, also on tablets. **On hover or focus**
works with a mouse, stylus or keyboard.
[Links to albums and photos](#links-to-albums-and-photos) on `galleb.iric.online` open
in the app when it is installed, also after signing in. Albums and photos have **Copy
link** and **Share link**, which opens the phone's share sheet. Android checks
`assetlinks.json` on the website when the app is installed or updated, so this works
without a question for the published app only. For a debug build, turn the links on under
**Open by default** in Android's settings for the app, or run
`adb shell am start -a android.intent.action.VIEW -d <address> online.iric.galleb`.
Global administrators can open Storage from the menu,
with measured file totals, per-album and unassigned usage, and a separate
application-wide Table estimate. Albums can be searched by title and sorted as on
the website, without affecting totals or unassigned files.
Storage permission comes only from
`canViewStorage: true` on the album list, never an album role.
**Search** and the album details show [photo search](#photo-search) only when the album list says that
the server has it: albums then have `photoSearch`. The app keeps the order of the guesses, also in the
viewer, shows how well each matches like the website, and has no model of its own. Versions up to 0.1.43 show all
guesses without a match.
**Continue as demo admin** opens the account-free demo on the start page, on the
loading page when Clerk keeps it waiting, and on the page for accounts without
access, after signing out. `DemoGallery` replaces the API behind the same gallery
screens, so the demo has no reference to the network or a session. Its photos
are the unchanged originals, limited to a third of the app's memory; it survives
rotation and switching apps, and ends on logout or when Android closes the app.
Photos and upload history are kept in memory only, never in the phone's storage.

Albums open as on the website: first with the [short list](#short-list-of-an-albums-photos) of their
photos. The details follow for the photos near the screen, 50 at a time and together with the links
of their thumbnails. Whatever needs more photos first loads the details that are missing, for example
a download. `AlbumPhotos` holds the photos of the open album. While a photo has no details,
`hasDetails` is false, and its empty fields mean "not known yet", never "no" or 0. So code that needs
the name, the rights, the size or the digest of photos must first call `AlbumPhotos.complete`. When
the album is loaded again, known details stay visible until newer ones arrive. `LargeAlbumsTest` checks
all this with 1,000 generated photos.

Ordinary builds are debug-only, named **Galleb Dev** on the phone. They use
PhotoGalleryApp Development and the deployed development API. Installing a debug
APK never switches it to production. Use the separately signed production APK
below for production accounts and data.

Face recognition needs ONNX Runtime, which adds about 14 MB for each processor type. Debug
builds contain it for `arm64-v8a` and `x86_64`, the emulator's; releases only for `arm64-v8a`. On
other phones the app says that the device cannot recognize faces, and everything else works.
ONNX Runtime for Android would report the device and its use to Microsoft. The app prevents that:
the manifest removes `TelemetryInitializer`, and `DeviceFaces` sets `ORT_DISABLE_TELEMETRY`. Check
both when you update it; `DeviceRecognitionTest` does too. The website's build has no such reports.
The unit tests use the models in `public/recognition/` or download them.

Building needs JDK 17 or later and the Android SDK with platform 37.2
(`sdkmanager "platforms;android-37.2"`). Set `JAVA_HOME` and `ANDROID_HOME`,
then run in `android/`:

```sh
./gradlew :app:assembleDebug              # build the APK
./gradlew :app:testDebugUnitTest          # unit tests
./gradlew :app:lintDebug                  # Android lint
./gradlew :app:connectedDebugAndroidTest  # UI tests on a connected device or emulator; uninstalls the app
```

The APK is `android/app/build/outputs/apk/debug/app-debug.apk`. Copy it to a phone
with Android 8 or later and open it there, or run `adb install -r` with its path.
Each computer signs debug builds with its own key, so uninstall the app before
installing a build from another computer.

The build has the same public development defaults as the website and accepts the
same `VITE_CLERK_PUBLISHABLE_KEY` and `VITE_GALLERY_API_ORIGIN` overrides, from the
environment or `.env.local`. It refuses production Clerk keys. Another Clerk
instance must have its Native API enabled and the package name `online.iric.galleb`
registered, and its gallery API needs `CLERK_ALLOW_NATIVE=true`.

Live Storage testing requires a development API revision containing #76 and an
authorized global administrator. Unit/UI tests do not replace real-device
Google/Microsoft sign-in, session restoration, sign-out and theme/contrast checks.

#### Downloading a development testing APK from GitHub

After the combined app changes reach `main`, manually run **Android development
APK** in Actions with **Branch: main**. Download `galleb-development-apk` from the
completed run's **Artifacts**, extract `app-debug.apk`, and install it as above.
The artifact expires after 14 days; a new manual run creates another.
This workflow builds and checks the exact selected main commit, not unmerged PRs.
It requires the existing public repository variables
`CLERK_DEVELOPMENT_PUBLISHABLE_KEY` and `GALLERY_DEVELOPMENT_API_ORIGIN`.
`-PrequireDevelopmentSettings=true` rejects missing/malformed values, production
keys and any API origin other than the deployed development API; it never falls
back to `.env.local` or defaults.

No production Native API approval, production environment or permanent signing
secret is used. The runner generates a disposable Android debug signing key.
Uninstall a previous installation before installing a different run's APK:
debug certificates differ, and uninstalling clears the local session.
This is a sideloaded testing artifact, not a production release or publication.

**Phone uploads:** choose **Add photos**, review the metadata notice, then
select still JPEG, PNG, WebP or HEIC images with the Android photo picker (the
system document-picker fallback is used on older phones). The app reads each
selection without transcoding or writing a local copy, at most 25,000,000 bytes
and 50,000,000 pixels per file. The API remains authoritative for corrupt images,
HEIC codecs/sequences, dimensions, metadata and permissions. The displayed WebP
preview does not need a phone HEIC decoder. **View original** uses native decoding;
**View preview** remains available when the phone cannot decode the original.
Of an edited photo, the full size is the edited version, up to 2,048 pixels long.
No client-side orientation correction is added: the server's WebP derivative
already accounts for container and EXIF rotation (#75/#77).

The metadata notice explicitly warns that original bytes can contain GPS and
that album members can read it. **Request original GPS metadata** requests
`ACCESS_MEDIA_LOCATION` if needed on Android 10+, once before selecting a batch.
Android may grant it without a separate permission dialog; device-location access
is not requested. GPS-inclusive selections keep the same photo picker, including
its Favorites and recent photos, and request location-metadata access. Android
supports this request from API 37.1 and from Android 13 with SDK extension 23;
older pickers may ignore it, and the user's location-sharing choice in the picker
is final. Picker URIs are read directly, without the unsupported `requireOriginal`
flag. Local documents are resolved to MediaStore originals, so a mixed selection
can include photos with and without GPS. For other providers, including
photo-picker results, the app checks that the returned bytes contain readable
EXIF coordinates; otherwise it explains that GPS may be absent or removed and
offers selecting another source or disabling
the GPS request. A denied permission offers **Choose without GPS** and is an explicit error,
not a silent fallback. Without that option the app sends exactly the bytes the
provider exposes, which may still contain metadata or may have been redacted or
transformed by the provider. This is not a promise that the picker preserves GPS
or HEIC on every phone. No broad photo-library permission or persisted URI grant
is requested.

The photos upload right after they are chosen, by the same rules as on the website: they apply to
duplicates, retries and the number of simultaneous uploads (`UploadLimit.kt`), with one photo at a
time in the demo. **Add photos** stays usable meanwhile, also in other albums, because the photo
picker gives only a limited number at a time, usually 100. All selections share one queue
(`UploadQueue.kt`):

- **Memory:** each photo is held in memory from being read until it is uploaded. All of them
  together get 40% of the memory that Android gives the app (`UploadMemory.kt`). The maximum number
  of uploads follows from this share: one for every 10 MB, but at most five. With 96 MB for the app
  that makes four. A photo larger than the share uploads alone.
- **Reading:** a photo is read once, for both its fingerprint and the upload. It is read again only
  after **Retry** or **Upload anyway**, if an identical photo before it could not be uploaded, if the
  other app told a wrong size, or if there was too little memory for it.
- **Progress:** the list of albums and the page of every album show it. The total size appears only
  if the size of every photo is known. HEIC photos upload one after another and are often left over
  at the end, so the time remaining is estimated for them separately. **Show files** lists every
  photo, failed ones first, and **Retry** sends one or all of them again.
- **Duplicates:** there is one question for all finished selections of an album. It opens by itself
  only on the page of that album; everywhere else **Review duplicates** opens it.
- **Afterwards:** the open album and the list of albums are loaded again once for each selection,
  not after every photo.
- **App not on the screen:** a few seconds after another app is opened or the screen turns off,
  Android 15 and later cut the app's connections. Older versions do so later, for example when the
  phone saves power because nobody uses it. The uploads then wait and go on by themselves when
  the app is back. No photo fails because of it, and it doesn't use up a retry. The system file
  picker has the same effect, but the photo picker doesn't.

Every photo keeps its batch and file index, so a retry never adds it twice. Corrupt, unsupported and
permission-denied files are not retried automatically. Signing out, switching accounts or losing
application access clears the queue. Restarting the process loses pending selections; select those
files again.

**Outstanding device/development gates:** real-phone Google/Microsoft sign-in
and session restore, picker GPS preservation, and an original HEIC upload compared
with the web gallery must still be confirmed by the maintainer. Check that the
deployed development API includes #77 before this comparison. Inspect WebP
thumbnail/preview orientation and color, capture date, camera and permitted GPS,
and compare the downloaded original bytes with the selected source. Emulator
and unit tests do not establish these real-phone/provider checks.

#### Automatic signed Android releases

Production release variants are disabled unless Gradle receives
`-PenableProductionRelease=true`. Even with that flag, the build requires all
four explicit environment settings, with no `.env.local` or development fallback:

| Setting | Value |
|---|---|
| `GALLEB_RELEASE_CLERK_PUBLISHABLE_KEY` | Production public key starting `pk_live_`; never a Clerk secret |
| `GALLEB_RELEASE_API_ORIGIN` | Approved production HTTPS API origin, without a path |
| `GALLEB_RELEASE_VERSION_CODE` | Integer at least 2, greater than every previously installed release |
| `GALLEB_RELEASE_VERSION_NAME` | Version in `x.y.z` form |

Run `gradlew.bat -PenableProductionRelease=true :app:assembleRelease :app:lintRelease`
in `android/` (or `bash gradlew` on Linux). This produces an **unsigned** APK,
not an approved production release. Debug builds still reject production keys
and retain their development settings even when release preparation is enabled.
The permanent package remains `online.iric.galleb`.

The **Android signed APK** Actions workflow automatically builds, tests, signs
and publishes a stable GitHub Release when changes to `android/`, `recognition/`, `public/demo/`,
`public/third-party-notices.txt`, either Android release/publication workflow, the update
metadata generator or their tests reach `main`. Other web-only and documentation-only
changes do not trigger it. A manual run on `main` is also available for recovery.
There are no version inputs, per-run approval inputs or pull-request triggers.

The maintainer approved unattended production signing and release publication
after installing the first production APK. The `android-release` GitHub environment
has no required reviewers, no administrator bypass, and a custom main-only branch
policy. Retain the main-only restriction: naming an environment alone does **not**
configure it. Do not enable signing from PRs, feature branches or tags.
Its public `GALLEB_RELEASE_API_ORIGIN` is
`https://func-galleb-prod.azurewebsites.net` (health checked during setup);
the production publishable key comes from the repository's existing
`CLERK_PRODUCTION_PUBLISHABLE_KEY` variable. The signing key and four signing
secrets are configured. Production Clerk registration, Native API enablement and
backend native authentication remain operator responsibilities; the workflow
never changes live Clerk/Azure settings.

Versions come from this workflow's monotonically increasing GitHub run number:
`versionCode = run_number + 1`, `versionName = 0.1.(run_number - 1)`. Run 1 shipped
`0.1.0` with code 2; run 2 ships `0.1.1` with code 3. Retries reuse their version,
and failed or skipped runs can leave gaps. Preserve this workflow's identity and
counter; changing the `0.1` release series or resetting the counter requires
updating the allocation rule to keep codes above every installed release.

The entire workflow is serialized without cancelling an active release. GitHub
can replace older pending runs with a newer pending push. Before signing, the
workflow rejects an existing or newer Android release, including a draft; an
out-of-order run cannot publish a downgrade. API failures stop the build instead
of falling back to an assumed version.

After unit tests, lint, signing and artifact upload succeed, a separate job
creates `Galleb Android x.y.z`, tagged `android-vx.y.z-<versionCode>` at the exact
built commit, and attaches `galleb-release.apk` and `galleb-update.json`. The shared
metadata generator derives the version, size and SHA-256 from the actual APK.
It stages the release as a draft while uploading,
then publishes it as the latest stable release only after upload succeeds.
Download the APK from **Releases**; `galleb-signed-apk` also remains in the run's
**Artifacts** for 14 days. Only the final job has repository-content write
permission, and it has no signing credentials.

Existing tags, releases and assets are never overwritten. If a failed publication
leaves a draft, inspect it and start a new manual workflow run for a new version;
do not rerun an already published version. Failed build, tests or signing never
publishes a release, and a failed release upload cannot publish an empty release.

Signing occurs only in the trusted main-only workflow step using the existing
`ANDROID_RELEASE_KEYSTORE_BASE` (base64 keystore), `ANDROID_RELEASE_STORE_PASSWORD`,
`ANDROID_RELEASE_KEY_ALIAS` and `ANDROID_RELEASE_KEY_PASSWORD` Actions secrets.
Unsigned build steps and PR jobs receive none of them. The workflow decodes the
keystore only into a restrictive runner-temporary file, zipaligns/signs/verifies
the APK with Android build tools, removes transient files even on failure, and
uploads only the signed APK as a short-lived workflow artifact. Never place a
keystore, passwords or signing backup in Git, logs, or artifacts.

Install the approved signed APK with `adb install -r <signed-apk-path>` or open
it on the phone. A debug-signed installation must first be uninstalled because
its certificate differs. Future signed updates require the same permanent key
and a greater version code, so release updates can be installed without
uninstalling or clearing the session. Automated builds do not replace device
checks of provider sign-in, session restoration, signed updates or media uploads.

#### Checking for and publishing Android updates

Signed release builds have **Profile -> App updates -> Check for updates**.
Checks are manual: opening the app or Profile does not contact the update server.
The app compares Android version codes, not version-name text, and offers only
a strictly newer release. **Update** asks for confirmation before downloading,
shows progress and supports cancellation. It verifies the published SHA-256 and
byte count, APK package/version, minimum Android version and the installed app's
signing certificate before opening Android's installer. A corrupt, incompatible
or differently signed APK is never offered to the installer.

On the first update Android may require **Allow from this source** for Galleb.
Use **Open Android Settings**, grant it, return and tap **Install update**.
Returning from Settings never starts installation automatically. Android always
requires its own installation confirmation; this is not silent auto-update.
An in-place update preserves local app data. Debug builds display their installed
version and explain that production updates are unavailable: a debug installation
must be replaced with an approved permanent-key-signed APK once.

The public download channel is this repository's **latest non-prerelease GitHub
Release**. Reserve that latest-release designation for Android updates. Each
release is tagged `android-v<versionName>-<versionCode>` and contains exactly these
update assets:

| Asset | Purpose |
|---|---|
| `galleb-release.apk` | Approved APK already signed with the permanent key |
| `galleb-update.json` | `versionCode`, `versionName`, `downloadUrl`, `size` (bytes), `sha256` (lowercase hex) |

The app reads
`https://github.com/iricigor/MPGA2/releases/latest/download/galleb-update.json`
without GitHub credentials or gallery/Clerk tokens. Metadata is bounded to 16 KiB;
the APK is bounded to 256 MiB and its URL must match the corresponding official
tag and filename in this repository. Downloads follow HTTPS redirects for GitHub's
asset hosting, never an HTTPS-to-HTTP downgrade. An unpublished update is
distinguished from network failures and an already-current installation.

The **Android signed APK** workflow automatically publishes both assets as
described above. Its metadata uses this exact download URL format, and publication
checks the APK's version against the version allocated before building. For the
first update-capable version, install the APK manually; an older app without the
update screen cannot discover it.

The separate **Publish Android update** workflow remains available for eligible
historical signed artifacts that have not already been published. Run it manually
on `main`, supply a successful signed workflow run ID while its artifact is still
available, and explicitly approve publication. It accepts successful main push
or manual runs of `android-release.yml` from this repository, verifies the APK
signature and production package, and generates metadata from the actual APK.
It rejects codes not greater than every already published stable Android release.
Manual and automatic publication share the same concurrency group so they cannot
race to replace the public update channel. Both assets upload to a draft before
publication; a failure can leave a draft for inspection, not a partially uploaded
public update.

Published APKs are durable public release assets rather than expiring Actions
artifacts. Do not edit an existing release's APK, metadata or tag; publish a
higher-code release instead. The workflow never changes production auth settings
and does not expose signing secrets to the publication job. Android-related merges
to `main` publish automatically; manual publication retains its explicit approval
input. Preserve the environment's main-only and no-administrator-bypass settings;
per-release reviewer approval is intentionally disabled for automation.

Update APKs are stored only under the app's private cache and shared with the
installer via a read-granted content URI, never a public storage path. Failed or
cancelled downloads are removed; cached APKs older than one day are pruned on the
next download. Cache clearing or process death can require checking/downloading
again. Real-device checks must cover installation permission grant/denial,
installer cancellation, offline/retry, and same-key upgrade with data/session
retention. Automated tests do not establish these device/provider checks.

## Production authentication deployment

| Use | `VITE_CLERK_ENVIRONMENT` | GitHub repository variable |
|---|---|---|
| Localhost | `development` | None; public defaults in Vite config |
| PR preview build | `development` | `CLERK_DEVELOPMENT_PUBLISHABLE_KEY` (`pk_test_...`) |
| Production build on `main` | `production` | `CLERK_PRODUCTION_PUBLISHABLE_KEY` (`pk_live_...`) |

1. Open [Clerk Dashboard](https://dashboard.clerk.com), select **PhotoGalleryApp**,
   then **Production -> API keys**. Copy the public publishable key, not a secret
   key. Verify the configured production domain and provider connections.
2. In GitHub **Settings -> Secrets and variables -> Actions -> Variables**,
   set `CLERK_PRODUCTION_PUBLISHABLE_KEY` to that `pk_live_...` value.
   Set `CLERK_DEVELOPMENT_PUBLISHABLE_KEY` from **PhotoGalleryApp ->
   Development -> API keys** to its `pk_test_...` value. Provider client secrets
   remain only in Clerk. The gallery API separately needs the matching server-side
   Clerk secret/JWT configuration described above; never use a secret as a Vite key.
3. Keep the public development defaults in `vite.config.ts` and
   `android/app/build.gradle.kts` aligned with the development variables.
   Earlier builds used **My Application** development instead:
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

These are one-time operator steps, not prerequisites for each checkout.
Use the production deployment section for the live environment.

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
3. Enable **Microsoft** for all users. Shared Clerk credentials require no
   Entra registration. If returning testers repeatedly see the same permission
   request, follow the [optional Development Microsoft setup](docs/OAUTH-MAINTENANCE.md#development-microsoft-consent).
   Keep any existing custom credentials in place when setting up a new checkout.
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
3. Only this browser publishable key is public. Never commit a Clerk secret key.

### Step 5 — Optionally override local defaults

1. In the repository root, copy the example file:

   ```sh
   cp .env.local.example .env.local
   ```

2. Open `.env.local` and uncomment and replace the key if needed:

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
   Value: your `pk_test_…` key (same value as the localhost default).
4. Click **Add variable**.

**Expected result:** the next PR-preview workflow build succeeds
and the deployed site accepts sign-in.

> **Note:** This is a **repository variable** (`vars.`), not a secret.
> Variables are visible in workflow logs.  Because the publishable key is
> browser-public by design this is acceptable.  Do not store the Clerk secret
> key (if you ever have one) as a variable.

### Interactive verification checklist (user-owned)

After completing steps 1–6, perform these checks and report results.

- [ ] Google sign-in on localhost: first sign-up, check that the gallery opens
  directly, reload to verify session restoration, then log out.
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
| "VITE_CLERK_PUBLISHABLE_KEY is missing" | Empty override or missing build variable | Remove the empty local override or configure the build variable |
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
| Push to `main` | Website: `index.html`, `assets/**`, `public/**`, `src/**`, `package.json`, `package-lock.json`, `tsconfig.json`, `vite.config.ts` | Production website deployment |
| Push to `main` | `api/**` | Publish Functions without provisioning or seeding |
| Push to `main` | `infra/**` or `.github/workflows/**` | Full deployment: provision and seed, then deploy both apps |
| PR opened / reopened / synchronised targeting `main` (same-repo only) | Website paths or the site workflow file | Ephemeral preview deployment |
| PR closed targeting `main` (same-repo only) | Website paths or the site workflow file | Preview environment removed |

Website and API rules are cumulative. When both change, the website build runs
alongside the API deployment. The site publishes the resulting artifact only
after the API passes its health and anonymous-access checks. Website-only
deployments check the existing API instead.

Production runs are serialized. Each push is compared with the previous completed production run's commit. If that
run failed or was cancelled, everything is deployed because it may have applied
only some of its changes. A missing or unusable baseline, re-running the entire
workflow, or a manual run also triggers a full deployment. The
**Detect production changes** job summary shows each decision.
Changes only to documentation, the Android app or developer tooling (e.g. `README.md`, `android/`, `.vscode/`) do not trigger a build or deployment.

### PR preview lifecycle

When a same-repository pull request targeting `main` changes a website file or the site workflow:

1. A new ephemeral Azure Static Web Apps staging environment is created and a **Preview URL** comment is posted to the PR.
2. Each subsequent relevant commit updates the existing preview and edits the comment in place — no duplicate comments are created.
3. Concurrent runs for the same PR are automatically cancelled so only the newest deployment proceeds.
4. When the PR is closed (merged or abandoned) the staging environment is removed and the Preview URL comment is marked as inactive.

After a PR merges, the resulting push to `main` triggers a production deployment. If the website was deployed, a **Production URL** comment is then added to the merged PR.

> **Note (Free plan limit):** The Azure Static Web Apps Free plan supports at most **three concurrent staging environments**. If four or more PRs with active previews exist simultaneously, a fourth preview deployment may fail until another PR is closed and its preview removed.

### Fork PRs

Fork-based pull requests do not receive preview deployments. Repository secrets must not be exposed to untrusted fork code, so the preview job is skipped for any PR whose head branch originates from a fork.

### Manual production deployment

To redeploy the infrastructure, API and website from the current `main` branch without waiting for a new commit, open **Actions → 🚀 Deploy to Azure Static Web Apps → Run workflow**.

### What is deployed

The workflow type-checks with `tsc` and bundles with Vite, then deploys the complete `dist/` output; Azure's internal app build is disabled as described in the [Static Web Apps build configuration](https://learn.microsoft.com/azure/static-web-apps/build-configuration). The frontend artifact contains `index.html` and all referenced JavaScript and image assets — no source files, `node_modules`, or unrelated repository files. About 50 MB of it are the [face recognition](#face-recognition) files.

Artifact transfer and PR comments use Node.js 24 action releases. Both Azure
uploads set `INPUT_PRODUCTION_BRANCH=main` in the step environment: the tagged
Azure deployment container reads it, but its `v1` action metadata does not declare
`production_branch` as an input. This preserves production/preview selection
without an unexpected-input warning.

The separate Gallery API workflow packages the Node.js 22 runtime dependencies
and deploys to Azure Functions using OIDC. Full deployments use the Function App
origin returned by Bicep. Otherwise the workflows use the existing production
`https://<GALLERY_FUNCTION_APP>.azurewebsites.net` hostname. PR frontends use
the last manually deployed development API.
Both health polling and authenticated requests use `VITE_GALLERY_API_ORIGIN`
in cloud builds. Only `npm run dev:local` uses the Vite proxy.

The Free plan has an expected Azure hosting cost of $0, but it has no SLA and currently limits an app to 250 MB, two custom domains, and three staging environments. Evaluate the hourly billed Standard plan if you need an SLA, private endpoints, custom authentication registration, or higher limits.
