# Windows sandbox

How Genex contains processes on Windows. The macOS and Linux model, and everything the platforms
share, is in [architecture](agent/architecture.md#processes-and-trust-boundaries).

[`src/substrate/windows-sandbox.ts`](../src/substrate/windows-sandbox.ts)
drives sandbox-runtime's srt-win backend (vendored `srt-win.exe` from `app.asar.unpacked`):
commands run as the local `srt-sandbox` user under Git Bash. The packaged app brings its own Git
for Windows as `resources\git` and uses it only when the PC has no Git of its own (`findGitBash`);
a development build uses the installed Git. Claude Code is handed the same Git Bash
(`CLAUDE_CODE_GIT_BASH_PATH`, unless the person set one): it looks only in Program Files and on
PATH, and without one runs commands through its PowerShell tool, which the never-touch screen and
saved Bash rules do not read. The host runs git itself too, so the core settles which Git before
anything else at startup (`ensureHostGit`, which puts its `cmd` folder first on PATH); with none,
the setup screen opens on `git-missing`. What differs from macOS:

- sandbox-runtime is 0.0.81. Grants are NTFS ACL entries for the whole process, Genex's own
  (below) set before srt-win's `initialize()`. A command runs under a write-restricted token whose
  restricting SIDs are the sandbox account, Everyone, RESTRICTED and one identifier per write root
  srt-win granted, so it writes only those roots (and its own profile), never where `Users` may
  write: every write root goes to srt-win (`routeWindowsGrants`), which keeps those grants between
  sessions (a root's first grant walks its tree once; later starts read one ACL per root) and
  marks them safe for Git. One `WindowsSandboxSession` holds the union of every `ProcessSandbox`'s roots. A folder opened later,
  or a disposed member's folders, queue one `reset()` + `initialize()` that runs once no command
  holds the session; the last member out releases everything, and its `dispose()` resolves only
  once that release is done, so a stopped core leaves no srt grant behind. A per-run grant outside the
  session's roots is refused (`not-granted`); network changes stay live (`updateConfig`).
  `initialize()` is tried a second time when srt-win's egress check (`wfp`) times out, and again
  after 5 s and 10 s when Windows refuses that check's start of srt-win as the sandbox user
  (below); a timed-out ACL step fails at once, since a retry would repeat its walk under each
  folder srt-win grants and each denied path's parent. A write root whose persistent grant Windows
  refuses with ERROR_ACCESS_DENIED (a game folder on another drive whose permissions the person
  may not change: a field PC's agents never started) is left out, with the write denies inside it,
  and `initialize()` runs again with the rest (`refusedWriteRoot`). It stays out for the launch; a
  command that works in it or writes to it is refused (`write-refused`, which says to move the game
  or own the folder and restart), the log says `left … out of the sandbox`, and analytics hears
  `sandbox_folder_left_out`. A write root a file stands in (a game's folder that became a file)
  cannot be made a folder and is left ungranted the same way, logged `left … out of the sandbox:
  it is not a folder`. Any other grant failure still stops the start.
- Core startup awaits `ProcessSandbox.ensureReady()` before migrating or booting the harness.
  A failed background sandbox start reports its original error without rewinding or reseeding
  valid harness edits. A later Try again can retry initialization; broken harness code still
  uses its existing recovery once the sandbox is ready. A message sent while that start runs
  waits for it (the chat shows it sending), up to five minutes, and goes once the harness is up;
  a paused build's Resume pressed then waits the same way. Either is refused only when the start
  failed or ran past that.
- SRT 0.0.81 starts a session off the event loop (one `acl grant --persistent`, ten minutes for a
  root's first walk, then the egress check). The version-guarded
  [SRT patch](../scripts/patch-sandbox-runtime.mjs) runs the failed-initialization rollback and the
  session reset (`acl revoke`, then `acl restore` once the revoke completed) asynchronously too,
  each keeping its holder PID, SID and best-effort outcomes; a slow cleanup must not hold
  Electron's main thread. Those two, the egress check and the start's dependency check
  (`srt-win user status`, `wfp status`) wait two minutes instead of SRT's 60, 30 and 15 seconds
  (`SRT_WIN_TIMEOUT_MS`), so a slow disk, an antivirus scan or a cold first start as the sandbox
  user does not fail a start. A dependency check that still runs out of time reports
  `srt_win_timeout`'s plain words, though SRT throws it without srt-win's code. The actual process `exit` event retains synchronous cleanup,
  since promises cannot finish there, also for a grant srt-win is still writing or a rollback is
  still releasing.
- srt-win's egress filter lets the sandbox user reach loopback ports 60080-60089 only, so SRT's
  network proxies listen there. Windows refuses a port it reserved (Hyper-V, WSL and Docker
  reserve blocks of the dynamic range through winnat) with `EACCES`, which the patch makes SRT
  skip like a port in use. When the whole range is refused, the start fails with
  `SandboxLaunchCode.ProxyPortsRefused`, whose message names the range and the fix (restart, or
  restart `winnat`). An administered `netsh` exclusion does not refuse a bind. Loopback is the
  install's, machine-wide: Genex installs without `--allow-loopback` and sends
  `allowLocalBinding: false` on Windows for every session and command (`toRuntimeConfig`), since
  srt-win refuses the other mode (`wfp_loopback_mismatch`). A sandboxed command reaches no server
  on localhost but the proxies, as before 0.0.81; the harness inbox and the live-input relay listen
  inside the sandbox, which the filter does not refuse. A server a sandboxed command's own client
  must reach listens on a free port of that range (`loopbackPorts`): a game's room, and an OpenCode
  2.x session's own server. Proxy variables reach a command in lower
  case only.
- srt-win starts every command as `srt-sandbox` through CreateProcessWithLogonW, which the
  Secondary Logon service (`seclogon`) carries out; where hardening disabled it, Windows refuses
  every start ("Access is denied"). The setup check (`windowsSetupGaps`) reads its start type with
  `sc qc seclogon`, which needs no administrator (the number decides; the word after it is
  localized), beside srt-win's two status probes, and a disabled service is a setup gap
  (`WindowsSetupNeed.LogonService`) the setup card names in one line. The gap also counts when
  `sc` could not say but srt-win's `user status` reports `seclogon: "disabled"`, the field
  `initialize` refuses on with an uncoded "Sandbox dependencies not available" error. Set up sets it to Manual
  (`sc config seclogon start= demand`, [`windows-logon-service.ts`](../src/substrate/windows-logon-service.ts))
  through Windows PowerShell's `Start-Process -Verb RunAs` before srt-win's install. srt-win's own
  typed `seclogon_disabled` maps to the same need. srt-win
  elevates itself, so a PC that needs both sees two approval prompts. On a standard account each
  prompt asks for an administrator's password, and the setup card says so; the install is
  machine-wide, so the standard account uses what the administrator approved. A service Set up could not
  turn on (a policy keeps it off) leaves the card saying how to do it in Services.
- That egress check starts srt-win as the sandbox user, and Windows opens its program and working
  folder as that user. A per-user install lives in the profile, so the session grants the install
  folder (and srt-win's, when apart) for reading, among Genex's own grants or, where Genex cannot
  set them, among srt-win's session grants, which 0.0.81 writes before its egress check; a
  packaged app works from its install folder (`installedWorkingDir`). Without that grant the check
  fails with "CreateProcessWithLogonW(srt-sandbox): Access is denied" (0x80070005). A disabled
  service answers 0x80070422 instead, which the setup check handles. A first start from a new
  install can be refused with 0x80070005 although the grant is in place, and start seconds later
  with nothing changed: the session waits and tries again (`sandboxUserRefused`, `LOGON_RETRY_MS`),
  and a refusal that outlasts both pauses fails with plain words
  (`SandboxLaunchCode.SandboxUserRefused`: restart the PC) while the log keeps srt-win's.
- That start is an interactive logon, which needs the account's "Allow log on locally" right. The
  account has it as a member of Users; where a policy or a security program took it from Users, or
  put the account under "Deny log on locally", the egress check fails with
  ERROR_LOGON_TYPE_NOT_GRANTED (0x80070569), and srt-win's words blame the Secondary Logon service,
  which runs. Reading account rights needs an administrator, so nothing says so before a start is
  refused: the session then raises a setup problem (`sandboxLogonTypeRefused`,
  `WindowsSetupNeed.LogonRight`) in plain words, and the log keeps srt-win's. The start runs behind
  the open studio, so main shows the setup screen over it (`showAgentsSetup`) for a setup whose
  button it waits for (this need and `Reinstall`, `agentsSetupProblem`), once a launch: the same
  failure after this launch's Set up is the sidebar's line. For this need the screen waits for its Set up button instead of raising the
  prompt by itself. A prompt that
  is dismissed, or a Set up that fails, brings the studio back with the sidebar's line saying why
  (the hold's `leave`), and its Try again shows the setup screen again. Set up gives the account `SeInteractiveLogonRight` and takes its
  own entry off `SeDenyInteractiveLogonRight` through the LSA calls, which touch that account's
  entry only ([`windows-logon-right.ts`](../src/substrate/windows-logon-right.ts)), in an elevated
  Windows PowerShell behind a prompt of its own ([`windows-elevated.ts`](../src/substrate/windows-elevated.ts)),
  then starts the agents. A deny that reaches the account through a group, or a domain policy that
  writes the rights again, is not Genex's to lift: a refusal after this run's Set up fails with
  `SandboxLaunchCode.LogonRightRefused`, which names the account and the two rights for the PC's
  administrator.
- A sandbox user Windows will not create (srt-win's `install_user_failed` with a `NetUserAdd` line
  naming Windows' error; a field PC answered 1783 at every try) fails Set up as
  `SandboxSetupFailure.UserNotCreated` (`windowsSetupError`): the message says a security program,
  a work or school device policy or a password policy can block new accounts and keeps srt-win's
  words for a report, and the start's facts carry the code to analytics once the studio opens.
  An account Windows made but would not hide from the sign-in screen (a `RegSetValueExW` line on
  Winlogon's `SpecialAccounts\UserList` with `WIN32_ERROR(5)` on a field PC) fails it as
  `SandboxSetupFailure.UserNotHidden` the same way, its message naming a security program that
  guards that setting. Any other provisioning failure, including srt-win exiting 14 with no
  output at all (a field PC, three tries), fails as `SandboxSetupFailure.UserNotProvisioned`,
  whose message says to restart and try again, then check a security program or the PC's
  administrator. After a provisioning failure `runSrtInstall` asks srt-win's `user status` once,
  and the `studio.log` line adds what the account is now (made, in its group, hidden from
  sign-in, credential saved), never a name or path.
- srt-win records the setup version of its install. A PC an earlier Genex set up for an older
  srt-win (setup version 2) makes `initialize()` reject with `reinstall_required`, and the setup
  check (`windowsSetupGaps`, from `user status`' `markerVersion` and `setupVersion`) finds it
  before the window opens: the setup card asks for one OK with one Update button
  (`WindowsSetupNeed.Reinstall`), which runs the elevated install again and upgrades it in place.
  It never starts that prompt by itself. The same need covers an egress check whose plain
  connect got through (`wfp_fence_inactive`: the install's network filters stopped holding the
  sandbox user, seen on Windows Insider builds 26300 in field feedback). It comes behind the open
  studio, which then shows that card instead of a sidebar Try again that failed the same way each
  time; the install reconciles the filter set. Where the check still finds the fence lost after
  that screen (Set up ran, was dismissed or failed), the agents start without it rather than never
  ([`windows-egress-fence.ts`](../src/substrate/windows-egress-fence.ts)): Genex's sandbox-runtime
  patch hands `wfp_fence_inactive`, and no other failure of the check, to a waiver
  (`setStudioFenceWaiver`), the log says so, and `sandbox-network-fence-off.json` in Genex's data
  folder lets later launches start the same way without the screen. Files stay protected; a
  command's own connections can then go out directly, as a Windows game in Play's do. A check that
  passes again uses the fence. sandbox-runtime's own words for a lost or unproven fence, an
  unprovisioned sandbox user and an install of another setup version tell the reader to run its
  installer from a terminal; the same patch makes them say to press Set up or Update in Genex,
  since those words reach the setup screen's details and the sidebar's line. The same need also covers a sandbox user that is not in the
  `sandbox-runtime-users` group (an install another program's srt-win made): without the group
  Genex cannot set its own entries, srt-win then stamps every deny, walking the profile, and a
  real-time antivirus can hold that past its deadline. The log says why own entries are off (no
  group, or Windows PowerShell could not run Genex's batch), and an srt-win step that runs out of
  time fails the start as `SandboxLaunchCode.SrtWinTimeout`, whose words name the antivirus. Genex installs with `skipProfileGrant` (`--skip-profile-grant`):
  Genex grants its own folders, and the sandbox account is one per PC, so srt-win's read grant on
  the whole profile would let every sandboxed session of every user read this person's
  configuration. It passes `--force` only over another release's install (an older Genex's,
  setup version 2, opened loopback, which Update would otherwise refuse as
  `install_config_conflict`), never over another configuration of the same release, which may be
  another program's.
- The sandbox user reads nothing in the profile unless granted, so each folder between
  `USERPROFILE` and a root gets `(S,RA)` (read attributes and synchronize, no listing) after every
  apply, since srt-win's deny stamps replace the entry. The profile itself gets it only where its
  parent does not let Everyone, Authenticated Users or the group list it (`ifUnlisted`): `C:\Users`
  does on every PC Windows set up, which lets the harness read the profile's attributes as it walks
  its own path, and a field PC's did not, so every harness stopped at `lstat` of the profile
  (EPERM). `icacls` never stands in there, since it would walk the whole profile. The check counts
  only what it is sure of, so a profile grant Windows refuses is logged and the start goes on, as it
  did before Genex set one; any other refused grant stops it. Synchronize matters before Windows 11
  24H2: Node's stat opens each folder there, and every synchronous open asks for it. The entry names the `sandbox-runtime-users` group
  (`srtAncestorGrantee`; the user itself outside it): every srt host, Claude Code's own shell
  sandbox among them, stamps and cleans up the user's entries, and its cleanup took Genex's on
  `AppData`. The entry is set on that folder alone
  ([`windows-folder-ace.ts`](../src/substrate/windows-folder-ace.ts): `SetFileSecurityW` from one
  Windows PowerShell run per batch (its script as base64 split over a few environment variables, each inside Windows' 32,767 characters; never compressed, since a loader that unzips a script in memory and runs it looks like malware to antivirus programs such as Kaspersky), given two minutes, since on a very slow PC PowerShell alone
  took longer than 15 s to start, #862); `icacls`, the fallback only where PowerShell is locked
  down, rewrites everything under the folder as well, and its failure says when its 15 s deadline
  stopped it. A batch that runs out of time is slow, not locked down: it keeps what it finished,
  never hands the rest to `icacls`, and a grant it did not reach is tried again in PowerShell (up
  to three batches, so a hung PowerShell fails the start after about six minutes). A take-back it
  did not reach is let go, leaving that folder's read-attributes entry. Each Genex records its folders in
  `%LOCALAPPDATA%\genex-sandbox-grants\<pid>.json` and revokes only those no other running Genex
  records. The SID is asked of srt-win up to three times; without it the apply fails. The harness gets the entries set again just before it starts, and one that exits during
  boot logs `icacls` for each folder from the profile's parent down to its files.
- The toolchain's PATH folders under the profile (npm's global prefix, pnpm's home, nvm, Scoop) are
  granted for reading (`grantableToolDirs`), and a grant passes its entry down through every file
  under each one. pnpm's home holds its package store (`store\v3`, `store\v10`), a file
  for every package the person's projects ever installed, which made a pnpm user's first start
  grow with their history; no sandboxed command reads it (a sandboxed pnpm keeps its own store, and
  global packages' files are hardlinks that share their security descriptor). So that home is
  granted entry by entry without its store, and with no link among the entries, since srt-win
  grants a link's target. npm's global prefix is granted whole: its `node_modules` are the global
  CLIs that run in the sandbox, OpenCode among them. Cursor's own folders (`~/.cursor`,
  `%APPDATA%\Cursor`) are granted at the sandbox's start, as OpenCode's are: its sessions run as
  the sandbox user and read their sign-in there. So is Pi's agent folder (`piAgentDir`): Pi makes a
  lock folder beside its sign-in file even to read it.
- No Schannel client works under the write-restricted token (`System32\curl.exe`, PowerShell
  web requests, .NET `HttpClient`, `winget`), and Git for Windows' own `curl.exe` uses Schannel
  alone, so `curl` over HTTPS fails inside (`SEC_E_NO_CREDENTIALS`); plain HTTP through the proxy
  still works. No Genex path relies on it: commands have no outbound network unless a run opens a
  registry, and npm, Node's `fetch` and git (OpenSSL, `http.sslBackend=openssl`, which SRT injects)
  bring their own TLS. srt-win 0.0.81 also refuses an ordinary-token `acl grant` (what 0.0.73 made)
  once it keeps a write grant for this user.
- Neither `spawn()`'s environment nor stdin reaches the child: each run's variables
  (`windowsRunEnv`) go to an env file in scratch and its stdin to a file, each deleted by the
  command as it reads it, for a long-lived process (`spawnLongLived`'s `stdin`, OpenCode's and Pi's briefs)
  as for a run. The host sends nothing down the stdin pipe the command swaps away. The harness hears the host over a loopback inbox
  ([`src/substrate/harness-inbox.ts`](../src/substrate/harness-inbox.ts)) whose first line must
  be the one-time `HARNESS_INBOX_TOKEN`; it answers on stdout. A process whose input goes on for
  its whole life (`liveInput`, a Play Protocol game) runs under a relay
  ([`src/substrate/windows-live-input.ts`](../src/substrate/windows-live-input.ts)): the studio's
  own Node in the same sandbox listens on loopback, starts the command under Git Bash with its
  stdin piped, and passes on what the first connection to open with the one-time token sends.
- Deny paths are session-wide (a per-command deny binds every command anyway); a path denied both
  ways is sent as a read deny only. A missing deny path in the profile outside every grant is
  dropped, since srt-win would create a placeholder; off the profile it is kept. srt-win's
  `argv_too_long`, `srt_win_timeout` and exit 16 `mapped_drive_cwd` become `SandboxLaunchError`
  codes.
- Genex sets every read grant, and every deny on a path that exists outside srt-win's write roots,
  itself (`routeWindowsGrants`, `routeWindowsDenies`, `ownAclEntries`), before srt-win starts, and
  keeps them between launches. A deny inside a write root (the harness's `skills`, `prompts` and
  `judge`, a game's `.claude`) is srt-win's: its first grant of a root rewrote a file under a folder
  Genex had denied itself as protected and closed, and srt-win keeps a deny under a kept root with
  the root, so its walk of the parent runs once.
  srt-win's read grant passes its entry down through everything under each folder at every start
  (a toolchain) and takes it back at every exit; its stamp
  puts an inheritable FILE_DELETE_CHILD deny on each denied path's parent, which Windows passes
  down through everything under it, once per path: for `.ssh` or `.claude` the whole profile, for
  a game's `.claude` the whole game. Either ran past srt-win's deadline (SRT's 60 seconds; two
  minutes now, above) on a large profile ([sandbox-runtime#457](https://github.com/anthropic-experimental/sandbox-runtime/issues/457)),
  in the background start behind the open window. Genex grants a folder to the sandbox users'
  group for reading and running, passed down through what is under it. A write grant Genex made
  before 0.0.81 (which the write-restricted token cannot use) is taken back at the first start
  after the upgrade, a walk of that folder once. It denies a path, where it really is, to the sandbox
  users' group, passed down through what is under the path alone, and FILE_DELETE_CHILD on its
  parent folder alone (the shape
  [sandbox-runtime#523](https://github.com/anthropic-experimental/sandbox-runtime/pull/523) proposes), with
  [`windows-folder-ace.ts`](../src/substrate/windows-folder-ace.ts): `SetNamedSecurityInfoW` on
  the path, `SetFileSecurityW` on the parent. A write deny there also refuses FILE_DELETE_CHILD.
  Applying or removing a deny preserves whether the path's DACL is protected from inheritance;
  protected paths use `PROTECTED_DACL_SECURITY_INFORMATION` together with the DACL mask.
  The entries name the group because srt-win's recompose of a path drops every explicit entry for
  the user's SID. Each Genex records its entries in `%LOCALAPPDATA%\genex-sandbox-denies\<pid>.json`;
  every edit makes a path what all running holders need. The group's passed-down allows are Genex's
  only on a folder it grants or granted: on a path it only denies or guards, an allow someone else
  gave the group stays. An edit that finds a path as it should be
  writes nothing, so passing entries down a folder happens once: a Genex that quits keeps its
  record, and the next sync of any Genex keeps what a running one needs and takes back the rest. A
  first walk of a large folder can take minutes. The script answers a line per edit as it finishes,
  so a batch stopped at its deadline keeps what it set and names the edit Windows was still on, and
  what it was doing there: passing entries down (with the entry under the path, or the allow the
  path passes down, that kept the walk from waiting), checking what is under the path, or still on
  the folder itself (field PCs stopped at ten minutes on the profile and on Chrome's `User Data`
  with nothing more said). The log names each edit over 2 s, and why its walk could not wait. Denies, guards, take-backs, a write grant narrowed to reading, and grants on the folders srt-win
  starts from and on Genex's data folder (`urgent`) are set in full before the start goes on (10
  minutes at most per batch). Every other read grant (a toolchain on PATH) gets 30 s
  (`GRANT_BUDGET_MS`): unfinished, it only opens less, so what is not done by then is recorded to
  walk before the batch runs and passed down after the start, at once and for 60 minutes at most;
  the log says so (`… is passed down after the start`). One Windows refused there is tried again
  in full and fails the start if it still refuses. The record is written whole (`atomicWriteText`),
  one rewrite at a time. Where the
  sandbox user (in BUILTIN\Users) can open nothing under a denied path with or without the walk
  (the path passes no allow down to anyone but its owner, SYSTEM and the Administrators, before or
  after the edit, and every entry under it, read for its owner and DACL alone, is owned by them
  and allows only them, protected or not), the start writes the path alone, which files made in it
  inherit, and records the walk; the session runs
  it two minutes after the start, or at once when a grant is left to walk too (`own entries passed
  down` in the log), and the next start runs
  one a Genex quit before. A walk says the paths it walks in the same turn it reads them, once no
  regrant is setting entries; a regrant that starts while it is under way waits for it only when it
  sets or takes back entries in or around those paths (or one still to walk), which the walk could
  undo, so a long first walk holds up no command in another folder. Walks run one at a time, and
  Genex quitting stops the one under way, which stays recorded for the next start. A browser profile's walk took 17 s of a Windows 11 first start. An allow
  for an app container or a capability SID (`S-1-15-2-*`, `S-1-15-3-*`: Chrome gives its own
  sandboxes its profile's network folder) counts as theirs: Windows matches those only in an app
  container's second access check, and an app container gets only what its user is allowed too.
  Where Windows refuses a deny with ERROR_ACCESS_DENIED (the person may not change that path's
  entries, as security software or another owner can leave a browser profile; a field PC's Chrome
  `User Data` refused at every start, so the agents never started) and the same check finds the
  sandbox user can open nothing at the path or under it, the start goes on without that deny, and
  the log says so (`left … as it is`). The deny stays recorded, so every start asks for it and
  checks again. A deny refused on a path the sandbox user could open, or refused for any other
  reason, still stops the start. A read grant refused so (Genex run from `C:\Program Files\Genex`,
  whose entries a standard user may not change: a field PC's agents never started) goes on the
  same way where the path's own entries already let Everyone, Authenticated Users, BUILTIN\Users or
  the group read and run it and pass that down to its files and folders, and hold no deny but
  SYSTEM's, the Administrators' or the person's (`OpenAt`). A guard refused so (a field PC refused
  every change to the profile's own entries, WRITE_DAC and all, so the guard there for `~\.ssh`
  stopped every start) goes on where the folder's owner is the person, SYSTEM or the
  Administrators and no entry on the folder itself lets anyone else delete what is in it
  (`DeletesIn`), as a profile's do; a guard that would also take back an allow Genex passed down
  still stops it. An edit still refused as ERROR_ACCESS_DENIED (Genex's data moved to a folder on
  another drive whose permissions the person may not change, so `engine-homes` kept its deny
  unset) stops the start as `own-entry-refused`, told by Windows' code in the batch's answer
  (`accessDenied`), not its words: the agents' start line names the folder and says to move
  Genex's data to a folder of the person's own in Settings → Storage, or to make their account
  the folder's owner. A deny refused so on the person's own private data outside Genex's data (a
  security program guarding Chrome's `User Data` refused it, and something under it was still
  open) stops the start as `deny-refused` instead, which says to allow Genex in that program and
  never to take the folder over; the log names what the sandbox user could still open there
  (`was still needed:`, the entry and the owner or allow that opens it). A per-command
  deny Genex already sets is not sent again. Without the group, where PowerShell cannot run the
  batch or the running user holds the SID, srt-win sets every grant and deny as before, and the
  log says so (`own entries off`). srt-win keeps a missing deny path (it makes its placeholder), a
  drive root and a share.
- `killChild` kills the srt-win broker, whose job ends the tree; `HarnessHost.stop()` sends
  `shutdown` and kills only after the grace.

## Bundled Git

[`scripts/vendor-git-for-windows.ts`](../scripts/vendor-git-for-windows.ts) downloads the portable
edition pinned by version and SHA-256 during a Windows release build (`build.mjs --release`, or
`GENEX_VENDOR_GIT=1`), unpacks it with 7-Zip and leaves out what Genex never reaches: the
documentation, gitk and git gui with Tcl/Tk, Vim (a git command that wants an editor fails at once
instead of waiting) and Git Credential Manager, with the `[credential]` section of `etc\gitconfig`
that names it (host git never prompts; sandboxed commands have the credential helper off). Forge
copies it beside the archive
([`scripts/package-git.cjs`](../scripts/package-git.cjs)). It sits in the install folder, which
the session already grants for reading, so it needs no grant of its own. The Squirrel install check
runs its Git Bash and `cmd\git.exe` with no other Git on PATH, and the package job's chat turn
sets `STUDIO_WINDOWS_BUNDLED_GIT_ONLY=1`, so the sandbox user runs this Git Bash. To move to a newer Git, change the
pin; the build refuses a release that lacks a path the trim list names, so the list is reviewed.
The macOS counterpart is [Bundled git on macOS](mac-bundled-git.md).
The terminal panel and a chat's Run command open an installed Git Bash first, then this one, and
PowerShell only when neither is there ([`src/main/terminal-shell.ts`](../src/main/terminal-shell.ts)).

## Visual C++ runtime

`srt-win.exe` imports `vcruntime140.dll`, which Windows does not include: without it the broker
exits 0xC0000135 (`srt-win user status exited 3221225781` in the log) and the sandbox never starts.
A hosted runner hides this, since its Visual Studio installed the DLL in System32. Packaging copies
each Visual C++ runtime DLL a bundled executable imports beside it, for its architecture, from the
build machine's Visual Studio (`VCToolsRedistDir`, else vswhere), and refuses to package without
one ([`scripts/package-vc-runtime.cjs`](../scripts/package-vc-runtime.cjs)). The packaged smoke
reads every executable and DLL in the package and fails on a runtime import with no copy beside it.

## Denied reads

`ProcessSandbox`'s base deny list (`baseDenyRead` in `spawn.ts`) is macOS and Linux's. Windows has its own list
(`windowsDenyRead`): `.ssh`, `.aws`, `.azure`, `.kube`, `.docker`, `.config\gh`,
`.git-credentials`, `_netrc`, the `%APPDATA%`/`%LOCALAPPDATA%` credential and DPAPI stores, GitHub
CLI and gcloud, and the Chrome, Edge, Brave, Firefox and Opera profiles. Genex sets those that
exist itself; a missing one outside every grant is not sent.

## Data folder on another drive

Settings → Storage's **Where Genex keeps its files** moves all of Genex's data (Electron's
userData, the core's folders and Chromium's) off the profile. The default folder
(`%APPDATA%\Genex`) then keeps only `data-folder.json`
([`data-folder.ts`](../src/main/data-folder.ts)), which `boot.ts` reads before anything reads
userData and points userData and sessionData at. A picked folder is refused when it overlaps
Genex's data, a game or the install, sits on a network or removable drive or a file system
without permissions (CIM's `Win32_LogicalDisk`), holds files, or lacks room (a move on the data's
own volume only renames). A drive's root or a folder with files gets a `Genex` folder. Change… is refused while a quit would ask
first (a run, a paused build's planned resume) or a reply is under way. Move and
restart makes the folder, takes ownership of it and locks it down (`icacls /setowner`, then
`/inheritance:r` granting only the account, LocalSystem and Administrators; `whoami` and `icacls`
run from System32, never Git's look-alikes), records `moveTo` and restarts.

The next person's launch takes Genex's one-instance lock in the old folder, so a move never starts
while another Genex runs on that data (that launch only wakes it), then runs on
`%TEMP%\genex-data-move` and moves the files
([`data-move-launch.ts`](../src/main/data-move-launch.ts)): renamed on one volume (an entry the
volume will not rename, `EXDEV`, is copied with the rest), copied with progress and then removed
across volumes. The entries, and how each one moved, are recorded as it goes, so a Genex closed
part-way carries on knowing which side is the data: a renamed entry's new side is never removed,
even when something wrote its old name again; then both stay. The finished move is recorded with
the repairs still to do, which run (each on its own, so one failing or Git missing never skips
another) before anything is removed, and again at the next start if Genex closed first:
`projects.json`, `games-root.json` and Claude Code's `.claude.json` are rebased, links into the old
folder repointed, Claude Code's sessions of moved folders renamed for their new paths, build
copies' `.git` files repointed and `git worktree repair` run. A failure is put back and recorded
for Storage; one that cannot be put back keeps the move recorded and the window offers Try again
(which carries it on) and Quit, never a restart loop. Copies left behind are listed and removed at
later starts, never one that holds the folder in use, and never a file changed since the move
began, which is someone's edit: it stays and Storage names its folder. A picked folder inside
what a move left is refused. A missing folder shows Try again and Quit. Developer, test and
installer launches follow a finished move and never start one.

A second drive's root lets every signed-in user, the sandbox user included, change what is under
it; the lock-down keeps the moved data as closed as the profile, and `ancestorDirs` gives the
read-attributes grant from the data folder down to each root inside it, as it does under the
profile. `data-folder-windows.test.ts` proves the move and the sandbox on the runner's D:.

## Residual risks

srt-win is alpha. Every srt host on the machine shares the
`srt-sandbox` SID and so each other's grants and denies. Claude Code's own sandbox is off on Windows: its tool-less sessions (usage,
model list, judge) need none (`toollessSandbox`), and a worker's or unattended builder's commands run
in Genex's sandbox through the studio's `run_command`, as the `srt-sandbox` user like every other
agent command ([harness runtime](harness-runtime.md#a-workers-engine-that-cannot-run-its-sandbox)).
The CLI process itself runs as the person, like Codex, so its sign-in and its network to Anthropic
are its own; its file tools are held by the never-touch hook and the permission rules, as on every
platform. DNS still resolves; the proxy token is on the
runner's command line. A game's build or package install is not confined to its own folders
(`RunConfinement` only makes them and its temp folder): it can write whatever every sandboxed
process can, other games and the games folder among them, because a write entry for the one
`srt-sandbox` user would hold for every command running meanwhile. A folder opened while the
harness runs is writable only after it next stops. srt-win's stamp of a missing deny path (or a per-command one) re-propagates permissions
under that path's parent, holding each folder open meanwhile. Genex's own entries stay between
launches (the owner's choice, for start times): while Genex is closed, only processes running as
the sandbox user (any srt sandbox on the PC, Claude Code's shell sandbox among them) keep reading
the granted toolchains and writing Genex's game folders and linked projects, and they stay denied
the secrets; the real user's own access never changes. The next Genex start takes back what it no
longer needs, and uninstalling Genex takes back every recorded entry no running Genex needs, in
one Windows PowerShell batch that runs on after Squirrel's uninstall launch exits
(`takeBackSandboxEntries`). srt-win's kept write grants are writable only by a session that lists
the root, but readable by any sandboxed session on the PC until they are forgotten; a root Genex
stops using stays kept, and the uninstall launch runs `srt-win acl forget --all` from a copy in
`%TEMP%`, since Squirrel removes the install folder next (`forgetKeptGrants`). Genex has no switch that turns the sandbox off; one added must take
them back the same way. A folder moved into
a granted one from elsewhere on the same drive keeps what it inherited there, so the sandbox
cannot open it until its entries are passed down again (the grant changing, or a reinstall).
Two Genex editing one folder's entries at the same moment can lose one edit until the next sync,
and srt-win's own cleanup never sees Genex's entries. Every sandboxed process can read a run's env
file until the command deletes it, and PATH folders under the profile whole (pnpm's home without
its store). A broker outlives an Electron crash.

A confined run (`RunRequest.confine`) is not held to its own folders here: every sandboxed command
runs as the one `srt-sandbox` user, so a per-run write deny would bind every other running command
too. An engine plugin's sandbox job (`sandbox.run`, the Unreal plugin's `RunUAT.bat BuildPlugin`)
asks for its package folder and its scratch only, and the host checks that request by real path,
but the job can write whatever the session grants (Genex's game folders and linked projects).
srt-win also refuses a per-command read grant, so such a job reads the engine with the sandbox
user's own rights: an engine under Program Files is readable to every local user, and one inside
the person's profile is not, so UAT fails there. Real per-run confinement needs a per-run identity
from srt-win (for example a restricting SID per exec).

## CI and curated suite

`windows.yml` and `terminal.yml`. Every PR runs `check.yml`'s Linux `gate` (architecture,
typecheck, lint, test style). For a platform-sensitive branch, dispatch one (`gh workflow run
package.yml --ref <branch> -f only=win32`). `rig.yml` runs the rig group on PRs labelled
`full-tests` and on demand. Label a PR `full-tests` when it touches core, harness or engine code.

`windows.yml` (`windows-latest`) runs `npm ci`, `typecheck`, `lint`, the one-time sandbox setup
(`scripts/ci-windows-sandbox.mjs`: the vendored srt-win's `srt-sandbox` user and WFP filters;
runner only, it exports `GENEX_WINDOWS_SANDBOX=ready`) and `npm run test:windows -- --suite-only`
(the curated `tests/windows-suite.json`). Its sandbox files are `windows-sandbox.test.ts` (grant
session, env file and launch through fakes; runs everywhere) and `sandbox-windows.test.ts` (the
real srt-win's hostile-input tables; skipped unless `GENEX_WINDOWS_SANDBOX=ready`).
`windows-logon-service.test.ts` reads the runner's real Secondary Logon service and runs Set up's
elevated step there (Actions only: it changes a service), and `windows-logon-right.test.ts` runs the
elevated grant of the sandbox user's sign-in right there. A dispatch
with `backlog` also runs the rest of the fast group as an informational pass that never fails;
the job summary and `windows-tests` artifact list failing files and tests and clean files not yet
in the suite. Test files run side by side, so one file's sandbox re-propagates srt-win's entries
through the folders the others keep in `%TEMP%`: tests remove theirs with `removeTree`
(`tests/helpers/tmp.ts`), and a test of session logic hands `ProcessSandbox` a
`WindowsSandboxSession` over fake ancestor grants.
A dispatch with `files` runs only those files after the sandbox setup
(`gh workflow run windows.yml --ref <branch> -f files="tests/a.test.ts"`), and one with
`desktop` only drives computer control on the runner's desktop
(`tests/e2e/run-windows-desktop-control.mjs`); `grok` first installs the real Grok Build from xAI's
installer for `STUDIO_GROK_CLI_TESTS` (`-f grok=true -f files="tests/conformance/grok-cli-live.test.ts"`). `.gitattributes` keeps every checkout LF.
