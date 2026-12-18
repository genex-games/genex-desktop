/**
 * The Linux zip is a portable folder: on a system with no apt or dnf (Arch, Omarchy) it is the
 * only download, and it used to hold the app alone, so a person had to dig the icon out of the
 * app's resources and write a launcher entry by hand. The zip now carries a README, the icon and
 * `install.sh`, which adds the folder to the person's own app launcher without root and takes it
 * away again. The script runs here with a temporary HOME.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, readlink, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { tmpDir } from "../helpers/tmp.ts";

const require = createRequire(import.meta.url);
const { addPortableFiles, PORTABLE_FILES, portableReadme } = require("../../scripts/package-linux-zip.cjs");
const config = require("../../forge.config.cjs");
const INSTALL_SH = PORTABLE_FILES.find((file: { name: string }) => file.name === "install.sh").source;
/** The script and the zip tool are POSIX: the Windows suite has neither. */
const posixOnly = { skip: process.platform === "win32" };
const linuxOnly = { skip: process.platform !== "linux" };

/** An extracted Genex folder (`name` may hold a space) inside a fresh HOME, with the script beside a stand-in app. */
async function portableFolder(name = "Genex-linux-x64") {
  const home = await tmpDir("genex-portable-");
  const folder = path.join(home, "Downloads", name);
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, "genex"), "#!/bin/sh\n");
  await chmod(path.join(folder, "genex"), 0o755);
  await writeFile(path.join(folder, "genex.png"), "png");
  await writeFile(path.join(folder, "install.sh"), await readFile(INSTALL_SH));
  await chmod(path.join(folder, "install.sh"), 0o755);
  const run = (...args: string[]) =>
    spawnSync(path.join(folder, "install.sh"), args, {
      env: { HOME: home, PATH: process.env.PATH ?? "" },
      encoding: "utf8",
    });
  return {
    home,
    folder,
    run,
    entry: path.join(home, ".local/share/applications/genex.desktop"),
    icon: path.join(home, ".local/share/icons/hicolor/512x512/apps/genex.png"),
    command: path.join(home, ".local/bin/genex"),
  };
}

describe("the Linux zip's install.sh", posixOnly, () => {
  it("adds a launcher entry, the icon and a genex command for this person alone", async () => {
    const app = await portableFolder();
    const done = app.run();
    assert.equal(done.status, 0, done.stderr);
    const entry = await readFile(app.entry, "utf8");
    assert.match(entry, /^Name=Genex$/m);
    assert.ok(entry.includes(`Exec="${path.join(app.folder, "genex")}" %U`), entry);
    assert.match(entry, /^Icon=genex$/m);
    assert.match(entry, /^MimeType=x-scheme-handler\/genex;$/m);
    assert.equal(await readFile(app.icon, "utf8"), "png");
    assert.equal(await readlink(app.command), path.join(app.folder, "genex"));
  });

  it("names the same window class as the deb and rpm entries, so the icon groups the window", async () => {
    const app = await portableFolder();
    app.run();
    assert.match(await readFile(app.entry, "utf8"), /^StartupWMClass=Genex$/m);
  });

  it("starts from a folder with a space in its name", async () => {
    const app = await portableFolder("My Genex");
    assert.equal(app.run().status, 0);
    assert.ok((await readFile(app.entry, "utf8")).includes(`Exec="${path.join(app.folder, "genex")}" %U`));
  });

  it("puts its files under XDG_DATA_HOME when the person has set one", async () => {
    const app = await portableFolder();
    const data = path.join(app.home, "data");
    const done = spawnSync(path.join(app.folder, "install.sh"), [], {
      env: { HOME: app.home, XDG_DATA_HOME: data, PATH: process.env.PATH ?? "" },
      encoding: "utf8",
    });
    assert.equal(done.status, 0, done.stderr);
    assert.ok(existsSync(path.join(data, "applications/genex.desktop")));
    assert.ok(!existsSync(app.entry));
  });

  it("--remove takes away what it added and leaves the folder", async () => {
    const app = await portableFolder();
    app.run();
    assert.equal(app.run("--remove").status, 0);
    assert.ok(!existsSync(app.entry) && !existsSync(app.icon) && !existsSync(app.command));
    assert.ok(existsSync(path.join(app.folder, "genex")));
  });

  it("--remove leaves a genex command that is not its own", async () => {
    const app = await portableFolder();
    await mkdir(path.dirname(app.command), { recursive: true });
    await symlink("/usr/lib/genex/genex", app.command);
    assert.equal(app.run("--remove").status, 0);
    assert.equal(await readlink(app.command), "/usr/lib/genex/genex");
  });

  it("refuses to run away from the app, and writes nothing", async () => {
    const app = await portableFolder();
    const stray = path.join(app.home, "install.sh");
    await writeFile(stray, await readFile(INSTALL_SH));
    await chmod(stray, 0o755);
    const done = spawnSync(stray, [], { env: { HOME: app.home, PATH: process.env.PATH ?? "" }, encoding: "utf8" });
    assert.equal(done.status, 1);
    assert.ok(!existsSync(app.entry) && !existsSync(app.command));
  });
});

describe("the Linux zip's README", () => {
  it("names the version and each system's command for what the sandbox needs", () => {
    const readme: string = portableReadme("1.2.3");
    assert.match(readme, /^Genex 1\.2\.3 for Linux/);
    assert.ok(!readme.includes("__VERSION__"));
    const { depends, recommends } = makerOptions("@electron-forge/maker-deb");
    const packages = [...depends, ...recommends].join(" ");
    for (const command of [`apt install ${packages}`, `dnf install ${packages}`, `pacman -S ${packages}`])
      assert.ok(readme.includes(command), command);
  });
});

describe("what the deb and rpm bring with them", () => {
  it("recommend npm, which a web game's build runs and Debian and Fedora package apart from Node", async () => {
    assert.deepEqual(makerOptions("@electron-forge/maker-deb").recommends, ["npm"]);
    const template = makerOptions("@electron-forge/maker-rpm").specTemplate;
    if (!template) return; // The rpm installer is an optional dependency, absent on Windows.
    const spec = await readFile(template, "utf8");
    assert.match(spec, /^Recommends: npm\nAutoReqProv: no$/m, "beside Requires, never in place of it");
    assert.ok(spec.includes("Requires: <%= requires"), "the installer still writes its own Requires");
  });
});

/** A Linux maker's options in the Forge config. */
function makerOptions(name: string) {
  return config.makers.find((maker: { name: string }) => maker.name === name).config.options;
}

describe("the made Linux zip", linuxOnly, () => {
  /** A made zip as Forge leaves it: one top folder holding the app. */
  async function madeZip() {
    const dir = await tmpDir("genex-zip-");
    await mkdir(path.join(dir, "Genex-linux-x64"));
    await writeFile(path.join(dir, "Genex-linux-x64", "genex"), "app");
    const zip = path.join(dir, "Genex-linux-x64-1.2.3.zip");
    execFileSync("zip", ["-q", "-r", zip, "Genex-linux-x64"], { cwd: dir });
    return zip;
  }
  const list = (zip: string) => execFileSync("unzip", ["-Z1", zip], { encoding: "utf8" }).split("\n");

  it("gains the README, the icon and an executable install.sh beside the app", async () => {
    const zip = await madeZip();
    await addPortableFiles([{ platform: "linux", artifacts: [zip] }], "1.2.3");
    const names = list(zip);
    for (const file of ["genex", "README.txt", "genex.png", "install.sh"])
      assert.ok(names.includes(`Genex-linux-x64/${file}`), file);
    const out = await tmpDir("genex-unzip-");
    execFileSync("unzip", ["-q", zip, "-d", out]);
    assert.match(await readFile(path.join(out, "Genex-linux-x64/README.txt"), "utf8"), /^Genex 1\.2\.3 /);
    execFileSync(path.join(out, "Genex-linux-x64/install.sh"), ["--remove"], {
      env: { HOME: out, PATH: process.env.PATH ?? "" },
    });
  });

  it("leaves the deb, the rpm and another platform's zip as they were made", async () => {
    const zip = await madeZip();
    const before = list(zip);
    await addPortableFiles(
      [
        { platform: "darwin", artifacts: [zip] },
        { platform: "linux", artifacts: [zip.replace(/\.zip$/, ".deb")] },
      ],
      "1.2.3",
    );
    assert.deepEqual(list(zip), before);
  });

  it("is what the package build runs after its makers", () => {
    assert.equal(typeof config.hooks.postMake, "function");
  });
});
