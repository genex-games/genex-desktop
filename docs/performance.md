# Performance

How Genex's speed is defined, measured and kept. A performance change follows this page the way
a behavior change follows [verification](agent/verification.md). Numbers from a measurement go in
the PR description and `.studio-dev/evidence/`, never into this page; this page names what is
measured and how.

## Journeys

A journey starts at a person's input and ends when the result is on screen. It reports app
work apart from provider time, so a slow model never hides a slow app. Each journey has one
headline metric; everything else about it is a diagnostic.

| Journey | Starts | Ends | Headline metric | Instrumented by |
| --- | --- | --- | --- | --- |
| Launch | process start | composer accepts typing | ms, warm and first launch | `loadedAfterMs` (process start to main's code), marks `launch`, `core:<step>` per boot step, `window-created`, renderer `first-commit`, `composer-commit` |
| Open a chat | the chat's read starts, right after the sidebar click or at launch | newest page painted | ms; records read to open it | `chat-open` → `chat-paint`; where usage analytics are on, `chat_opened`'s `load_ms` (the read alone) |
| Send | Enter | first visible progress, minus the provider's first-token time | ms of app overhead | `delta` → `text-paint` (paint side only) |
| Type | keydown | composer committed | ms per key; commits per key | `keydown` → `composer-commit`, Profiler counts |
| Stream | first delta | reply finished | renderer long tasks (> 50 ms) per minute | trace `toplevel` on demand |
| Live reload | Reload | first game frame | ms | not yet |
| Live resize | window or chat-handle drag | game view matches its slot | px behind per frame | dev control `window.resize` |
| Build turn | turn starts | turn's result recorded | ms outside model time | director `hostTimings` spans, `build_observation` (not yet aggregated) |
| Scroll | a fling in a long chat | rows drawn where it lands | frames painted with a blank block, beside a GPU-heavy game | `npm run test:ui -- chat-scroll-ui` (screencast frames, CPU profile, trace) |
| Run graph | run event | graph committed | ms; commits per event | `graph-commit`, Profiler counts (`event-batch` is never emitted) |
| Play | Play pressed in the switch | the first screen's covers loaded | ms after a relaunch and switching back; covers on screen still blank in a fast scroll | trace (cover requests), dev-control snapshot `play` (cards, covers on screen shown or blank, clips) |
| Idle | nothing happening | — | CPU %, rAF/s, memory after an hour of Autopilot | trace and heap on demand |

A journey that is "not yet" instrumented gets its marks before anyone optimizes it.

## Three kinds of number

- **Counters** are deterministic: React commits per interaction, IPC calls and bytes per journey,
  event files read per prompt, git processes per turn, eager renderer bytes, rAF per idle
  second. The same input gives the same count, so a counter can be a test assertion and a budget
  that only ratchets down. A counter is kept only while it moves with wall time; one that does
  not is dropped.
- **Lab wall time** comes from owned `studio:dev` profiles with diagnostics on. Report the median
  of at least three runs on matched inputs, with build id, source digest, React flavor (owned
  builds are development React with StrictMode), Mac model and display rate. A first launch and
  a warm launch are different rows.
- **Field time** stays on the person's Mac: Studio sends no analytics ([privacy](../PRIVACY.md)).
  A launch with `--studio-diagnostics` turns the main-process recorder (marks, IPC histograms,
  event-loop delay) on in any build, including a packaged one; Settings → Copy diagnostics
  carries its snapshot. Renderer marks exist only in owned builds, and Profiler counts only in
  owned fixture builds (`--commit-counts`): development React logs every render inside a Profiler
  with a diff of its props, which took most of a live session's main thread. The owner's own long
  sessions are the field sample.

## How a performance change is made

1. Name the journey and metric. Measure the current build first, on the fixture or profile that
   shows the problem, and keep the raw evidence.
2. Make it fail first: a counter assertion, a pure test of the scheduling or caching rule, or a
   dev-control measurement that shows the cost.
3. Change one thing. Re-measure on matched inputs.
4. Check the neighbouring journeys. A change that saves work by waiting (a debounce, a settle
   delay, a lazy load on the critical path) moves cost onto a person's input; measure that
   journey too.
5. Ratchet: lower the budget or counter limit in the same PR when the win is real.
6. The PR lists before and after per metric, with identities, and names every flipped assertion.

Timing thresholds in tests stay observational unless they are generous enough never to flake;
counters carry the regression gates.

## Tools

- `npm run studio:dev -- status --profile <id>` returns `performance`: startup marks, an
  invoke/push histogram per IPC channel, renderer journey pairs and event-loop delay.
- Dev-control `diagnostics` operations: `window.resize` (stepped resize of the studio window;
  returns how far Live's view trails its slot right after each change and just before the next,
  and how long it takes to settle), `cpu.start`/`cpu.stop` (a renderer),
  `main.cpu.start`/`main.cpu.stop` (the main process), `heap`, `trace.start`/`trace.stop`
  ([field guide](STUDIO-DEVELOPER-FIELD-GUIDE.md#owned-development-sessions)). Each operation checks
  the build is current from cached file fingerprints, so it does not stall the main process it measures.
- `npm run test:ui -- chat-scroll-ui [--build owned]`: flings a long chat with real input, alone
  and beside a stand-in game that keeps the GPU busy, and counts painted frames with a blank
  block; it also keeps a CPU profile and a trace of one fling. First it pastes a long message
  into the composer and deletes it: in every frame a following chat keeps its newest line above
  the composer, and a chat the reader pressed in holds still; an empty composer is as tall as a
  wrapping placeholder needs. `STUDIO_CHAT_SCROLL_PASS=composer`
  runs only that, `game` only the flings beside the game.
- `npm run test:ui -- chat-motion-ui`: plays the production chat through a turn, many tools, a
  streamed reply, a question, a build, a message to a build's lead and sent pictures coming back
  into sight, in a short, a long and a 400-message chat, and records every frame. Besides jumps,
  pops and flashes it fails on a row or the status line drawn anew where it stood, a shimmer that
  starts its sweep over, a sent picture shown blank once loaded, the turn's work leaving the status
  line without its transcript row taking it over in place, and a long chat drawing its rows
  more often than a short one. It bundles React DOM's profiling build (production React whose
  Profiler reports), so `TranscriptRow` counts every row drawn without development React's cost.
- `npm run test:ui -- overlay-motion-ui`: opens and closes the production context and permissions
  panels, a popover, a menu, a dialog and the Publish dialog with a held click, and records every
  frame. It fails on a panel that moves or changes size while it is in the page, is taken out and
  drawn anew, shows again after it faded out, or stays in the page after its close.
- `npm run test:ui -- window-restyle-ui`: in an owned fixture chat, opens a composer menu and types a
  letter while Chromium's trace counts the elements each style pass covered. It also puts a part
  taller than the window in the workspace's row, which must keep the window's height, and prints how
  long a word changed in a long message takes to lay out in the chat and outside it. Last, an agent
  calls tools for a few seconds (`fixture:tools`), and the Profiler counts say which parts of the
  window were drawn for it.
- Fixture messages for journeys: `fixture:stream` (a short streamed reply), `fixture:stream-long`
  (about ten thousand characters of Markdown and code, streamed at a fast model's pace, in a game chat)
  and `fixture:tools` (forty tool calls one after another, each a record of its own, in a game chat).
- `dist/renderer/bundle-report.json`: eager renderer bytes against the budget in
  `scripts/renderer-build.mjs`; three.js must stay out of the eager graph. CI's own build bundles
  production React, so `renderer-build.test.ts` bundles the studio as an owned fixture build and a
  packaged build do and holds each to its budget.
- The eval ledger's `time.*` fields and `npm run eval -- compare|check` for whole-build timing
  ([evals](evals.md)).
- `scripts/bench/event-log.ts` for event-store reads at scale.

## Budgets in force

| Budget | Limit | Where |
| --- | --- | --- |
| Eager renderer bytes, release | 3,000,000 | `scripts/renderer-build.mjs` |
| Eager renderer bytes, development | 6,000,000 | `scripts/renderer-build.mjs` |
| three.js in the eager renderer graph | none | `scripts/renderer-build.mjs` |
| Production React in a packaged app | required | `tests/e2e/run-packaged-smoke.mjs` |
| Chat rows drawn again for a turn in a long chat, over a short one | 6 | `tests/e2e/run-chat-motion-ui.mjs` |
| Chat parts drawn anew in place, shimmer restarts, blank sent pictures, work lost between the status line and its row | none | `tests/e2e/run-chat-motion-ui.mjs` |
| Share of the window styled again in one pass when a composer menu opens or a letter is typed | 25% | `tests/e2e/window-restyle-driver.mjs` |
| Height the workspace's row gains from what is in it | none | `tests/e2e/window-restyle-driver.mjs` |
| Times the stage or the sidebar is drawn while an agent calls tools for five seconds | 5 each | `tests/e2e/window-restyle-driver.mjs` |
| WebGL contexts a page of model thumbnails opens | 1 | `tests/e2e/run-results-ui.mjs` |
| A panel that moves, changes size, is drawn anew or shows again after fading, while it opens and closes | none | `tests/e2e/run-overlay-motion-ui.mjs` |
| sandbox-runtime, the Agent SDK or the MCP SDK imported at the top of main | none | `scripts/main-build.mjs` |
| A language catalog inside `app.mjs` | none | `scripts/main-build.mjs` |
| Records a chat left open through a Loop leaves for its next opening to read, beside its page | 256 | `tests/conformance/chat-history.test.ts` |
| Chat typing commits | unchanged per key | `tests/e2e/run-chat-ui.mjs` |

## Rules that keep work off the critical path

- Launch opens Create's home, so what covers it later loads the first time it opens, each a chunk
  of its own outside the eager graph: Plugins, Create › Items, Play's pages and Settings.
- The chat transcript mounts rows three screens ahead both ways and keeps them four screens
  back (`chat/transcript-window.ts`): a GPU busy with Live's game draws newly mounted rows late,
  so rows mounted just in time showed as a blank block under a fast fling.
- Endless "working" animations (status shimmer, busy dots and spinners, the working node's pulse)
  run only while the window is in front and was touched in the last two minutes
  (`renderer/motion-rest.ts`); while one runs, Chromium draws every frame.
- A live home background asks for no frames while Play or Plugins covers home (`ShaderCanvas`
  `covered`): the workspace is only hidden there, which its IntersectionObserver cannot see, so it
  drew every frame unseen.
- Model thumbnails are drawn in one booth (`renderer/shared-booth.ts`): a WebGL context, the room's
  light and every shader compiled so far, closed 30 seconds after the last picture. Each card had
  opened its own, so the window froze for the same shaders once a model. The driver compiles a new
  model's shaders while the window goes on (`compileAsync`), before the picture is drawn.
- Play's covers load with their page rather than as they near the screen (a card's
  `content-visibility` hid a lazy cover until it was almost in view), the next page is read two
  screens ahead, and a cover the window has shown starts shown when Play opens again.
- A record an agent writes draws its chat and the shell above it, not the sidebar or the stage. Both are
  `memo` components, so what the shell hands them (the navigation, the dialogs) keeps its identity
  between draws, and what they read from the log or the conversations is picked in the store's selector
  (`sidebarRecords`, `stageLogOf`), which gives the same list back while nothing they show has changed.
- A size read in an effect waits for a ResizeObserver's first call instead of forcing a layout
  mid-commit.
- A style rule asks a container only about its own children (`:has(> …)`), never a whole screen
  about anything inside it: Chromium styles every element of that screen again whenever a node
  comes or goes in it, which was the whole window for each menu opened and each letter typed.
- The workspace's grid row is `minmax(0, 1fr)`, the window's height whatever is in it. An `auto` row
  is sized by its content: Chromium measured the whole chat and stage for it, so each word of a reply
  and each frame it grew laid out every line of both again, and a long reply kept the window busy
  all the while it was written. A row that holds a scroller takes its height from the window too.
- A panel is placed against the box of the button that opened it, so that button holds still while
  its panel is open: no press effect that resizes it, no boundary that changes as the panel closes.
  A closing panel keeps its faded-out state until it leaves the page (`ui/popover.tsx`).
- A dialog whose content is read first (Publish) waits a few frames for a quick read and opens once,
  at the size of what it shows, rather than on a loading shape it replaces while still fading in.
- Live's native view follows a resize in the window's own frame: main keeps the slot's right and
  bottom margins until the renderer measures again (`main/preview-anchor.ts`).
- Coding-CLI discovery reads the login shell's PATH once and asks an unchanged binary for
  `--version`/`--help` once, an answer kept across launches; sessions reuse both until Recheck.
  Concurrent ordinary readers share discovery; cancellable and forced reads keep their own work.
  Only the latest request in the current settings generation may replace its cached answer.
- The launch's bootstrap does not wait for the engine checks: it carries the engines the last
  launch checked while this launch's checks run (`main/engine-boot.ts`). That holds for the first
  launch after an update too: a kept list is taken by its fields, not by the version that wrote it
  (`main/kept-engines.ts`), so a new descriptor field gets a guard there, and one that changes
  meaning gets a new name.
- Plugin packages are inspected from directory listings, several folders at a time; event bodies
  are read through a sliding window.
- Sidebar ordering and keyboard navigation index conversation activity in one history pass;
  sort comparisons do not scan the history. Bounded event pages materialize only their selected
  references, including the placeholder rows for damaged bodies.
- A long Loop's log is mostly its builders' mirrored traces and tool traffic, each its own
  batch. The stage folds only the records it draws (`stageLogOf` in `build-progress.ts`), so a
  batch of traces leaves the arrays it reads as they were and recomputes nothing; a run summary
  whose drawn records and facts did not change keeps its revision, and the feed hands it to no
  view (`shared/run-summary-feed.ts`); the chat settles running tool rows from the ones still
  open, never every row it made (`openCalls` in `chat-entries.ts`).
- An open chat re-reads all it holds with every batch (its transcript, queue, run and work rows),
  and it held every record since it opened, so through a Loop of hours each builder trace cost
  the whole session. A chat whose reader follows its newest line keeps its newest few pages
  (`withLiveBatch` in `use-chat-history.ts`, `FOLLOWING_HOLDS`); the current-state facts keep
  what the dropped records say about now, and scrolling up pages them back as on open. It never
  keeps fewer records than it last paged in to fill its height (`followingWindow`): a Loop's
  newest pages draw a few short tool rows, and a chat that dropped them read them back after
  every batch. A chat whose reader is elsewhere (scrolled up, or clicked in it) draws no more
  once it holds as much (`drawsNoMore`): what comes is read into its current-state facts only,
  "Jump to latest" shows, and its newest page is read again when the reader comes back
  (`catchUp`). It had kept every record since, and two days of a Loop cost 150–250 ms a batch.
  Earlier pages load at most `READ_AHEAD_PAGES` in a row until the reader's own wheel, pointer
  or keys move (`readsAhead` in `chat/transcript-window.ts`): a page of a Loop's traces is a row
  or two, so the loaded top stayed within reach and one scroll read 48 pages.
- The open chat finds a rewind among only the records a batch added (`rewindScan`), not its
  whole log again. The terminal dock's handle takes its largest height from a `ResizeObserver`,
  not a layout read while drawing: the hidden dock draws again with every batch.
- The core's log redactor reads the held secrets once per appended batch (`heldRedactor` in
  `shared/redact.ts`), not once for every string: each read walked the whole environment, and a
  long Loop's builder records kept the main process busy with nothing else.
- The Builds stage reads its chat's whole log once (`watchThread` in `state/event-log.ts`). When
  it leaves a game, that log stays whole while the released logs fit `RELEASED_RECORDS_MAX`
  records, so switching between two games with long Loops does not read either from disk again.
- Concurrent run-summary readers share a matching evidence-version scan; a subsequent read
  still validates the files. Toolbar status batches run one at a time, with at most one queued
  refresh after a burst; teardown cancels timers and ignores late answers.
- Listing the library (`GameWorkspaces.list`) reads every game's folder, up to 2,000 folders
  each, and much of the host asks for it: the home screen, a chat's permissions, the harness's
  `game.list` and the folder check before every `game.read`. Callers share: while one read runs,
  everyone who asks gets the single read that starts when it ends, never the one under way (it may
  have passed the folder the caller just changed), each as a copy of its own. Eight callers at once
  read a library twice, not eight times, and listings the harness stopped waiting for no longer
  pile up behind its retries. A read of five seconds or more writes one `studio.log` line with its
  time, the number of game folders and the three slowest (`slowListingLine`).
- Log email scrubbing begins only at the start of a possible local part, so long non-address
  words do not cause repeated scans. Job logs respect the writer's backpressure until their cap;
  their exit watcher distinguishes buffered output from an idle orphan pipe.
- Opening a chat reads its newest page and its current-state facts (`chat-context.json`), and the
  facts need every record written since they were last folded. Only opening a chat folded them, so
  after a long Loop the next launch read thousands of files, one a record, before the window could
  show. A chat opened in this run folds them again behind every 256 records it gains
  (`#foldBehind` in `substrate/event-store.ts`), and no append waits for it.
- The launch's seed upgrade (`substrate/seed-upgrade.ts`) hashes the seed and the harness
  workspace, and rewrites renamed names, 32 files at a time rather than one after another.
- Each harness boot (launch, restart, self-edit reload) runs with `NODE_COMPILE_CACHE` in the
  sandbox's scratch (`harness-compile-cache`), flushed once the harness is ready, so a boot reuses
  the type-stripped, compiled seed (Node 24, Linux: importing the seed 640 → 225 ms median). Entries
  are keyed by file content, so the agent's edits compile afresh.

## Packaged builds

`npm run make` builds with `--release` and packages with Forge; the DMG is that package. What
differs from an owned development build:

- **Renderer:** minified, production React, no StrictMode replays, no Profiler or journey marks.
  Owned builds overstate render cost; a packaged measurement needs `--studio-diagnostics`. In
  every mode its chunks keep a catalog's letters as UTF-8 rather than `\u` escapes, which halves
  the Russian catalog a window reads before it shows (1.1 → 0.56 MB).
- **Main bundle:** `main.mjs` is a small entry (`main/boot.ts`) that turns on V8's compile cache
  and then imports the app, `app.mjs`, which is not minified in any mode. A packaged normal launch
  keeps the compiled code in `<userData>/v8-compile-cache` (`main/compile-cache.ts`), written 30 s
  after launch and at quit, so later launches skip most parsing and compiling (Electron 43, Linux:
  the bundle's import 238 → 168 ms median). Development, test and runner launches never write it.
  Heavy packages load on first use, not at its top, and each language catalog but English is a
  file of its own beside it (`main/locales/<locale>.mjs`), read only when that language is chosen:
  bundled in, the eight of them made `app.mjs` 12.2 MB instead of 7 and kept 10 MB more of main's
  heap.
- **Archive:** the app loads from `app.asar` with integrity validation; `dist/resources` (harness
  seed, vendored TypeScript, three.js, plugin payloads), node-pty and the sandbox vendor folder
  are unpacked because they are spawned or served. Packages esbuild bundles (React, xterm,
  `es-module-lexer`, `update-electron-app`, …) are devDependencies, so the packager's prune leaves
  them out of `app.asar`; `dependencies` holds only what the bundles load from `node_modules` at run
  time (the `external` list in `scripts/build.mjs`, and `zod`, which the agent SDK peers on).
- **Fuses:** `NODE_OPTIONS` and `--inspect` are off, so a packaged app cannot be profiled with a
  Node inspector; use diagnostics and Chromium traces.
- **First launch:** Gatekeeper verifies the signed bundle once, which lengthens the first start.
  A copy started from the mounted DMG or from Downloads runs from a read-only or translocated
  path instead of `/Applications`. Before the window opens, a new profile copies each bundled
  plugin into its plugin store, and the first start of a newer build copies each bundled plugin it
  ships in a newer version (`core:plugins`); the Genex payload leaves out type declarations
  and source maps, two thirds of its files, which more than halves that copy
  (`plugin-payload-paths.test.ts`).
- **Data:** a packaged app opens the person's real profile, whose histories are larger than any
  fixture's; scale-dependent journeys (open a chat, send, run graph) are measured there too.

Nothing in the packaged build changes how Live follows the window, how chats render or how many
processes a build turn spawns; those journeys behave the same in both.
