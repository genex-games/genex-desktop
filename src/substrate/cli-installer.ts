/**
 * The coding CLIs' own installers, run for the person from inside the app: the Install buttons in
 * first launch, Settings and the chat's sign-in card.
 *
 * Each vendor publishes one installer per platform family, a shell script for macOS and Linux and
 * a PowerShell one for Windows. Studio fetches the fixed script over HTTPS itself (so a Linux
 * without curl still gets as far as the script, which then uses curl or wget), saves it to a
 * private temporary folder, runs it as the person with nothing to answer, and deletes it. Both put
 * the CLI where discovery already looks (`~/.local/bin`; Codex's `Programs\OpenAI\Codex\bin` on
 * Windows). Like the person's own terminal, and unlike agent work, the installer runs outside
 * ProcessSandbox: installing into the home folder is its whole purpose. Nothing the renderer sends
 * reaches the command line; it only names which of the two CLIs.
 */
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CliInstallProblem, type InstallerTrace, installsInApp } from "../shared/cli-install.ts";
import type { CodingProvider, InstallableCodingProvider } from "../shared/coding-cli.ts";
import { MINUTE_MS, SECOND_MS } from "../shared/duration.ts";
import { netErrorOf } from "../shared/errors.ts";
import { EngineId } from "../shared/providers.ts";
import { childEnv, windowsPowerShellEnv } from "./child-env.ts";
import { killProcessTree } from "./process-tree.ts";
import { envValue, isWindows } from "./toolchain.ts";

/** How long an installer may take: it downloads a CLI of a few hundred megabytes. */
const INSTALL_TIMEOUT_MS = 10 * MINUTE_MS;
/** The largest installer script accepted; the vendors' are tens of kilobytes. */
const SCRIPT_MAX_BYTES = 1024 * 1024;
/**
 * The user agent the installer is fetched with: a program's, never a browser's. Electron's own fetch
 * speaks with Chrome's, and cursor.com answers a browser with its web page, not the script.
 */
const INSTALLER_USER_AGENT = "Genex (coding CLI installer)";
/** How much of the installer's output is kept for the log when it fails. */
const OUTPUT_TAIL_CHARS = 4000;
/** How long an exited installer's output may take to close before it is read as it stands. */
const EXIT_GRACE_MS = 2 * SECOND_MS;
/** How long the download host of a failed installer may take to answer. */
const RELEASES_TIMEOUT_MS = 15 * SECOND_MS;

/** One CLI's installers, the shell its macOS/Linux script is written for, and what keeps it from asking. */
interface Installer {
  unix: string;
  /** The vendor's PowerShell installer, or null when it publishes none (OpenCode, `installsInApp`). */
  windows: string | null;
  shell: string;
  set: Record<string, string>;
  /**
   * What the installer itself downloads the CLI from, or null when not known. A failed installer
   * says only that it failed (Claude Code's exits 1 at every step); asking this host what it answers
   * tells a vendor refusing the region (403) or an unreachable host apart from the rest.
   */
  releases: string | null;
  vendor: "claude" | "codex" | "opencode" | "grok" | "cursor" | "antigravity";
}

/** Each coding CLI's official installers, from its vendor's install instructions. */
const INSTALLERS = {
  [EngineId.ClaudeCode]: {
    unix: "https://claude.ai/install.sh",
    windows: "https://claude.ai/install.ps1",
    shell: "/bin/bash",
    set: {},
    releases: "https://downloads.claude.ai/claude-code-releases/latest",
    vendor: "claude",
  },
  [EngineId.Codex]: {
    unix: "https://chatgpt.com/codex/install.sh",
    windows: "https://chatgpt.com/codex/install.ps1",
    shell: "/bin/sh",
    // Without it the script offers to start Codex, or to remove an npm or Homebrew copy, and waits.
    set: { CODEX_NON_INTERACTIVE: "1" },
    releases: null,
    vendor: "codex",
  },
  [EngineId.OpenCode]: {
    unix: "https://opencode.ai/install",
    windows: null,
    shell: "/bin/bash",
    set: {},
    releases: null,
    vendor: "opencode",
  },
  // Installs into `~/.grok/bin` (`%USERPROFILE%\.grok\bin`), where discovery looks; it asks nothing.
  [EngineId.Grok]: {
    unix: "https://x.ai/cli/install.sh",
    windows: "https://x.ai/cli/install.ps1",
    shell: "/bin/bash",
    set: {},
    releases: null,
    vendor: "grok",
  },
  [EngineId.Cursor]: {
    unix: "https://cursor.com/install",
    windows: "https://cursor.com/install?win32=true",
    shell: "/bin/bash",
    set: {},
    releases: null,
    vendor: "cursor",
  },
  // Installs `agy` into `~/.local/bin`, where discovery looks; it asks nothing.
  [EngineId.Antigravity]: {
    unix: "https://antigravity.google/cli/install.sh",
    windows: "https://antigravity.google/cli/install.ps1",
    shell: "/bin/bash",
    set: {},
    releases: null,
    vendor: "antigravity",
  },
} as const satisfies Record<InstallableCodingProvider, Installer>;

/** Why an installer cannot be looked up; the renderer never sees this, main refuses first. */
const MESSAGE = {
  unknownProvider: (provider: string) => `unknown coding CLI: ${provider}`,
  notHttps: (url: string) => `the installer was not served over HTTPS (${url})`,
  status: (status: number) => `the installer download answered ${status}`,
  size: (bytes: number) => `the installer download was ${bytes} bytes`,
  exited: (code: number | null, output: string) => `the installer exited with ${code}: ${output}`,
  releases: (url: string, answer: DownloadAnswer) =>
    `; ${url} answered ${answer.httpStatus ?? answer.netError ?? "no status"}`,
  timedOut: (output: string) => `the installer did not finish in time: ${output}`,
  noInstaller: (provider: string, platform: string) => `${provider} publishes no installer for ${platform}`,
} as const;

/** Where `provider`'s installer comes from on `platform`, and the extension its saved copy needs. */
export function installerSource(
  provider: CodingProvider,
  platform: NodeJS.Platform,
): { url: string; extension: ".sh" | ".ps1" } | null {
  if (!installsInApp(provider, platform)) return null;
  const installer = installerOf(provider);
  if (!isWindows(platform)) return { url: installer.unix, extension: ".sh" };
  return installer.windows ? { url: installer.windows, extension: ".ps1" } : null;
}

/** How the installer saved at `script` is started: its own shell, or PowerShell by its full path. */
export function installerCommand(
  provider: CodingProvider,
  platform: NodeJS.Platform,
  script: string,
  env: Record<string, string | undefined>,
): { file: string; args: string[] } {
  if (!isWindows(platform)) return { file: installerOf(provider).shell, args: [script] };
  const systemRoot = envValue(env, "SystemRoot") || "C:\\Windows";
  return {
    file: path.win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script],
  };
}

/** Fetches an installer script: the global `fetch`, or Electron's `net.fetch`. */
export type FetchInstaller = (url: string, init?: RequestInit) => Promise<Response>;

/** How an installer run ended: its exit code, its last output, and whether it was stopped for time. */
export interface InstallerExit {
  code: number | null;
  output: string;
  timedOut: boolean;
  /** The lines it printed in all, not only the tail kept in `output`. */
  lines?: number;
  /** When it last printed, from its start; null when it printed nothing. */
  lastOutputMs?: number | null;
}
/** Runs one installer to its end; injectable for tests. */
export type InstallerRun = (
  command: { file: string; args: string[] },
  options: { env: Record<string, string>; timeoutMs: number; platform: NodeJS.Platform },
) => Promise<InstallerExit>;

export interface InstallOptions {
  platform?: NodeJS.Platform;
  /** The app's environment the installer's is built from. */
  env?: Record<string, string | undefined>;
  /** Electron's `net.fetch` in the app, so the system proxy applies. */
  fetch?: FetchInstaller;
  /** Where the installer is saved while it runs. */
  tmpRoot?: string;
  timeoutMs?: number;
  run?: InstallerRun;
}

/** What answered a download that failed: the status it was refused with, or Chromium's network error. */
export interface DownloadAnswer {
  httpStatus?: number;
  netError?: string;
}

/** An install's end: done, or the problem and what the log should keep of it. */
export type InstallOutcome =
  | { ok: true }
  | ({ ok: false; problem: CliInstallProblem; detail: string } & DownloadAnswer & InstallerTrace);

/** Fetch `provider`'s official installer and run it; whether the CLI then works is the caller's check. */
export async function installCodingCli(
  provider: CodingProvider,
  options: InstallOptions = {},
): Promise<InstallOutcome> {
  const platform = options.platform ?? process.platform;
  const parent = options.env ?? process.env;
  const source = installerSource(provider, platform);
  if (!source)
    return { ok: false, problem: CliInstallProblem.Unsupported, detail: MESSAGE.noInstaller(provider, platform) };
  const script = await download(source.url, options.fetch ?? fetch);
  if (!script.ok) {
    const { ok: _ok, ...failed } = script;
    return { ...failed, ok: false, problem: CliInstallProblem.Download };
  }
  const folder = await mkdtemp(path.join(options.tmpRoot ?? os.tmpdir(), "genex-cli-install-"));
  try {
    const file = path.join(folder, `install${source.extension}`);
    await writeFile(file, script.text, { mode: 0o700 });
    const installer = installerOf(provider);
    const contractor = childEnv(parent, { base: "contractor", vendor: installer.vendor, set: installer.set });
    const env = isWindows(platform) ? windowsPowerShellEnv(contractor) : contractor;
    const exit = await (options.run ?? runInstaller)(installerCommand(provider, platform, file, parent), {
      env,
      timeoutMs: options.timeoutMs ?? INSTALL_TIMEOUT_MS,
      platform,
    });
    if (exit.code === 0 && !exit.timedOut) return { ok: true };
    return await installerFailed(installer, exit, options.fetch ?? fetch);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

function installerOf(provider: CodingProvider): Installer {
  if (!Object.hasOwn(INSTALLERS, provider)) throw new Error(MESSAGE.unknownProvider(String(provider)));
  return INSTALLERS[provider as InstallableCodingProvider];
}

/** The installer's text, whole, from an HTTPS answer; anything else is a failed download. */
async function download(
  url: string,
  fetchFn: FetchInstaller,
): Promise<{ ok: true; text: string } | ({ ok: false; detail: string } & DownloadAnswer)> {
  let response: Response;
  try {
    response = await fetchFn(url, { redirect: "follow", headers: { "user-agent": INSTALLER_USER_AGENT } });
  } catch (err) {
    const netError = netErrorOf(err);
    return { ok: false, detail: String(err), ...(netError ? { netError } : {}) };
  }
  const servedFrom = response.url || url;
  if (new URL(servedFrom).protocol !== "https:") return { ok: false, detail: MESSAGE.notHttps(servedFrom) };
  if (!response.ok) return { ok: false, detail: MESSAGE.status(response.status), httpStatus: response.status };
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > SCRIPT_MAX_BYTES)
    return { ok: false, detail: MESSAGE.size(bytes.byteLength) };
  return { ok: true, text: new TextDecoder().decode(bytes) };
}

/**
 * A failed or timed-out installer: its last words for the log, how far it got (`installerTrace`),
 * and what its CLI's download host answers.
 */
async function installerFailed(
  installer: Installer,
  exit: InstallerExit,
  fetchFn: FetchInstaller,
): Promise<InstallOutcome> {
  const problem = exit.timedOut ? CliInstallProblem.TimedOut : CliInstallProblem.Installer;
  const detail = exit.timedOut ? MESSAGE.timedOut(exit.output) : MESSAGE.exited(exit.code, exit.output);
  const trace = installerTrace(exit);
  if (!installer.releases) return { ok: false, problem, detail, ...trace };
  const answer = await releasesAnswer(installer.releases, fetchFn);
  const heard = answer.httpStatus || answer.netError ? MESSAGE.releases(installer.releases, answer) : "";
  return { ok: false, problem, detail: detail + heard, ...trace, ...answer };
}

/** How far an installer got, without its words: its exit code, the lines it printed and when it last did. */
export function installerTrace(exit: InstallerExit): InstallerTrace {
  return {
    ...(exit.code === null || exit.timedOut ? {} : { exitCode: exit.code }),
    ...(exit.lines === undefined ? {} : { outputLines: exit.lines }),
    ...(exit.lastOutputMs === undefined || exit.lastOutputMs === null ? {} : { lastOutputMs: exit.lastOutputMs }),
  };
}

/** What a failed installer's download host answers: its refusal or network error, or nothing when it serves. */
async function releasesAnswer(url: string, fetchFn: FetchInstaller): Promise<DownloadAnswer> {
  try {
    const response = await fetchFn(url, {
      headers: { "user-agent": INSTALLER_USER_AGENT },
      signal: AbortSignal.timeout(RELEASES_TIMEOUT_MS),
    });
    await response.body?.cancel();
    return response.ok ? {} : { httpStatus: response.status };
  } catch (err) {
    const netError = netErrorOf(err);
    return netError ? { netError } : {};
  }
}

/**
 * Run the installer with no input and keep the tail of what it says. It leads its own process
 * group (POSIX), so a stop for time ends the downloads it started too.
 */
const runInstaller: InstallerRun = (command, { env, timeoutMs, platform }) =>
  new Promise((resolve, reject) => {
    const child = spawn(command.file, command.args, {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: !isWindows(platform),
      windowsHide: true,
    });
    const started = performance.now();
    let output = "";
    let lines = 0;
    /** The streams whose last line has no newline yet. */
    const unended = new Set<unknown>();
    let lastOutputMs: number | null = null;
    let timedOut = false;
    let exitCode: number | null = null;
    let settled = false;
    let grace: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      void killProcessTree(child.pid, { platform });
    }, timeoutMs);
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      // A stream's last line with no newline after it is a line too.
      resolve({ code: exitCode, output: output.trim(), timedOut, lines: lines + unended.size, lastOutputMs });
    };
    for (const stream of [child.stdout, child.stderr])
      stream?.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf8");
        lines += newlines(text);
        if (text.endsWith("\n")) unended.delete(stream);
        else if (text) unended.add(stream);
        lastOutputMs = Math.round(performance.now() - started);
        output = (output + text).slice(-OUTPUT_TAIL_CHARS);
      });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on("exit", (code) => {
      exitCode = code;
      // Something the installer left running may hold its output open; do not wait on it.
      grace = setTimeout(finish, EXIT_GRACE_MS);
    });
    child.on("close", finish);
  });

/** The newlines in `text`. */
function newlines(text: string): number {
  let count = 0;
  for (const char of text) if (char === "\n") count++;
  return count;
}
