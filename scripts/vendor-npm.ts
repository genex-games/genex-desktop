/**
 * Vendor npm into the app's resources, for a computer with no Node.js or npm of its own
 * (`src/substrate/built-in-node.ts` owns the layout and writes the stand-ins that run it).
 *
 * Downloaded at build time, not taken from `node_modules`: npm as a dependency would put its own
 * `npm` and `npx` first on the PATH of every `npm run` script here, and `npm run deps` would then
 * have that copy delete itself. The registry's archive is pinned by version and SHA-256, and bytes
 * whose digest differs are refused before anything is unpacked. It is cached, so a second build
 * makes no request. Its manual (`docs`, `man`) stays behind; each package it bundles keeps its own
 * license file.
 *
 * Moving to a newer npm: take the version the app's Node line ships with, pin its archive's
 * SHA-256 (the registry's `dist.integrity` is the same bytes' SHA-512), then build a web game on a
 * computer without Node on each system.
 */
import { mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { extract } from "tar";
import { NPM_DIR, vendoredNpmVersion } from "../src/substrate/built-in-node.ts";
import { type Download, fetchTo, verifiedArchive } from "./pinned-download.ts";

/** An npm release: its version, where the registry serves its archive, and that archive's SHA-256. */
export interface NpmRelease {
  version: string;
  url: string;
  sha256: string;
}

/** The npm every build ships: the one Node 24 itself comes with. */
export const NPM_RELEASE: NpmRelease = {
  version: "11.19.1",
  url: "https://registry.npmjs.org/npm/-/npm-11.19.1.tgz",
  sha256: "9f58bff01604cb1b14008fef14dceb14d836a49225e45c6c2e37de3be3e707f0",
};

/** The folder every file of a registry archive sits in. */
const ARCHIVE_ROOT = "package";
/** What of the archive stays behind: npm's manual. */
const LEFT_OUT = ["docs", "man"] as const;

const MESSAGE = {
  version: (got: string | null, want: string) =>
    `the npm archive holds version ${got ?? "none"}, not the pinned ${want}`,
} as const;

export interface VendoredNpm {
  version: string;
  /** False when the resources already held this version and nothing was unpacked. */
  unpacked: boolean;
}

/** Whether an archive entry (`package/docs/…`) is one of the parts left behind. */
function leftOut(entry: string): boolean {
  const [root, top] = entry.split("/");
  return root !== ARCHIVE_ROOT || (LEFT_OUT as readonly string[]).includes(top ?? "");
}

/**
 * Put the pinned npm in `<resources>/npm`. A folder already holding that version is left as it is,
 * so a rebuild unpacks nothing.
 */
export async function vendorNpm(
  root: string,
  resources: string,
  options: { cacheDir?: string; release?: NpmRelease; download?: Download } = {},
): Promise<VendoredNpm> {
  const release = options.release ?? NPM_RELEASE;
  const dest = path.join(resources, NPM_DIR);
  if ((await vendoredNpmVersion(resources)) === release.version) return { version: release.version, unpacked: false };
  const cacheDir = options.cacheDir ?? path.join(root, "node_modules", ".cache", "genex", "npm");
  const archive = await verifiedArchive("npm", release, cacheDir, options.download ?? fetchTo);
  await mkdir(resources, { recursive: true });
  // Unpacked beside its place and moved in whole: a build stopped midway leaves no half an npm.
  const unpacked = await mkdtemp(path.join(resources, `${NPM_DIR}-`));
  try {
    await extract({ file: archive, cwd: unpacked, strip: 1, filter: (entry) => !leftOut(entry) });
    const got = await readFile(path.join(unpacked, "package.json"), "utf8").then(
      (text) => (JSON.parse(text) as { version?: string }).version ?? null,
      () => null,
    );
    if (got !== release.version) throw new Error(MESSAGE.version(got, release.version));
    await rm(dest, { recursive: true, force: true });
    await rename(unpacked, dest);
  } finally {
    await rm(unpacked, { recursive: true, force: true });
  }
  return { version: release.version, unpacked: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = path.resolve(import.meta.dirname, "..");
  const out = process.argv[2] ?? path.join(root, "dist", "resources");
  const result = await vendorNpm(root, out);
  console.log(`npm ${result.version}${result.unpacked ? "" : " (already there)"}`);
}
