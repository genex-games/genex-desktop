/**
 * Listing the library reads every game's folder, and most of the host asks for it: the home
 * screen, a chat's permissions, the harness's `game.list` and every `game.read`. Callers that ask
 * at the same moment share one read instead of each walking the whole library, nobody is handed a
 * listing older than their own question, and a listing that took long says where the time went.
 */
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { SECOND_MS } from "../../src/shared/duration.ts";
import type { GameProject } from "../../src/shared/game-project.ts";
import { GameWorkspaces, type SlowListing, slowListingLine } from "../../src/substrate/game-workspace.ts";
import { tmpDir } from "../helpers/tmp.ts";

const repo = path.resolve(import.meta.dirname, "../..");

/** What a test watches or fakes of a library: each folder read, the clock, the slow-listing reports. */
interface Probe {
  /** Called once for every game folder a listing reads. */
  onRead?: () => void;
  now?: () => number;
  onSlowListing?: (slow: SlowListing) => void;
}

/** A library holding `names` as game folders, each with a record of its own. */
async function library(names: readonly string[], probe: Probe = {}) {
  const base = await tmpDir("studio-game-listing-");
  const root = path.join(base, "library");
  for (const name of names) {
    await mkdir(path.join(root, name), { recursive: true });
    await writeFile(path.join(root, name, "studio.json"), JSON.stringify({ title: name }));
  }
  const games = new GameWorkspaces({
    root,
    templateDir: path.join(repo, "src", "game-template"),
    vendorDir: path.join(base, "vendor"),
    indexFile: path.join(base, "projects.json"),
    userData: path.join(base, "userData"),
    homeDir: base,
    // A game is asked for its hooked moments once each time its folder is read.
    hookEvents: () => {
      probe.onRead?.();
      return [];
    },
    ...(probe.now ? { now: probe.now } : {}),
    ...(probe.onSlowListing ? { onSlowListing: probe.onSlowListing } : {}),
  });
  return { games, root };
}

const namesOf = (games: readonly GameProject[]) => games.map((game) => game.name).sort();

describe("listing the library", () => {
  it("reads the library twice at most for any number of callers asking at once", async () => {
    const names = ["amber-run", "birch-maze", "cobalt-cave"];
    let reads = 0;
    const { games } = await library(names, { onRead: () => reads++ });

    const listings = await Promise.all(Array.from({ length: 8 }, () => games.list()));

    for (const listed of listings) assert.deepEqual(namesOf(listed), names);
    // The first caller's read, and one more shared by the seven who asked while it ran.
    assert.equal(reads, 2 * names.length);
  });

  it("reads the library afresh for a caller who asks once the last read has ended", async () => {
    let reads = 0;
    const { games } = await library(["amber-run"], { onRead: () => reads++ });

    await games.list();
    await games.list();

    assert.equal(reads, 2);
  });

  it("never answers with a read that began before the question", async () => {
    let asked: Promise<GameProject[]> | undefined;
    const made = "made-meanwhile";
    const probe: Probe = {};
    const { games, root } = await library(["amber-run"], probe);
    // The first read is past the folder's listing when it reads a game: a game made then, and a
    // caller who asks right after making it, are too late for that read.
    probe.onRead = () => {
      if (asked) return;
      mkdirSync(path.join(root, made));
      asked = games.list();
    };

    const first = await games.list();

    assert.deepEqual(namesOf(first), ["amber-run"]);
    assert.ok(asked, "the first read asked again while it was under way");
    assert.deepEqual(namesOf(await asked), ["amber-run", made]);
  });

  it("gives every caller a listing of its own", async () => {
    const { games } = await library(["amber-run"]);

    const [, second, third] = await Promise.all([games.list(), games.list(), games.list()]);
    const [mine] = second;
    assert.ok(mine);
    mine.title = "changed by one caller";
    second.length = 0;

    assert.deepEqual(
      third.map((game) => game.title),
      ["amber-run"],
    );
  });

  it("fails every caller of a read that failed, and reads again for the next one", async () => {
    let fail = true;
    const probe: Probe = {};
    const { games } = await library(["amber-run"], probe);
    probe.onRead = () => {
      if (fail) throw new Error("the folder could not be read");
    };

    const failed = await Promise.allSettled([games.list(), games.list()]);
    fail = false;

    assert.deepEqual(
      failed.map((result) => result.status),
      ["rejected", "rejected"],
    );
    assert.deepEqual(namesOf(await games.list()), ["amber-run"]);
  });
});

describe("a slow listing of the library", () => {
  it("reports a listing that took long, with the folders that took longest", async () => {
    const names = ["amber-run", "birch-maze", "cobalt-cave", "dusk-harbor"];
    const reports: SlowListing[] = [];
    let clock = 0;
    // Each folder costs more than the one read before it: 1 s, 2 s, 3 s and 4 s.
    let cost = 0;
    const { games } = await library(names, {
      now: () => clock,
      onRead: () => {
        cost += SECOND_MS;
        clock += cost;
      },
      onSlowListing: (slow) => reports.push(slow),
    });

    await games.list();

    const [slow] = reports;
    assert.equal(reports.length, 1);
    assert.ok(slow);
    assert.equal(slow.games, names.length);
    assert.equal(slow.ms, 10 * SECOND_MS);
    assert.deepEqual(
      slow.slowest.map((game) => game.ms),
      [4 * SECOND_MS, 3 * SECOND_MS, 2 * SECOND_MS],
    );
    // Which folder is read first is the disk's order: the three named are three of the library's.
    const named = slow.slowest.map((game) => game.name);
    assert.equal(new Set(named).size, named.length);
    assert.ok(named.every((name) => names.includes(name)));
  });

  it("writes a slow listing as one line of whole seconds", () => {
    const line = slowListingLine({
      games: 23,
      ms: 212_400,
      slowest: [
        { name: "dusk-harbor", ms: 180_200 },
        { name: "amber-run", ms: 20_700 },
      ],
    });

    assert.equal(
      line,
      "listing the library took 212 s for 23 game folders; slowest: dusk-harbor 180 s, amber-run 21 s",
    );
  });

  it("reports nothing for a listing that was quick", async () => {
    const reports: SlowListing[] = [];
    let clock = 0;
    const { games } = await library(["amber-run", "birch-maze"], {
      now: () => clock,
      onRead: () => {
        clock += SECOND_MS;
      },
      onSlowListing: (slow) => reports.push(slow),
    });

    await games.list();

    assert.deepEqual(reports, []);
  });
});
