/**
 * Usage analytics for a launch: an error is told by kind, built-in type and a fingerprint of where
 * it was thrown (never its message or the folders it ran from), long tasks are summed, the
 * bootstrap's first answer and its Retries are timed from the clock given, and an update is
 * followed from ready to Relaunch.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PostHog } from "posthog-js";
import { createStore } from "zustand/vanilla";
import { RestartAnswer, UpdateAction, UpdateCheckStatus } from "../../src/shared/app-update.ts";
import { UiEvent } from "../../src/shared/ui-events.ts";
import { startAnalytics } from "../../src/renderer/analytics/client.ts";
import { AnalyticsEvent } from "../../src/renderer/analytics/events.ts";
import {
  appErrorProperties,
  appReadyProperties,
  type BootstrapWatch,
  bootstrapStep,
  CHECK_CALL_FAILED,
  createLaunchObservers,
  ErrorKind,
  errorType,
  batchAdded,
  fingerprint,
  frameAdded,
  hiddenAdded,
  hiddenBegan,
  hiddenEnded,
  longTaskAdded,
  NO_STALLS,
  NOT_HIDDEN,
  reportError,
  reportFirstScreen,
  RestartOutcome,
  stackFrames,
  stallAdded,
  stallSummary,
  trackedRestart,
  updateCheckProperties,
  UpdateSurface,
} from "../../src/renderer/analytics/events/launch.ts";
import { CountBucket } from "../../src/renderer/analytics/properties.ts";
import { afterTask, heapNow, type LongFrame, readLongFrame } from "../../src/renderer/analytics/stall-frames.ts";
import { SessionStatus } from "../../src/renderer/state/session.ts";
import type { Studio } from "../../src/renderer/state/studio.ts";
import { createToastsStore } from "../../src/renderer/state/toasts.ts";

/** A V8 stack as the renderer throws it, from an app installed in `home`. */
const stack = (home: string, message: string): string =>
  [
    `TypeError: ${message}`,
    `    at readGame (file://${home}/Applications/Genex.app/Contents/Resources/app.asar/dist/renderer/index.js:120:33)`,
    `    at file://${home}/Applications/Genex.app/Contents/Resources/app.asar/dist/renderer/index.js:88:7`,
    "    at async Promise.all (index 0)",
    `    at load (file://${home}/Applications/Genex.app/Contents/Resources/app.asar/dist/renderer/chunk-ab12.js?v=3:4:1)`,
    `    at C:\\Users\\bob\\AppData\\Local\\Genex\\renderer\\index.js:9:9`,
    "    at sixth (index.js:1:1)",
  ].join("\n");

const SECRET_MESSAGE = "Cannot read /Users/alice/Games/Alice's Dungeon/game.json";

/** One recorder in place of PostHog's for the file: every event captured. */
const captured: Array<{ event: string; properties: Record<string, unknown> }> = [];
const posthog = {
  init: () => undefined,
  has_opted_out_capturing: () => false,
  opt_in_capturing: () => undefined,
  register: () => undefined,
  stopSessionRecording: () => undefined,
  capture: (event: string, properties: Record<string, unknown>) => captured.push({ event, properties }),
} as unknown as PostHog;
async function recorder(): Promise<typeof captured> {
  await startAnalytics({ key: "phc_test", host: "https://eu.i.posthog.com" }, { replay: false }, async () => ({
    posthog,
  }));
  captured.length = 0;
  return captured;
}

describe("errors", () => {
  it("names only JavaScript's own error types", () => {
    assert.equal(errorType(new TypeError("x")), "TypeError");
    assert.equal(errorType(new RangeError("x")), "RangeError");
    assert.equal(errorType({ name: "AbortError" }), "AbortError");
    class SecretThing extends Error {
      override name = "AliceDungeonError";
    }
    assert.equal(errorType(new SecretThing()), "other");
    assert.equal(errorType("a string"), "other");
    assert.equal(errorType(null), "other");
  });

  it("keeps the top five frames' file names and positions, never the message or the folders", () => {
    const frames = stackFrames(stack("/Users/alice", SECRET_MESSAGE));
    assert.deepEqual(frames, [
      "at readGame (index.js:120:33)",
      "at index.js:88:7",
      "at async Promise.all (index 0)",
      "at load (chunk-ab12.js:4:1)",
      "at index.js:9:9",
    ]);
    assert.doesNotMatch(frames.join("\n"), /alice|bob|Users|file:|Dungeon/);
  });

  it("fingerprints where an error was thrown the same for everyone, and apart from elsewhere", () => {
    const alice = fingerprint(stackFrames(stack("/Users/alice", "one")));
    const bob = fingerprint(stackFrames(stack("/Users/bob", "two")));
    assert.match(alice ?? "", /^[0-9a-f]{8}$/);
    assert.equal(alice, bob, "the same code in another home folder, with other words");
    assert.notEqual(alice, fingerprint(stackFrames(stack("/Users/alice", "one").replace(":120:33", ":121:33"))));
    assert.equal(fingerprint([]), null);
  });

  it("sends kind, type and fingerprint, and a render error as fatal", () => {
    const error = new TypeError(SECRET_MESSAGE);
    error.stack = stack("/Users/alice", SECRET_MESSAGE);
    const properties = appErrorProperties(error, ErrorKind.Render);
    assert.equal(properties.process, "renderer");
    assert.equal(properties.kind, "render");
    assert.equal(properties.error_type, "TypeError");
    assert.equal(properties.fatal, true);
    assert.match(properties.fingerprint ?? "", /^[0-9a-f]{8}$/);
    assert.equal(appErrorProperties(SECRET_MESSAGE, ErrorKind.Rejection).fingerprint, null);
    assert.equal(appErrorProperties(SECRET_MESSAGE, ErrorKind.Rejection).fatal, false);
    assert.doesNotMatch(JSON.stringify(properties), /alice|Users|Dungeon|Cannot/);
  });

  it("sends one error a few times a launch, however often it is thrown", async () => {
    const sent = await recorder();
    const error = new Error(SECRET_MESSAGE);
    error.stack = stack("/Users/alice", SECRET_MESSAGE);
    for (let i = 0; i < 10; i += 1) reportError(error, ErrorKind.Uncaught);
    reportError(error, ErrorKind.Rejection);
    assert.deepEqual(
      sent.map((s) => s.properties.kind),
      ["uncaught", "uncaught", "uncaught", "rejection"],
    );
    assert.ok(sent.every((s) => s.event === AnalyticsEvent.AppErrorCaught));
    assert.doesNotMatch(JSON.stringify(sent), /alice|Users|Dungeon|Cannot/);
  });
});

const frame = (fields: Partial<LongFrame>): LongFrame => ({
  startTime: 1_000,
  duration: 0,
  styleAndLayoutStart: 0,
  ...fields,
});

describe("long tasks", () => {
  it("sums them and sends nothing when nothing was slow", () => {
    assert.equal(stallSummary(NO_STALLS, "/home"), null);
    const tally = [120.4, 610.6, 55].reduce(stallAdded, NO_STALLS);
    assert.deepEqual(stallSummary(tally, "/game/live"), {
      screen: "/game/live",
      long_tasks: 3,
      total_ms: 786,
      max_ms: 611,
      chat_log_events: null,
      held_records: null,
      worst_batch_ms: null,
      worst_batch_records: null,
      worst_frame_ms: null,
      worst_layout_ms: null,
      heap_used_mb: null,
      heap_limit_mb: null,
      hidden_ms: 0,
      hidden_long_task_ms: 0,
    });
  });
  it("says how long the open chat's log was and every record the window held, so a long Loop's stalls read against them", () => {
    const tally = stallAdded(NO_STALLS, 140);
    const summary = stallSummary(tally, "/game/builds", { chatLogEvents: 36_800, heldRecords: 151_000 });
    assert.equal(summary?.chat_log_events, 36_800);
    assert.equal(summary?.held_records, 151_000);
  });
  it("keeps the longest batch of records' work and its size, so a frozen window reads apart from a big catch-up", () => {
    const batches = [
      { ms: 12.2, records: 3 },
      { ms: 47_169.4, records: 2_400 },
      { ms: 300, records: 9_000 },
    ];
    const tally = batches.reduce(batchAdded, stallAdded(NO_STALLS, 47_169));
    const summary = stallSummary(tally, "/game/builds");
    assert.equal(summary?.worst_batch_ms, 47_169);
    assert.equal(summary?.worst_batch_records, 2_400);
  });
  it("keeps the longest frame and how much of its end was style and layout", () => {
    const frames = [
      frame({ duration: 90, styleAndLayoutStart: 1_050 }),
      frame({ startTime: 5_000, duration: 47_169.4, styleAndLayoutStart: 5_000 + 47_000 }),
      frame({ duration: 300 }),
    ];
    const summary = stallSummary(frames.reduce(frameAdded, stallAdded(NO_STALLS, 47_169)), "/game/builds");
    assert.equal(summary?.worst_frame_ms, 47_169);
    assert.equal(summary?.worst_layout_ms, 169);
    const unlaid = stallSummary(frameAdded(stallAdded(NO_STALLS, 60), frame({ duration: 60 })), "/game/live");
    assert.equal(unlaid?.worst_layout_ms, 0);
  });
  it("reads only long-animation-frame entries, as plain numbers", () => {
    assert.equal(readLongFrame({ entryType: "longtask", duration: 80 }), null);
    assert.equal(readLongFrame(null), null);
    assert.deepEqual(
      readLongFrame({ entryType: "long-animation-frame", startTime: 5, duration: 75, styleAndLayoutStart: "soon" }),
      { startTime: 5, duration: 75, styleAndLayoutStart: 0 },
    );
  });
  it("says how much memory the window's JavaScript held, where the window tells it", () => {
    const memory = { usedJSHeapSize: 1_610_612_736, jsHeapSizeLimit: 4_294_705_152 };
    assert.deepEqual(heapNow({ memory }), { usedMb: 1536, limitMb: 4096 });
    assert.equal(heapNow({}), null);
    assert.equal(heapNow({ memory: { usedJSHeapSize: 0, jsHeapSizeLimit: 0 } }), null);
    const summary = stallSummary(stallAdded(NO_STALLS, 60), "/game/builds", { heap: heapNow({ memory }) });
    assert.equal(summary?.heap_used_mb, 1536);
    assert.equal(summary?.heap_limit_mb, 4096);
  });
  it("adds up the time the window spent hidden, so a window behind another app reads apart", () => {
    const tally = [1_200.4, 30_000, -5].reduce(hiddenAdded, stallAdded(NO_STALLS, 60));
    assert.equal(stallSummary(tally, "/game/builds")?.hidden_ms, 31_200);
  });
  it("keeps a task that began while the window was hidden out of the stalls: the computer slept or napped", () => {
    // Field case (Mac 0.2.11, 2026-11-30): one 'long task' of 667 s on /game/builds in a window
    // hidden 3,452 s of the 57 minutes since its last summary; seven such tasks in 30 days made up
    // half of all the stall time reported.
    const hidden = hiddenEnded(hiddenBegan(NOT_HIDDEN, 10_000), 690_000);
    const stillHidden = hiddenBegan(hidden, 900_000);
    const tasks = [
      { startTime: 12_000, duration: 667_079 },
      { startTime: 700_000, duration: 120 },
      { startTime: 905_000, duration: 4_000 },
    ];
    const tally = tasks.reduce((sum, task) => longTaskAdded(sum, task, stillHidden), NO_STALLS);
    const summary = stallSummary(tally, "/game/builds");
    assert.equal(summary?.long_tasks, 1);
    assert.equal(summary?.max_ms, 120);
    assert.equal(summary?.total_ms, 120);
    assert.equal(summary?.hidden_long_task_ms, 671_079);
  });
  it("still sends a summary that holds only tasks of a hidden window, with no stalls in it", () => {
    const hidden = hiddenBegan(NOT_HIDDEN, 0);
    const summary = stallSummary(longTaskAdded(NO_STALLS, { startTime: 5, duration: 570_555 }, hidden), "/game/live");
    assert.equal(summary?.long_tasks, 0);
    assert.equal(summary?.max_ms, 0);
    assert.equal(summary?.hidden_long_task_ms, 570_555);
  });
  it("times a batch's work to the end of its task: what its microtasks queued counts", async () => {
    const order: string[] = [];
    const done = new Promise<void>((resolve) =>
      afterTask(() => {
        order.push("after");
        resolve();
      }),
    );
    queueMicrotask(() => order.push("microtask"));
    await done;
    assert.deepEqual(order, ["microtask", "after"]);
  });
});

describe("the launch's measures", () => {
  const watch = (status: SessionStatus): BootstrapWatch => ({
    status,
    startedAt: 1_000,
    answered: false,
    attempts: 0,
    retryingSince: null,
  });

  it("times the bootstrap's first answer once", () => {
    const answered = bootstrapStep(watch(SessionStatus.Loading), SessionStatus.Ready, 3_500);
    assert.equal(answered.answeredMs, 2_500);
    assert.equal(answered.retried, null);
    const later = bootstrapStep(answered.watch, SessionStatus.Loading, 9_000);
    assert.equal(bootstrapStep(later.watch, SessionStatus.Ready, 9_500).answeredMs, null);
  });

  it("times each Retry after a failure, by its number in the launch", () => {
    const failed = bootstrapStep(watch(SessionStatus.Loading), SessionStatus.Failed, 2_000);
    assert.equal(failed.answeredMs, 1_000);
    const retrying = bootstrapStep(failed.watch, SessionStatus.Loading, 5_000);
    const again = bootstrapStep(retrying.watch, SessionStatus.Failed, 6_000);
    assert.deepEqual(again.retried, { attempt: 1, succeeded: false, elapsed_ms: 1_000 });
    const second = bootstrapStep(again.watch, SessionStatus.Loading, 7_000);
    const ok = bootstrapStep(second.watch, SessionStatus.Ready, 7_250);
    assert.deepEqual(ok.retried, { attempt: 2, succeeded: true, elapsed_ms: 250 });
  });

  it("measures the first screen from what the stores hold", () => {
    const state = { status: SessionStatus.Ready, welcoming: true, firstLaunch: false, games: 4, enginesReady: 2 };
    assert.deepEqual(appReadyProperties(state, 1834.6, 900), {
      window_to_first_screen_ms: 1835,
      bootstrap_ms: 900,
      bootstrap_failed: false,
      first_launch: true,
      games_bucket: CountBucket.Few,
      engines_ready_count: 2,
    });
  });

  it("sends the first screen once a launch", async () => {
    const sent = await recorder();
    const app = {
      session: createStore(() => ({ status: SessionStatus.Ready, welcoming: false, firstLaunch: false })),
      library: createStore(() => ({ games: [{}, {}] })),
      engines: createStore(() => ({ list: [{ status: { code: "ready" } }, { status: { code: "needs_login" } }] })),
    } as unknown as Studio;
    reportFirstScreen(app, 1_200);
    reportFirstScreen(app, 5_000);
    assert.deepEqual(
      sent.map((s) => [s.event, s.properties.window_to_first_screen_ms, s.properties.engines_ready_count]),
      [[AnalyticsEvent.AppReadyMeasured, 1_200, 1]],
    );
  });
});

describe("updates", () => {
  it("reads a check's status, or that the call failed", () => {
    assert.deepEqual(updateCheckProperties({ status: UpdateCheckStatus.Current }, 812.2), {
      status: "current",
      duration_ms: 812,
    });
    assert.equal(updateCheckProperties(null, 5).status, CHECK_CALL_FAILED);
  });

  it("follows an update from ready, announced or found at the bootstrap, to Relaunch", async () => {
    const sent = await recorder();
    let now = 10_000;
    const clock = () => now;
    const later: Array<() => void> = [];
    const observers = createLaunchObservers(clock, (run) => later.push(run));
    const update = createStore<{ ready: { version: string | null; action: UpdateAction } | null }>(() => ({
      ready: null,
    }));
    const session = createStore(() => ({ status: SessionStatus.Ready }));
    const toasts = createToastsStore(() => undefined);
    const stop = observers.start?.({ update, session, toasts } as unknown as Studio);

    // Found by the bootstrap: the store moves, and nothing announces it.
    update.setState({ ready: { version: "0.2.0", action: UpdateAction.Restart } });
    for (const run of later.splice(0)) run();
    // Announced by main: the store moves first, then the event is heard.
    const announced = { version: "0.3.0", action: UpdateAction.Download };
    update.setState({ ready: announced });
    observers.ui?.({ type: UiEvent.UpdateReady, payload: announced });
    for (const run of later.splice(0)) run();
    stop?.();

    now = 70_000;
    assert.equal(await trackedRestart(UpdateSurface.About, async () => RestartAnswer.Declined, clock), false);
    await assert.rejects(trackedRestart(UpdateSurface.Sidebar, async () => Promise.reject(new Error("x")), clock));
    assert.deepEqual(
      sent.map((s) => [s.event, s.properties]),
      [
        [AnalyticsEvent.UpdateReady, { action: "restart", at_bootstrap: true }],
        [AnalyticsEvent.UpdateReady, { action: "download", at_bootstrap: false }],
        [
          AnalyticsEvent.UpdateRestartPressed,
          { surface: "about", outcome: RestartOutcome.Declined, waited_ms: 60_000 },
        ],
        [
          AnalyticsEvent.UpdateRestartPressed,
          { surface: "sidebar", outcome: RestartOutcome.Failed, waited_ms: 60_000 },
        ],
      ],
    );
  });
});
