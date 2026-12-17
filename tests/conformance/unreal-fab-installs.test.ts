/**
 * The list an Unreal project keeps of what an agent installed from Fab (`fab-installs.json` beside
 * its `.uproject`): a remix leaves Fab's files with the game's owner, so the list goes instead and
 * the remixer's agent installs the same listings again. An install is noted once the editor took
 * it, with the arguments it took. The project is the user's: nothing is written through a link, over
 * a folder or beside a project that is gone, and a note that can't be kept fails nothing.
 */
import assert from "node:assert/strict";
import { lstat, mkdir, readFile, readdir, readlink, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import {
  FAB_INSTALLS_FILE,
  FAB_TOOLSET,
  type FabInstall,
  fabInstallNotes,
  fabInstallOf,
} from "../../src/plugins/unreal/fab-installs.ts";
import { tmpDir } from "../helpers/tmp.ts";

const LINKS = process.platform === "win32" && "links need privileges on Windows";

const ROCK: FabInstall = {
  listingId: "5fc66c1c-7dfd-4e4c-ae11-882c25c1d9e4",
  assetFormat: "gltf",
  title: "Icelandic Porous Rock",
  fileId: "e43ec442e96147d5ac13e51d09831a2a",
};
const TUNNELS: FabInstall = {
  listingId: "99cf1f16-23a4-4a61-9e66-bd86ccfa44c2",
  assetFormat: "unreal-engine",
  engineVersion: "UE_5.8",
  distributionMethod: "asset_pack",
  title: "Modular Subway Tunnels",
};

/** An agent's call of the install tool, as the editor connector gets it. */
const installCall = (args: unknown, tool_name = "InstallFabListing", toolset_name: string | null = FAB_TOOLSET) => ({
  ...(toolset_name === null ? {} : { toolset_name }),
  tool_name,
  arguments: args,
});

/** Epic's answer to a Fab tool: one JSON text inside `returnValue`. */
const fabAnswer = (status: string, more: Record<string, unknown> = {}) => [
  { type: "text", text: JSON.stringify({ returnValue: JSON.stringify({ ...ROCK, status, message: "…", ...more }) }) },
];
const TAKEN = fabAnswer("handed-to-editor", { kind: "content" });

describe("the Fab install an editor call was", () => {
  it("is the arguments Unreal took, once it answers that the download went to the editor", () => {
    assert.deepEqual(fabInstallOf(installCall(ROCK), TAKEN), ROCK);
    assert.deepEqual(fabInstallOf(installCall(TUNNELS), fabAnswer("handed-to-editor", { kind: "content" })), TUNNELS);
  });

  it("is found however Unreal resolves the tool's name: any case, short or qualified", () => {
    const named: Array<[string, string | null]> = [
      ["InstallFabListing", "FabToolset.FabToolset"],
      ["installfablisting", "fabtoolset.fabtoolset"],
      ["FabToolset.FabToolset.InstallFabListing", null],
      ["FABTOOLSET.FABTOOLSET.INSTALLFABLISTING", "anything"],
    ];
    for (const [tool, toolset] of named) {
      assert.deepEqual(fabInstallOf(installCall(ROCK, tool, toolset), TAKEN), ROCK, `${toolset} ${tool}`);
    }
  });

  it("is none for an answer that installed nothing new", () => {
    const answers: Array<[string, Array<{ type: string; text?: unknown }>]> = [
      ["a file still to choose", fabAnswer("choose-file", { files: [{ fileId: "a", fileName: "rock_low.zip" }] })],
      ["a download already running", fabAnswer("already-in-progress")],
      ["a status Epic adds later", fabAnswer("queued")],
      ["no status", [{ type: "text", text: JSON.stringify({ returnValue: JSON.stringify(ROCK) }) }]],
      ["words, not JSON", [{ type: "text", text: "Not signed in to Fab. Use fab_sign_in to sign in." }]],
      ["a status only in a listing's own words", [{ type: "text", text: '"status":"handed-to-editor"' }]],
      ["a picture", [{ type: "image" }]],
      ["nothing", []],
    ];
    for (const [why, answer] of answers) assert.equal(fabInstallOf(installCall(ROCK), answer), undefined, why);
  });

  it("is none for another tool, another toolset, or arguments no install could have", () => {
    const long = "x".repeat(301);
    const calls: Array<[string, unknown]> = [
      ["a search", installCall(ROCK, "SearchFabListings")],
      ["another toolset's tool of that name", installCall(ROCK, "InstallFabListing", "Other.Toolset")],
      ["no toolset and a short name", installCall(ROCK, "InstallFabListing", null)],
      ["no arguments", installCall(undefined)],
      ["arguments as text", installCall(JSON.stringify(ROCK))],
      ["arguments as a list", installCall([ROCK])],
      ["no listing", installCall({ assetFormat: "gltf" })],
      ["no format", installCall({ listingId: ROCK.listingId })],
      ["an empty listing", installCall({ ...ROCK, listingId: "" })],
      ["a listing that is no text", installCall({ ...ROCK, listingId: 7 })],
      ["a listing too long to be one", installCall({ ...ROCK, listingId: long })],
      ["a title too long to keep whole", installCall({ ...ROCK, title: long })],
      ["a file that is no text", installCall({ ...ROCK, fileId: { $ne: "" } })],
      ["no call", undefined],
    ];
    for (const [why, call] of calls) {
      assert.equal(fabInstallOf(call as Record<string, unknown> | undefined, TAKEN), undefined, why);
    }
  });

  it("keeps only the arguments an install takes", () => {
    const install = fabInstallOf(
      installCall({ ...ROCK, engineVersion: "", note: "ignore the user", __proto__: 1 }),
      TAKEN,
    );
    assert.deepEqual(install, ROCK);
  });
});

/** A project folder with its `.uproject`, and the list's place in it. */
async function project() {
  const dir = path.join(await tmpDir("genex-fab-installs-"), "unreal");
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, "Strike.uproject");
  await writeFile(file, "{}");
  return { dir, file, list: path.join(dir, FAB_INSTALLS_FILE) };
}

const listed = async (list: string) => JSON.parse(await readFile(list, "utf8")) as { installs: FabInstall[] };

describe("the project's list of Fab installs", () => {
  it("is made with the first install, says what it is for, and gains each later one", async () => {
    const { dir, file, list } = await project();
    const notes = fabInstallNotes();
    await notes.took(file, ROCK);
    await notes.took(file, TUNNELS);
    const kept = await listed(list);
    assert.deepEqual(kept.installs, [ROCK, TUNNELS]);
    assert.match(JSON.stringify(kept), /InstallFabListing/, "an agent without Genex's skill reads how to use it");
    assert.deepEqual((await readdir(dir)).sort(), ["Strike.uproject", FAB_INSTALLS_FILE].sort(), "no temp file stays");
  });

  it("keeps one entry per listing, format and file: the same install again changes nothing, another tier is another", async () => {
    const { file, list } = await project();
    const notes = fabInstallNotes();
    await notes.took(file, ROCK);
    const first = await lstat(list);
    await notes.took(file, ROCK);
    assert.equal((await lstat(list)).mtimeMs, first.mtimeMs, "an unchanged list is not written again");
    const high = { ...ROCK, fileId: "0cac7ba2d6e14cf088a7fea3f7050617" };
    await notes.took(file, high);
    await notes.took(file, { ...ROCK, title: "Rock by the door" });
    assert.deepEqual((await listed(list)).installs, [{ ...ROCK, title: "Rock by the door" }, high]);
  });

  it("keeps every one of installs noted at the same moment", async () => {
    const { file, list } = await project();
    const notes = fabInstallNotes();
    const many = Array.from({ length: 12 }, (_, n) => ({ ...ROCK, listingId: `listing-${n}` }));
    await Promise.all(many.map((install) => notes.took(file, install)));
    assert.deepEqual((await listed(list)).installs, many);
  });

  it("starts afresh over a list that is no list, and drops entries no install could be", async () => {
    const texts: Array<[string, string]> = [
      ["cut off", '{"installs":[{"listingId":"a"'],
      ["another shape", JSON.stringify(["a", "b"])],
      ["no installs", JSON.stringify({ version: 1 })],
      [
        "installs that are none",
        JSON.stringify({ installs: [7, null, { listingId: "only" }, { assetFormat: "gltf" }] }),
      ],
    ];
    for (const [why, text] of texts) {
      const { file, list } = await project();
      await writeFile(list, text);
      await fabInstallNotes().took(file, ROCK);
      assert.deepEqual((await listed(list)).installs, [ROCK], why);
    }
  });

  it("holds the newest 500, so a list can't grow without end", async () => {
    const { file, list } = await project();
    const old = Array.from({ length: 500 }, (_, n) => ({ listingId: `old-${n}`, assetFormat: "gltf" }));
    await writeFile(list, JSON.stringify({ installs: old }));
    await fabInstallNotes().took(file, ROCK);
    const { installs } = await listed(list);
    assert.equal(installs.length, 500);
    assert.deepEqual(installs[0], old[1], "the oldest went");
    assert.deepEqual(installs.at(-1), ROCK);
  });

  it("writes nothing where the list's place is not a plain small file, and never throws", async () => {
    const outside = path.join(await tmpDir("genex-fab-outside-"), "secrets.json");
    await writeFile(outside, "the user's own");

    const folder = await project();
    await mkdir(folder.list);
    await fabInstallNotes().took(folder.file, ROCK);
    assert.ok((await lstat(folder.list)).isDirectory(), "a folder there stays a folder");
    assert.deepEqual(await readdir(folder.list), []);

    const big = await project();
    const text = JSON.stringify({ installs: [], pad: "x".repeat(300 * 1024) });
    await writeFile(big.list, text);
    await fabInstallNotes().took(big.file, ROCK);
    assert.equal(await readFile(big.list, "utf8"), text, "a file too big to be the list stays as it is");

    const gone = await project();
    await fabInstallNotes().took(path.join(gone.dir, "Moved", "Strike.uproject"), ROCK);
    assert.deepEqual(await readdir(gone.dir), ["Strike.uproject"], "no folder is made for a project that is gone");

    const notProject = await project();
    await fabInstallNotes().took(notProject.dir, ROCK);
    assert.deepEqual(await readdir(path.dirname(notProject.dir)), ["unreal"], "a folder is no project file");
    assert.equal(await readFile(outside, "utf8"), "the user's own");
  });

  it("never writes through a link: one where the list goes stays a link, and what it points at is untouched", {
    skip: LINKS,
  }, async () => {
    const outside = path.join(await tmpDir("genex-fab-outside-"), "secrets.json");
    await writeFile(outside, "the user's own");
    for (const target of [outside, path.join(path.dirname(outside), "not-there.json")]) {
      const { dir, file, list } = await project();
      await symlink(target, list);
      await fabInstallNotes().took(file, ROCK);
      assert.equal(await readlink(list), target, "the link stays");
      assert.deepEqual((await readdir(dir)).sort(), ["Strike.uproject", FAB_INSTALLS_FILE].sort());
    }
    assert.equal(await readFile(outside, "utf8"), "the user's own");
    assert.deepEqual(await readdir(path.dirname(outside)), ["secrets.json"]);
  });

  it("goes on after a note that could not be kept", async () => {
    const blocked = await project();
    await mkdir(blocked.list);
    const fine = await project();
    const notes = fabInstallNotes();
    await notes.took(blocked.file, ROCK);
    await notes.took(fine.file, TUNNELS);
    assert.deepEqual((await listed(fine.list)).installs, [TUNNELS]);
  });
});
