const { app } = require("@azure/functions");
const { health } = require("./health");

app.http("health", {
  methods: ["GET"],
  authLevel: "anonymous",
  route: "health",
  handler: health,
});
