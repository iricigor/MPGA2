const { app } = require("@azure/functions");
const { health } = require("./health");
const { gallery, cleanupPhotos } = require("./gallery-runtime");
const { providerBadgeWebhook } = require("./provider-badges");
const { registerPhotoSearch } = require("./photo-search");
const { streamRequests } = require("./request-streams");

streamRequests(app);

app.http("providerBadges", {
  methods: ["POST"],
  authLevel: "anonymous",
  route: "clerk/webhook",
  handler: providerBadgeWebhook,
});

app.timer("cleanupPhotos", { schedule: "0 0 * * * *", handler: cleanupPhotos });

registerPhotoSearch(app);

app.http("health", {
  methods: ["GET"],
  authLevel: "anonymous",
  route: "health",
  handler: health,
});

for (const [name, route, methods] of [
  ["storage", "{resource:regex(^storage$)}", ["GET"]],
  ["favorites", "{resource:regex(^favorites$)}", ["GET"]],
  ["featured", "{resource:regex(^featured$)}", ["GET", "PUT", "DELETE"]],
  ["search", "{resource:regex(^search$)}", ["GET"]],
  ["searchByContent", "{resource:regex(^photo-search$)}", ["GET"]],
  ["overview", "{resource:regex(^overview$)}", ["GET", "POST"]],
  ["albums", "albums", ["GET", "POST"]],
  ["album", "albums/{albumId}", ["GET", "PATCH", "DELETE"]],
  ["albumAlias", "a/{alias}", ["GET"]],
  ["cover", "albums/{albumId}/{resource:regex(^cover$)}", ["PUT"]],
  ["coverFraming", "albums/{albumId}/{resource:regex(^cover-framing$)}", ["GET", "PUT"]],
  ["photos", "albums/{albumId}/{resource:regex(^photos$)}", ["GET", "POST", "PATCH"]],
  ["media", "albums/{albumId}/{resource:regex(^photos$)}/{recordId}/{variant}", ["GET"]],
  ["description", "albums/{albumId}/{resource:regex(^photos$)}/{recordId}/{variant:regex(^description$)}", ["PUT"]],
  ["edit", "albums/{albumId}/{resource:regex(^photos$)}/{recordId}/{variant:regex(^edit$)}", ["PUT"]],
  ["favorite", "albums/{albumId}/{resource:regex(^photos$)}/{recordId}/{variant:regex(^favorite$)}", ["PUT", "DELETE"]],
  ["photo", "albums/{albumId}/{resource:regex(^photos$)}/{recordId}", ["GET", "DELETE"]],
  ["bin", "albums/{albumId}/{resource:regex(^bin$)}", ["GET", "DELETE"]],
  ["binnedPhoto", "albums/{albumId}/{resource:regex(^bin$)}/{recordId}", ["DELETE"]],
  ["binnedPhotoAction", "albums/{albumId}/{resource:regex(^bin$)}/{recordId}/{variant}", ["GET", "POST"]],
  ["reactions", "albums/{albumId}/{resource:regex(^reactions$)}/{recordId}", ["GET", "PUT", "DELETE"]],
  ["comments", "albums/{albumId}/{resource:regex(^comments$)}/{recordId}", ["GET", "POST"]],
  ["comment", "albums/{albumId}/{resource:regex(^comments$)}/{recordId}/{variant}", ["PATCH", "DELETE"]],
  ["allPeople", "{resource:regex(^people$)}", ["GET"]],
  ["people", "albums/{albumId}/{resource:regex(^people$)}", ["GET"]],
  ["faces", "albums/{albumId}/{resource:regex(^faces$)}", ["GET"]],
  ["face", "albums/{albumId}/{resource:regex(^faces$)}/{recordId}", ["GET", "PATCH", "DELETE"]],
  ["mergeFaces", "albums/{albumId}/{resource:regex(^faces$)}/{recordId}/{variant:regex(^(merge|join|separate|different|correct)$)}", ["POST"]],
  ["faceTags", "albums/{albumId}/{resource:regex(^face-tags$)}/{recordId}", ["GET", "POST"]],
  ["faceTag", "albums/{albumId}/{resource:regex(^face-tags$)}/{recordId}/{variant}", ["PATCH", "DELETE"]],
  ["recognition", "albums/{albumId}/{resource:regex(^recognition$)}", ["GET", "PUT"]],
  ["recognitionAction", "albums/{albumId}/{resource:regex(^recognition$)}/{variant:regex(^(names|pending|rejections)$)}", ["GET", "POST"]],
  ["recognizedPhoto", "albums/{albumId}/{resource:regex(^recognition$)}/photos/{recordId}", ["PUT"]],
  ["albumPhotoSearch", "albums/{albumId}/{resource:regex(^photo-search$)}", ["GET", "PUT"]],
  ["move", "albums/{albumId}/{resource:regex(^move$)}", ["POST"]],
  ["duplicates", "albums/{albumId}/{resource:regex(^duplicates$)}", ["POST"]],
  ["photoList", "albums/{albumId}/{resource:regex(^photo-list$)}", ["GET", "POST"]],
  ["activity", "albums/{albumId}/{resource:regex(^activity$)}", ["GET", "PUT"]],
  ["users", "albums/{albumId}/{resource:regex(^users$)}", ["GET", "POST"]],
  ["membership", "albums/{albumId}/{resource:regex(^users$)}/{recordId}", ["PATCH", "DELETE"]],
]) {
  app.http(name, { route, methods, authLevel: "anonymous", handler: gallery });
}
