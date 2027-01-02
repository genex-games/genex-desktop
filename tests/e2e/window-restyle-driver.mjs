/**
 * A composer menu opened and a letter typed in a chat: the share of the window each style pass
 * covered. Then the height of the workspace's row, and how long a word changed in a long message
 * takes to lay out. Last, which parts of the window an agent's tool calls draw again.
 */
import { app, BrowserWindow, contentTracing } from "electron";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** One change may have Chromium style at most this share of the window's elements again in one pass. */
const WINDOW_SHARE_MAX = 0.25;
/** Paragraphs in the long message, and how many times its last word changes. */
const LONG_MESSAGE_LINES = 2_000;
const WORD_CHANGES = 20;
/** How long the window is counted while an agent calls tools (`fixture:tools` goes on for longer). */
const TOOL_CALLS_MS = 5_000;
/** The fewest draws of the app in that time which say the calls' records arrived while it was counted. */
const RECORDS_MIN = 20;
/** The stage and the sidebar may draw at most this often in that time: a few for the turn itself, none for a call. */
const UNCHANGED_PART_COMMITS_MAX = 5;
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
/** The fixture's second game, whose chat has nothing running: its first is busy with a build. */
const IDLE_CHAT = `.sidebar-game-select[data-project="rewind-chat"]`;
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

/** The mean ms to lay the window out after the last word of a long message in `host` changed. */
const wordLayoutMs = (host) =>
  js(`(() => {
    const message = document.createElement('div');
    message.innerHTML = '<p>A line of a long reply, with <b>bold</b> words.</p>'.repeat(${LONG_MESSAGE_LINES});
    document.querySelector(${JSON.stringify(host)}).append(message);
    void document.body.offsetHeight;
    const from = performance.now();
    for (let n = 0; n < ${WORD_CHANGES}; n++) {
      message.lastElementChild.textContent = 'word ' + n;
      void document.body.offsetHeight;
    }
    const ms = (performance.now() - from) / ${WORD_CHANGES};
    message.remove();
    return ms;
  })()`);

/** The workspace's height and its chat column's, while something taller than the window stands in its row. */
const heightsBesideTallPart = () =>
  js(`(() => {
    const workspace = document.querySelector('.studio-workspace');
    const tall = document.createElement('div');
    tall.style.cssText = 'grid-area:1/1;height:' + workspace.offsetHeight * 3 + 'px';
    workspace.append(tall);
    const heights = { workspace: workspace.offsetHeight, chat: workspace.firstElementChild.offsetHeight };
    tall.remove();
    return heights;
  })()`);

/**
 * A row sized by its content is measured with every change in the chat or the stage, and each
 * measure lays every line of both out again. The row's height is the check; the times are for reading.
 */
async function rowKeepsItsHeight() {
  const heights = await heightsBesideTallPart();
  const layoutMs = { chat: await wordLayoutMs("[data-chat-transcript]"), outside: await wordLayoutMs("body") };
  check("the workspace's row is the window's height, whatever is in it", heights.chat === heights.workspace, {
    ...heights,
    layoutMs,
  });
  console.log(
    `a word changed in a long message: laid out in ${layoutMs.chat.toFixed(2)} ms in the chat, ${layoutMs.outside.toFixed(2)} ms outside the workspace`,
  );
}

/**
 * An agent's tool call changes its chat alone. Each one drew the stage three times and the sidebar
 * twice: what they take from the shell was made anew with every record.
 */
async function toolCallsDrawTheChatAlone() {
  await click(IDLE_CHAT);
  check("a chat with no work is open", await until(`document.querySelector(${JSON.stringify(PROMPT)})?.offsetParent`));
  await wait(SETTLE_MS);
  const thread = await js(`document.querySelector(${JSON.stringify(IDLE_CHAT)}).dataset.thread`);
  await js(`window.studio.send("fixture:tools", { thread: ${JSON.stringify(thread)}, engine: "claude-code" })`);
  await wait(2 * SETTLE_MS);
  const commits = () =>
    js(
      `Object.fromEntries(['App', 'Stage', 'Sidebar'].map((id) => [id, window.__studioPerformance[id]?.commits ?? 0]))`,
    );
  const before = await commits();
  await wait(TOOL_CALLS_MS);
  const after = await commits();
  const drawn = Object.fromEntries(Object.keys(after).map((id) => [id, after[id] - before[id]]));
  check("an agent's tool calls arrive while the window is counted", drawn.App >= RECORDS_MIN, drawn);
  for (const part of ["Stage", "Sidebar"])
    check(
      `an agent's tool calls do not draw the ${part.toLowerCase()}`,
      drawn[part] <= UNCHANGED_PART_COMMITS_MAX,
      drawn,
    );
  console.log(`commits while an agent called tools: ${JSON.stringify(drawn)}`);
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
    await rowKeepsItsHeight();
    await toolCallsDrawTheChatAlone();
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
