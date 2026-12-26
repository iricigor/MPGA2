function health() {
  return {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
    jsonBody: { status: "ok" },
  };
}

module.exports = { health };
