/** Local, version-guarded fixes to SRT 0.0.81, applied at install and build time.
 *
 * 1. An absolute executable needs no subprocess PATH lookup. SRT otherwise runs `which /bin/bash`
 *    with a one-second timeout and reports a present shell as missing under load.
 * 2. The Windows session start reports how long its folder grants and its egress check took
 *    (`setStudioStepLog`), so Genex's log shows which part of a slow start the time went to.
 * 3. Rollback and reset release the session's Windows grants and denies without holding the event
 *    loop: SRT runs those two srt-win commands with `spawnSync`, which froze Electron's main thread
 *    into "Not Responding". Only the actual process exit event keeps the synchronous release, and it
 *    also releases a session whose grant srt-win is still writing.
 * 4. The release and the egress check wait {@link SRT_WIN_TIMEOUT_MS} instead of SRT's 60 and 30
 *    seconds.
 * 5. The Windows proxies try the next port of srt-win's loopback range when Windows refuses one
 *    (EACCES), as when another program holds it (EADDRINUSE). Hyper-V, WSL, Docker and
 *    administrators reserve ports in that range (`netsh int ipv4 show excludedportrange
 *    protocol=tcp`), and SRT gave up on the first, so the agents never started.
 * 6. The egress check hands a lost network fence (`wfp_fence_inactive`: the sandbox user's plain
 *    connect got through) to Genex's waiver (`setStudioFenceWaiver`) before it rejects, and passes
 *    it when the waiver says so: where Set up could not put the fence back, the agents start
 *    without it rather than never. No other failure of the check is handed over.
 * 7. SRT's advice to run its own install from a terminal (`npx sandbox-runtime windows-install`,
 *    `srt-win install`) names Genex's Set up instead: a player has no Node and no terminal, and Set
 *    up runs that install. The messages reach the setup screen's details and the sidebar's line
 *    (feedback 12-04); what SRT checks and installs is unchanged.
 * 8. The start's dependency check (`srt-win user status`, `wfp status`) waits
 *    {@link SRT_WIN_TIMEOUT_MS} instead of SRT's 15 seconds: a slow PC's `wfp status` ran past it,
 *    and the agents did not start (feedback 12-21).
 *
 * SRT 0.0.81 starts a Windows session off the event loop itself (its one `acl grant --persistent`
 * and the egress check are async, with ten minutes for a root's first walk), so 0.0.73's async
 * initialize patch is gone. Policy generation, arguments and outcomes are untouched. */
import { createRequire } from "node:module";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
const require = createRequire(import.meta.url);

/** The sandbox-runtime release these patches were written against. */
const SRT_VERSION = "0.0.81";

/** `original` with each [from, to] replaced once; a `from` found other than once means SRT changed. */
function replaceOnce(original, edits, what) {
  let fixed = original;
  for (const [from, to] of edits) {
    if (fixed.split(from).length !== 2) throw new Error(`${what} changed; the sandbox patch requires review`);
    fixed = fixed.replace(from, to);
  }
  return fixed;
}

/** Apply `patch` to `file` (relative to SRT's `dist`) unless `marker` shows it was applied. */
async function patchFile(dist, file, marker, patch) {
  const target = path.join(dist, file);
  const original = await readFile(target, "utf8");
  if (original.includes(marker)) return;
  await writeFile(target, patch(original));
}

const WHICH_MARKER = "// Studio: absolute executable lookup";
const STEP_MARKER = "// Studio: srt-win step times";
const CLEANUP_MARKER = "// Studio: async ACL cleanup with synchronous exit fallback";
const DEADLINE_MARKER = "// Studio: srt-win deadlines";
const PORT_MARKER = "// Studio: refused proxy ports";
const FENCE_MARKER = "// Studio: a lost fence Genex waives";
const ADVICE_MARKER = "// Studio: install advice names Set up";
const PROBE_DEADLINE_MARKER = "// Studio: dependency check deadline";

/**
 * How long srt-win may take over releasing a session's grants and denies or the egress check. A
 * release takes entries back from every folder under a large grant, which a slow disk or an
 * antivirus scanning each file can take past SRT's 60 seconds; the egress check, the first start
 * as the sandbox user after a cold boot, past its 30. Either running out of time fails the start.
 */
const SRT_WIN_TIMEOUT_MS = 120_000;
/**
 * The srt-win calls {@link patchDeadlines} gives {@link SRT_WIN_TIMEOUT_MS}, each with SRT's own
 * deadline: the release (SRT's synchronous calls and the async twins the cleanup patch adds) and
 * the egress check.
 */
const SRT_DEADLINES = [
  ...["revokeWindowsAclChecked", "restoreWindowsAcl"].flatMap((name) => [
    [name, 60_000],
    [`${name}Async`, 60_000],
  ]),
  ["verifyWindowsWfpEgress", 30_000],
];

/** The function `name` declares in `original`, from its `function` keyword to its closing brace. */
function functionSource(original, name, what) {
  const signature = `function ${name}(`;
  if (original.split(signature).length !== 2) throw new Error(`SRT ${name} changed; review the ${what} patch`);
  const start = original.lastIndexOf("\n", original.indexOf(signature)) + 1;
  const end = original.indexOf("\n}", start);
  if (end < 0) throw new Error(`SRT ${name} has no function boundary; review the ${what} patch`);
  return original.slice(start, end + 2);
}

/** Derive an async twin from the pinned implementation, retaining its arguments, parsing and errors. */
function asyncTwin(original, name, edits) {
  const source = functionSource(original, name, "cleanup").replace(/^export /, "");
  return replaceOnce(source, [[`function ${name}(`, `async function ${name}Async(`], ...edits], name);
}

function patchManagerCleanup(original) {
  const release = asyncTwin(original, "releaseWindowsSessionAcls", [
    [
      "windowsAclRestoreAllowed(revokeWindowsAclChecked(o))",
      "windowsAclRestoreAllowed(await revokeWindowsAclCheckedAsync(o))",
    ],
    ["restoreWindowsAcl(o));", "await restoreWindowsAclAsync(o));"],
  ]);
  const fixed = replaceOnce(
    original,
    [
      [
        "revokeWindowsAclChecked, getWindowsSandboxUserStatusAsync,",
        "revokeWindowsAclChecked, revokeWindowsAclCheckedAsync, restoreWindowsAclAsync, getWindowsSandboxUserStatusAsync,",
      ],
      [
        "const cleanupHandler = () => reset().catch(e => {",
        "const cleanupHandler = (exiting = false) => reset(exiting).catch(e => {",
      ],
      [
        "        void cleanupHandler();",
        "        // Promises cannot finish in process's exit event: only here is the release synchronous.\n        void cleanupHandler(true);",
      ],
      ["process.once('SIGINT', cleanupHandler);", "process.once('SIGINT', () => cleanupHandler());"],
      ["process.once('SIGTERM', cleanupHandler);", "process.once('SIGTERM', () => cleanupHandler());"],
      [
        "                releaseWindowsSessionAcls(windowsFsSbUserSid, srtWin);",
        "                await releaseWindowsSessionAclsAsync(windowsFsSbUserSid, srtWin);",
      ],
      ["async function reset() {", "async function reset(synchronousWindowsAcl = false) {"],
      [
        "    if (windowsFsStampedSet && windowsFsSbUserSid) {",
        "    // Exit must release a grant still being written too, and one a rollback is still releasing.\n    if (windowsFsSbUserSid) {",
      ],
      [
        "        releaseWindowsSessionAcls(sb, srtWin);",
        `        if (synchronousWindowsAcl)
            releaseWindowsSessionAcls(sb, srtWin);
        else
            await releaseWindowsSessionAclsAsync(sb, srtWin);`,
      ],
    ],
    "SandboxManager's Windows cleanup",
  );
  return `${fixed}\n${CLEANUP_MARKER}.\n${release}\n`;
}

async function patchCleanup(dist) {
  await patchFile(dist, "sandbox/windows-sandbox-utils.js", CLEANUP_MARKER, (original) => {
    const parser = asyncTwin(original, "runSrtWinJsonAllowFail", [
      ["runSrtWin(args, opts)", "await runSrtWinAsync(args, opts)"],
    ]);
    const twins = ["revokeWindowsAclChecked", "restoreWindowsAcl"].map(
      (name) =>
        `export ${asyncTwin(original, name, [["runSrtWinJsonAllowFail(", "await runSrtWinJsonAllowFailAsync("]])}`,
    );
    return `${original}\n${CLEANUP_MARKER}.\n${parser}\n${twins.join("\n")}\n`;
  });
  await patchFile(dist, "sandbox/sandbox-manager.js", CLEANUP_MARKER, patchManagerCleanup);
}

/** The step log the session start's grant and egress check report to. */
const STEP_LOG = `
${STEP_MARKER}: the session start's grant and egress check report here.
let studioStepLog;
/** Genex's log of how long each srt-win step of initialize took: \`(step, ms)\`. */
export function setStudioStepLog(log) {
    studioStepLog = log;
}
function studioStep(step, started) {
    studioStepLog?.(step, Date.now() - started);
}
`;

/** `grantWindowsAclPersistent` and `verifyWindowsWfpEgress` timing their srt-win call. */
function patchSteps(original) {
  const fixed = replaceOnce(
    original,
    [
      [
        "export async function grantWindowsAclPersistent(opts) {",
        `export async function grantWindowsAclPersistent(opts) {\n    ${STEP_MARKER}.\n    const started = Date.now();`,
      ],
      [
        "    logForDebugging(`[Sandbox Windows] acl grant --persistent exit=",
        "    studioStep('acl grant', started);\n    logForDebugging(`[Sandbox Windows] acl grant --persistent exit=",
      ],
      [
        "        const r = await runSrtWinAsync(args, {\n            timeoutMs: 30000,",
        "        const started = Date.now();\n        const r = await runSrtWinAsync(args, {\n            timeoutMs: 30000,",
      ],
      [
        "        logForDebugging(`[Sandbox Windows] wfp verify exit=",
        "        studioStep('wfp verify', started);\n        logForDebugging(`[Sandbox Windows] wfp verify exit=",
      ],
    ],
    "srt-win's session start",
  );
  return `${fixed}${STEP_LOG}`;
}

/** `original` with SRT's deadline replaced inside each of {@link SRT_DEADLINES}; a call found other than once means SRT changed. */
function patchDeadlines(original) {
  let fixed = original;
  for (const [name, srtMs] of SRT_DEADLINES) {
    const source = functionSource(fixed, name, "srt-win deadline");
    const start = fixed.indexOf(source);
    const body = replaceOnce(source, [[`timeoutMs: ${srtMs}`, `timeoutMs: ${SRT_WIN_TIMEOUT_MS}`]], name);
    fixed = fixed.slice(0, start) + body + fixed.slice(start + source.length);
  }
  return `${fixed}\n${DEADLINE_MARKER}: ${SRT_WIN_TIMEOUT_MS} ms for the session release and the egress check.\n`;
}

/** The async status calls of the start's dependency check, which SRT leaves on srt-win's default deadline. */
const DEPENDENCY_PROBES = ["getWindowsSandboxUserStatusAsync", "getWindowsWfpStatusAsync"];

/** `original` with each of {@link DEPENDENCY_PROBES} given {@link SRT_WIN_TIMEOUT_MS}; a call found other than once means SRT changed. */
function patchProbeDeadlines(original) {
  let fixed = original;
  for (const name of DEPENDENCY_PROBES) {
    const source = functionSource(fixed, name, "dependency check deadline");
    const start = fixed.indexOf(source);
    const body = replaceOnce(
      source,
      [["srtWin: opts.srtWin,\n", `srtWin: opts.srtWin,\n        timeoutMs: ${SRT_WIN_TIMEOUT_MS},\n`]],
      name,
    );
    fixed = fixed.slice(0, start) + body + fixed.slice(start + source.length);
  }
  return `${fixed}\n${PROBE_DEADLINE_MARKER}: ${SRT_WIN_TIMEOUT_MS} ms for srt-win's user and wfp status.\n`;
}

/** The waiver the egress check hands a lost fence to. */
const FENCE_WAIVER = `
${FENCE_MARKER}: the egress check hands a lost fence here before it rejects.
let studioFenceWaiver;
/** Genex's say on a lost network fence (\`wfp_fence_inactive\`): true passes the egress check. */
export function setStudioFenceWaiver(waive) {
    studioFenceWaiver = waive;
}
function studioFenceChecked(interpret) {
    try {
        return interpret();
    }
    catch (e) {
        if (e?.code !== 'wfp_fence_inactive' || studioFenceWaiver?.(e) !== true)
            throw e;
        return { target: undefined, stderr: '', probes: {}, residuals: [], warnings: [], studioFenceOff: true };
    }
}
`;

/** `verifyWindowsWfpEgress` handing a lost fence to {@link FENCE_WAIVER}. */
function patchFence(original) {
  const fixed = replaceOnce(
    original,
    [
      [
        "        const result = interpretWindowsWfpVerify(r, {\n",
        "        const result = studioFenceChecked(() => interpretWindowsWfpVerify(r, {\n",
      ],
      [
        "            allowLoopback: opts.allowLoopback,\n        });\n        for (const w of result.warnings) {",
        "            allowLoopback: opts.allowLoopback,\n        }));\n        for (const w of result.warnings) {",
      ],
    ],
    "srt-win's egress check",
  );
  return `${fixed}${FENCE_WAIVER}`;
}

/** What SRT's not-set-up messages tell a player to do, in place of its own install command. */
const SET_UP_ADVICE = "press Set up or Update in Genex (one Windows approval prompt)";

/** SRT's install advice in the Windows checks naming {@link SET_UP_ADVICE} (patch 7). */
function patchInstallAdvice(original) {
  const fixed = replaceOnce(
    original,
    [
      [
        "`blocked [${summary}]. Re-run \\`` +\n            windowsInstallCommand(session, false) +\n            `\\` (one UAC prompt). (${r.stderr})`",
        `\`blocked [\${summary}]. To put it back, ${SET_UP_ADVICE}. (\${r.stderr})\``,
      ],
      [
        "The fence may be absent. Re-run ` +\n            `\\`srt-win install\\`. (${r.stderr})`",
        `The fence may be absent. To put it back, ${SET_UP_ADVICE}. \` +\n            \`(\${r.stderr})\``,
      ],
      [
        "    return (`  npx sandbox-runtime windows-install${flags}\\n` +\n        `  — or call installWindowsSandbox(), or run ` +\n        `\\`srt-win.exe install${flags}\\` directly.\\n`);",
        `    return \`  To do it, ${SET_UP_ADVICE}.\\n\`;`,
      ],
    ],
    "SRT's Windows install advice",
  );
  return `${fixed}\n${ADVICE_MARKER}.\n`;
}

/** SRT's `initialize` refusing an unprovisioned sandbox user with {@link SET_UP_ADVICE} (patch 7). */
function patchProvisionAdvice(original) {
  const fixed = replaceOnce(
    original,
    [
      [
        "Run \\`npx ` +\n                `sandbox-runtime windows-install\\` (one UAC prompt) to ` +\n                `provision it.`",
        `To provision it, ${SET_UP_ADVICE}.\``,
      ],
    ],
    "SRT's unprovisioned sandbox user",
  );
  return `${fixed}\n${ADVICE_MARKER}.\n`;
}

/** `listenInRange` moving past a port Windows refuses as well as one in use. */
function patchProxyPorts(original) {
  return replaceOnce(
    original,
    [
      [
        "                    err?.code === 'EADDRINUSE' &&",
        `                    ${PORT_MARKER}: Windows refuses a reserved port with EACCES.
                    (err?.code === 'EADDRINUSE' || err?.code === 'EACCES') &&`,
      ],
    ],
    "SRT's proxy port range",
  );
}

export async function patchSandboxRuntime() {
  const pkg = require.resolve("@anthropic-ai/sandbox-runtime/package.json");
  const metadata = JSON.parse(await readFile(pkg, "utf8"));
  if (metadata.version !== SRT_VERSION)
    throw new Error("Review the sandbox-runtime patches before changing sandbox-runtime version");
  const dist = path.join(path.dirname(pkg), "dist");
  await patchFile(dist, "utils/which.js", WHICH_MARKER, (original) => {
    const marker = "export function whichSync(bin) {";
    return (
      "import { accessSync, statSync, constants } from 'node:fs';\nimport { isAbsolute } from 'node:path';\n" +
      replaceOnce(
        original,
        [
          [
            marker,
            `${marker}
    ${WHICH_MARKER} must not depend on a timed subprocess.
    if (isAbsolute(bin)) {
        try { accessSync(bin, constants.X_OK); return statSync(bin).isFile() ? bin : null; }
        catch { return null; }
    }`,
          ],
        ],
        "Sandbox executable lookup",
      )
    );
  });
  await patchFile(dist, "sandbox/windows-sandbox-utils.js", STEP_MARKER, patchSteps);
  await patchFile(
    dist,
    "index.js",
    STEP_MARKER,
    (original) =>
      `${original}\n${STEP_MARKER}.\nexport { setStudioStepLog } from './sandbox/windows-sandbox-utils.js';\n`,
  );
  await patchFile(dist, "sandbox/windows-sandbox-utils.js", FENCE_MARKER, patchFence);
  await patchFile(
    dist,
    "index.js",
    FENCE_MARKER,
    (original) =>
      `${original}\n${FENCE_MARKER}.\nexport { setStudioFenceWaiver } from './sandbox/windows-sandbox-utils.js';\n`,
  );
  await patchFile(dist, "sandbox/windows-sandbox-utils.js", ADVICE_MARKER, patchInstallAdvice);
  await patchFile(dist, "sandbox/sandbox-manager.js", ADVICE_MARKER, patchProvisionAdvice);
  await patchCleanup(dist);
  await patchFile(dist, "sandbox/listen-in-range.js", PORT_MARKER, patchProxyPorts);
  await patchFile(dist, "sandbox/windows-sandbox-utils.js", PROBE_DEADLINE_MARKER, patchProbeDeadlines);
  // Last, so the async twins above carry the deadline too.
  await patchFile(dist, "sandbox/windows-sandbox-utils.js", DEADLINE_MARKER, patchDeadlines);
}
