/**
 * Windows: where srt-win's network fence stopped holding the sandbox user and Set up could not put
 * it back (feedback 12-02 and 12-04, Windows 26300), the agents start without it rather than never.
 * These tests pin how that failure is told apart, the PC's record of it, and Genex's sandbox-runtime
 * patch that lets the egress check pass it, against a stand-in srt-win.
 */
import assert from "node:assert/strict";
import { chmod, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { SandboxSetupFailure } from "../../src/shared/boot.ts";
import {
  SandboxSetupError,
  SandboxUnavailableError,
  windowsSetupProblem,
} from "../../src/substrate/sandbox-unavailable.ts";
import {
  egressFenceLost,
  fenceOffOnThisPc,
  recordFenceOff,
  waiveEgressFence,
} from "../../src/substrate/windows-egress-fence.ts";
import { tmpDir } from "../helpers/tmp.ts";

const typed = (code: string) => Object.assign(new Error("anything at all"), { code });

describe("a lost network fence", () => {
  it("is told by srt-win's code through every wrapper, never by its words", () => {
    const lost = typed("wfp_fence_inactive");
    const problem = windowsSetupProblem(lost);
    assert.ok(problem);
    const held = new SandboxUnavailableError(problem, { cause: lost });
    assert.equal(egressFenceLost(lost), true);
    assert.equal(egressFenceLost(held), true);
    assert.equal(egressFenceLost(new Error("harness would not start", { cause: held })), true);
    for (const other of [
      typed("reinstall_required"),
      typed("wfp_verify_inconclusive"),
      new Error("WFP egress fence is not active"),
      new SandboxSetupError(SandboxSetupFailure.UserNotCreated, 1783, "wfp_fence_inactive"),
      "wfp_fence_inactive",
      null,
    ]) {
      assert.equal(egressFenceLost(other), false, String(other));
    }
  });

  it("is remembered for the PC once the agents started without it, and only then", async () => {
    const dataRoot = await tmpDir("fence-off-");
    assert.equal(await fenceOffOnThisPc(dataRoot), false);
    await recordFenceOff(dataRoot);
    assert.equal(await fenceOffOnThisPc(dataRoot), true);
    assert.equal(await fenceOffOnThisPc(path.join(dataRoot, "missing")), false);
  });

  it("is passed only through the hook Genex's patch adds, and says so in the log", async () => {
    const lines: string[] = [];
    let hook: ((error: unknown) => boolean) | undefined;
    const patched = async () => ({ setStudioFenceWaiver: (waive: (error: unknown) => boolean) => (hook = waive) });
    assert.equal(await waiveEgressFence((line) => lines.push(line), patched), true);
    assert.ok(hook);
    assert.equal(hook(typed("wfp_fence_inactive")), true);
    assert.equal(lines.length, 1, "the log says the agents start without the fence");
    assert.equal(hook(typed("wfp_verify_inconclusive")), false, "only a lost fence is passed");
    // An unpatched sandbox-runtime has no hook: nothing to waive, so the start's error stands.
    assert.equal(
      await waiveEgressFence(
        () => {},
        async () => ({}),
      ),
      false,
    );
    assert.equal(
      await waiveEgressFence(
        () => {},
        async () => {
          throw new Error("no package");
        },
      ),
      false,
    );
  });
});

/**
 * A stand-in srt-win whose `wfp verify` answers `out` with `status`, as the real one does on a PC
 * whose fence lets the plain connect through (exit 3) or whose check went wrong (exit 1).
 */
async function fakeSrtWin(out: object, status: number): Promise<{ exe: string; prependArgs: string[] }> {
  const dir = await tmpDir("fake-srt-win-");
  const exe = path.join(dir, "srt-win");
  await writeFile(exe, `#!/bin/sh\nprintf '%s' '${JSON.stringify(out)}'\nexit ${status}\n`);
  await chmod(exe, 0o755);
  return { exe, prependArgs: [] };
}

/** What the patched sandbox-runtime gives this test: the egress check and the patch's hook. */
interface PatchedSrt {
  setStudioFenceWaiver?: (waive: ((error: unknown) => boolean) | undefined) => void;
  verifyWindowsWfpEgress: (opts: {
    srtWin: { exe: string; prependArgs: string[] };
  }) => Promise<{ studioFenceOff?: boolean }>;
  /** The install advice sandbox-runtime's not-set-up messages carry. */
  windowsInstallInstructions: (sublayerGuid: string) => string;
}
/** A name, not a literal: the package's own types know nothing of the patch. */
const SRT_PACKAGE: string = "@anthropic-ai/sandbox-runtime";

const CONNECTED = { egress_probe: "connected", target: "127.0.0.1:60509" };
const ERRORED = { egress_probe: "error", target: "127.0.0.1:60509" };

describe("Genex's sandbox-runtime patch: the egress check and a waived fence", {
  skip: process.platform === "win32" && "a POSIX stand-in srt-win",
}, () => {
  it("rejects a lost fence unless the waiver passes it, and never waives another failure", async () => {
    const srt: PatchedSrt = await import(SRT_PACKAGE);
    const setWaiver = srt.setStudioFenceWaiver;
    assert.ok(setWaiver, "the patch exports its hook");
    const lost = await fakeSrtWin(CONNECTED, 3);
    const failed = await fakeSrtWin(ERRORED, 1);
    try {
      setWaiver(() => false);
      await assert.rejects(srt.verifyWindowsWfpEgress({ srtWin: lost }), { code: "wfp_fence_inactive" });
      setWaiver(() => true);
      const passed = await srt.verifyWindowsWfpEgress({ srtWin: lost });
      assert.equal(passed.studioFenceOff, true);
      await assert.rejects(srt.verifyWindowsWfpEgress({ srtWin: failed }), { code: "wfp_verify_inconclusive" });
    } finally {
      setWaiver(undefined);
    }
  });

  // Feedback 12-04: a player was told to run `npx sandbox-runtime windows-install`, which needs
  // Node and a terminal; Genex's own Set up runs that install.
  it("sends a player to Genex's Set up, never to a command line, when the fence is lost or unproven", async () => {
    const srt: PatchedSrt = await import(SRT_PACKAGE);
    const lost = await fakeSrtWin(CONNECTED, 3);
    const failed = await fakeSrtWin(ERRORED, 1);
    const said: string[] = [srt.windowsInstallInstructions("{guid}")];
    for (const srtWin of [lost, failed]) {
      await srt.verifyWindowsWfpEgress({ srtWin }).catch((error: unknown) => said.push(String(error)));
    }
    assert.equal(said.length, 3);
    for (const advice of said) {
      assert.match(advice, /Set up or Update in Genex/);
      assert.doesNotMatch(advice, /npx|srt-win(\.exe)? install/);
    }
  });
});
