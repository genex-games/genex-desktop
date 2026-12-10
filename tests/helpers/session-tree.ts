/**
 * A CLI session as the sandbox starts one: a shell-like parent that runs the CLI one level down, the
 * CLI saying events on the stdout it shares with its parent. A stop that signals the parent alone
 * leaves the CLI running and the session's stdout open, which is what `stopOutlived` tells.
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { running } from "./processes.ts";

/** How long a stopped session may take to end; a stop that left its CLI running never ends at all. */
const STOP_CAP_MS = 5_000;
/** How long the stand-in may take to start its CLI. */
const START_CAP_MS = 10_000;
const POLL_MS = 20;

/** How a stop of the session went: whether it outlived its stop, and which of its processes still run. */
export interface StopOutcome {
  outlived: boolean;
  running: number[];
}

/**
 * Start a session of the stand-in through `run` (the engine's own events function, handed the
 * stand-in's path as its binary's script and the stop's signal), stop it once its CLI runs, and
 * tell whether it ended. A session that outlived its stop is ended here, so the case fails rather
 * than hangs.
 */
export async function stopOutlived(
  root: string,
  run: (cli: string, signal: AbortSignal) => AsyncIterable<unknown>,
): Promise<StopOutcome> {
  const pidFile = path.join(root, "session.pids");
  const cli = path.join(root, "session-tree.cjs");
  const talking = `setInterval(() => process.stdout.write(JSON.stringify({ type: "step" }) + "\\n"), ${POLL_MS});`;
  await writeFile(
    cli,
    `const { spawn } = require("node:child_process");
const cli = spawn(process.execPath, ["-e", ${JSON.stringify(talking)}], { stdio: ["ignore", "inherit", "ignore"] });
require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, process.pid + " " + cli.pid);
setInterval(() => {}, 1000);
`,
  );
  const stop = new AbortController();
  const consumed = (async () => {
    for await (const _event of run(cli, stop.signal));
  })().catch(() => {});
  const pids = await sessionPids(pidFile);
  stop.abort();
  const ended = await Promise.race([consumed.then(() => true), sleep(STOP_CAP_MS, false)]);
  if (!ended) {
    for (const pid of pids) kill(pid);
    await consumed;
  }
  return { outlived: !ended, running: pids.filter(running) };
}

/** The stand-in's own pid and its CLI's, once it has started the CLI. */
async function sessionPids(pidFile: string): Promise<number[]> {
  const until = Date.now() + START_CAP_MS;
  while (Date.now() < until) {
    const said = await readFile(pidFile, "utf8").catch(() => "");
    if (said) return said.split(" ").map(Number);
    await sleep(POLL_MS);
  }
  throw new Error("the stand-in session never started its CLI");
}

function kill(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    /* already gone */
  }
}
