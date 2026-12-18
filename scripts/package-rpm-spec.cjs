/**
 * The rpm's spec template. rpmbuild strips every binary and static archive it finds in the package,
 * and its strip stops the build on an archive it cannot read: the Windows import library the
 * Unreal multiplayer plugin ships (`colyseus.lib`). Electron's binaries arrive stripped and the app's
 * own native add-ons are small, so the rpm is built without the strip step.
 *
 * The template is the rpm installer's own with that one line in front, written at build time, so
 * an update of the installer keeps its template. The installer has no option for weak
 * dependencies, so the packages to recommend go in beside its `Requires:` line.
 */
const { mkdtempSync, readFileSync, writeFileSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/** Turns rpmbuild's strip into a no-op for every architecture. */
const NO_STRIP = "%global __strip /bin/true\n\n";
/** The package the rpm maker runs; its entry is `src/installer.js`. */
const INSTALLER = "electron-installer-redhat";
/** The line after the installer's `Requires:`, where the `Recommends:` line goes. */
const REQUIRES_END = "AutoReqProv: no";
/** The installer's template, from the folder of its entry. */
const INSTALLER_TEMPLATE = path.join("..", "resources", "spec.ejs");

/**
 * The path of the spec template the rpm maker gets, recommending `recommends` (dnf installs them
 * by default), or nothing where the rpm installer is not installed (it is an optional dependency,
 * absent on Windows).
 */
function rpmSpecTemplate(recommends = []) {
  let upstream;
  try {
    upstream = path.join(path.dirname(require.resolve(INSTALLER)), INSTALLER_TEMPLATE);
  } catch {
    return undefined;
  }
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), "genex-rpm-spec-")), "spec.ejs");
  writeFileSync(file, NO_STRIP + withRecommends(readFileSync(upstream, "utf8"), recommends));
  return file;
}

/** `template` with a `Recommends:` line for `recommends`; it refuses a template it can't place one in. */
function withRecommends(template, recommends) {
  if (!recommends.length) return template;
  if (!template.includes(REQUIRES_END)) throw new Error(`rpm spec template has no "${REQUIRES_END}" line`);
  return template.replace(REQUIRES_END, `Recommends: ${recommends.join(", ")}\n${REQUIRES_END}`);
}

module.exports = { rpmSpecTemplate, withRecommends };
