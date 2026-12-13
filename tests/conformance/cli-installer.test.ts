import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  installCodingCli,
  installerCommand,
  installerSource,
  type InstallerRun,
} from "../../src/substrate/cli-installer.ts";
import { CliInstallProblem, installsInApp } from "../../src/shared/cli-install.ts";
import type { CodingProvider, InstallableCodingProvider } from "../../src/shared/coding-cli.ts";
import { tmpDir } from "../helpers/tmp.ts";

const POSIX_ONLY = process.platform === "win32" && "runs its scripts with /bin/sh and /bin/bash";

// What the app's own environment can carry: keys, and either vendor's login home.
const PARENT = {
  HOME: "/Users/ada",
  PATH: "/usr/bin:/bin",
  ANTHROPIC_API_KEY: "synthetic-anthropic",
  OPENAI_API_KEY: "synthetic-openai",
  CLAUDE_CONFIG_DIR: "/Users/ada/.claude-elsewhere",
  CODEX_HOME: "/Users/ada/.codex-elsewhere",
};

/** A fetch that answers every request with `body`, as if served from `url` (the request's own by default). */
function serving(body: string, init: { status?: number; url?: string } = {}): typeof fetch {
  return (async (input: string | URL | Request) => {
    const response = new Response(body, { status: init.status ?? 200 });
    Object.defineProperty(response, "url", { value: init.url ?? String(input) });
    return response;
  }) as typeof fetch;
}

const neverRuns: InstallerRun = async () => {
  throw new Error("the installer must not run");
};

test("each CLI's installer is its vendor's own script: shell on macOS and Linux, PowerShell on Windows", () => {
  const expected: Record<InstallableCodingProvider, [string, string | null]> = {
    "claude-code": ["https://claude.ai/install.sh", "https://claude.ai/install.ps1"],
    codex: ["https://chatgpt.com/codex/install.sh", "https://chatgpt.com/codex/install.ps1"],
    // OpenCode publishes no PowerShell installer: Windows has none to fetch.
    opencode: ["https://opencode.ai/install", null],
    grok: ["https://x.ai/cli/install.sh", "https://x.ai/cli/install.ps1"],
    cursor: ["https://cursor.com/install", "https://cursor.com/install?win32=true"],
    antigravity: ["https://antigravity.google/cli/install.sh", "https://antigravity.google/cli/install.ps1"],
  };
  for (const [provider, [unix, windows]] of Object.entries(expected) as [CodingProvider, [string, string | null]][]) {
    for (const platform of ["darwin", "linux"] as const)
      assert.deepEqual(installerSource(provider, platform), { url: unix, extension: ".sh" }, `${provider} ${platform}`);
    assert.deepEqual(installerSource(provider, "win32"), windows && { url: windows, extension: ".ps1" }, provider);
  }
  assert.throws(() => installerSource("gemini" as CodingProvider, "darwin"), /unknown coding CLI/);
  assert.throws(() => installerSource("__proto__" as CodingProvider, "darwin"), /unknown coding CLI/);
  assert.equal(installerSource("pi", "darwin"), null, "Pi has no vendor HTTPS installer: its guide installs it");
});

test("a CLI with no installer for this system fails before anything is fetched or run", async () => {
  const outcome = await installCodingCli("opencode", {
    platform: "win32",
    fetch: (async () => {
      throw new Error("nothing is fetched");
    }) as typeof fetch,
    run: neverRuns,
  });
  assert.equal(outcome.ok, false);
  assert.equal(!outcome.ok && outcome.problem, "unsupported", "nothing failed to download: there is nothing to fetch");
});

test("the app offers an in-app install exactly where the main process has an installer to run", () => {
  const providers: CodingProvider[] = ["claude-code", "codex", "opencode", "grok", "cursor", "pi"];
  for (const provider of providers)
    for (const platform of ["darwin", "linux", "win32"] as const)
      assert.equal(
        installsInApp(provider, platform),
        installerSource(provider, platform) !== null,
        `${provider} on ${platform}`,
      );
  assert.equal(installsInApp("opencode", "win32"), false, "OpenCode installs on Windows only by package manager");
  for (const platform of ["darwin", "linux", "win32"])
    assert.equal(installsInApp("pi", platform), false, `Pi installs only through npm (${platform})`);
  for (const hostile of ["__proto__", "constructor", "toString", "", "gemini"])
    assert.equal(installsInApp(hostile, "win32"), true, `${hostile} names no rule, so nothing is held back`);
});

test("an installer runs from its saved file under the shell it was written for, never through a command line", () => {
  assert.deepEqual(installerCommand("claude-code", "darwin", "/tmp/i/install.sh", {}), {
    file: "/bin/bash",
    args: ["/tmp/i/install.sh"],
  });
  assert.deepEqual(installerCommand("codex", "linux", "/tmp/i/install.sh", {}), {
    file: "/bin/sh",
    args: ["/tmp/i/install.sh"],
  });
  assert.deepEqual(installerCommand("grok", "darwin", "/tmp/i/install.sh", {}), {
    file: "/bin/bash",
    args: ["/tmp/i/install.sh"],
  });
  assert.deepEqual(installerCommand("codex", "win32", "C:\\T\\install.ps1", { SystemRoot: "D:\\Win" }), {
    file: "D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", "C:\\T\\install.ps1"],
  });
  assert.equal(
    installerCommand("claude-code", "win32", "C:\\T\\install.ps1", {}).file,
    "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
  );
});

test("the Windows installer runs in a PowerShell that builds its own module path, not PowerShell 7's", async () => {
  // R12: Genex started from a pwsh 7 terminal handed Windows PowerShell 5.1 pwsh's module path,
  // and Claude Code's install.ps1 died on "The term 'Get-FileHash' is not recognized".
  for (const provider of ["claude-code", "codex"] as const) {
    const seen: Array<Record<string, string>> = [];
    const outcome = await installCodingCli(provider, {
      platform: "win32",
      env: { ...PARENT, SystemRoot: "C:\\Windows", PSModulePath: "C:\\Program Files\\PowerShell\\7\\Modules" },
      fetch: serving("Write-Output installed"),
      tmpRoot: await tmpDir("cli-installer-"),
      run: async (_command, { env }) => {
        seen.push(env);
        return { code: 0, output: "", timedOut: false };
      },
    });
    assert.deepEqual(outcome, { ok: true }, provider);
    const names = Object.keys(seen[0] ?? {}).map((name) => name.toUpperCase());
    assert.ok(!names.includes("PSMODULEPATH"), `${provider}: no inherited module path`);
    assert.equal(seen[0]?.SystemRoot, "C:\\Windows", `${provider}: the rest of the environment arrives`);
  }
});

test("an installer is asked for as a program asks, never as a browser, which cursor.com sends its web page", async () => {
  // Electron's own fetch speaks with Chrome's user agent; cursor.com answered it with the /cli page,
  // and bash ran that HTML ("the installer exited with 2").
  for (const provider of ["claude-code", "codex", "opencode", "cursor"] as const) {
    const asked: Array<Headers> = [];
    const outcome = await installCodingCli(provider, {
      platform: "darwin",
      env: PARENT,
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        asked.push(new Headers(init?.headers));
        return serving("#!/bin/sh\necho installed\n")(input, init);
      }) as typeof fetch,
      tmpRoot: await tmpDir("cli-installer-"),
      run: async () => ({ code: 0, output: "", timedOut: false }),
    });
    assert.deepEqual(outcome, { ok: true }, provider);
    const agent = asked[0]?.get("user-agent") ?? "";
    assert.match(agent, /^Genex\b/, `${provider}: names itself`);
    assert.doesNotMatch(agent, /Mozilla|Chrome|Safari/, `${provider}: no browser's name`);
  }
});

test("an installer that cannot be fetched whole over HTTPS is never run and leaves nothing behind", async () => {
  const hostile: [string, typeof fetch][] = [
    ["not found", serving("echo hi", { status: 404 })],
    ["server error", serving("echo hi", { status: 500 })],
    [
      "offline",
      (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    ],
    ["redirected off HTTPS", serving("echo hi", { url: "http://claude.ai/install.sh" })],
    ["empty", serving("")],
    ["oversized", serving(`#!/bin/sh\n${"#".repeat(1024 * 1024)}`)],
  ];
  for (const [name, fetch] of hostile) {
    const tmpRoot = await tmpDir("cli-installer-");
    const outcome = await installCodingCli("claude-code", {
      platform: "darwin",
      env: PARENT,
      fetch,
      tmpRoot,
      run: neverRuns,
    });
    assert.deepEqual(
      { ok: outcome.ok, problem: !outcome.ok && outcome.problem },
      { ok: false, problem: CliInstallProblem.Download },
      name,
    );
    assert.deepEqual(readdirSync(tmpRoot), [], `${name}: nothing left behind`);
  }
});

test("a download that failed says what answered: the status it was refused with, or the network error", async () => {
  const cases: [string, typeof fetch, { httpStatus?: number; netError?: string }][] = [
    ["refused for the region", serving("blocked", { status: 403 }), { httpStatus: 403 }],
    [
      "no DNS",
      (async () => {
        throw new TypeError("net::ERR_NAME_NOT_RESOLVED");
      }) as typeof fetch,
      { netError: "ERR_NAME_NOT_RESOLVED" },
    ],
    [
      "words only",
      (async () => {
        throw new TypeError("fetch failed at C:\\Users\\alice\\AppData");
      }) as typeof fetch,
      {},
    ],
    ["redirected off HTTPS", serving("echo hi", { url: "http://claude.ai/install.sh" }), {}],
  ];
  for (const [name, fetch, answered] of cases) {
    const outcome = await installCodingCli("codex", {
      platform: "win32",
      env: PARENT,
      fetch,
      tmpRoot: await tmpDir("cli-installer-"),
      run: neverRuns,
    });
    assert.equal(outcome.ok, false, name);
    if (outcome.ok) continue;
    assert.equal(outcome.problem, CliInstallProblem.Download, name);
    assert.deepEqual(
      { httpStatus: outcome.httpStatus, netError: outcome.netError },
      {
        httpStatus: answered.httpStatus,
        netError: answered.netError,
      },
      name,
    );
  }
});

test("a fetched installer runs as the person with its own switches, and without keys or the other vendor's home", {
  skip: POSIX_ONLY,
}, async () => {
  for (const provider of ["claude-code", "codex"] as const) {
    const tmpRoot = await tmpDir("cli-installer-");
    const report = path.join(await tmpDir("cli-installer-out-"), "env.txt");
    const fetch = serving(`#!/bin/sh\nenv > "${report}"\n`);
    const outcome = await installCodingCli(provider, { platform: process.platform, env: PARENT, fetch, tmpRoot });
    assert.deepEqual(outcome, { ok: true }, provider);
    const seen = Object.fromEntries(
      readFileSync(report, "utf8")
        .trim()
        .split("\n")
        .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
    );
    assert.equal(seen.HOME, PARENT.HOME, provider);
    assert.equal(seen.ANTHROPIC_API_KEY, undefined, provider);
    assert.equal(seen.OPENAI_API_KEY, undefined, provider);
    if (provider === "codex") {
      assert.equal(seen.CODEX_NON_INTERACTIVE, "1", "Codex's installer asks nothing");
      assert.equal(seen.CODEX_HOME, PARENT.CODEX_HOME, "Codex installs into the home the app runs it with");
      assert.equal(seen.CLAUDE_CONFIG_DIR, undefined);
    } else {
      assert.equal(seen.CLAUDE_CONFIG_DIR, PARENT.CLAUDE_CONFIG_DIR);
      assert.equal(seen.CODEX_HOME, undefined);
    }
    assert.deepEqual(readdirSync(tmpRoot), [], `${provider}: the saved installer is removed`);
  }
});

test("an installer that fails or hangs is reported with its last words, and a hung one is stopped", {
  skip: POSIX_ONLY,
}, async () => {
  const tmpRoot = await tmpDir("cli-installer-");
  const failed = await installCodingCli("codex", {
    platform: process.platform,
    env: PARENT,
    fetch: serving("#!/bin/sh\necho 'no space left' >&2\nexit 7\n"),
    tmpRoot,
  });
  assert.equal(failed.ok, false);
  assert.equal(!failed.ok && failed.problem, CliInstallProblem.Installer);
  assert.match(!failed.ok ? failed.detail : "", /no space left/);

  const started = Date.now();
  const marker = path.join(await tmpDir("cli-installer-out-"), "finished");
  const hung = await installCodingCli("codex", {
    platform: process.platform,
    env: PARENT,
    fetch: serving(`#!/bin/sh\nsleep 30\ntouch "${marker}"\n`),
    tmpRoot,
    timeoutMs: 300,
  });
  assert.equal(!hung.ok && hung.problem, CliInstallProblem.TimedOut);
  assert.ok(Date.now() - started < 10_000, "the hung installer was not waited on");
  assert.equal(existsSync(marker), false);
  assert.deepEqual(readdirSync(tmpRoot), []);
});

// A new Windows player's Claude Code install ran into the ten-minute cap twice, and nothing but its
// last words in studio.log could say how far it had got: analytics carry its shape, never its words.
test("a failed or hung installer says how far it got: its exit code, the lines it printed and when it last did", {
  skip: POSIX_ONLY,
}, async () => {
  const failed = await installCodingCli("codex", {
    platform: process.platform,
    env: PARENT,
    fetch: serving("#!/bin/sh\necho 'one'\necho 'two' >&2\nprintf 'three'\nexit 7\n"),
    tmpRoot: await tmpDir("cli-installer-"),
  });
  assert.equal(!failed.ok && failed.problem, CliInstallProblem.Installer);
  if (failed.ok) return;
  assert.equal(failed.exitCode, 7);
  assert.equal(failed.outputLines, 3, "a last line with no newline counts");
  assert.equal(typeof failed.lastOutputMs, "number");

  const silent = await installCodingCli("codex", {
    platform: process.platform,
    env: PARENT,
    fetch: serving("#!/bin/sh\nexit 1\n"),
    tmpRoot: await tmpDir("cli-installer-"),
  });
  assert.equal(!silent.ok && silent.outputLines, 0);
  assert.equal(!silent.ok && silent.lastOutputMs, undefined, "an installer that said nothing has no last output");

  const RELEASES = "https://downloads.claude.ai/claude-code-releases/latest";
  const asked: string[] = [];
  const hung = await installCodingCli("claude-code", {
    platform: process.platform,
    env: PARENT,
    fetch: (async (input: string | URL | Request) => {
      asked.push(String(input));
      if (String(input) === RELEASES) throw new TypeError("net::ERR_TIMED_OUT");
      return serving("#!/bin/sh\necho 'Downloading'\nsleep 30\n")(input);
    }) as typeof fetch,
    tmpRoot: await tmpDir("cli-installer-"),
    timeoutMs: 500,
  });
  assert.equal(!hung.ok && hung.problem, CliInstallProblem.TimedOut);
  if (hung.ok) return;
  assert.equal(hung.exitCode, undefined, "an installer stopped for time has no exit code of its own");
  assert.equal(hung.outputLines, 1);
  assert.ok(hung.lastOutputMs !== undefined && hung.lastOutputMs < 500, "it went quiet before the cap");
  assert.equal(hung.netError, "ERR_TIMED_OUT", "a hung installer's download host is asked too");
  assert.ok(asked.includes(RELEASES));
});

test("a failed installer says what its CLI's download host answered, so a vendor's region block is told apart", {
  skip: POSIX_ONLY,
}, async () => {
  const RELEASES = "https://downloads.claude.ai/claude-code-releases/latest";
  const failing = "#!/bin/sh\necho 'Failed to get latest version' >&2\nexit 1\n";
  /** Serves the installer, and answers the download host with `releases`. */
  const host = (releases: () => Promise<Response>, asked: string[] = []): typeof fetch =>
    (async (input: string | URL | Request) => {
      asked.push(String(input));
      if (String(input) === RELEASES) return releases();
      return serving(failing)(input);
    }) as typeof fetch;
  const cases: [string, () => Promise<Response>, { httpStatus?: number; netError?: string }][] = [
    ["refused for the region", async () => new Response("blocked", { status: 403 }), { httpStatus: 403 }],
    [
      "unreachable",
      async () => {
        throw new TypeError("net::ERR_CONNECTION_RESET");
      },
      { netError: "ERR_CONNECTION_RESET" },
    ],
    ["reachable: the installer failed for another reason", async () => new Response("2.1.0"), {}],
  ];
  for (const [name, releases, answered] of cases) {
    const outcome = await installCodingCli("claude-code", {
      platform: process.platform,
      env: PARENT,
      fetch: host(releases),
      tmpRoot: await tmpDir("cli-installer-"),
    });
    assert.equal(!outcome.ok && outcome.problem, CliInstallProblem.Installer, name);
    if (outcome.ok) continue;
    assert.deepEqual(
      { httpStatus: outcome.httpStatus, netError: outcome.netError },
      { httpStatus: answered.httpStatus, netError: answered.netError },
      name,
    );
    assert.match(outcome.detail, /Failed to get latest version/, name);
  }

  const asked: string[] = [];
  const codex = await installCodingCli("codex", {
    platform: process.platform,
    env: PARENT,
    fetch: host(async () => new Response("", { status: 403 }), asked),
    tmpRoot: await tmpDir("cli-installer-"),
  });
  assert.equal(!codex.ok && codex.problem, CliInstallProblem.Installer);
  assert.deepEqual(asked, ["https://chatgpt.com/codex/install.sh"], "a CLI with no known download host is not asked");
});
