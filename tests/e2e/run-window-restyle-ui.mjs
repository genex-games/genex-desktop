/**
 * How much of the window Chromium styles and lays out again for one small change: an owned fixture
 * app with a chat open, where a composer menu is opened and a letter is typed while Chromium's own
 * trace counts the elements each style pass covered. A rule that asks a whole screen about its
 * insides (`.studio-shell:has(…)`) had every element styled again for each of them. Then a word
 * changes in a long message: a workspace row sized by its content had every line of the chat and
 * stage laid out again for it. Last, an agent calls tools, and the build's commit counts say which
 * parts of the window were drawn for them.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { allocateProfile, assertStopped } from "../../scripts/studio-dev/ownership.mjs";
import { writeJson } from "../../scripts/studio-dev/files.mjs";
import { resolveElectron, fixtureElectronArgs, fixtureElectronEnv } from "../../scripts/electron-runtime.mjs";

const BUILD_TIMEOUT_MS = 600_000;
const RUN_TIMEOUT_MS = 300_000;

const root = fs.realpathSync(fileURLToPath(new URL("../..", import.meta.url)));
const id = `window-restyle-${randomUUID().slice(0, 8)}`;
const buildId = `b-${randomUUID()}`;
const owner = allocateProfile(root, id, "fixture", "chat-history");
const out = path.join(root, ".studio-dev/evidence", id);
fs.mkdirSync(out, { recursive: true });

async function run(exe, args, env, timeoutMs) {
  const child = spawn(exe, args, { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
  child.stdout.on("data", (data) => process.stdout.write(data));
  child.stderr.on("data", (data) => process.stderr.write(data));
  try {
    return await new Promise((resolve, reject) => {
      child.on("exit", resolve);
      child.on("error", reject);
    });
  } finally {
    clearTimeout(timer);
  }
}

const build = ["scripts/build.mjs", `--dev-build=${buildId}`, "--commit-counts"];
if ((await run(process.execPath, build, process.env, BUILD_TIMEOUT_MS)) !== 0)
  throw new Error("Window restyle build failed");
writeJson(path.join(owner.root, "launch.json"), { version: 1, profileId: id, ownerId: owner.ownerId, buildId });
const code = await run(
  resolveElectron(root),
  fixtureElectronArgs([
    fileURLToPath(new URL("./window-restyle-driver.mjs", import.meta.url)),
    `--studio-dev-launch=${path.join(owner.root, "launch.json")}`,
    `--restyle-main=${path.join(root, ".studio-dev/builds", buildId, "main/main.mjs")}`,
    `--restyle-out=${out}`,
  ]),
  // Real input goes to a window that is on screen.
  { ...fixtureElectronEnv(), STUDIO_FIXTURE_INTERACTIVE: "1" },
  RUN_TIMEOUT_MS,
);
const report = JSON.parse(fs.readFileSync(path.join(out, "report.json"), "utf8"));
for (const check of report.checks)
  console.log(`${check.ok ? "✔" : "✖"} ${check.name}${check.ok ? "" : ` — ${JSON.stringify(check.detail)}`}`);
console.log(path.join(out, "report.json"));
assertStopped(owner);
if (code !== 0 || report.checks.some((check) => !check.ok)) process.exitCode = 1;
