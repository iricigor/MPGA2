import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

let server: ViteDevServer;
let origin: string;

test.beforeAll(async () => {
  server = await createServer({
    configFile: false,
    define: { "import.meta.env.VITE_CLERK_PUBLISHABLE_KEY": '""' },
    root: fileURLToPath(new URL("..", import.meta.url)),
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0 },
  });
  await server.listen();
  origin = server.resolvedUrls!.local[0];
});
test.afterAll(() => server.close());

const viewer = (page: Page) => page.locator("dialog.viewer");
const field = (page: Page) => page.getByLabel("Add a comment");
const comments = (page: Page) => page.locator(".comment-text");
const openAlbum = (page: Page, title: string) => page.locator(".gallery-content").getByRole("button", { name: title }).click();

async function openDemo(page: Page) {
  await page.goto(origin);
  await page.locator("#demo-login").click();
  await openAlbum(page, "Sample weekend");
}

test("in the demo, reactions and comments work with the keyboard alone", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const calls: string[] = [];
  page.on("request", (request) => { if (request.url().includes("/api/albums")) calls.push(request.url()); });
  await openDemo(page);
  const hills = page.getByRole("button", { name: "Morning hills.svg" });
  await expect(hills).toHaveAccessibleName(/2 reactions, 2 comments$/);
  await expect(page.getByRole("button", { name: "Old postcard.svg" }).locator(".photo-counts")).toHaveCount(0);
  await hills.focus();
  await page.keyboard.press("Enter");

  const reactions = page.getByRole("group", { name: "Your reaction" });
  const celebrate = reactions.getByRole("button", { name: "Celebrate" });
  const like = reactions.getByRole("button", { name: "Like" });
  await expect(celebrate).toHaveAccessibleName("Celebrate, 1 person");
  await celebrate.focus();
  await page.keyboard.press("Space");
  await expect(celebrate).toHaveAccessibleName("Celebrate, 2 people");
  await expect(celebrate).toHaveAttribute("aria-pressed", "true");
  await like.focus();
  await page.keyboard.press("Space");
  await expect(like).toHaveAccessibleName("Like, 2 people");
  await expect(celebrate).toHaveAccessibleName("Celebrate, 1 person");
  await page.getByText("Who reacted").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".reactors li")).toHaveText([/Luka Sample/, /Nora Sample/, /You/]);
  await like.focus();
  await page.keyboard.press("Space");
  await expect(like).toHaveAccessibleName("Like, 1 person");

  await field(page).focus();
  await page.keyboard.type("<b>Lovely</b>");
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator(".viewer-caption")).toContainText("Morning hills.svg");
  // Escape leaves the field, not the viewer, and the text waits.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "Comments" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(field(page)).toHaveValue("");
  await page.keyboard.press("ArrowLeft");
  await expect(field(page)).toHaveValue("<b>Lovely</b>");
  await field(page).focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(comments(page)).toHaveText([/six o'clock/, /asleep/, "<b>Lovely</b>"]);
  await expect(field(page)).toHaveValue("");
  await expect(field(page)).toBeFocused();

  await expect(page.getByRole("button", { name: /^Edit .*comment/ })).toHaveCount(1);
  await page.getByRole("button", { name: "Edit your comment" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Edit comment")).toBeFocused();
  await page.keyboard.type("!");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(comments(page).last()).toHaveText("<b>Lovely</b>!");
  await expect(page.locator(".comments li").last()).toContainText("Edited");
  await expect(page.getByRole("button", { name: "Edit your comment" })).toBeFocused();

  // An Admin may delete what others wrote.
  await page.getByRole("button", { name: "Delete the comment by Luka Sample" }).focus();
  await page.keyboard.press("Enter");
  const confirmation = page.getByRole("dialog", { name: "Delete comment?" });
  await expect(confirmation.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(comments(page)).toHaveText([/asleep/, "<b>Lovely</b>!"]);
  await expect(page.getByRole("heading", { name: "Comments" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(viewer(page)).toHaveCount(0);
  await expect(hills).toHaveAccessibleName(/2 reactions, 2 comments$/);
  expect(calls).toEqual([]);
});

test("on a phone, the open keyboard leaves the comment field and its button in view", async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 360, height: 740 } });
  const page = await context.newPage();
  await openDemo(page);
  await page.getByRole("button", { name: "Morning hills.svg" }).tap();
  await expect(page.locator(".photo-responses")).toBeHidden();
  await page.getByRole("button", { name: "Info" }).tap();
  await field(page).tap();
  await page.setViewportSize({ width: 360, height: 400 });
  const post = page.getByRole("button", { name: "Post", exact: true });
  await page.keyboard.type("From the phone");
  await expect(field(page)).toBeInViewport({ ratio: 1 });
  await expect(post).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".viewer-bar")).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "Next photo" })).toBeHidden();
  await post.tap();
  await expect(comments(page).last()).toHaveText("From the phone");
  await expect(field(page)).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  await context.close();
});

type Person = { id: string; name: string };
type Comment = { id: string; text: string; createdAt: string; editedAt: string; by: Person };

/** A small service for one photo, shared by everybody who opens it. */
function createService(pageSize = 25) {
  const comments: Comment[] = [];
  const reactions = new Map<string, { reaction: string; by: Person }>();
  const requests = new Set<string>();
  const album = { id: "one", title: "Trip", description: "", location: "", date: "", role: "Reader", photoCount: 1,
    coverPhotoId: "a", etag: "v1", responses: { reactions: ["❤️", "🎉"], commentLength: 1000 } as object | undefined };
  const service = { comments, album, posts: [] as string[], loseAnswer: false, refuse: "" };
  const add = (by: Person, text: string) => {
    comments.push({ id: String(comments.length + 1).padStart(3, "0"), text, createdAt: "2026-03-01T10:00:00.000Z", editedAt: "", by });
    return comments[comments.length - 1];
  };

  async function connect(page: Page, me: Person) {
    const person = (by: Person) => ({ ...by, imageUrl: "", isSelf: by.id === me.id });
    const dto = ({ by, ...comment }: Comment) => ({ ...comment, author: person(by), canEdit: by.id === me.id, canDelete: by.id === me.id });
    await page.route("**/api/albums**", async (route) => {
      const url = new URL(route.request().url());
      const method = route.request().method();
      const json = (value: unknown, status = 200) => route.fulfill({ status, json: value });
      if (service.refuse && method !== "GET") return json({ error: service.refuse }, 503);
      if (url.pathname.includes("/reactions/")) {
        if (method === "PUT") reactions.set(me.id, { reaction: route.request().postDataJSON().reaction, by: me });
        if (method === "DELETE") reactions.delete(me.id);
        return json({ mine: reactions.get(me.id)?.reaction ?? null,
          items: [...reactions.values()].map(({ reaction, by }) => ({ reaction, person: person(by) })) });
      }
      if (url.pathname.includes("/comments/")) {
        if (method === "GET") {
          const rest = comments.filter(({ id }) => id > (url.searchParams.get("cursor") ?? ""));
          const items = rest.slice(0, pageSize);
          return json({ items: items.map(dto), cursor: rest.length > items.length ? items[items.length - 1].id : null });
        }
        const { text, requestId } = route.request().postDataJSON();
        service.posts.push(requestId);
        const comment = requests.has(requestId) ? comments[comments.length - 1] : add(me, text);
        requests.add(requestId);
        if (service.loseAnswer) {
          service.loseAnswer = false;
          return route.abort();
        }
        return json(dto(comment), 201);
      }
      if (url.pathname.endsWith("/albums")) return json({ items: [album], cursor: null, canCreate: false });
      if (url.pathname.endsWith("/users")) return json({ items: [], cursor: null });
      if (url.pathname.endsWith("/photos")) {
        return json({ items: [{ id: "a", name: "Lake.jpg", reactionCount: reactions.size, commentCount: comments.length }], cursor: null });
      }
      if (url.pathname.endsWith("/one")) return json(album);
      return json({ url: `https://test.blob.core.windows.net${url.pathname}`, expiresOn: new Date(Date.now() + 300_000) });
    });
    await page.route("https://test.blob.core.windows.net/**", (route) =>
      route.fulfill({ path: fileURLToPath(new URL("../public/favicon-16.png", import.meta.url)) }));
    await page.goto(`${origin}privacy.html`);
    // The real gallery and API client, without a live authentication service.
    await page.evaluate(async ({ id, name }) => {
      document.body.innerHTML = '<div id="api-health-position"><span id="api-health"></span></div><div id="gallery"></div>';
      const load = (path: string) => import(path);
      const [{ startGallery }, { createApiStore }] = await Promise.all([load("/src/gallery.ts"), load("/src/gallery-api.ts")]);
      const user = { id, name, email: `${id}@example.com`, role: "Reader" };
      startGallery(document.querySelector("#gallery"), user, () => {}, createApiStore(user, async () => "token"), { onDemo: () => {} });
    }, me);
    await openAlbum(page, "Trip");
  }
  return { service, connect, add };
}

const ana = { id: "ana", name: "Ana Kova" };
const bob = { id: "bob", name: "Bob Reed" };

test("two Readers see each other's responses after a refresh, and a lost answer does not post twice", async ({ page, context }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { service, connect } = createService();
  const other = await context.newPage();
  await other.setViewportSize({ width: 1280, height: 800 });
  await connect(page, ana);
  await connect(other, bob);
  for (const each of [page, other]) await each.getByAltText("Lake.jpg").click();
  await expect(other.getByText("No comments yet.")).toBeVisible();

  await page.getByRole("button", { name: "Like" }).click();
  await field(page).fill("Swim?");
  service.loseAnswer = true;
  await field(page).press("Tab");
  await page.keyboard.press("Enter");
  await expect(page.locator(".comment-form").getByRole("alert")).not.toBeEmpty();
  await expect(field(page)).toHaveValue("Swim?");
  await page.getByRole("button", { name: "Post", exact: true }).click();
  await expect(comments(page)).toHaveText(["Swim?"]);
  expect(service.posts).toHaveLength(2);
  expect(new Set(service.posts).size).toBe(1);

  // Closing and opening the information loads it again.
  await other.getByRole("button", { name: "Info" }).click();
  await other.getByRole("button", { name: "Info" }).click();
  await expect(comments(other)).toHaveText(["Swim?"]);
  await expect(other.locator(".comment-author")).toContainText("Ana Kova");
  await expect(other.locator(".comment-actions")).toHaveCount(0);
  const like = other.getByRole("button", { name: "Like, 1 person" });
  await expect(like).toHaveAttribute("aria-pressed", "false");

  // A refused reaction goes back to what is saved.
  service.refuse = "Please retry.";
  await like.click();
  await expect(other.getByText("Your reaction was not saved. Please retry.")).toBeVisible();
  await expect(like).toHaveAttribute("aria-pressed", "false");
  service.refuse = "";
  await like.click();
  await expect(other.getByRole("button", { name: "Like, 2 people" })).toHaveAttribute("aria-pressed", "true");
  await other.keyboard.press("Escape");
  await expect(other.locator(".photo-button")).toHaveAccessibleName(/2 reactions, 1 comment$/);
});

test("long comment lists load in pages, and an older service shows no responses at all", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { service, connect, add } = createService(2);
  for (const text of ["1", "2", "3"]) add(bob, text);
  await connect(page, ana);
  await page.getByAltText("Lake.jpg").click();
  await expect(comments(page)).toHaveText(["1", "2"]);
  await field(page).fill("4");
  await page.getByRole("button", { name: "Post", exact: true }).click();
  await expect(comments(page)).toHaveText(["1", "2", "4"]);
  const more = page.getByRole("button", { name: "Show more comments" });
  await more.focus();
  await page.keyboard.press("Enter");
  await expect(comments(page)).toHaveText(["1", "2", "3", "4"]);
  await expect(more).toBeHidden();
  await expect(page.locator(".comments li").nth(2)).toBeFocused();

  service.album.responses = undefined;
  await connect(page, ana);
  await page.getByAltText("Lake.jpg").click();
  await expect(page.locator(".viewer-panel")).toBeVisible();
  await expect(page.locator(".photo-responses")).toHaveCount(0);
});
