/**
 * The official Node.js a Mac without one downloads (`src/substrate/node-download.ts`): which
 * archive a processor gets, that only the program, its npm and its licence are unpacked, into a
 * folder that exists only once it is whole, and that a failed download or unpack leaves no Node.
 * The archive here is a stand-in made by `tar`; the real one is fetched only by the app.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { create } from "tar";
import type { DownloadFile } from "../../src/substrate/bonsai/manifest.ts";
import { npmEntry } from "../../src/substrate/built-in-node.ts";
import { downloadNode, installedNode, NODE_RELEASE, nodeArchive, nodeHome } from "../../src/substrate/node-download.ts";
import { tmpDir } from "../helpers/tmp.ts";

const VERSION = "9.9.9";
const ROOT = `node-v${VERSION}-darwin-arm64`;
/** No Windows machine has `/usr/bin/tar`, and no Windows app downloads this Node. */
const SKIP = process.platform === "win32" && "macOS's tar unpacks this archive";

/** A release archive as nodejs.org lays one out, with the parts a Mac does not need. */
async function release(dir: string): Promise<{ archive: DownloadFile; file: string }> {
  const root = path.join(dir, "made", ROOT);
  const npm = path.join(root, "lib", "node_modules", "npm");
  await mkdir(path.join(root, "bin"), { recursive: true });
  await mkdir(path.join(npm, "bin"), { recursive: true });
  await mkdir(path.join(root, "include", "node"), { recursive: true });
  await writeFile(path.join(root, "bin", "node"), "#!/bin/sh\necho node\n", { mode: 0o755 });
  await symlink("../lib/node_modules/npm/bin/npm-cli.js", path.join(root, "bin", "npm"));
  await writeFile(npmEntry(npm), "// npm\n");
  await writeFile(path.join(root, "LICENSE"), "Node.js is licensed for use as follows\n");
  await writeFile(path.join(root, "include", "node", "node.h"), "// headers\n");
  const name = `${ROOT}.tar.gz`;
  const file = path.join(dir, "made", name);
  await create({ gzip: true, file, cwd: path.join(dir, "made") }, [ROOT]);
  const { size } = await stat(file);
  return { archive: { name, url: `https://nodejs.org/dist/v${VERSION}/${name}`, bytes: size, sha256: "" }, file };
}

/** A fetch that hands over the archive made above, as a verified download would leave it. */
function handsOver(file: string, fetched: string[]) {
  return async (archive: DownloadFile, directory: string): Promise<string> => {
    fetched.push(archive.url);
    await mkdir(directory, { recursive: true });
    const target = path.join(directory, archive.name);
    await writeFile(target, await readFile(file));
    return target;
  };
}

const never = new AbortController().signal;

describe("the pinned Node.js release", () => {
  it("has an archive from nodejs.org for each Mac processor, named for its version", () => {
    for (const arch of ["arm64", "x64"]) {
      const archive = nodeArchive(arch);
      assert.ok(archive);
      const url = new URL(archive.url);
      assert.equal(`${url.protocol}//${url.host}`, "https://nodejs.org");
      assert.equal(url.pathname, `/dist/v${NODE_RELEASE.version}/node-v${NODE_RELEASE.version}-darwin-${arch}.tar.xz`);
      assert.equal(archive.name, path.posix.basename(url.pathname));
      assert.match(archive.sha256, /^[0-9a-f]{64}$/);
    }
  });

  it("has none for a processor Node.js publishes no macOS build for", async () => {
    for (const arch of ["ppc64", "ia32", "", "arm64/../x64", "__proto__"]) assert.equal(nodeArchive(arch), null, arch);
    const tools = await tmpDir("node-download-");
    const fetched: string[] = [];
    const got = await downloadNode({ tools, signal: never, arch: "riscv64", fetchArchive: handsOver("", fetched) });
    assert.equal(got, null);
    assert.deepEqual(fetched, []);
    assert.deepEqual(await readdir(tools), []);
  });
});

describe("downloading Node.js", { skip: SKIP }, () => {
  it("unpacks the program, its npm and its licence, and nothing else of the release", async () => {
    const tools = await tmpDir("node-download-");
    const { archive, file } = await release(tools);
    const fetched: string[] = [];
    const options = { tools, signal: never, archive, version: VERSION, fetchArchive: handsOver(file, fetched) };
    assert.equal(await installedNode(tools, VERSION), null);

    const runtime = await downloadNode(options);
    const home = nodeHome(tools, VERSION);
    assert.deepEqual(runtime, {
      program: path.join(home, "bin", "node"),
      npm: path.join(home, "lib", "node_modules", "npm"),
      appAsNode: false,
    });
    assert.deepEqual((await readdir(home)).sort(), ["LICENSE", "bin", "lib"]);
    assert.deepEqual(await readdir(path.join(home, "bin")), ["node"]);
    assert.equal((await stat(path.join(home, "bin", "node"))).mode & 0o111, 0o111, "the program can be run");
    assert.deepEqual(await readdir(path.join(tools, "downloads")), [], "the archive is not kept");
    assert.deepEqual(await installedNode(tools, VERSION), runtime);

    assert.deepEqual(await downloadNode(options), runtime);
    assert.equal(fetched.length, 1, "a Node that is there is not fetched again");
  });

  it("keeps only the pinned version's folder", async () => {
    const tools = await tmpDir("node-download-");
    const { archive, file } = await release(tools);
    await mkdir(path.join(tools, "node-v1.0.0", "bin"), { recursive: true });
    await mkdir(path.join(tools, "node-v1.0.0.staging"), { recursive: true });
    await mkdir(path.join(tools, "bin"), { recursive: true });
    await downloadNode({ tools, signal: never, archive, version: VERSION, fetchArchive: handsOver(file, []) });
    const kept = (await readdir(tools)).filter((name) => name !== "made").sort();
    assert.deepEqual(kept, ["bin", "downloads", `node-v${VERSION}`]);
  });

  it("leaves no Node when the archive cannot be had", async () => {
    const tools = await tmpDir("node-download-");
    const { archive } = await release(tools);
    const refuse = async (): Promise<string> => {
      throw new Error("Integrity check failed");
    };
    await assert.rejects(
      downloadNode({ tools, signal: never, archive, version: VERSION, fetchArchive: refuse }),
      /Integrity check failed/,
    );
    assert.equal(await installedNode(tools, VERSION), null);
    await assert.rejects(stat(nodeHome(tools, VERSION)));
  });

  it("leaves no Node when the archive holds no program, and a half-made one is made again", async () => {
    const tools = await tmpDir("node-download-");
    const { archive, file } = await release(tools);
    const options = { tools, signal: never, archive, version: VERSION, fetchArchive: handsOver(file, []) };
    const partly = async (_archive: string, stage: string): Promise<void> => {
      await mkdir(path.join(stage, "bin"), { recursive: true });
      throw new Error("tar: Not found in archive");
    };
    await assert.rejects(downloadNode({ ...options, unpack: partly }), /Not found in archive/);
    await assert.rejects(stat(nodeHome(tools, VERSION)), "a folder that exists is a whole Node");
    assert.equal(await installedNode(tools, VERSION), null);
    // A folder with a program and no npm, as an interrupted copy could leave, is replaced.
    await mkdir(path.join(nodeHome(tools, VERSION), "bin"), { recursive: true });
    await writeFile(path.join(nodeHome(tools, VERSION), "bin", "node"), "");
    assert.equal(await installedNode(tools, VERSION), null);
    assert.ok(await downloadNode(options));
  });
});
