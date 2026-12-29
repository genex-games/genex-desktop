# Usage analytics

Opt-in PostHog events, screens and, for a sample of new installs, replays — so the team can see
where people get stuck without seeing what anyone builds. [PRIVACY](../PRIVACY.md#analytics-and-shared-build-metrics)
says the same for the person; the [feature map](agent/feature-map.md) lists the selectors.

## Which builds and launches

A build made with `STUDIO_POSTHOG_KEY` (optional `STUDIO_POSTHOG_HOST`, default
`https://eu.i.posthog.com`) carries analytics; without it nothing changes: no key, no CSP entry,
no question, no Privacy row. [`src/shared/analytics.ts`](../src/shared/analytics.ts) reads the key
in `scripts/build.mjs`, refuses a non-https host or a PostHog host that takes no events, defines
`__STUDIO_ANALYTICS__` for main and adds only PostHog's ingest and asset origins to the built
page's `connect-src`; `script-src` stays `'self'`. Main offers it only to a launch that may send
(`launchSends` in `main/run-sharing.ts`: packaged, no `--studio-*` switch, no owned profile, no
test data); the bootstrap carries the config (`Bootstrap.analytics`).

To test the integration, point `STUDIO_POSTHOG_KEY` at a test project and set
`STUDIO_ANALYTICS=1` both when building (a developer build then keeps the key) and when
launching (an owned or unpackaged launch then offers it). Never use the release project's key.

## Asking

The renderer asks once per profile and consent version (`studio.analytics`, `{choice, version}`;
`ANALYTICS_CONSENT_VERSION` in `renderer/analytics/consent.ts`): raise the version when what is
collected grows, and every profile is asked again. `panels/AnalyticsConsent.tsx` sits above the
first launch's welcome, whose film holds on the caret until the answer, or above home at the first
launch of a version with analytics; the Genex promo and the avatar welcome wait for it. Both
answers weigh the same and neither can be dismissed. Settings → Privacy's **Share usage data**
changes the answer. Only a yes is sent (`analytics_turned_on`).

## Replays

`replayDraw` draws once, at the first launch that offers analytics: one first launch in five
(`REPLAY_SHARE`) records a replay for `REPLAY_WINDOW_MS` (a week); a profile welcomed before never
does. Only a sampled install sees the replay line in the question and in Settings. Recording is
off in PostHog's options and started by the app (`startSessionRecording(true)`, past the
project's own sampling).

## What leaves

Only after a yes does [`renderer/analytics/client.ts`](../src/renderer/analytics/client.ts) import
the bundled `posthog-js/full/no-external` chunk; no script is ever fetched. Until it is up,
events wait in memory (at most `EARLY_EVENTS_MAX`) and leave with their own time; a no drops them,
stops recording, opts out and resets the id.

- **Screens**: `$pageview` per screen from the app's vocabularies (`renderer/analytics/screens.ts`:
  `/welcome/<step>`, `/home`, `/game/<view>`, `/harness`, `/plugins`, `/items`, `/play/<page>`,
  `/play/game-analytics/<tab>`, `/settings/<section>`, `/search`, `/open-folder`, `/feedback`). The
  page hash names the screen and every URL becomes it under `https://studio.invalid`. A game's
  analytics page is the screen of its tab (`AnalyticsTab`), never of the game: its link, title and
  numbers stay out.
- **Clicks**: autocapture without text or attributes, rage and dead clicks, heatmaps.
- **Product events**: one vocabulary per part of the app in `renderer/analytics/events/`
  (`launch`, `welcome`, `workspace`, `chat`, `builds`, `plugins`), with that part's pure
  builders beside it (`renderer/analytics/<part>-*.ts`), sent with `track`, whose properties are
  enums, switches, counts, size buckets and durations only (`renderer/analytics/properties.ts`).
  Facts main already announces come from `renderer/analytics/observers.ts`: each log record once
  (the newest counted is kept in `studio.analytics.logSeen`), and main's UI events through the
  stores' own subscription (`studio.onUiEvent`). `track`, the super-properties and every listener
  run guarded: analytics failing never reaches the app.
- **Failure codes**: a failure is told by a typed code, never its words. Main throws a refusal it
  names as a `CodedError` (`shared/errors.ts`); `main/ipc-handle.ts` sends its code beside the words
  (`IpcResult.code`), the preload rejects with it again, and the renderer reads it with `errorCode`
  (`errorCodeIn` for one vocabulary). Electron's context bridge passes an `Error` into the page as
  its message alone, so the preload's calls reject with a plain record instead, and a wrapper run in
  the page (`preload/main-world.ts`) throws it again as an `Error` with its `code` and `channel`.
  Only values of the vocabularies in `shared/error-codes.ts` cross, each unique across them, so
  `error_toast_shown` (from `notify`'s code, and `channel` for the call that failed) says which
  failure it was; a Node `ENOENT`, words or a path read as none. An error toast the window raises on
  its own (a Play or account action that failed) names itself with a `ToastFailure`. A direct engine's chat turn that
  threw (Ollama, a local server) ends with `turn.end`'s `failure`: a `TurnFailureCode`, the host
  call that failed, the error's type and, for `context_too_small`, the context the turn needs
  (`loop/turn-record.ts`). Main re-checks it into the turn's `harnessFailure`, and `chat_turn_ended`
  says it as `failure_code`, `failure_method`, `error_name` and `context_needed`. Other failures ride their own records:
  the sign-in states' `problem` (`ClaudeLoginProblem`, `CodexLoginProblem`), OpenRouter's
  `OpenRouterSignInProblem`, a model install job's `problem` and `failedPhase`, `EngineStatus.reason`,
  `chat.error`'s `failure` or `refusal`, `PlanReview.failure`, `compaction_failed`'s `failure`, and
  a delegated chat turn's `failure` and `limit` (the chat's own session's or a Loop lead's), which
  main adds to its `turn_ended` (the harness ends the turn knowing only the words): a session that
  threw gives its error's kind, and one that answered without ending well gives its stop reason's
  (`stoppedFailureKind`: Stop is `aborted`, a spent time budget `timeout`, anything else `other`). Builders re-check every value against its vocabulary.
  The refusals that cross as codes, by part: a rewind, its preview and Bring back newer version
  (`RewindRefusal`, `RewindBlock`, `UndoRewindRefusal`, a plugin step's `HookRefusal`) on
  `rewind_previewed`, `rewind_decided` and `rewind_undone`; a game or a folder for one
  (`WorkspaceRefusal`) and an export (`ExportRefusal`) on `game_launch_failed`,
  `game_location_picked`, `open_folder_picked`, `open_folder_sheet_closed`, `game_managed`,
  `games_root_changed` and `game_export_finished`; an Open Game that failed with no refusal of its
  own names the step it failed at (`AdoptFailure`: target, starter, library, ready) on
  `open_folder_sheet_closed`, and `studio.log` adds the file system's code (`adoptFailureLine`);
  a plugin's install, update, reinstall, switch or
  removal (`PluginInstallProblem`, `PluginStateRefusal`) on `plugin_install_finished`,
  `plugin_action_finished` and the sidebar's update toasts, while `plugin_updates_run` counts
  `failed` and `declined` apart and `plugin_failed` says how a running plugin failed
  (`PluginChange.failure`, a `PluginFailure`); a failed press on an engine's setup card says why on
  `engine_setup_button_pressed` (`code`, an `EngineSetupFailure` its backend threw, such as no
  space or no launcher, which main carries across as the app's own: `asSetupFailure`; Unity's steps
  give an uncoded failure the catch-all `setup_failed`). A catalog plugin's call names the tool it asked for
  (`plugin_tool_finished.plugin_tool`, such as Godot's `run-scene`); a plugin the person brought
  stays unnamed. Godot's tools throw each failure of their own with a `GodotFailure` code
  (`src/plugins/godot/failure.ts`: no game, no project, no Godot, a bad or missing scene, no stills,
  and on Windows a project outside the game or at the game's root, a link in a job's folder, or the sandbox not starting
  or losing Godot's job), which the call carries as `error_code`.
  A game's asset inventory that could not be read crosses with the file system's why
  (`AssetInventoryFailure`: a held file, access refused, a missing file, too many open files);
  `assets_inventory_failed` says it as `code`, at the 1st, 2nd, 4th… failure in a row of its
  ten-second poll and at once when the why changes. One file Unity or a scanner holds open is left
  out of the read instead of failing it.
  A game analytics save of a campaign link or a funnel that genex.games refuses because the game
  keeps no more crosses as `AnalyticsSaveRefusal.Limit`; its form says to remove one first.
  Live's status (`previewLive`) names why its page did not load (`loadFailure`, a
  `LiveLoadFailure`: Chromium's error by kind, a page still loading after a minute, or the game's own
  build that failed or fell back to the last one that worked) and why its renderer went away
  (`gone`); a load Electron refused
  crosses IPC with its kind, and `live_game_shown` says both as `load_failure` and `crash_reason`.
  It also says when a probe first saw this game's page (`page_seen_ms`), what the last one saw
  (`wait_saw`) and whether main had answered the load (`main_answered`). A wait that ran out
  without ever seeing the page ends `no_page`, not `timed_out`.
  A Codex sign-in's `provider_sign_in_finished` says whether the CLI printed a sign-in link, its
  window was shown and how many lines it printed (`link_seen`, `card_shown`, `output_lines`). Main's
  log gets each sign-in step with the same counts, and a send that failed with its code, plus the
  agents' own code when they never started.
  The harness writes `refusal` (`RunStartRefusal`) beside `run_start_blocked`'s words for
  `run_start_refused`, and a refused Resume throws a `ResumeRefusal`.
- **Main's own facts**: a launch that may send keeps a small marker of its session in the data
  folder (`analytics/session.json`, `main/session-marker.ts`): counts, enums, times and the app's
  version only. The next launch reads it once and hands typed facts with its first bootstrap alone
  (`Bootstrap.launch`): `previous_session_ended` (quit, unclean, update installed or interrupted,
  with crashed pages, hangs, main errors and update failures counted) and `app_ready_measured`'s
  start facts (`StartPassage`, and `BootState.failureCode`, a `BootFailure` or the sandbox's code).
  Main's own uncaught errors and a window's hangs arrive as `app.diagnostic` (`app_error_caught`
  with process `main` and the same stack fingerprint as the window's errors,
  `shared/error-fingerprint.ts`; `window_unresponsive`), background update failures as `update.failed`
  (`update_background_failed`: the stage, what the feed answered Genex's own request, Chromium's
  network error code, whether Squirrel's Update.exe is there, whether a download was offered, and
  on a Mac the NSError Squirrel met, its domain and code), agents that would not start as `harness.start-failed`'s
  `failureCode` (`agents_start_failed`: a `BootFailure`, the sandbox's setup problem, or a
  `SandboxLaunchCode` such as Windows' reserved proxy ports, and the `AgentsStartStage` the start
  was on, read from the core's boot marks: the sandbox, the harness's code, its process, or its
  ready), a folder Windows refused the sandbox's
  write grant on as `sandbox.folder-left-out` (`sandbox_folder_left_out`: a `SandboxFolderKind` and
  whether it is on another drive than the profile, never its path), and Relaunch to update answers a `RestartAnswer`.
- **The welcome** keeps the step an unfinished welcome stood on (`studio.analytics.welcomeScreen`),
  so the next launch's `welcome_shown` says it resumed and where. A CLI install whose installer
  download failed says what answered it (`cli_install_finished`'s `http_status`, or Chromium's
  `net_error`), so a vendor refusing a region (403) reads apart from a machine that is offline. A
  failed or timed-out Claude Code installer carries what its download host answered the same
  way, and every failed installer its `exit_code`, `output_lines` and `last_output_ms` (whole
  numbers only, never its words), so a hang after its download reads apart from one that never
  printed. A local model's download Ollama refused says why (`local_model_download_finished`'s
  `refusal`, an `OllamaPullRefusal` main reads from Ollama's answer: an unknown tag, an Ollama too
  old for the model, a full disk, a digest mismatch, its own files denied or held, an untrusted
  certificate, the network, the registry refusing, a bad name), never Ollama's words.
  A managed model's failed download names the phase it failed in (`failed_phase`): each file
  starts in `downloading`, so a file whose address is refused (a 404) reads as a download, not as
  the extraction or verification of the file before it.
- **Long tasks**: `ui_stall_summarized` sums each five minutes of the window's long tasks per
  screen, with `chat_log_events`, the size of the open chat's log then, so a stall that grows
  with a long Loop reads apart from one that does not, and `held_records`, every record the window
  holds. It says what froze the window (`renderer/analytics/stall-frames.ts`): the work right after
  the longest batch of new records and how many it held (`worst_batch_*`), the longest frame and
  its style and layout (`worst_frame_ms`, `worst_layout_ms`; the window is a `file:` page, so
  Chromium names none of its scripts), the window's JavaScript memory (`heap_used_mb`,
  `heap_limit_mb`) and how long it was hidden behind another app or minimized (`hidden_ms`). A
  long task that began while the window was hidden is not a stall: a computer that sleeps, or
  naps a hidden app, stretches the task it stopped in by the time it was away, so such tasks add
  up apart (`hidden_long_task_ms`).
- **A dead Send** counts presses in a row (`message_send_blocked`'s `attempts_in_row`) until a
  message actually goes: a send refused for its model is noted first and still counts as dead.
  The composer holds a send whose model cannot take it (`model_unavailable`) and lights the model
  button with why; a menu opened while it is lit closes as `model_menu_closed` from `send_held`.
- **Every event** carries app version, platform, language, a per-launch id, first launch, the
  ready engines and whether a Genex account is signed in. On Linux it also carries the desktop
  (`linux_desktop`, one word of the fixed list in `shared/linux-desktop.ts`: anything else is
  `other`) and whether the session is Omarchy's (`omarchy`, from its `OMARCHY_PATH`). There is
  no `identify()`: the id is random and kept in the renderer's storage.

Never sent: prompts, chats, answers, plans, tool inputs, game, folder, chat, account or
plugin-author names, paths, URLs, models a person typed, server hosts, ids of theirs or English
error text. A game appears only as a random local id (`studio.analytics.games`).

## Replays show the app, not the work

`renderer/analytics/masking.ts`: text shows only on the app's own controls outside content
regions, and never when it looks like a path. Content regions are the chat transcript, user
messages, streaming replies, questions, plans, file links (`[data-file-path]`) and anything
marked `data-analytics-mask`. A component that shows a person's work or a name they chose
inside a control marks its wrapper `data-analytics-mask`; pictures `data-analytics-block`; an
app heading outside a control may opt in with `data-analytics-visible`. Pictures, canvases,
frames, terminals and the file viewer are blocked and input is masked. A Stats row's game
title is masked, and on a game's analytics page the game's title and link and the names inside its
controls that the creator, the game or another site chose (campaign tags, sources and referrers,
events, properties, funnels, items, versions, a level an insight quotes). `before_send` rewrites any
`file://` address or home folder left in events and replay batches. In the PostHog project, turn
on "Discard client IP data".

## Release and verification

`release.yml` passes the repository variable `STUDIO_POSTHOG_KEY` to the packaging steps; unset,
releases carry no analytics. `tests/conformance/analytics.test.ts` covers the build and launch
gates, the CSP, the answer and the replay draw, screens, masking, the last pass and a yes or no
while the chunk loads; `analytics-<area>.test.ts` cover each part's events;
`renderer-state.test.ts` covers asking once per version and the replay draw;
`analytics-failure-codes.test.ts` and its parts (`analytics-failure-codes-<part>.test.ts`:
rewind, workspace, runs, launch, plugins) cover each failure code from where main names it to its
event, with hostile values (words, paths, Node codes, `tests/helpers/failure-codes.ts`) that must
read as none. A build with a key
shows the extra `connect-src` origins in `dist/renderer/index.html`.
