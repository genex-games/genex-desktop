/**
 * npm in a build's resources (`scripts/vendor-npm.ts`): the pinned archive, refused when its bytes
 * differ, unpacked once per version without its manual. A local archive stands in for the registry.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { create } from "tar";
import { NPM_RELEASE, type NpmRelease, vendorNpm } from "../../scripts/vendor-npm.ts";
import { npmEntry } from "../../src/substrate/built-in-node.ts";
import { tmpDir } from "../helpers/tmp.ts";

/** An archive shaped like the registry's: every file under `package/`, the manual included. */
async function registryArchive(version: string): Promise<{ archive: string; release: NpmRelease }> {
  const dir = await tmpDir("vendor-npm-archive-");
  const npm = path.join(dir, "package");
  for (const folder of ["bin", "docs/content", "man/man1", "lib", "node_modules/semver"])
    await mkdir(path.join(npm, folder), { recursive: true });
  await writeFile(path.join(npm, "package.json"), JSON.stringify({ name: "npm", version }));
  await writeFile(path.join(npm, "LICENSE"), "The npm application\n");
  await writeFile(path.join(npm, "bin", "npm-cli.js"), "console.log('npm')\n");
  await writeFile(path.join(npm, "docs", "content", "npm.md"), "manual\n");
  await writeFile(path.join(npm, "man", "man1", "npm.1"), "manual\n");
  await writeFile(path.join(npm, "node_modules", "semver", "LICENSE"), "ISC\n");
  // A file beside `package/`: nothing outside that folder is ever written.
  await writeFile(path.join(dir, "outside.txt"), "not npm\n");
  const archive = path.join(dir, `npm-${version}.tgz`);
  await create({ gzip: true, file: archive, cwd: dir }, ["package", "outside.txt"]);
  const sha256 = createHash("sha256")
    .update(await readFile(archive))
    .digest("hex");
  return { archive, release: { version, url: `https://example.invalid/npm/-/npm-${version}.tgz`, sha256 } };
}

/** A project folder, and a download that copies `archive` and counts its requests. */
async function project(archive: string) {
  const root = await tmpDir("vendor-npm-");
  const requests: string[] = [];
  const download = async (url: string, file: string): Promise<void> => {
    requests.push(url);
    await copyFile(archive, file);
  };
  return {
    root,
    resources: path.join(root, "dist", "resources"),
    cacheDir: path.join(root, "cache"),
    requests,
    download,
  };
}

describe("npm in a build's resources", () => {
  it("pins the registry's own archive of one exact version", () => {
    assert.match(NPM_RELEASE.version, /^\d+\.\d+\.\d+$/);
    assert.equal(NPM_RELEASE.url, `https://registry.npmjs.org/npm/-/npm-${NPM_RELEASE.version}.tgz`);
    assert.match(NPM_RELEASE.sha256, /^[0-9a-f]{64}$/);
  });

  it("is the archive's package with its licenses, without its manual or anything beside it", async () => {
    const { archive, release } = await registryArchive("11.0.0");
    const { root, resources, cacheDir, download } = await project(archive);
    assert.deepEqual(await vendorNpm(root, resources, { release, cacheDir, download }), {
      version: "11.0.0",
      unpacked: true,
    });
    assert.deepEqual((await readdir(path.join(resources, "npm"))).sort(), [
      "LICENSE",
      "bin",
      "lib",
      "node_modules",
      "package.json",
    ]);
    assert.deepEqual(await readdir(resources), ["npm"], "no scratch folder and no stray file left beside it");
    assert.equal(await readFile(path.join(resources, "npm", "node_modules", "semver", "LICENSE"), "utf8"), "ISC\n");
    assert.equal(await readFile(npmEntry(path.join(resources, "npm")), "utf8"), "console.log('npm')\n");
  });

  it("is unpacked once per version, and downloaded once", async () => {
    const first = await registryArchive("11.0.0");
    const { root, resources, cacheDir, requests, download } = await project(first.archive);
    const options = { release: first.release, cacheDir, download };
    await vendorNpm(root, resources, options);
    await writeFile(path.join(resources, "npm", "marker"), "kept\n");
    assert.deepEqual(await vendorNpm(root, resources, options), { version: "11.0.0", unpacked: false });
    assert.equal(await readFile(path.join(resources, "npm", "marker"), "utf8"), "kept\n");
    // A clean build folder takes the cached archive: no second request.
    await vendorNpm(root, path.join(root, "dist2"), options);
    assert.equal(requests.length, 1);

    const next = await registryArchive("11.0.1");
    const newer = {
      release: next.release,
      cacheDir,
      download: async (_url: string, file: string) => copyFile(next.archive, file),
    };
    assert.deepEqual(await vendorNpm(root, resources, newer), { version: "11.0.1", unpacked: true });
    await assert.rejects(readFile(path.join(resources, "npm", "marker")), "the older copy is gone whole");
  });

  it("refuses bytes that are not the pinned ones, and an archive of another version, writing nothing", async () => {
    const { archive, release } = await registryArchive("11.0.0");
    const { root, resources, cacheDir, download } = await project(archive);
    const tampered = { ...release, sha256: "0".repeat(64) };
    await assert.rejects(vendorNpm(root, resources, { release: tampered, cacheDir, download }), /SHA-256/);
    await assert.rejects(readdir(path.join(resources, "npm")));

    const mislabelled = { ...release, version: "12.0.0" };
    await assert.rejects(
      vendorNpm(root, resources, { release: mislabelled, cacheDir, download }),
      /11\.0\.0.*12\.0\.0/,
    );
    assert.deepEqual(await readdir(resources), [], "the half-made copy is taken away");
  });
});
