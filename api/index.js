const { app } = require("@azure/functions");
const { health } = require("./health");
const { gallery } = require("./gallery-runtime");

app.http("health", {
  methods: ["GET"],
  authLevel: "anonymous",
  route: "health",
  handler: health,
});

for (const [name, route, methods] of [
  ["albums", "albums", ["GET", "POST"]],
  ["album", "albums/{albumId}", ["GET", "PATCH"]],
  ["photos", "albums/{albumId}/{resource:regex(^photos$)}", ["GET"]],
  ["photo", "albums/{albumId}/{resource:regex(^photos$)}/{recordId}", ["GET"]],
  ["users", "albums/{albumId}/{resource:regex(^users$)}", ["GET", "POST"]],
  ["membership", "albums/{albumId}/{resource:regex(^users$)}/{recordId}", ["PATCH", "DELETE"]],
]) {
  app.http(name, { route, methods, authLevel: "anonymous", handler: gallery });
}
