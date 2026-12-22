/**
 * The official Node.js a Mac without one downloads (`src/substrate/node-download.ts`): which
 * archive a processor gets, that only the program, its npm and its licence are unpacked, into a
 * folder that exists only once it is whole, and that a failed download or unpack leaves no Node.
 * The archive here is a stand-in made by `tar`; the real one is fetched only by the app.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { create } from "tar";
import type { DownloadFile } from "../../src/substrate/bonsai/manifest.ts";
import { npmEntry } from "../../src/substrate/built-in-node.ts";
import {
  downloadNode,
  installedNode,
  NODE_RELEASE,
  nodeArchive,
  nodeHome,
  nodeRunsOn,
  usableNode,
} from "../../src/substrate/node-download.ts";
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

describe("the macOS the pinned Node.js starts on", () => {
  it("is 13.5 and later, by the kernel's release", () => {
    const table: Array<[string, boolean]> = [
      ["21.6.0", false], // macOS 12, which the app itself still runs on
      ["22.5.0", false], // macOS 13.4
      ["22.6.0", true], // macOS 13.5
      ["23.0.0", true],
      ["25.1.0", true],
      ["", false],
      ["not a release", false],
    ];
    for (const [release, runs] of table) assert.equal(nodeRunsOn(release), runs, release);
  });

  it("gets no download where it would not start", async () => {
    const tools = await tmpDir("node-download-");
    const fetched: string[] = [];
    const options = { tools, signal: never, arch: "arm64", fetchArchive: handsOver("", fetched) };
    assert.equal(await downloadNode({ ...options, darwinRelease: "21.6.0" }), null);
    assert.deepEqual(fetched, []);
    assert.deepEqual(await readdir(tools), []);
  });
});

describe("the downloaded Node to run now", () => {
  /** A complete Node of `version` under `tools`; without its npm when `whole` is false. */
  async function home(tools: string, version: string, whole = true): Promise<void> {
    const root = nodeHome(tools, version);
    await mkdir(path.join(root, "bin"), { recursive: true });
    await writeFile(path.join(root, "bin", "node"), "");
    if (!whole) return;
    await mkdir(path.join(root, "lib", "node_modules", "npm", "bin"), { recursive: true });
    await writeFile(npmEntry(path.join(root, "lib", "node_modules", "npm")), "");
  }

  it("is the pinned one when it is there", async () => {
    const tools = await tmpDir("node-download-");
    await home(tools, "9.9.9");
    await home(tools, "10.0.0");
    const usable = await usableNode(tools, "9.9.9");
    assert.equal(usable?.pinned, true);
    assert.equal(usable?.runtime.program, path.join(nodeHome(tools, "9.9.9"), "bin", "node"));
  });

  it("is otherwise the newest complete one an earlier version left, by number and not by spelling", async () => {
    const tools = await tmpDir("node-download-");
    await home(tools, "9.9.9");
    await home(tools, "10.2.0");
    await home(tools, "10.10.0", false);
    await mkdir(path.join(tools, "node-v99.0.0.staging", "bin"), { recursive: true });
    await mkdir(path.join(tools, "node-vnext", "bin"), { recursive: true });
    const usable = await usableNode(tools, "11.0.0");
    assert.equal(usable?.pinned, false);
    assert.equal(usable?.runtime.program, path.join(nodeHome(tools, "10.2.0"), "bin", "node"));
  });

  it("is none in a folder without one, or that is not there", async () => {
    const tools = await tmpDir("node-download-");
    assert.equal(await usableNode(tools, "9.9.9"), null);
    assert.equal(await usableNode(path.join(tools, "missing"), "9.9.9"), null);
  });
});

describe("a download whose connection is lost", () => {
  it("ends the try at once, with no Node and nothing unpacked, instead of reconnecting for minutes", async () => {
    // One server hangs up on every request; the other address has nothing listening at all.
    const server = createServer((request) => request.socket.destroy());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const refusedPort = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));
    try {
      for (const lost of [port, refusedPort]) {
        const tools = await tmpDir("node-download-");
        const name = `${ROOT}.tar.gz`;
        const archive = { name, url: `http://127.0.0.1:${lost}/${name}`, bytes: 1024, sha256: "0".repeat(64) };
        const began = Date.now();
        await assert.rejects(
          downloadNode({ tools, signal: never, archive, version: VERSION }),
          /Lost the connection to nodejs\.org/,
        );
        assert.ok(Date.now() - began < 2000, "no pause before giving up");
        assert.equal(await installedNode(tools, VERSION), null);
        await assert.rejects(stat(nodeHome(tools, VERSION)));
      }
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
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
