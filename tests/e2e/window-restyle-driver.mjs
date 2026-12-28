/** A composer menu opened and a letter typed in a chat: the share of the window each style pass covered. */
import { app, BrowserWindow, contentTracing } from "electron";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** One change may have Chromium style at most this share of the window's elements again in one pass. */
const WINDOW_SHARE_MAX = 0.25;
/** How long a change gets to draw before its trace is read. */
const SETTLE_MS = 700;
/** How long a button is held, as a person's click holds it. */
const HOLD_MS = 80;

const arg = (name) => process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const out = arg("restyle-out");
const main = arg("restyle-main");
const profile = path.dirname(arg("studio-dev-launch"));
const build = JSON.parse(fs.readFileSync(path.resolve(main, "../../build.json"), "utf8"));
const checks = [];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let wc;
const js = (code) => wc.executeJavaScript(code, true);
async function until(code, tries = 300) {
  for (let n = 0; n < tries; n++) {
    if (await js(code).catch(() => false)) return true;
    await wait(50);
  }
  return false;
}
function check(name, ok, detail) {
  checks.push({ name, ok: !!ok, detail });
}

const EFFORT = `[data-chat-composer] [data-promptbar] button[aria-label^="Effort"]`;
const PROMPT = `[data-chat-composer] [data-promptbar] textarea[aria-label="Prompt"]`;
const middleOf = (selector) =>
  js(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);

async function click(selector) {
  const at = await middleOf(selector);
  wc.sendInputEvent({ type: "mouseMove", ...at });
  await wait(HOLD_MS);
  wc.sendInputEvent({ type: "mouseDown", ...at, button: "left", clickCount: 1 });
  await wait(HOLD_MS);
  wc.sendInputEvent({ type: "mouseUp", ...at, button: "left", clickCount: 1 });
}

/** The elements each style pass of the studio's page covered while `change` ran, largest first. */
async function stylePasses(name, change) {
  const file = path.join(out, `${name}.trace.json`);
  await contentTracing.startRecording({ included_categories: ["devtools.timeline"] });
  await change();
  await wait(SETTLE_MS);
  await contentTracing.stopRecording(file);
  const { traceEvents } = JSON.parse(fs.readFileSync(file, "utf8"));
  const page = wc.getOSProcessId();
  return traceEvents
    .filter((event) => event.name === "UpdateLayoutTree" && event.pid === page)
    .map((event) => event.args?.elementCount ?? 0)
    .sort((a, b) => b - a);
}

await import(pathToFileURL(main).href);
async function acceptance() {
  try {
    for (let n = 0; n < 300 && !fs.existsSync(path.join(profile, "controller.json")); n++) await wait(100);
    for (let n = 0; n < 300 && !BrowserWindow.getAllWindows().length; n++) await wait(100);
    const win = BrowserWindow.getAllWindows()[0];
    wc = win.webContents;
    win.setPosition(0, 0);
    win.show();
    const up = await until(`!!document.querySelector(${JSON.stringify(EFFORT)})`, 1200);
    check("a chat's composer is on screen", up);
    if (!up) return;
    // The chat's history is still coming in: the window is counted once it holds still.
    let elements = 0;
    for (let n = 0; n < 40; n++) {
      await wait(SETTLE_MS);
      const now = await js(`document.querySelectorAll('*').length`);
      if (now === elements) break;
      elements = now;
    }
    const cases = [
      ["a composer menu opens", () => click(EFFORT), `!!document.querySelector('[data-slot="popover-content"]')`],
      [
        "a letter is typed",
        async () => {
          wc.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
          wc.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
          await click(PROMPT);
          wc.sendInputEvent({ type: "char", keyCode: "w" });
        },
        `document.querySelector(${JSON.stringify(PROMPT)}).value === 'w'`,
      ],
    ];
    for (const [name, change, done] of cases) {
      const passes = await stylePasses(name.replaceAll(" ", "-"), change);
      const largest = passes[0] ?? 0;
      check(`${name}: it happened`, await js(done));
      check(
        `${name}: styles at most ${WINDOW_SHARE_MAX * 100}% of the window again in one pass`,
        largest > 0 && largest <= elements * WINDOW_SHARE_MAX,
        {
          elements,
          largest,
          passes: passes.slice(0, 8),
        },
      );
      console.log(`${name}: ${elements} elements in the window, style passes covered ${passes.slice(0, 8).join(", ")}`);
    }
  } catch (error) {
    check("window restyle completed", false, String(error.stack));
  } finally {
    fs.writeFileSync(
      path.join(out, "report.json"),
      JSON.stringify(
        {
          buildId: build.buildId,
          sourceDigest: build.sourceDigest,
          profile: path.basename(profile),
          providers: "fixture",
          platform: process.platform,
          electron: process.versions.electron,
          checks,
        },
        null,
        2,
      ),
    );
    app.quit();
  }
}
void acceptance();
