/**
 * The list an Unreal project keeps of what an agent installed from Fab (`fab-installs.json` beside
 * its `.uproject`): a remix leaves Fab's files with the game's owner, so the list goes instead and
 * the remixer's agent installs the same listings again. An install is noted once the editor took
 * it, with the arguments it took. The project is the user's: nothing is written through a link, over
 * a folder or beside a project that is gone, a file that is no list of Genex's stays as it is, and a
 * note that can't be kept fails nothing: the connector learns it and tells the agent.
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

/** Unreal's own answers, as 5.9.0 and 5.8.4 sent them for the free Megascans rock (2026-12-15 and 12-17). */
const REAL = {
  taken:
    '{"returnValue":"{\\"listingId\\":\\"5fc66c1c-7dfd-4e4c-ae11-882c25c1d9e4\\",\\"assetFormat\\":\\"gltf\\",\\"title\\":\\"Icelandic Porous Rock\\",\\"status\\":\\"handed-to-editor\\",\\"kind\\":\\"content\\",\\"message\\":\\"The download has started. Import progress appears in the editor; the asset is not ready yet.\\"}"}',
  chooseFile:
    '{"returnValue":"{\\"listingId\\":\\"5fc66c1c-7dfd-4e4c-ae11-882c25c1d9e4\\",\\"assetFormat\\":\\"gltf\\",\\"title\\":\\"Icelandic Porous Rock\\",\\"status\\":\\"choose-file\\",\\"files\\":[{\\"fileId\\":\\"e43ec442e96147d5ac13e51d09831a2a\\",\\"fileName\\":\\"icelandic_porous_rock_sjzoo_ue_low.zip\\"}],\\"message\\":\\"Fab has several files for this format and nothing was downloaded.\\"}"}',
  notFound: "Tool 'FabToolset.FabToolset.InstallFabListing' not found",
};

describe("the Fab install an editor call was", () => {
  it("reads Unreal's real answers: the download handed over is an install, the files to choose from are none", () => {
    assert.deepEqual(fabInstallOf(installCall(ROCK), [{ type: "text", text: REAL.taken }]), ROCK);
    // Unreal 5.9 runs the qualified name beside its toolset; alone, both versions refuse it.
    const qualified = installCall(ROCK, "FabToolset.FabToolset.InstallFabListing");
    assert.deepEqual(fabInstallOf(qualified, [{ type: "text", text: REAL.taken }]), ROCK);
    const { fileId: _file, ...unpicked } = ROCK;
    assert.equal(fabInstallOf(installCall(unpicked), [{ type: "text", text: REAL.chooseFile }]), undefined);
    const alone = installCall(ROCK, "FabToolset.FabToolset.InstallFabListing", null);
    assert.equal(fabInstallOf(alone, [{ type: "text", text: REAL.notFound }]), undefined);
  });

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
      ["arguments as text that is no JSON", installCall("listingId=5fc66c1c")],
      ["arguments as the text of a list", installCall(JSON.stringify([ROCK]))],
      ["arguments as a list", installCall([ROCK])],
      ["no listing", installCall({ assetFormat: "gltf" })],
      ["no format", installCall({ listingId: ROCK.listingId })],
      ["an empty listing", installCall({ ...ROCK, listingId: "" })],
      ["a listing that is no text", installCall({ ...ROCK, listingId: 7 })],
      ["a listing too long to be one", installCall({ ...ROCK, listingId: long })],
      ["a format that is no text", installCall({ ...ROCK, assetFormat: ["gltf"] })],
      ["no call", undefined],
    ];
    for (const [why, call] of calls) {
      assert.equal(fabInstallOf(call as Record<string, unknown> | undefined, TAKEN), undefined, why);
    }
  });

  it("reads arguments an agent sent as their JSON text, as Unreal does", () => {
    assert.deepEqual(fabInstallOf(installCall(JSON.stringify(ROCK)), TAKEN), ROCK);
  });

  it("keeps the install without an optional argument it can't keep whole: the listing still installs again", () => {
    const { title: _title, ...untitled } = ROCK;
    const { fileId: _file, ...unpicked } = ROCK;
    const { engineVersion: _version, ...anyVersion } = TUNNELS;
    assert.deepEqual(fabInstallOf(installCall({ ...ROCK, title: "x".repeat(301) }), TAKEN), untitled);
    assert.deepEqual(fabInstallOf(installCall({ ...ROCK, fileId: { $ne: "" } }), TAKEN), unpicked);
    assert.deepEqual(fabInstallOf(installCall({ ...TUNNELS, engineVersion: 5.8 }), TAKEN), anyVersion);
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
    assert.equal(await notes.took(file, ROCK), true);
    assert.equal(await notes.took(file, TUNNELS), true);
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
    assert.equal(await notes.took(file, ROCK), true, "an install the list already holds is noted");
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

  it("fills an empty file, and drops entries no install could be", async () => {
    const texts: Array<[string, string]> = [
      ["an empty file", ""],
      ["only blank lines", "\n\n"],
      ["a list written by hand, without a version", JSON.stringify({ installs: [] })],
      [
        "installs that are none",
        JSON.stringify({ version: 1, installs: [7, null, { listingId: "only" }, { assetFormat: "gltf" }] }),
      ],
    ];
    for (const [why, text] of texts) {
      const { file, list } = await project();
      await writeFile(list, text);
      assert.equal(await fabInstallNotes().took(file, ROCK), true, why);
      assert.deepEqual((await listed(list)).installs, [ROCK], why);
    }
  });

  it("keeps a listed install whose optional argument it can't read, without that argument", async () => {
    const { file, list } = await project();
    const hand = { ...TUNNELS, engineVersion: 5.8, title: "x".repeat(301) };
    await writeFile(list, JSON.stringify({ version: 1, installs: [hand] }));
    await fabInstallNotes().took(file, ROCK);
    const { engineVersion: _version, title: _title, ...kept } = TUNNELS;
    assert.deepEqual((await listed(list)).installs, [kept, ROCK]);
  });

  it("leaves a file it can't read as its list exactly as it is, and says the install was not noted", async () => {
    const theirs = JSON.stringify({ version: 1, installs: [TUNNELS] }, null, 2);
    const texts: Array<[string, string]> = [
      ["a merge left its marks", `<<<<<<< ours\n${theirs}\n=======\n${theirs}\n>>>>>>> theirs\n`],
      ["cut off", '{"installs":[{"listingId":"a"'],
      ["another shape", JSON.stringify(["a", "b"])],
      ["someone else's file of that name", JSON.stringify({ version: 1, packs: ["Subway"] })],
      ["installs that are no list", JSON.stringify({ version: 1, installs: { a: ROCK } })],
      ["a newer Genex's list", JSON.stringify({ version: 2, installs: [{ ...TUNNELS, seat: "team" }] })],
      ["a version that is no number", JSON.stringify({ version: "1", installs: [TUNNELS] })],
    ];
    for (const [why, text] of texts) {
      const { dir, file, list } = await project();
      await writeFile(list, text);
      assert.equal(await fabInstallNotes().took(file, ROCK), false, why);
      assert.equal(await readFile(list, "utf8"), text, why);
      assert.deepEqual((await readdir(dir)).sort(), ["Strike.uproject", FAB_INSTALLS_FILE].sort(), why);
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

  it("drops the oldest until the list fits the size it reads back, so a full list still takes the next install", async () => {
    const { file, list } = await project();
    const notes = fabInstallNotes();
    const wide = (n: number): FabInstall => ({
      listingId: `wide-${n}`,
      assetFormat: "unreal-engine",
      engineVersion: "é".repeat(300),
      distributionMethod: "é".repeat(300),
      title: "é".repeat(300),
      fileId: "é".repeat(300),
    });
    const many = Array.from({ length: 200 }, (_, n) => wide(n));
    for (const install of many) await notes.took(file, install);
    assert.ok((await lstat(list)).size <= 256 * 1024, "the list stays one Genex reads back");
    assert.equal(await notes.took(file, ROCK), true);
    const { installs } = await listed(list);
    assert.deepEqual(installs.at(-1), ROCK);
    assert.deepEqual(installs.at(-2), many.at(-1), "the newest stay");
    assert.ok(installs.length < many.length, "the oldest went");
  });

  it("writes nothing where the list's place is not a plain small file, and never throws", async () => {
    const outside = path.join(await tmpDir("genex-fab-outside-"), "secrets.json");
    await writeFile(outside, "the user's own");

    const folder = await project();
    await mkdir(folder.list);
    assert.equal(await fabInstallNotes().took(folder.file, ROCK), false);
    assert.ok((await lstat(folder.list)).isDirectory(), "a folder there stays a folder");
    assert.deepEqual(await readdir(folder.list), []);

    const big = await project();
    const text = JSON.stringify({ installs: [], pad: "x".repeat(300 * 1024) });
    await writeFile(big.list, text);
    assert.equal(await fabInstallNotes().took(big.file, ROCK), false);
    assert.equal(await readFile(big.list, "utf8"), text, "a file too big to be the list stays as it is");

    const gone = await project();
    assert.equal(await fabInstallNotes().took(path.join(gone.dir, "Moved", "Strike.uproject"), ROCK), false);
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
    assert.equal(await notes.took(blocked.file, ROCK), false);
    assert.equal(await notes.took(fine.file, TUNNELS), true);
    assert.deepEqual((await listed(fine.list)).installs, [TUNNELS]);
  });
});
