// Sets up a temporary copy of the gallery in Azure for the load test, publishes this checkout to it, and deletes it.
//   node scripts/load-test/azure.mjs create | publish | usage [since] [until] | delete
import { execFileSync } from "node:child_process";
import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { app, az, checkout, folder, group, issuer, setup, site } from "./common.mjs";

const require = createRequire(import.meta.url);
const tag = "load-test";
const keyFile = join(folder, "key.pem");
const node = (args, env = {}) => execFileSync(process.execPath, args, { cwd: checkout, stdio: "inherit", env: { ...process.env, ...env } });

/** Refuses to touch a group that this script hasn't made. */
function ownGroup() {
  if (!az("group", "exists", "--name", group)) return false;
  if (az("group", "show", "--name", group).tags?.purpose !== tag) throw new Error(`The group ${group} isn't from the load test.`);
  return true;
}

async function repeated(action, times = 30) {
  for (let left = times; ; left--) {
    try {
      return await action();
    } catch (error) {
      if (left <= 1) throw error;
      await wait(10_000);
    }
  }
}

/** The real template, with the memory of production and rights for a person instead of the workflow. */
function template() {
  let text = readFileSync(join(checkout, "infra", "gallery.bicep"), "utf8");
  for (const [before, after] of [
    ["mode == 'production' ? 4096 : 2048", "4096"],
    [/principalType: 'ServicePrincipal'(\s+principalId: deploymentPrincipalId)/, "principalType: 'User'$1"],
  ]) {
    const changed = text.replace(before, after);
    if (changed === text) throw new Error(`infra/gallery.bicep no longer contains ${before}.`);
    text = changed;
  }
  const file = join(folder, "gallery.bicep");
  writeFileSync(file, text);
  return file;
}

async function create() {
  const { name, id } = az("account", "show");
  console.log(`Setting up ${group} in the subscription ${name}.`);
  if (!ownGroup()) az("group", "create", "--name", group, "--location", "northeurope", "--tags", `purpose=${tag}`);
  if (!existsSync(keyFile)) {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    writeFileSync(keyFile, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  }
  const person = az("ad", "signed-in-user", "show").id;
  const email = "admin@load-test.invalid";
  const parameterFile = join(folder, "parameters.json");
  const { parameters } = require("../../infra/gallery-parameters.cjs");
  writeFileSync(parameterFile, JSON.stringify(parameters({
    GALLERY_ENVIRONMENT: "development", APP_NAME: app, GROUP: group, PRINCIPAL: person, ISSUER: issuer, ORIGINS: site,
    CLERK_SECRET_KEY: "sk_test_made_up_for_the_load_test", GALLERY_POLICY_APPROVED: "true", GALLERY_PHOTO_SEARCH: "true",
    GALLERY_GLOBAL_ADMIN_EMAIL: email,
  })), { mode: 0o600 });
  const deploy = (file, ...values) => az("deployment", "group", "create", "--resource-group", group,
    "--template-file", file, "--parameters", ...values).properties.outputs;
  const { storageAccount, apiOrigin } = deploy(template(), `@${parameterFile}`);
  const { modelStorageAccount } = deploy(join(checkout, "infra", "photo-search.bicep"), "mode=development");
  const names = { origin: apiOrigin.value, dataAccount: storageAccount.value, hostAccount: modelStorageAccount.value };
  writeFileSync(join(folder, "setup.json"), JSON.stringify(names, null, 2));
  console.log(names);

  az("role", "assignment", "create", "--assignee-object-id", person, "--assignee-principal-type", "User",
    "--role", "Storage Blob Data Contributor",
    "--scope", `/subscriptions/${id}/resourceGroups/${group}/providers/Microsoft.Storage/storageAccounts/${names.hostAccount}`);
  // A new role needs some minutes until it works.
  await repeated(() => node(["scripts/photo-search-models.mjs", "--upload", names.hostAccount]));
  node(["api/bootstrap.js", "--deploy"],
    { BOOTSTRAP_EMAIL: email, GALLERY_ENVIRONMENT: "development", GALLERY_STORAGE_ACCOUNT: names.dataAccount, RESET_CONFIRMATION: "" });
  await publish();
}

/** Packs the API like the deployment does, together with server.js, and waits until only this package answers. */
async function publish() {
  if (!ownGroup()) throw new Error("Run create first.");
  const { origin } = setup();
  const target = join(folder, "package");
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target);
  for (const name of readdirSync(join(checkout, "api"))) {
    if (name !== "bootstrap.js" && (/\.m?js$/.test(name) || /^package(-lock)?\.json$/.test(name))) {
      cpSync(join(checkout, "api", name), join(target, name));
    }
  }
  cpSync(join(checkout, "api", "host.photo-search.json"), join(target, "host.json"));
  // For the servers, whatever system this computer has.
  execFileSync("npm ci --omit=dev --os=linux --cpu=x64 --libc=glibc --no-audit --no-fund",
    { cwd: target, shell: true, stdio: "inherit", env: { ...process.env, ONNXRUNTIME_NODE_INSTALL: "skip" } });
  const library = join(target, "node_modules", "onnxruntime-node", "bin", "napi-v6");
  for (const other of ["darwin", "win32", join("linux", "arm64")]) rmSync(join(library, other), { recursive: true });
  const version = new Date().toISOString();
  const publicKey = createPublicKey(readFileSync(keyFile)).export({ type: "spki", format: "pem" });
  writeFileSync(join(target, "load-test.json"), JSON.stringify({ version, publicKey }));
  cpSync(join(checkout, "scripts", "load-test", "server.js"), join(target, "load-test.js"));
  writeFileSync(join(target, "index.js"), `require("./load-test");\n${readFileSync(join(target, "index.js"), "utf8")}`);
  const zip = join(folder, "package.zip");
  rmSync(zip, { force: true });
  const files = readdirSync(target);
  execFileSync(...(process.platform === "linux" ? ["zip", ["-qr", zip, ...files]] : ["tar", ["-a", "-c", "-f", zip, ...files]]), { cwd: target });
  az("functionapp", "deployment", "source", "config-zip", "--resource-group", group, "--name", app, "--src", zip);

  console.log(az("functionapp", "scale", "config", "show", "--resource-group", group, "--name", app));
  // The old servers still answer for a while.
  for (let news = 0, tries = 0; news < 20; tries++) {
    if (tries > 600) throw new Error("The new package doesn't answer.");
    const answer = await fetch(`${origin}/api/load-test`).then((response) => response.json()).catch(() => ({}));
    news = answer.version === version ? news + 1 : 0;
    await wait(1000);
  }
  const status = (await fetch(`${origin}/api/albums`)).status;
  const health = await (await fetch(`${origin}/api/health`)).text();
  if (status !== 401) throw new Error(`Expected 401 without sign-in, got ${status}.`);
  console.log(`Published ${version}. ${health}`);
}

/** Azure's own numbers for each minute, and what the computing costs before the free amount. */
function usage(since = new Date(Date.now() - 3_600_000).toISOString(), until = new Date().toISOString()) {
  const metric = (name, aggregation) => az("monitor", "metrics", "list", "--resource-group", group, "--resource", app,
    "--resource-type", "Microsoft.Web/sites", "--metric", name, "--aggregation", aggregation, "--interval", "PT1M",
    "--start-time", since, "--end-time", until).value[0].timeseries[0]?.data
    .map((point) => [point.timeStamp.slice(0, 16), point[aggregation.toLowerCase()] ?? 0]) ?? [];
  const units = metric("OnDemandFunctionExecutionUnits", "Total");
  const columns = {
    "GB-seconds": units.map(([time, value]) => [time, value / 1_024_000]),
    servers: metric("InstanceCount", "Maximum"),
    "memory MB": metric("MemoryWorkingSet", "Maximum").map(([time, value]) => [time, value / 1_048_576]),
    "processor %": metric("CpuPercentage", "Maximum"),
  };
  const rows = {};
  for (const [name, points] of Object.entries(columns)) {
    for (const [time, value] of points) (rows[time] ??= {})[name] = Math.round(value);
  }
  console.table(Object.fromEntries(Object.entries(rows).filter(([, row]) => Object.values(row).some(Boolean))));
  const seconds = units.reduce((sum, [, value]) => sum + value / 1_024_000, 0);
  console.log(`${Math.round(seconds)} GB-seconds, USD ${(seconds * 0.000026).toFixed(2)} at USD 0.000026 each.`);
}

function remove() {
  if (!ownGroup()) return console.log(`The group ${group} doesn't exist.`);
  az("group", "delete", "--name", group, "--yes");
  console.log(`The group ${group} exists: ${az("group", "exists", "--name", group)}`);
}

const [action, ...values] = process.argv.slice(2);
const actions = { create, publish, usage, delete: remove };
if (!actions[action]) throw new Error(`Use one of: ${Object.keys(actions).join(", ")}.`);
await actions[action](...values);
