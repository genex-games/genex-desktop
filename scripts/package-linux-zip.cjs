/**
 * The Linux zip as a portable folder. On a system with no apt or dnf (Arch, Omarchy) the zip is
 * the only download, and Forge's zip maker packs the app alone: no launcher entry, no icon a
 * launcher can find, nothing that says what the app needs. Forge's postMake hook
 * (forge.config.cjs) adds three files beside the app in the made zip: `README.txt`, the app icon
 * as `genex.png`, and `install.sh`, which adds the folder to the person's own app launcher
 * without root (build/linux/portable). Only the zip gets them: the deb and the rpm install their
 * own launcher entry, and a script in /usr/lib/genex would have nothing to do.
 */
const { execFileSync } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const PORTABLE = path.join(ROOT, "build", "linux", "portable");
/** The platform whose zip is a portable folder. */
const LINUX = "linux";
/** Where the README names the app's version. */
const VERSION_MARK = "__VERSION__";
/** What a person may run in the unpacked folder, and what they only read. */
const MODE = { program: 0o755, file: 0o644 };

/** The files the zip gains beside the app: its name there, where it comes from, and its mode. */
const PORTABLE_FILES = [
  { name: "README.txt", source: path.join(PORTABLE, "README.txt"), mode: MODE.file },
  { name: "install.sh", source: path.join(PORTABLE, "install.sh"), mode: MODE.program },
  { name: "genex.png", source: path.join(ROOT, "build", "icon.png"), mode: MODE.file },
];

/** The zip's README for `version`. */
function portableReadme(version) {
  const text = require("node:fs").readFileSync(path.join(PORTABLE, "README.txt"), "utf8");
  return text.replaceAll(VERSION_MARK, version);
}

/** The one folder at the top of a made zip, which holds the app. */
function topFolder(zip) {
  const names = execFileSync("unzip", ["-Z1", zip], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const tops = new Set(
    names
      .split("\n")
      .filter(Boolean)
      .map((name) => name.split("/")[0]),
  );
  if (tops.size !== 1) throw new Error(`Expected one top folder in ${zip}, found ${[...tops].join(", ")}`);
  return [...tops][0];
}

/** Adds the portable files beside the app in one made Linux zip. */
async function addToZip(zip, version) {
  const stage = await fs.mkdtemp(path.join(os.tmpdir(), "genex-portable-"));
  try {
    const folder = topFolder(zip);
    await fs.mkdir(path.join(stage, folder));
    for (const file of PORTABLE_FILES) {
      const target = path.join(stage, folder, file.name);
      if (file.name === "README.txt") await fs.writeFile(target, portableReadme(version));
      else await fs.copyFile(file.source, target);
      await fs.chmod(target, file.mode);
    }
    // The same tool Forge's zip maker packs with on Linux; it adds to the zip in place.
    execFileSync("zip", ["-q", "-r", zip, folder], { cwd: stage });
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
}

/** Forge's postMake step: every Linux zip among `makeResults` gains the portable files, the rest stay as made. */
async function addPortableFiles(makeResults, version) {
  for (const result of makeResults) {
    if (result.platform !== LINUX) continue;
    for (const artifact of result.artifacts) {
      if (artifact.endsWith(".zip")) await addToZip(artifact, version);
    }
  }
  return makeResults;
}

module.exports = { addPortableFiles, PORTABLE_FILES, portableReadme };
