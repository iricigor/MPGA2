const { spawn, execSync } = require("child_process");

const PORT = 3000;
let browserOpened = false;

function killPort(port) {
  if (process.platform !== "win32") {
    return;
  }

  try {
    const output = execSync(`netstat -ano | findstr :${port} | findstr LISTENING`, {
      encoding: "utf8",
    });

    const pids = new Set();
    for (const line of output.split("\n")) {
      const parts = line.trim().split(/\s+/);
      const pid = parts.at(-1);
      if (pid && pid !== "0") {
        pids.add(pid);
      }
    }

    for (const pid of pids) {
      try {
        execSync(`taskkill /F /PID ${pid}`, { stdio: "ignore" });
        console.log(`Stopped previous server (PID ${pid}).`);
      } catch {
        // Process may have already exited.
      }
    }
  } catch {
    // Nothing listening on this port.
  }
}

function openBrowser(url) {
  if (process.platform === "win32") {
    spawn("cmd", ["/c", "start", "", url], {
      detached: true,
      stdio: "ignore",
    }).unref();
    return;
  }

  const opener = process.platform === "darwin" ? "open" : "xdg-open";
  spawn(opener, [url], { detached: true, stdio: "ignore" }).unref();
}

function maybeOpenBrowser(text) {
  if (browserOpened || !text.includes("Accepting connections")) {
    return;
  }

  browserOpened = true;
  const url = `http://localhost:${PORT}`;
  console.log(`Opening ${url} in your default browser...`);
  openBrowser(url);
}

killPort(PORT);

console.log("Building TypeScript...");
execSync("npm run build", { stdio: "inherit" });

console.log(`Starting server on http://localhost:${PORT} ...`);
const serve = spawn(
  "npx",
  ["--yes", "serve", ".", "-l", String(PORT), "--no-port-switching", "-n"],
  {
    cwd: process.cwd(),
    shell: true,
    stdio: ["ignore", "pipe", "pipe"],
  }
);

serve.stdout.on("data", (chunk) => {
  const text = chunk.toString();
  process.stdout.write(text);
  maybeOpenBrowser(text);
});

serve.stderr.on("data", (chunk) => {
  const text = chunk.toString();
  process.stderr.write(text);
  maybeOpenBrowser(text);
});

serve.on("exit", (code) => {
  process.exit(code ?? 0);
});

process.on("SIGINT", () => serve.kill());
process.on("SIGTERM", () => serve.kill());
