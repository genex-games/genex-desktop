/**
 * What each row of Local AI's card shows (`renderer/panels/plugins/local-gen-view.ts`):
 * every state of an engine on this computer becomes one step, and a download's time left comes
 * from its speed, smoothed, and only once it has moved.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  downloadLeft,
  downloadReading,
  LocalGenStep,
  localGenRowView,
} from "../../src/renderer/panels/plugins/local-gen-view.ts";
import { LocalGenFit, type LocalGenRow } from "../../src/shared/local-gen.ts";
import type { PluginRuntimeInstall } from "../../src/shared/plugins.ts";

const GB = 1024 ** 3;
const DOWNLOAD = { action: "download-pictures", url: "https://plugins.example/sd.tar.gz", bytes: 6.3 * GB };

function row(parts: {
  state?: string;
  download?: boolean;
  fit?: string;
  job?: Partial<PluginRuntimeInstall>;
}): LocalGenRow {
  return {
    runtime: {
      state: (parts.state ?? "missing") as LocalGenRow["runtime"]["state"],
      detail: parts.state === "failed" ? "Runtime probe failed." : "not installed",
      ...(parts.download === false ? {} : { download: DOWNLOAD }),
    },
    installation: parts.job
      ? {
          runtime: "pictures",
          phase: "downloading",
          completed: 0,
          total: DOWNLOAD.bytes,
          active: false,
          updatedAt: "",
          ...parts.job,
        }
      : null,
    fit: (parts.fit ?? LocalGenFit.Fits) as LocalGenRow["fit"],
  };
}

describe("A row of Local AI's card", () => {
  it("shows each state of its engine as one step", () => {
    const rows: Array<[string, Parameters<typeof row>[0], string]> = [
      ["not downloaded, fits", {}, LocalGenStep.Download],
      ["ready", { state: "ready" }, LocalGenStep.Ready],
      ["downloading", { job: { active: true, completed: GB } }, LocalGenStep.Downloading],
      [
        "downloading on a computer too weak for it",
        { fit: LocalGenFit.TooWeak, job: { active: true } },
        LocalGenStep.Downloading,
      ],
      ["too weak", { fit: LocalGenFit.TooWeak }, LocalGenStep.TooWeak],
      ["ready on a computer said to be too weak", { state: "ready", fit: LocalGenFit.TooWeak }, LocalGenStep.Ready],
      ["no download for this computer", { download: false }, LocalGenStep.Unavailable],
      ["downloaded but doesn't start", { state: "failed" }, LocalGenStep.Broken],
      ["too old, no download here", { state: "incompatible", download: false }, LocalGenStep.Broken],
      ["the last download failed", { job: { phase: "failed", error: "No space left" } }, LocalGenStep.Retry],
      ["the last download was cut off", { job: { phase: "interrupted" } }, LocalGenStep.Retry],
      ["the last download was stopped", { job: { phase: "cancelled" } }, LocalGenStep.Download],
    ];
    for (const [label, parts, step] of rows) assert.equal(localGenRowView(row(parts)).step, step, label);
  });

  it("carries the numbers and words its line needs", () => {
    const downloading = localGenRowView(row({ job: { active: true, completed: 2 * GB, total: 6 * GB } }));
    assert.deepEqual([downloading.done, downloading.total, downloading.installing], [2 * GB, 6 * GB, false]);
    assert.equal(localGenRowView(row({ job: { active: true, phase: "extracting" } })).installing, true);
    assert.equal(localGenRowView(row({ job: { phase: "failed", error: "No space left" } })).error, "No space left");
    assert.equal(localGenRowView(row({})).bytes, DOWNLOAD.bytes);
    assert.equal(localGenRowView(row({ fit: LocalGenFit.Unknown })).unsure, true, "says what graphics card it needs");
    assert.equal(localGenRowView(row({})).unsure, false);
  });

  it("says a download cut off by Genex closing was cut off, never the installer's own words", () => {
    const cutOff = localGenRowView(
      row({
        job: { phase: "interrupted", error: "Installation was interrupted. Retry to reuse verified download bytes." },
      }),
    );
    assert.equal(cutOff.step, LocalGenStep.Retry);
    assert.equal(cutOff.interrupted, true, "its button continues the download");
    assert.equal(cutOff.error, undefined, "no installer text reaches the row");
    assert.equal(localGenRowView(row({ job: { phase: "failed", error: "No space left" } })).interrupted, undefined);
  });

  it("says how far a download the person stopped got, and continues it; one stopped before any byte starts over", () => {
    const stopped = localGenRowView(row({ job: { phase: "cancelled", completed: 1.3 * GB, total: 6.3 * GB } }));
    assert.equal(stopped.step, LocalGenStep.Retry);
    assert.equal(stopped.paused, true, "its button continues the download");
    assert.equal(stopped.done, 1.3 * GB);
    assert.equal(stopped.total, 6.3 * GB);
    assert.equal(stopped.error, undefined);
    const early = localGenRowView(row({ job: { phase: "cancelled", completed: 0, total: 6.3 * GB } }));
    assert.equal(early.step, LocalGenStep.Download);
  });
});

describe("A download's time left", () => {
  it("starts from where a continued download picks up, never from its starting record's zero", () => {
    const MB = 1024 ** 2;
    const job = (phase: string, completed: number) =>
      ({
        runtime: "pictures",
        phase,
        completed,
        total: 6.3 * GB,
        active: phase !== "cancelled",
        updatedAt: "",
      }) as PluginRuntimeInstall;
    // Continue: the record says 0 while it starts, then the 680 MB kept, then 15 MB a second.
    const starting = downloadReading(undefined, job("preflight", 0), 0);
    assert.equal(starting, undefined, "a starting record is no reading");
    const resumed = downloadReading(starting, job("downloading", 680 * MB), 2000);
    const moving = downloadReading(resumed, job("downloading", 710 * MB), 4000);
    assert.ok(moving?.leftMs, "it tells a time once the download moved");
    const real = (6.3 * GB - 710 * MB) / (15 * MB);
    assert.ok(Math.abs(moving.leftMs / 1000 - real) < 1, `about ${Math.round(real)} s left, not a minute`);
    assert.equal(downloadReading(moving, job("cancelled", 710 * MB), 5000), undefined, "none once it stops");
  });

  it("is unknown until the download has moved, then follows its speed, smoothed", () => {
    const total = 100;
    assert.equal(downloadLeft(null, { done: 0, at: 0 }, total).leftMs, null);
    const first = downloadLeft({ done: 0, at: 0, speed: null }, { done: 10, at: 1000 }, total);
    assert.equal(first.speed, 0.01);
    assert.equal(first.leftMs, 9000);
    const slower = downloadLeft({ done: 10, at: 1000, speed: 0.01 }, { done: 15, at: 2000 }, total);
    assert.ok(slower.speed !== null && slower.speed < 0.01 && slower.speed > 0.005, "smoothed between the two");
    const tooSoon = downloadLeft({ done: 10, at: 1000, speed: 0.01 }, { done: 11, at: 1200 }, total);
    assert.equal(tooSoon.speed, 0.01, "a reading too close to the last keeps its speed");
    assert.equal(tooSoon.leftMs, 8900);
  });
});
