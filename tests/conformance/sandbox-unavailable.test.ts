/**
 * When the process sandbox cannot start, the studio opens on a setup screen instead of quitting.
 * These tests pin the mapping from what sandbox-runtime reports to the typed problem that screen
 * shows, and that `ProcessSandbox` raises it as a `SandboxUnavailableError`.
 */
import assert from "node:assert/strict";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import {
  PackageManager,
  SandboxProblemCode,
  SandboxSetupFailure,
  SandboxTool,
  WindowsSetupNeed,
  linuxInstallCommands,
} from "../../src/shared/boot.ts";
import {
  SandboxLaunchCode,
  SandboxLaunchError,
  SandboxSetupError,
  SandboxUnavailableError,
  agentsSetupProblem,
  gitMissingProblem,
  missingBuildPackages,
  missingLinuxTools,
  sandboxProblem,
  sandboxSetupProblem,
  sandboxStartFailureCode,
  windowsProxyPortsError,
  setupFailureLine,
  windowsSetupError,
  windowsNeedProblem,
  windowsSetupProblem,
} from "../../src/substrate/sandbox-unavailable.ts";
import { ProcessSandbox, type SandboxRuntime } from "../../src/substrate/spawn.ts";
import { tmpDir } from "../helpers/tmp.ts";

describe("sandbox problem mapping", () => {
  it("a working sandbox is no problem", () => {
    assert.equal(sandboxProblem({ platform: "linux", supported: true, dependencyErrors: [], missingTools: [] }), null);
  });

  it("Linux names the missing tools and the commands that install exactly those", () => {
    const problem = sandboxProblem({
      platform: "linux",
      supported: true,
      dependencyErrors: ["bubblewrap (bwrap) not installed", "socat not installed"],
      missingTools: [SandboxTool.Bubblewrap, SandboxTool.Socat],
    });
    assert.deepEqual(problem, {
      code: SandboxProblemCode.MissingTools,
      platform: "linux",
      missingTools: [SandboxTool.Bubblewrap, SandboxTool.Socat],
      installCommands: [
        { manager: PackageManager.Apt, command: "sudo apt install bubblewrap socat" },
        { manager: PackageManager.Dnf, command: "sudo dnf install bubblewrap socat" },
        { manager: PackageManager.Pacman, command: "sudo pacman -S bubblewrap socat" },
      ],
      details: ["bubblewrap (bwrap) not installed", "socat not installed"],
    });
  });

  it("Linux puts a missing npm in the pacman command, so one paste also lets a web game build on Arch", () => {
    const problem = sandboxProblem({
      platform: "linux",
      supported: true,
      dependencyErrors: ["bubblewrap (bwrap) not installed"],
      missingTools: [SandboxTool.Bubblewrap],
      buildPackages: ["npm"],
    });
    assert.deepEqual(problem?.missingTools, [SandboxTool.Bubblewrap], "npm alone never names a sandbox tool");
    assert.deepEqual(
      problem?.installCommands.map((install) => install.command),
      // apt and dnf stay as they were: a NodeSource Node conflicts with their npm and fails the whole command.
      ["sudo apt install bubblewrap", "sudo dnf install bubblewrap", "sudo pacman -S bubblewrap npm"],
    );
    // npm on its own is not what stops the sandbox: with every tool there, no screen at all.
    assert.equal(
      sandboxProblem({
        platform: "linux",
        supported: true,
        dependencyErrors: [],
        missingTools: [],
        buildPackages: ["npm"],
      }),
      null,
    );
  });

  it("Linux with a failed check but every tool on PATH offers to reinstall all three", () => {
    const problem = sandboxProblem({
      platform: "linux",
      supported: true,
      dependencyErrors: ["bubblewrap (bwrap) not executable at /opt/bwrap"],
      missingTools: [],
    });
    assert.equal(problem?.code, SandboxProblemCode.MissingTools);
    assert.deepEqual(problem?.installCommands, linuxInstallCommands([]));
    assert.deepEqual(
      problem?.installCommands.map((install) => install.command),
      [
        "sudo apt install bubblewrap socat ripgrep",
        "sudo dnf install bubblewrap socat ripgrep",
        "sudo pacman -S bubblewrap socat ripgrep",
      ],
    );
  });

  it("an unsupported platform (WSL 1, BSD) offers no command", () => {
    const problem = sandboxProblem({ platform: "freebsd", supported: false, dependencyErrors: [], missingTools: [] });
    assert.equal(problem?.code, SandboxProblemCode.UnsupportedPlatform);
    assert.deepEqual(problem?.installCommands, []);
    assert.deepEqual(problem?.missingTools, []);
  });

  it("Windows dependency errors mean the sandbox is not provisioned", () => {
    const problem = sandboxProblem({
      platform: "win32",
      supported: true,
      dependencyErrors: ["Sandbox user is not provisioned"],
      missingTools: [],
    });
    assert.equal(problem?.code, SandboxProblemCode.NotProvisioned);
    assert.deepEqual(problem?.installCommands, []);
  });

  it("Windows carries what Set up needs to do, when the check says", () => {
    const needs = [WindowsSetupNeed.Sandbox, WindowsSetupNeed.LogonService];
    const problem = sandboxProblem({
      platform: "win32",
      supported: true,
      dependencyErrors: ["Sandbox user is not provisioned", "The Secondary Logon service is disabled"],
      missingTools: [],
      windowsNeeds: needs,
    });
    assert.equal(problem?.code, SandboxProblemCode.NotProvisioned);
    assert.deepEqual(problem?.windowsNeeds, needs);
  });

  it("an install by another release asks for the install again, and a disabled Secondary Logon for the service", () => {
    const typed = (code: string) => Object.assign(new Error("anything at all"), { code });
    const reinstall = windowsSetupProblem(typed("reinstall_required"));
    assert.equal(reinstall?.code, SandboxProblemCode.NotProvisioned);
    assert.deepEqual(reinstall?.windowsNeeds, [WindowsSetupNeed.Reinstall]);
    assert.deepEqual(windowsSetupProblem(typed("seclogon_disabled"))?.windowsNeeds, [WindowsSetupNeed.LogonService]);
    // A first install says nothing, which Set up reads as the sandbox install alone.
    assert.equal(windowsSetupProblem(typed("not_provisioned"))?.windowsNeeds, undefined);
    // A network fence Windows lost is put back by the same install, which waits for its button:
    // it is found behind an open studio, where a prompt out of nowhere is not expected.
    assert.deepEqual(windowsSetupProblem(typed("wfp_fence_inactive"))?.windowsNeeds, [WindowsSetupNeed.Reinstall]);
    // A loopback mode another program installed is not Genex's to replace: it stays the start's error.
    assert.equal(windowsSetupProblem(typed("wfp_loopback_mismatch")), null);
  });

  it("finds the setup problem a failed start wraps, and none in any other failure", () => {
    const held = windowsSetupProblem(Object.assign(new Error("x"), { code: "not_provisioned" }));
    assert.ok(held);
    const unavailable = new SandboxUnavailableError(held);
    assert.equal(sandboxSetupProblem(unavailable), held);
    const wrapped = new Error("harness would not start", { cause: new Error("spawn", { cause: unavailable }) });
    assert.equal(sandboxSetupProblem(wrapped), held);
    assert.equal(sandboxSetupProblem(new SandboxLaunchError(SandboxLaunchCode.SrtWinTimeout)), null);
    assert.equal(sandboxSetupProblem(new Error("anything else")), null);
    assert.equal(sandboxSetupProblem("not an error"), null);
  });

  it("an open studio's agents go to Set up for a setup that waits for its button, once a launch", () => {
    const typed = (code: string) => Object.assign(new Error("anything at all"), { code });
    const setupFor = (code: string) => {
      const problem = windowsSetupProblem(typed(code));
      assert.ok(problem, code);
      return problem;
    };
    // Feedback 12-02 and 12-04: a network fence Windows lost (`wfp_fence_inactive`) held the agents
    // on the sidebar's Try again, which failed the same way every time; Set up reinstalls the fence.
    for (const code of ["wfp_fence_inactive", "reinstall_required"]) {
      const held = new SandboxUnavailableError(setupFor(code));
      const wrapped = new Error("harness would not start", { cause: held });
      assert.equal(agentsSetupProblem(wrapped, false), held.problem, code);
      assert.equal(agentsSetupProblem(wrapped, true), null, `${code}: a Set up already ran this launch`);
    }
    // A Set up that would raise its prompt by itself stays the sidebar's line over an open studio.
    for (const code of ["not_provisioned", "seclogon_disabled"]) {
      assert.equal(agentsSetupProblem(new SandboxUnavailableError(setupFor(code)), false), null, code);
    }
    const logonRight = windowsNeedProblem(WindowsSetupNeed.LogonRight);
    assert.equal(agentsSetupProblem(new SandboxUnavailableError(logonRight), false), logonRight);
    assert.equal(agentsSetupProblem(new SandboxUnavailableError(gitMissingProblem()), false), null);
    assert.equal(agentsSetupProblem(new SandboxLaunchError(SandboxLaunchCode.SrtWinTimeout), false), null);
    assert.equal(agentsSetupProblem(new Error("anything else"), false), null);
  });

  it("Windows initialize errors map by their code, never by their words", () => {
    for (const code of ["not_provisioned", "wfp_fence_inactive"]) {
      const error = Object.assign(new Error("anything at all"), { code });
      assert.equal(windowsSetupProblem(error)?.code, SandboxProblemCode.NotProvisioned, code);
    }
    for (const error of [
      Object.assign(new Error("Sandbox user is not provisioned"), { code: "spawn_failed" }),
      Object.assign(new Error("not_provisioned"), { code: "ENOENT" }),
      new Error("not_provisioned"),
      "not_provisioned",
      null,
    ])
      assert.equal(windowsSetupProblem(error), null, String(error));
  });
});

describe("Windows proxy ports", () => {
  it("Windows refusing every proxy port says what to do, by the error's code and call", () => {
    const refused = (code: string, syscall = "listen") =>
      Object.assign(new Error(`listen ${code}: permission denied 127.0.0.1:60089`), { code, syscall, port: 60089 });
    for (const code of ["EACCES", "EADDRINUSE"]) {
      const error = refused(code);
      const launch = windowsProxyPortsError(error);
      assert.ok(launch instanceof SandboxLaunchError, code);
      assert.equal(launch.code, SandboxLaunchCode.ProxyPortsRefused);
      assert.equal(launch.cause, error);
      assert.match(launch.message, /60080-60089/);
      assert.match(launch.message, /net start winnat/);
    }
    for (const error of [
      refused("EACCES", "connect"),
      refused("EINVAL"),
      Object.assign(new Error("listen EACCES"), { code: "acl_grant_failed" }),
      new Error("listen EACCES: permission denied 127.0.0.1:60080"),
      "EACCES",
      null,
    ])
      assert.equal(windowsProxyPortsError(error), null, String(error));
  });

  it("agents that would not start for the sandbox's ports carry its code, even wrapped", () => {
    const refused = Object.assign(new Error("listen EACCES: permission denied 127.0.0.1:60089"), {
      code: "EACCES",
      syscall: "listen",
    });
    const ports = windowsProxyPortsError(refused);
    const unavailable = new SandboxUnavailableError(
      sandboxProblem({ platform: "win32", supported: true, dependencyErrors: ["x"], missingTools: [] }) ??
        assert.fail(),
    );
    const cases: [unknown, string | null][] = [
      [ports, SandboxLaunchCode.ProxyPortsRefused],
      [new Error("harness would not start", { cause: ports }), SandboxLaunchCode.ProxyPortsRefused],
      [unavailable, SandboxProblemCode.NotProvisioned],
      [new SandboxLaunchError(SandboxLaunchCode.SandboxUserRefused), SandboxLaunchCode.SandboxUserRefused],
      [refused, null],
      [new Error("Windows did not let Genex's sandbox use its network ports (60080-60089)"), null],
      ["proxy-ports-refused", null],
      [null, null],
    ];
    for (const [error, code] of cases) assert.equal(sandboxStartFailureCode(error), code, String(error));
  });

  it("Windows refusing to create the sandbox user says what to do, by the install error's code", () => {
    // A field PC's Set up failed five times in a minute with srt-win's words alone: NetUserAdd 1783.
    const srtWin = (code: string, message: string) => Object.assign(new Error(message), { code });
    const refused = srtWin(
      "install_user_failed",
      "srt-win install: sandbox user provisioning failed: srt-win: error: sandbox user step: provision sandbox user: NetUserAdd(srt-sandbox): 1783",
    );
    const setup = windowsSetupError(refused);
    assert.ok(setup instanceof SandboxSetupError);
    assert.equal(setup.code, SandboxSetupFailure.UserNotCreated);
    assert.equal(setup.windowsError, 1783);
    assert.equal(setup.cause, refused);
    assert.match(setup.message, /^Windows did not let Genex create the local account its agents run as/);
    assert.match(setup.message, /Windows error 1783/);
    assert.match(setup.message, /security program/);
    assert.match(setup.message, /NetUserAdd\(srt-sandbox\): 1783\)$/, "srt-win's own words stay, for a report");
    for (const error of [
      srtWin("install_wfp_failed", "srt-win install: WFP filter install failed: NetUserAdd(srt-sandbox): 1783"),
      new Error("srt-win install: sandbox user provisioning failed: NetUserAdd(srt-sandbox): 1783"),
      "install_user_failed",
      null,
    ])
      assert.equal(windowsSetupError(error), null, String(error));
    assert.equal(sandboxStartFailureCode(setup), SandboxSetupFailure.UserNotCreated);
    assert.equal(
      sandboxStartFailureCode(new Error("Set up failed", { cause: setup })),
      SandboxSetupFailure.UserNotCreated,
    );
  });

  // Feedback 12-12 (Windows 10.0.26300): srt-win's provisioning exited 14 three times in 40 s with
  // nothing after "failed:", and the setup screen showed those words alone.
  it("a provisioning failure srt-win does not explain still says what to try, and the log what the account is now", () => {
    const srtWin = (code: string, message: string) => Object.assign(new Error(message), { code });
    const after = { provisioned: true, inSandboxGroup: true, hiddenFromLogon: false, credPresent: false };
    for (const words of [
      "srt-win install: sandbox user provisioning failed: ",
      // Provisioning is more than NetUserAdd: a later step's failure is not an account Windows refused.
      "srt-win install: sandbox user provisioning failed: NetLocalGroupAddMembers: 5",
    ]) {
      const refused = srtWin("install_user_failed", words);
      const setup = windowsSetupError(refused, after);
      assert.ok(setup instanceof SandboxSetupError);
      assert.equal(setup.code, SandboxSetupFailure.UserNotProvisioned);
      assert.equal(setup.windowsError, null, "srt-win named no Windows error");
      assert.equal(setup.cause, refused);
      assert.match(setup.message, /^Windows did not let Genex finish setting up the local account its agents run as/);
      assert.match(setup.message, /security program/);
      assert.ok(setup.message.endsWith(`(${words.trim()})`), "srt-win's own words stay, for a report");
      assert.equal(sandboxStartFailureCode(setup), SandboxSetupFailure.UserNotProvisioned);
      assert.equal(
        setupFailureLine(setup),
        `sandbox setup failed: ${setup.message}; the sandbox user now: account made, in its group, not hidden from sign-in, no credential`,
      );
    }
    const unread = windowsSetupError(
      srtWin("install_user_failed", "srt-win install: sandbox user provisioning failed: "),
    );
    assert.ok(unread);
    assert.equal(
      setupFailureLine(unread),
      `sandbox setup failed: ${unread.message}; the sandbox user now: not read`,
      "a status Genex could not read says so",
    );
    assert.equal(setupFailureLine(new Error("other")), "sandbox setup failed: other");
  });

  // Feedback 12-06 (Windows 10.0.26100): Set up made the account, then Windows refused to hide it from
  // the sign-in screen (Winlogon's UserList, error 5), and the screen showed srt-win's words alone.
  it("Windows refusing to hide the sandbox user from the sign-in screen says what to do", () => {
    const srtWin = (code: string, message: string) => Object.assign(new Error(message), { code });
    const hidden =
      "srt-win install: sandbox user provisioning failed: srt-win: error: sandbox user step: provision sandbox user: RegSetValueExW(SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon\\SpecialAccounts\\UserList\\srt-sandbox): WIN32_ERROR(5)";
    const refused = srtWin("install_user_failed", hidden);
    const setup = windowsSetupError(refused);
    assert.ok(setup instanceof SandboxSetupError);
    assert.equal(setup.code, SandboxSetupFailure.UserNotHidden);
    assert.equal(setup.windowsError, 5);
    assert.equal(setup.cause, refused);
    assert.match(setup.message, /sign-in screen/);
    assert.match(setup.message, /Windows error 5/);
    assert.match(setup.message, /security program/);
    assert.ok(setup.message.endsWith(`(${hidden})`), "srt-win's own words stay, for a report");
    assert.equal(sandboxStartFailureCode(setup), SandboxSetupFailure.UserNotHidden);
    const elsewhere = srtWin("install_user_failed", hidden.replace("SpecialAccounts\\UserList", "Policies\\System"));
    assert.equal(
      windowsSetupError(elsewhere)?.code,
      SandboxSetupFailure.UserNotProvisioned,
      "a refused write of another key is not the sign-in screen's: the advice is general",
    );
    for (const error of [srtWin("install_wfp_failed", hidden), new Error(hidden)])
      assert.equal(windowsSetupError(error), null, String(error));
  });
});

describe("missing Linux tools", () => {
  it("looks each tool up on the PATH it is given", () => {
    const found = new Set<string>([SandboxTool.Socat]);
    assert.deepEqual(
      missingLinuxTools((command) => found.has(command)),
      [SandboxTool.Bubblewrap, SandboxTool.Ripgrep],
    );
  });

  it("names npm for a web game's build only when it is not on PATH", () => {
    assert.deepEqual(
      missingBuildPackages(() => false),
      ["npm"],
    );
    assert.deepEqual(
      missingBuildPackages((command) => command === "npm"),
      [],
    );
  });

  it("the default lookup finds an executable on PATH and ignores a plain file", {
    skip: process.platform === "win32" && "Linux's tools are looked up on Linux; Windows files have no exec bit",
  }, async () => {
    const bin = path.join(await tmpDir("sandbox-tools-"), "bin");
    await mkdir(bin, { recursive: true });
    await writeFile(path.join(bin, "bwrap"), "#!/bin/sh\n");
    await chmod(path.join(bin, "bwrap"), 0o755);
    await writeFile(path.join(bin, "socat"), "not executable");
    const previous = process.env.PATH;
    process.env.PATH = bin;
    try {
      assert.deepEqual(missingLinuxTools(), [SandboxTool.Socat, SandboxTool.Ripgrep]);
    } finally {
      process.env.PATH = previous;
    }
  });
});

describe("ProcessSandbox raises a typed error", () => {
  function runtime(overrides: Partial<SandboxRuntime>): SandboxRuntime {
    return {
      isSupportedPlatform: () => true,
      checkDependencies: () => ({ errors: [], warnings: [] }),
      initialize: async () => {},
      updateConfig: () => {},
      wrapWithSandboxArgv: (async () => ({ argv: ["/bin/true"], env: {} })) as never,
      annotateStderrWithSandboxFailures: (_command: string, stderr: string) => stderr,
      ...overrides,
    } as SandboxRuntime;
  }

  async function create(fake: SandboxRuntime): Promise<ProcessSandbox> {
    const root = await tmpDir("sandbox-unavailable-");
    return ProcessSandbox.create({
      writableRoots: [root],
      scratchDir: path.join(root, "scratch"),
      secretPaths: [],
      runtime: fake,
    });
  }

  it("on an unsupported platform, before initializing anything", async () => {
    let initialized = false;
    const fake = runtime({
      isSupportedPlatform: () => false,
      initialize: async () => {
        initialized = true;
      },
    });
    await assert.rejects(create(fake), (error: unknown) => {
      assert.ok(error instanceof SandboxUnavailableError);
      assert.equal(error.problem.code, SandboxProblemCode.UnsupportedPlatform);
      assert.equal(error.problem.platform, process.platform);
      return true;
    });
    assert.equal(initialized, false);
  });

  it("when a dependency is missing, carrying sandbox-runtime's findings", {
    skip:
      process.platform === "win32" && "Windows skips srt's dependency probe (its setup codes: windows-sandbox.test.ts)",
  }, async () => {
    const fake = runtime({ checkDependencies: () => ({ errors: ["socat not installed"], warnings: [] }) });
    await assert.rejects(create(fake), (error: unknown) => {
      assert.ok(error instanceof SandboxUnavailableError);
      assert.deepEqual(error.problem.details, ["socat not installed"]);
      return true;
    });
  });

  it("an initialize failure that is not a setup problem stays what it was", async () => {
    const fake = runtime({
      initialize: async () => {
        throw new Error("proxy failed to bind");
      },
    });
    await assert.rejects(create(fake), (error: unknown) => {
      assert.ok(!(error instanceof SandboxUnavailableError));
      assert.match(String(error), /proxy failed to bind/);
      return true;
    });
  });

  it("a Windows setup code from initialize becomes the setup problem", async () => {
    const fake = runtime({
      initialize: async () => {
        throw Object.assign(new Error("sandbox user missing"), { code: "not_provisioned" });
      },
    });
    await assert.rejects(create(fake), (error: unknown) => {
      assert.ok(error instanceof SandboxUnavailableError);
      assert.equal(error.problem.code, SandboxProblemCode.NotProvisioned);
      return true;
    });
  });
});
