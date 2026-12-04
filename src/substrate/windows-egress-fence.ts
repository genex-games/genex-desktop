/**
 * Windows: the agents start without srt-win's network fence where it stopped holding the sandbox
 * user and Set up could not put it back (feedback 12-02 and 12-04, Windows 26300), rather than
 * never. The fence keeps a sandboxed command's own connections on Genex's proxies; without it a
 * command can reach the network directly, as a Windows game in Play already does, while its
 * files stay as protected as before.
 *
 * srt-win's egress check rejects a lost fence with `wfp_fence_inactive`; Genex's sandbox-runtime
 * patch (`scripts/patch-sandbox-runtime.mjs`) hands that one failure to {@link waiveEgressFence}'s
 * waiver before it rejects. Once the agents started that way, the PC's record
 * ({@link recordFenceOff}) lets later launches start the same way, without the setup screen again;
 * a check that passes again needs no waiver, so a fence that comes back is used.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { errorMessage } from "../shared/errors.ts";
import { atomicWriteText } from "./fsx.ts";

/** sandbox-runtime's code for an egress check whose plain connect got through. */
const FENCE_LOST = "wfp_fence_inactive";
/** How deep {@link egressFenceLost} follows an error's `cause`. */
const CAUSE_DEPTH_MAX = 5;
/** The PC's record, in Genex's data folder, that its agents start without the fence. */
const FENCE_OFF_FILE = "sandbox-network-fence-off.json";
const SRT_PACKAGE = "@anthropic-ai/sandbox-runtime";

const MESSAGE = {
  FenceOff: (error: unknown) =>
    `the network fence does not hold the sandbox user on this PC and Set up could not put it back: agents start without it (their files stay protected): ${errorMessage(error)}`,
} as const;

/** What Genex's patch adds to sandbox-runtime: the waiver its egress check asks about a lost fence. */
interface FenceWaiverHook {
  setStudioFenceWaiver?: (waive: (error: unknown) => boolean) => void;
}

/** Whether `error`, or a cause it wraps, is srt-win's egress check finding the fence lost. */
export function egressFenceLost(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < CAUSE_DEPTH_MAX && current instanceof Error; depth++) {
    if ("code" in current && current.code === FENCE_LOST) return true;
    current = current.cause;
  }
  return false;
}

/** Whether this PC's agents already started without the fence ({@link recordFenceOff}). */
export async function fenceOffOnThisPc(dataRoot: string): Promise<boolean> {
  return readFile(path.join(dataRoot, FENCE_OFF_FILE), "utf8").then(
    () => true,
    () => false,
  );
}

/** Record that this PC's agents start without the fence, so later launches do so without asking. */
export async function recordFenceOff(dataRoot: string, now: Date = new Date()): Promise<void> {
  await atomicWriteText(path.join(dataRoot, FENCE_OFF_FILE), `${JSON.stringify({ since: now.toISOString() })}\n`);
}

/**
 * Let sandbox-runtime's egress check pass a lost fence from now on in this process, saying so in
 * `log` each time; false when its sandbox-runtime has no hook (an unpatched copy), so nothing changes.
 */
export async function waiveEgressFence(
  log: (line: string) => void,
  load: () => Promise<FenceWaiverHook> = () => import(SRT_PACKAGE),
): Promise<boolean> {
  const srt = await load().catch((): FenceWaiverHook => ({}));
  if (!srt.setStudioFenceWaiver) return false;
  srt.setStudioFenceWaiver((error) => {
    if (!egressFenceLost(error)) return false;
    log(MESSAGE.FenceOff(error));
    return true;
  });
  return true;
}
