/**
 * The sandbox user's read-attributes entry on one folder, set or taken back on that folder alone.
 * It allows SYNCHRONIZE too: CreateFileW adds it to every synchronous open, and Node's stat opens
 * the folder that way on Windows before 11 24H2 (no GetFileInformationByName), so an entry with
 * read attributes alone refused the harness's realpath with EPERM on `AppData`.
 *
 * `icacls`, like every call that sets a folder's DACL by name or handle (SetNamedSecurityInfo,
 * SetSecurityInfo, PowerShell's Set-Acl), re-propagates the folder's inheritable entries to
 * everything under it, even when the entry it adds is not inheritable. A grant on `AppData` walked
 * all of it (1.6 s per 10,000 files on a hosted runner, 16 ms on an empty folder) and held each
 * folder open while it did, so removing a folder in there failed meanwhile. `SetFileSecurityW`
 * writes the one folder's DACL and nothing else, which is all an entry without inheritance needs.
 * Node cannot call it, so one Windows PowerShell run per batch does, through a P/Invoke defined
 * at run time (no compiler). Where PowerShell may not do that (Constrained Language Mode), or
 * does not answer, the batch falls back to `icacls`: slow, but the same entries.
 *
 * The same script sets the entries Genex keeps itself for the sandbox users' group (`ownAclEntries`
 * in `windows-sandbox.ts`): a grant on each folder the sandbox may use and a deny on each path it
 * may not, each passed down to everything under its path, and a FILE_DELETE_CHILD deny on a denied
 * path's parent folder alone. A deny on a path the sandbox user can open nothing under anyway (a
 * browser profile only its owner, SYSTEM and the Administrators may open, checked entry by entry)
 * waits for its walk ({@link OwnWalk}): walking one took 17 s of a lived-in Windows 11 first start.
 * On such a path a deny Windows refuses (the person may not change its entries: a field PC's
 * Chrome profile refused at every start, so the agents never started) is done without.
 * Those have no `icacls` fallback: `icacls` would walk a denied path's parent, which is what they
 * exist to avoid.
 */
import { execFile, execFileSync } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { MINUTE_MS, SECOND_MS } from "../shared/duration.ts";
import { errorMessage } from "../shared/errors.ts";
import { windowsPowerShellEnv } from "./child-env.ts";

const run = promisify(execFile);

/** What one edit does to the sandbox user's entry on its folder. */
export const FolderAceOp = {
  /** Allow FILE_READ_ATTRIBUTES and SYNCHRONIZE, without inheritance: merged into an explicit allow it already has. */
  Grant: "grant",
  /** Remove the SID's explicit allows that pass nothing down, as {@link Grant} sets; its denies and grants stay. */
  Remove: "remove",
  /** Make the SID's explicit denies and passed-down allows on the path exactly the edit's ({@link FolderOwnEdit}). */
  Own: "own",
} as const;
export type FolderAceOp = (typeof FolderAceOp)[keyof typeof FolderAceOp];

/** What a deny entry refuses: everything (as srt-win's read deny), or writing, deleting and renaming. */
export const DenyAccess = {
  Read: "read",
  Write: "write",
} as const;
export type DenyAccess = (typeof DenyAccess)[keyof typeof DenyAccess];

/** What a grant allows: reading and running (srt-win's read grant), or that and writing and deleting its own files. */
export const GrantAccess = {
  Read: "read",
  Modify: "modify",
} as const;
export type GrantAccess = (typeof GrantAccess)[keyof typeof GrantAccess];

/** One change to one folder's own DACL. */
export interface FolderAceEdit {
  dir: string;
  sid: string;
  op: typeof FolderAceOp.Grant | typeof FolderAceOp.Remove;
  /**
   * A folder that holds so much that `icacls`, which walks everything under it, never stands in
   * for the script (the profile): the fallback leaves it as it is. A grant on it is set only where
   * its parent does not already let the SID list it, which lets it read the folder's attributes.
   */
  ifUnlisted?: true;
}

/** When an own edit passes the path's entries down through everything under it. */
export const OwnWalk = {
  /**
   * Now, unless the sandbox user can open nothing under the path either way: the path passes no
   * allow down to anyone it may be, before or after the edit, and every entry under it is owned by
   * and allows only SYSTEM, the Administrators or the person running Genex. Then the path alone is
   * written now and the outcome says the walk is `deferred`.
   */
  Later: "later",
  /** Now, even when the path's entries are already the edit's: a walk deferred earlier. */
  Again: "again",
} as const;
export type OwnWalk = (typeof OwnWalk)[keyof typeof OwnWalk];

/** The SID's own entries on one path, made exactly these; all off takes them back. */
export interface FolderOwnEdit {
  dir: string;
  sid: string;
  op: typeof FolderAceOp.Own;
  /** Denied on the path and, through inheritance, on everything under it. */
  deny: DenyAccess | null;
  /** FILE_DELETE_CHILD denied on the path alone, so a denied entry in it cannot be deleted or renamed. */
  guard: boolean;
  /** Allowed on the path and, through inheritance, on everything under it (with `allows`). */
  grant: GrantAccess | null;
  /**
   * Whether this edit also makes the SID's passed-down allows on the path exactly `grant`: only on a
   * folder Genex grants or once granted. Elsewhere (a deny, a guard) an allow it did not set stays.
   */
  allows: boolean;
  /** When the entries are passed down (default: now, whenever they change what is passed down). */
  walk?: OwnWalk;
}

/**
 * What became of one edit: done (and how long Windows took, for an edit that passed entries
 * down, and `deferred` when it left that walk for later, {@link OwnWalk}, or `open` saying why its
 * walk could not wait), or the reason it was refused; `timedOut` when the batch ran out of time
 * before it. A deny Windows refused with ERROR_ACCESS_DENIED on a path the sandbox user can open
 * nothing at or under anyway, a read grant refused so where it may already read everything the
 * grant would open (Program Files), or a guard refused so on a folder whose entries let the sandbox
 * user delete nothing in it anyway (a profile), is done without it, and `refused` carries Windows' words.
 * Any other refusal as ERROR_ACCESS_DENIED says so in `accessDenied`, by Windows' code: its words are
 * in the PC's language.
 */
export type FolderAceOutcome =
  | { ok: true; ms?: number; deferred?: true; refused?: string; open?: string }
  | { ok: false; error: string; timedOut?: true; accessDenied?: true; open?: string };

/** Applies edits in order and answers one outcome per edit; never throws. */
export type FolderAceEditor = (edits: readonly FolderAceEdit[]) => Promise<FolderAceOutcome[]>;
/** {@link FolderAceEditor} for process exit, when nothing asynchronous runs any more. */
export type FolderAceEditorSync = (edits: readonly FolderAceEdit[]) => FolderAceOutcome[];
/** How one batch runs: how long it may (default {@link OWN_TIMEOUT_MS} for own edits), and what stops it early. */
export interface FolderOwnRun {
  timeoutMs?: number;
  /** Stops the batch, leaving each edit it had not finished undone (Genex quitting during a walk). */
  signal?: AbortSignal;
}
/**
 * Applies own edits in order and answers one outcome per edit, or null when PowerShell could not
 * apply the batch here (locked down, no answer, or a SID the running user holds); never throws. A
 * batch that ran out of time keeps the outcomes of the edits it finished and answers the rest as
 * refused with `timedOut`, the first of them the edit Windows was still on.
 */
export type FolderOwnEditor = (
  edits: readonly FolderOwnEdit[],
  run?: FolderOwnRun,
) => Promise<FolderAceOutcome[] | null>;
/** {@link FolderOwnEditor} for process exit. */
export type FolderOwnEditorSync = (edits: readonly FolderOwnEdit[]) => FolderAceOutcome[] | null;

const MESSAGE = {
  /** A refusal the script gave no words for. */
  Refused: "refused",
  /** A batch stopped while Windows passed an edit's entries down; `open` says why that walk could not wait. */
  TimedOut: (ms: number, open?: string) =>
    `Windows was still passing the entries down after ${Math.round(ms / SECOND_MS)} s${open ? ` (it could not wait: ${open})` : ""}`,
  /** A batch stopped while the script checked whether a walk could wait ({@link OwnWalk.Later}). */
  StillChecking: (ms: number) =>
    `Genex was still checking what is under the folder after ${Math.round(ms / SECOND_MS)} s, to leave its walk for later`,
  /** A batch stopped on an edit that walks nothing: Windows was still reading or writing that one folder. */
  StillOnFolder: (ms: number) =>
    `Windows had not finished with the folder itself after ${Math.round(ms / SECOND_MS)} s (nothing under it was being walked)`,
  /** A folder-only batch stopped for time: its edits walk nothing, so PowerShell itself was slow. */
  PowerShellSlow: (ms: number) => `PowerShell had not finished after ${Math.round(ms / SECOND_MS)} s`,
  NotReached: (ms: number) => `not reached: the batch ran out of time after ${Math.round(ms / SECOND_MS)} s`,
  /** What a failed icacls call adds when its deadline stopped it. */
  IcaclsStopped: (ms: number) => `stopped after ${Math.round(ms / SECOND_MS)} s (it walks everything under the folder)`,
  /** An {@link FolderAceEdit.ifUnlisted} edit, which icacls cannot make on the folder alone. */
  NotWithIcacls: "icacls would pass the entry down through everything in the folder: left as it is",
} as const;

/** How long one `icacls` call, or one PowerShell batch on the way out, may take. */
const TOOL_TIMEOUT_MS = 15 * SECOND_MS;
/**
 * How long one PowerShell batch of folder-only edits may take. Its edits touch one folder each,
 * so what takes the time is PowerShell itself starting, which on a very slow PC (an antivirus
 * scanning the script) passed 15 s (#862).
 */
export const FOLDER_ACE_TIMEOUT_MS = 2 * MINUTE_MS;
/**
 * How long one batch of own edits may take. A grant or deny passes its entry down through
 * everything under its path, a file at a time, so the first one on a large folder (a conda
 * install, a browser profile, a games folder full of node_modules) takes minutes. The entries
 * stay between launches, so that walk happens once per folder, and later launches only check
 * them; a batch that still runs out of time keeps what it set, and the next try goes on from there.
 */
export const OWN_TIMEOUT_MS = 10 * MINUTE_MS;
/** The variable that hands a batch to the script: base64 of its UTF-8 JSON, so no console code page touches a path. */
const EDITS_ENV = "GENEX_FOLDER_ACES";
/**
 * The variables that hand over the script itself, as base64 of its UTF-8 text split into parts
 * `GENEX_FOLDER_ACE_SCRIPT_1`, `_2`, and so on. The script is too long for -EncodedCommand (its UTF-16
 * base64 passes Windows' 32,767-character command line) and for one variable, which has the same
 * limit. It is never compressed: a loader that gunzips a script in memory and runs it is the shape
 * of a PowerShell malware stager, and Kaspersky deleted genex.exe for it (#953).
 */
const SCRIPT_ENV_PREFIX = "GENEX_FOLDER_ACE_SCRIPT_";
/** The longest part one script variable carries, well inside Windows' 32,767 characters a variable. */
const SCRIPT_PART_CHARS = 16_000;

/**
 * Edits each folder's DACL through GetFileSecurityW and SetFileSecurityW, which touch that folder
 * only. The DACL is edited as raw entries, never through .NET's canonicalizing ACL classes, so an
 * order srt-win or anyone else chose survives. A deny edit that changes an inheritable entry is
 * written by name instead (SetNamedSecurityInfoW), which passes it down through everything under
 * that path, as srt-win's own stamp does. Writes one JSON outcome line per edit as it finishes, as
 * UTF-8 bytes; a batch that would deny a SID the running user holds is refused whole, with no outcomes.
 */
export const FOLDER_ACE_SCRIPT = `
$ErrorActionPreference = 'Stop'
$request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:${EDITS_ENV})) | ConvertFrom-Json
$assembly = [AppDomain]::CurrentDomain.DefineDynamicAssembly((New-Object Reflection.AssemblyName 'GenexFolderAce'), [Reflection.Emit.AssemblyBuilderAccess]::Run)
$type = $assembly.DefineDynamicModule('GenexFolderAce').DefineType('GenexFolderAce', 'Public, Class')
$import = [Runtime.InteropServices.DllImportAttribute]
$fields = [Reflection.FieldInfo[]]@($import.GetField('SetLastError'), $import.GetField('CharSet'))
$values = [object[]]@($true, [Runtime.InteropServices.CharSet]::Unicode)
foreach ($native in @(
    @('GetFileSecurityW', [bool], [Type[]]@([string], [int], [byte[]], [int], [int].MakeByRefType())),
    @('SetFileSecurityW', [bool], [Type[]]@([string], [int], [byte[]])),
    @('SetNamedSecurityInfoW', [uint32], [Type[]]@([string], [int], [uint32], [IntPtr], [IntPtr], [byte[]], [IntPtr])))) {
  $method = $type.DefineMethod($native[0], 'Public, Static, PinvokeImpl', $native[1], $native[2])
  $attribute = New-Object Reflection.Emit.CustomAttributeBuilder($import.GetConstructor([Type[]]@([string])), [object[]]@('advapi32.dll'), [Reflection.PropertyInfo[]]@(), [object[]]@(), $fields, $values)
  $method.SetCustomAttribute($attribute)
}
$api = $type.CreateType()
$DACL = 4
# OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION, and room for any one entry's answer to them.
$OWNER_AND_DACL = 5
$SCAN_BUFFER = New-Object byte[] 65536
# FILE_READ_ATTRIBUTES | SYNCHRONIZE
$READ_ATTRIBUTES = 0x100080
# What a deny refuses: FILE_ALL_ACCESS, as srt-win's read deny; or srt-win's write deny (write
# data, append, extended attributes, attributes, DELETE) with FILE_DELETE_CHILD, which no
# inheritable entry on the parent passes down any more.
$DENIED = @{ read = 0x1F01FF; write = 0x10156 }
# What a grant allows: srt-win's read grant (read and execute), or its working-tree grant (read,
# write, execute and DELETE, without FILE_DELETE_CHILD, so a denied file in it cannot be deleted).
$GRANTED = @{ read = 0x1200A9; modify = 0x1301BF }
$DELETE_CHILD = 0x40
# FILE_LIST_DIRECTORY: on a folder, it lets the holder read the attributes of what is in it.
$LIST_DIRECTORY = 0x1
$ACCESS_DENIED = 5
# ObjectInherit | ContainerInherit: an entry the path passes down.
$INHERITS = 3
$OBJECT_INHERIT = 1
$CONTAINER_INHERIT = 2
$NO_PROPAGATE = 4
$INHERIT_ONLY = 8
# What an entry's generic rights come to on a file or folder: GENERIC_READ (0x80000000, the sign
# bit of the Int32 mask), GENERIC_EXECUTE and GENERIC_ALL as FILE_GENERIC_READ, _EXECUTE and FILE_ALL_ACCESS.
$GENERIC = @(@([int]::MinValue, 0x120089), @(0x20000000, 0x1200A0), @(0x10000000, 0x1F01FF))
$PASSED_DOWN = [Security.AccessControl.AceFlags]'ObjectInherit, ContainerInherit'
$SE_FILE_OBJECT = 1
# DACL_SECURITY_INFORMATION with PROTECTED_DACL_SECURITY_INFORMATION (inheritance stays cut off),
# or with UNPROTECTED_DACL_SECURITY_INFORMATION (what the path inherits is worked out again).
$PROTECTED = [uint32]2147483652
$UNPROTECTED = [uint32]536870916
# Read the call's error before anything else runs: a function call or a variable lookup in
# between makes PowerShell's own calls, which overwrite it.
function Refused($code) { New-Object ComponentModel.Win32Exception ([int]$code) }
function Explicit($ace, $sid, $qualifier) {
  ($ace -is [Security.AccessControl.QualifiedAce]) -and (-not $ace.IsInherited) -and
    ($ace.AceQualifier -eq $qualifier) -and ($ace.SecurityIdentifier -eq $sid)
}
function ExplicitAllow($ace, $sid) { Explicit $ace $sid ([Security.AccessControl.AceQualifier]::AccessAllowed) }
function ExplicitDeny($ace, $sid) { Explicit $ace $sid ([Security.AccessControl.AceQualifier]::AccessDenied) }
# Each edit answers how its DACL must be written: 'none', 'folder' (that path alone) or 'tree'.
function Grant($acl, $sid) {
  for ($i = 0; $i -lt $acl.Count; $i++) {
    $ace = $acl[$i]
    if ((ExplicitAllow $ace $sid) -and $ace.AceFlags -eq [Security.AccessControl.AceFlags]::None) {
      if (($ace.AccessMask -band $READ_ATTRIBUTES) -eq $READ_ATTRIBUTES) { return 'none' }
      $ace.AccessMask = $ace.AccessMask -bor $READ_ATTRIBUTES
      $acl[$i] = $ace
      return 'folder'
    }
  }
  $at = 0
  while ($at -lt $acl.Count -and -not $acl[$at].IsInherited -and "$($acl[$at].AceType)" -like '*Denied*') { $at++ }
  $acl.InsertAce($at, (New-Object Security.AccessControl.CommonAce([Security.AccessControl.AceFlags]::None, [Security.AccessControl.AceQualifier]::AccessAllowed, $READ_ATTRIBUTES, $sid, $false, $null)))
  return 'folder'
}
# A read-attributes entry ({@link Grant}) passes nothing down; a grant on a whole folder (Own) does.
function FolderAllow($ace, $sid) { (ExplicitAllow $ace $sid) -and [int]$ace.AceFlags -eq 0 }
function OwnEntry($ace, $sid, $allows) { (ExplicitDeny $ace $sid) -or ($allows -and (ExplicitAllow $ace $sid) -and [int]$ace.AceFlags -ne 0) }
function Remove($acl, $sid) {
  $how = 'none'
  for ($i = $acl.Count - 1; $i -ge 0; $i--) {
    if (FolderAllow $acl[$i] $sid) { $acl.RemoveAce($i); $how = 'folder' }
  }
  return $how
}
# Entries as comparable text (kind, inheritance flags and mask of each), the inheritable ones alone when asked.
function Shapes($aces, $inheritable) {
  (@($aces | Where-Object { -not $inheritable -or [int]$_.AceFlags -ne 0 } | ForEach-Object { "$($_.AceQualifier):$([int]$_.AceFlags):$($_.AccessMask)" }) | Sort-Object) -join ','
}
function Entry($flags, $qualifier, $mask, $sid) {
  New-Object Security.AccessControl.CommonAce($flags, [Security.AccessControl.AceQualifier]::$qualifier, $mask, $sid, $false, $null)
}
# Whether an allow for the SID can never reach the sandbox user, a standard user in BUILTIN\\Users:
# SYSTEM's, the Administrators' or the person running Genex's ($UNREACHED), or an app container's
# or a capability's (S-1-15-2-*, S-1-15-3-*; Chrome gives its own sandboxes its profile's network
# folder). Windows matches those only in an app container's second access check, and an app
# container gets only what its user is allowed as well.
function Unreached($sid) {
  $ordinal = [StringComparison]::Ordinal
  ($UNREACHED -contains $sid) -or $sid.Value.StartsWith('S-1-15-2-', $ordinal) -or $sid.Value.StartsWith('S-1-15-3-', $ordinal)
}
# Whether the path passes an allow down to anyone the sandbox user may be (Unreached).
function PassesAllowDown($acl) {
  foreach ($ace in $acl) {
    if (([int]$ace.AceFlags -band $INHERITS) -eq 0) { continue }
    $qualified = $ace -is [Security.AccessControl.QualifiedAce]
    if ($qualified -and $ace.AceQualifier -ne [Security.AccessControl.AceQualifier]::AccessAllowed) { continue }
    if ($qualified -and (Unreached $ace.SecurityIdentifier)) { continue }
    return $true
  }
  return $false
}
# Whether a security descriptor opens nothing to the sandbox user: owned by SYSTEM, the
# Administrators or the person running Genex, and every allow in it Unreached. Anything else,
# no DACL or an entry of a kind not judged here included, answers no.
function OpensNothing($sd) {
  if ($null -eq $sd.DiscretionaryAcl) { $script:why = 'no DACL'; return $false }
  if ($UNREACHED -notcontains $sd.Owner) { $script:why = "owner $($sd.Owner)"; return $false }
  foreach ($ace in $sd.DiscretionaryAcl) {
    if ($ace -isnot [Security.AccessControl.QualifiedAce]) { $script:why = "an entry of type $($ace.AceType)"; return $false }
    $allow = $ace.AceQualifier -eq [Security.AccessControl.AceQualifier]::AccessAllowed
    if ($allow -and -not (Unreached $ace.SecurityIdentifier)) { $script:why = "an allow for $($ace.SecurityIdentifier)"; return $false }
  }
  return $true
}
# Whether nothing under the path is open to anyone the sandbox user may be: every entry
# OpensNothing, whatever it inherited (a folder moved in keeps what it inherited elsewhere until a
# walk) and whether its DACL is protected or not. Reading each entry's owner and DACL opens it for
# READ_CONTROL alone, and most entries share one descriptor, judged once: Chrome's 15,000-entry
# profile took 1.5 s, its walk 17 s. A link is checked, never followed; an entry that cannot be
# read, or anything else unsure, answers no. Inline on purpose, but for the judging of a
# descriptor not seen yet: a PowerShell function call per entry more than doubled the time.
function ClosedBelow($dir) {
  Phase @{ phase = 'scan' }
  $folders = New-Object Collections.Generic.Stack[string]
  $folders.Push($dir)
  $judged = New-Object Collections.Generic.HashSet[string]
  $needed = 0
  while ($folders.Count -gt 0) {
    foreach ($item in (New-Object IO.DirectoryInfo $folders.Pop()).EnumerateFileSystemInfos()) {
      if (-not $api::GetFileSecurityW($item.FullName, $OWNER_AND_DACL, $SCAN_BUFFER, $SCAN_BUFFER.Length, [ref]$needed)) {
        $script:openEntry = "Genex could not read who may open $($item.FullName)"
        return $false
      }
      $descriptor = [Convert]::ToBase64String($SCAN_BUFFER, 0, $needed)
      if (-not $judged.Contains($descriptor)) {
        if (-not (OpensNothing (New-Object Security.AccessControl.RawSecurityDescriptor($SCAN_BUFFER, 0)))) {
          $script:openEntry = "$($item.FullName) is open to someone the sandbox user may be ($script:why)"
          return $false
        }
        [void]$judged.Add($descriptor)
      }
      $folder = ($item.Attributes -band [IO.FileAttributes]'Directory, ReparsePoint') -eq [IO.FileAttributes]::Directory
      if ($folder) { $folders.Push($item.FullName) }
    }
  }
  return $true
}
# Whether the sandbox user can open nothing at the path or under it: the path's own owner and
# entries OpensNothing, and everything under it is ClosedBelow (already known when this edit's
# walk could wait).
function ClosedAt($dir) {
  $needed = 0
  if (-not $api::GetFileSecurityW($dir, $OWNER_AND_DACL, $SCAN_BUFFER, $SCAN_BUFFER.Length, [ref]$needed)) {
    $script:openEntry = "Genex could not read who may open $dir"
    return $false
  }
  if (-not (OpensNothing (New-Object Security.AccessControl.RawSecurityDescriptor($SCAN_BUFFER, 0)))) {
    $script:openEntry = "$dir is open to someone the sandbox user may be ($script:why)"
    return $false
  }
  if ($script:closedBelow) { return $true }
  try { return ClosedBelow $dir } catch {
    $script:openEntry = "Genex could not list what is under it: $($_.Exception.Message)"
    return $false
  }
}
# An entry's mask with its generic rights mapped to the file rights they come to.
function Mapped($mask) {
  $mapped = $mask
  foreach ($pair in $GENERIC) { if (($mask -band $pair[0]) -ne 0) { $mapped = $mapped -bor $pair[1] } }
  return $mapped
}
# Whether the sandbox user may already read and run everything a read grant on the path would
# open: allows for anyone it is (Everyone, Authenticated Users, BUILTIN\\Users, the edit's group)
# give read and execute on the path itself and pass them down to every file and folder under it,
# and the path holds no deny but for SYSTEM, the Administrators or the person running Genex
# (Unreached). A child that inherits nothing would get no grant from the path either. An entry of a
# kind not judged here (a conditional or an object entry) opens nothing; one that is not even a
# qualified entry answers no. Program Files is so: BUILTIN\\Users read and run what is installed there.
function OpenAt($dir, $sid) {
  $needed = 0
  if (-not $api::GetFileSecurityW($dir, $OWNER_AND_DACL, $SCAN_BUFFER, $SCAN_BUFFER.Length, [ref]$needed)) { return $false }
  $acl = (New-Object Security.AccessControl.RawSecurityDescriptor($SCAN_BUFFER, 0)).DiscretionaryAcl
  if ($null -eq $acl) { return $false }
  $reaches = $REACHES + @(New-Object Security.Principal.SecurityIdentifier ([string]$sid))
  $self = 0; $files = 0; $folders = 0
  foreach ($ace in $acl) {
    if ($ace -isnot [Security.AccessControl.QualifiedAce]) { return $false }
    if ($ace.AceQualifier -ne [Security.AccessControl.AceQualifier]::AccessAllowed) {
      if (Unreached $ace.SecurityIdentifier) { continue }
      return $false
    }
    if ($ace.AceType -ne [Security.AccessControl.AceType]::AccessAllowed) { continue }
    if ($reaches -notcontains $ace.SecurityIdentifier) { continue }
    $mask = Mapped $ace.AccessMask
    $flags = [int]$ace.AceFlags
    if (($flags -band $INHERIT_ONLY) -eq 0) { $self = $self -bor $mask }
    if (($flags -band $NO_PROPAGATE) -ne 0) { continue }
    if (($flags -band $OBJECT_INHERIT) -ne 0) { $files = $files -bor $mask }
    if (($flags -band $CONTAINER_INHERIT) -ne 0) { $folders = $folders -bor $mask }
  }
  $read = $GRANTED.read
  return (($self -band $read) -eq $read) -and (($files -band $read) -eq $read) -and (($folders -band $read) -eq $read)
}
# Whether the sandbox user may delete or rename what is in the folder without a guard: an allow
# that applies to the folder itself gives FILE_DELETE_CHILD (FILE_ALL_ACCESS and GENERIC_ALL among
# it) to anyone the sandbox user may be (anyone but Unreached), or the folder's owner is such a
# one, who may give it that. Anything unsure answers yes. A profile, whose entries give only
# SYSTEM, the Administrators and its owner anything, answers no.
function DeletesIn($dir) {
  $needed = 0
  if (-not $api::GetFileSecurityW($dir, $OWNER_AND_DACL, $SCAN_BUFFER, $SCAN_BUFFER.Length, [ref]$needed)) { return $true }
  $sd = New-Object Security.AccessControl.RawSecurityDescriptor($SCAN_BUFFER, 0)
  if ($null -eq $sd.DiscretionaryAcl -or $UNREACHED -notcontains $sd.Owner) { return $true }
  foreach ($ace in $sd.DiscretionaryAcl) {
    if ($ace -isnot [Security.AccessControl.QualifiedAce]) { return $true }
    if ($ace.AceQualifier -ne [Security.AccessControl.AceQualifier]::AccessAllowed) { continue }
    if (([int]$ace.AceFlags -band $INHERIT_ONLY) -ne 0) { continue }
    if (Unreached $ace.SecurityIdentifier) { continue }
    if (((Mapped $ace.AccessMask) -band $DELETE_CHILD) -ne 0) { return $true }
  }
  return $false
}
# Whether a refused edit was not needed: Windows refused it with ERROR_ACCESS_DENIED (the person
# may not change that path's entries, as security software or another owner can leave a browser
# profile, as Program Files is for every standard user, and as a field PC's profile folder was even
# with WRITE_DAC), and either it denies where the sandbox user can open nothing at or under the
# path anyway (ClosedAt), or it grants reading where the sandbox user may already read everything
# the grant would open (OpenAt), or it guards a folder in which the sandbox user may delete nothing
# anyway (DeletesIn). The edit stays wanted, so every later start tries it again and checks again.
function Unneeded($edit, $refusal) {
  $accessDenied = ($refusal -is [ComponentModel.Win32Exception]) -and $refusal.NativeErrorCode -eq $ACCESS_DENIED
  if (-not ($accessDenied -and $edit.op -eq '${FolderAceOp.Own}')) { return $false }
  $deny = $edit.deny -and -not $edit.grant
  $read = ($edit.grant -eq '${GrantAccess.Read}') -and -not $edit.deny -and -not $edit.guard
  # A guard alone: an edit that would also take back an allow Genex passed down is still needed.
  $guard = $edit.guard -and -not $edit.deny -and -not $edit.grant -and -not $edit.allows
  try {
    if ($deny) { return ClosedAt $edit.dir }
    if ($read) { return OpenAt $edit.dir $edit.sid }
    if ($guard) { return -not (DeletesIn $edit.dir) }
  } catch {
    return $false
  }
  return $false
}
# Whether the walk under the path can wait: the path passes no allow down to anyone the sandbox
# user may be, before or after the edit, and nothing under it is open to them either
# (ClosedBelow). The sandbox user can then open nothing under the path with or without the
# walk, so the path alone is written now, which everything made in it later inherits.
function WalkCanWait($dir, $before, $acl) {
  if ($before -or (PassesAllowDown $acl)) {
    $script:openEntry = 'the folder passes an allow down to someone the sandbox user may be'
    return $false
  }
  try { $script:closedBelow = ClosedBelow $dir } catch {
    $script:openEntry = "Genex could not list what is under it: $($_.Exception.Message)"
    $script:closedBelow = $false
  }
  return $script:closedBelow
}
# The SID's denies (and, with allows set, its passed-down allows) made exactly the edit's: denies
# first, then the allow after every explicit deny (the canonical order); the read-attributes
# entries, and without allows every allow, left as they are.
function Own($acl, $sid, $edit) {
  $passedDown = PassesAllowDown $acl
  $denies = @()
  if ($edit.deny) { $denies += ,(Entry $PASSED_DOWN 'AccessDenied' $DENIED[[string]$edit.deny] $sid) }
  if ($edit.guard) { $denies += ,(Entry ([Security.AccessControl.AceFlags]::None) 'AccessDenied' $DELETE_CHILD $sid) }
  $allows = @()
  if ($edit.allows -and $edit.grant) { $allows += ,(Entry $PASSED_DOWN 'AccessAllowed' $GRANTED[[string]$edit.grant] $sid) }
  $had = @(for ($i = 0; $i -lt $acl.Count; $i++) { if (OwnEntry $acl[$i] $sid $edit.allows) { $acl[$i] } })
  if ((Shapes $had $false) -eq (Shapes ($denies + $allows) $false)) { return 'none' }
  for ($i = $acl.Count - 1; $i -ge 0; $i--) { if (OwnEntry $acl[$i] $sid $edit.allows) { $acl.RemoveAce($i) } }
  foreach ($ace in $denies) { $acl.InsertAce(0, $ace) }
  foreach ($ace in $allows) {
    $at = 0
    while ($at -lt $acl.Count -and -not $acl[$at].IsInherited -and "$($acl[$at].AceType)" -like '*Denied*') { $at++ }
    $acl.InsertAce($at, $ace)
  }
  if ((Shapes $had $true) -eq (Shapes ($denies + $allows) $true)) { return 'folder' }
  if ($edit.walk -eq '${OwnWalk.Later}' -and (WalkCanWait $edit.dir $passedDown $acl)) { return 'deferred' }
  return 'tree'
}
# By name, with the path's explicit entries alone: Windows works out again what it inherits and
# passes its inheritable entries down through everything under it, as srt-win's stamp does.
function WriteTree($dir, $sd) {
  $acl = $sd.DiscretionaryAcl
  $own = New-Object Security.AccessControl.RawAcl($acl.Revision, $acl.Count)
  foreach ($ace in $acl) { if (-not $ace.IsInherited) { $own.InsertAce($own.Count, $ace) } }
  $bytes = New-Object byte[] $own.BinaryLength
  $own.GetBinaryForm($bytes, 0)
  # PowerShell variable names ignore case: this must not shadow the $PROTECTED information mask.
  $isProtected = ([int]$sd.ControlFlags -band [int][Security.AccessControl.ControlFlags]::DiscretionaryAclProtected) -ne 0
  $info = if ($isProtected) { $PROTECTED } else { $UNPROTECTED }
  $code = $api::SetNamedSecurityInfoW($dir, $SE_FILE_OBJECT, $info, [IntPtr]::Zero, [IntPtr]::Zero, $bytes, [IntPtr]::Zero)
  if ($code -ne 0) { throw (Refused $code) }
}
# Whether the folder's parent lets the SID list it, which lets it read the attributes of what is
# in it: an allow on the parent itself gives FILE_LIST_DIRECTORY to Everyone, Authenticated Users or
# the SID, and no deny there names anyone but Unreached. BUILTIN\\Users does not count: a PC where the
# sandbox user is not effectively one of them is what a grant asked for this way is for. Anything
# unsure answers no. C:\\Users lets Everyone list it on every PC Windows set up.
function ListedIn($dir, $sid) {
  $parent = [IO.Path]::GetDirectoryName($dir)
  if (-not $parent) { return $false }
  $needed = 0
  if (-not $api::GetFileSecurityW($parent, $OWNER_AND_DACL, $SCAN_BUFFER, $SCAN_BUFFER.Length, [ref]$needed)) { return $false }
  $acl = (New-Object Security.AccessControl.RawSecurityDescriptor($SCAN_BUFFER, 0)).DiscretionaryAcl
  if ($null -eq $acl) { return $false }
  $who = $LISTERS + @($sid)
  $listed = $false
  foreach ($ace in $acl) {
    if ($ace -isnot [Security.AccessControl.QualifiedAce]) { return $false }
    if ($ace.AceQualifier -ne [Security.AccessControl.AceQualifier]::AccessAllowed) {
      if (Unreached $ace.SecurityIdentifier) { continue }
      return $false
    }
    if (([int]$ace.AceFlags -band $INHERIT_ONLY) -ne 0) { continue }
    if ($ace.AceType -ne [Security.AccessControl.AceType]::AccessAllowed) { continue }
    if ($who -notcontains $ace.SecurityIdentifier) { continue }
    if (((Mapped $ace.AccessMask) -band $LIST_DIRECTORY) -ne 0) { $listed = $true }
  }
  return $listed
}
function Edit($edit) {
  $needed = 0
  $ok = $api::GetFileSecurityW($edit.dir, $DACL, $null, 0, [ref]$needed); $code = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
  if ($needed -le 0) { throw (Refused $code) }
  $bytes = New-Object byte[] $needed
  $ok = $api::GetFileSecurityW($edit.dir, $DACL, $bytes, $needed, [ref]$needed); $code = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
  if (-not $ok) { throw (Refused $code) }
  $sd = New-Object Security.AccessControl.RawSecurityDescriptor($bytes, 0)
  $acl = $sd.DiscretionaryAcl
  $own = $edit.op -eq '${FolderAceOp.Own}'
  # No DACL lets everyone in: there is nothing to add an entry to, and a deny must not pass for done.
  if ($null -eq $acl) { if ($own) { throw 'the path has no DACL' } else { return } }
  $sid = New-Object Security.Principal.SecurityIdentifier ([string]$edit.sid)
  $grant = $edit.op -eq '${FolderAceOp.Grant}'
  $how = if ($own) { Own $acl $sid $edit } elseif ($grant -and $edit.ifUnlisted -and (ListedIn $edit.dir $sid)) { 'none' } elseif ($grant) { Grant $acl $sid } else { Remove $acl $sid }
  if ($how -eq 'none' -and $edit.walk -eq '${OwnWalk.Again}') { $how = 'tree' }
  if ($how -eq 'none') { return }
  $sd.DiscretionaryAcl = $acl
  if ($how -eq 'tree') {
    # Said before the walk, so a batch stopped during it says what Windows was doing, and why it could not wait.
    Phase @{ phase = 'walk'; open = $script:openEntry }
    $script:walked = $true
    WriteTree $edit.dir $sd
    return
  }
  $script:deferred = $how -eq 'deferred'
  # Written alone, the folder would drop its auto-inherited mark, and what is made in it meanwhile
  # would take the deny as its own entry, which no later walk or take-back reaches.
  if ($script:deferred) { $sd.SetFlags([Security.AccessControl.ControlFlags]([int]$sd.ControlFlags -bor [int][Security.AccessControl.ControlFlags]::DiscretionaryAclAutoInheritRequired)) }
  # Said after any scan, so a batch stopped here says Windows was on this one folder, not still checking.
  if ($own) { Phase @{ phase = 'folder' } }
  $out = New-Object byte[] $sd.BinaryLength
  $sd.GetBinaryForm($out, 0)
  $ok = $api::SetFileSecurityW($edit.dir, $DACL, $out); $code = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
  if (-not $ok) { throw (Refused $code) }
}
function Answer($json) {
  $bytes = [Text.Encoding]::UTF8.GetBytes($json)
  $stdout = [Console]::OpenStandardOutput()
  $stdout.Write($bytes, 0, $bytes.Length)
  $stdout.Flush()
}
# A line that says what the edit under way is doing (a scan or a walk), which no outcome line answers.
function Phase($what) { Answer ((ConvertTo-Json -InputObject $what -Compress) + [char]10) }
# A deny for the running user, or a group it is in, would lock the person out of their own files.
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$held = @($identity.User) + @($identity.Groups)
# SYSTEM, the Administrators and the person running Genex: no allow of theirs reaches the sandbox user (Unreached).
$UNREACHED = @((New-Object Security.Principal.SecurityIdentifier 'S-1-5-18'), (New-Object Security.Principal.SecurityIdentifier 'S-1-5-32-544'), $identity.User)
# Everyone, Authenticated Users and BUILTIN\\Users: an allow for them reaches the sandbox user (OpenAt).
$REACHES = @('S-1-1-0', 'S-1-5-11', 'S-1-5-32-545' | ForEach-Object { New-Object Security.Principal.SecurityIdentifier $_ })
# Everyone and Authenticated Users: an allow for them on a folder's parent reaches the sandbox user whatever its groups (ListedIn).
$LISTERS = @($REACHES[0], $REACHES[1])
foreach ($edit in @($request)) {
  if ($edit.op -eq '${FolderAceOp.Own}' -and ($held -contains (New-Object Security.Principal.SecurityIdentifier ([string]$edit.sid)))) {
    Answer '{"refused":"the running user holds this SID"}'
    exit
  }
}
# One answer line per edit, written as soon as it is done: a batch stopped at its deadline still
# says which edits it finished, and the first one without a line is the one Windows was still on.
foreach ($edit in @($request)) {
  $watch = [Diagnostics.Stopwatch]::StartNew()
  $script:deferred = $false
  $script:closedBelow = $false
  $script:openEntry = $null
  $script:walked = $false
  try {
    $null = Edit $edit
    # How long Windows took over an own edit, which may pass entries down a large folder, and why a walk could not wait.
    if ($script:deferred) { $outcome = @{ ok = $true; ms = $watch.ElapsedMilliseconds; deferred = $true } }
    elseif ($edit.op -eq '${FolderAceOp.Own}') { $outcome = @{ ok = $true; ms = $watch.ElapsedMilliseconds } } else { $outcome = @{ ok = $true } }
    if ($script:walked -and $script:openEntry) { $outcome.open = $script:openEntry }
  } catch {
    $refusal = $_.Exception
    if (Unneeded $edit $refusal) { $outcome = @{ ok = $true; ms = $watch.ElapsedMilliseconds; refused = $refusal.Message } }
    else {
      $outcome = @{ ok = $false; error = $refusal.Message; accessDenied = $refusal.NativeErrorCode -eq $ACCESS_DENIED }
      if ($script:openEntry) { $outcome.open = $script:openEntry }
    }
  }
  Answer ((ConvertTo-Json -InputObject $outcome -Compress) + [char]10)
}
`;

/** The script's base64, cut into the parts its variables carry, in order. */
const SCRIPT_PARTS = splitInto(Buffer.from(FOLDER_ACE_SCRIPT, "utf8").toString("base64"), SCRIPT_PART_CHARS);
/** The command line's whole script: join the parts, decode them and run the script they carry. */
const SCRIPT_LOADER = `$ErrorActionPreference = 'Stop'; Invoke-Expression ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(${SCRIPT_PARTS.map((_, index) => `$env:${scriptVariable(index)}`).join(" + ")})))`;

/** The variable that carries the script's part at `index`, counted from 0. */
function scriptVariable(index: number): string {
  return `${SCRIPT_ENV_PREFIX}${index + 1}`;
}

/** `text` in pieces of at most `size` characters, in order. */
function splitInto(text: string, size: number): string[] {
  const pieces: string[] = [];
  for (let start = 0; start < text.length; start += size) pieces.push(text.slice(start, start + size));
  return pieces;
}

/** Windows PowerShell by its full path: a folder on PATH must not stand in for it. */
export function windowsPowerShell(env: NodeJS.ProcessEnv = process.env): string {
  const systemRoot = env.SystemRoot || env.SYSTEMROOT || "C:\\Windows";
  return path.win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

/** The PowerShell command line and environment that run one batch. */
export function folderAceCommand(
  edits: readonly (FolderAceEdit | FolderOwnEdit)[],
  env: NodeJS.ProcessEnv = process.env,
) {
  const loader = Buffer.from(SCRIPT_LOADER, "utf16le").toString("base64");
  const payload = Buffer.from(JSON.stringify(edits), "utf8").toString("base64");
  const script = Object.fromEntries(SCRIPT_PARTS.map((part, index) => [scriptVariable(index), part]));
  const variables: NodeJS.ProcessEnv = { ...windowsPowerShellEnv(env), ...script, [EDITS_ENV]: payload };
  return {
    file: windowsPowerShell(env),
    args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", loader],
    env: variables,
  };
}

/** What a line says the sandbox user could open where an edit's walk could not wait or its refusal mattered. */
function openField(answer: object): { open?: string } {
  return "open" in answer && typeof answer.open === "string" ? { open: answer.open } : {};
}

/** An edit the script did: how long Windows took, whether it left its walk for later, why not, and a refusal it did without. */
function doneOutcome(answer: object): FolderAceOutcome {
  const ms = "ms" in answer && typeof answer.ms === "number" ? { ms: answer.ms } : {};
  const deferred = "deferred" in answer && answer.deferred === true ? { deferred: true as const } : {};
  const refused = "refused" in answer && typeof answer.refused === "string" ? { refused: answer.refused } : {};
  return { ok: true, ...ms, ...deferred, ...refused, ...openField(answer) };
}

/** An edit Windows refused: its words, whether as ERROR_ACCESS_DENIED, and what stayed open. */
function refusedOutcome(answer: object): FolderAceOutcome {
  const error = "error" in answer ? String(answer.error) : MESSAGE.Refused;
  const denied = "accessDenied" in answer && answer.accessDenied === true ? { accessDenied: true as const } : {};
  return { ok: false, error, ...denied, ...openField(answer) };
}

/** What the script says the edit under way is doing, before any outcome of its own. */
export const FolderAcePhase = {
  /** Checking whether anything under the path is open to the sandbox user, to leave its walk for later. */
  Scan: "scan",
  /** Passing the path's entries down through everything under it. */
  Walk: "walk",
  /** Writing the path's own entries, and nothing under it. */
  Folder: "folder",
} as const;
export type FolderAcePhase = (typeof FolderAcePhase)[keyof typeof FolderAcePhase];

/** Where a batch stopped: the phase of the edit it was on, and why that edit's walk could not wait. */
export interface FolderAceStop {
  phase: FolderAcePhase;
  open?: string;
}

/** One line as what it is: an outcome, the phase of the edit under way, or neither (null). */
function lineOf(line: string): { outcome: FolderAceOutcome } | { stop: FolderAceStop } | null {
  try {
    const answer: unknown = JSON.parse(line);
    if (typeof answer !== "object" || answer === null || Array.isArray(answer)) return null;
    if ("phase" in answer && !("ok" in answer)) {
      const phase = Object.values(FolderAcePhase).find((one) => one === answer.phase);
      if (!phase) return null;
      return { stop: { phase, ...openField(answer) } };
    }
    if (!("ok" in answer)) return null;
    return { outcome: answer.ok === true ? doneOutcome(answer) : refusedOutcome(answer) };
  } catch {
    return null;
  }
}

/**
 * The outcomes the script finished, in the order of the batch, and the phase of the edit it was on
 * after them (null when it said none): one outcome per answer line, the text after the last line
 * break left out (a batch stopped mid-line). Null for anything else, a batch refused whole among it.
 */
function progressOf(stdout: string): { outcomes: FolderAceOutcome[]; stop: FolderAceStop | null } | null {
  const outcomes: FolderAceOutcome[] = [];
  let stop: FolderAceStop | null = null;
  for (const line of stdout.split("\n").slice(0, -1)) {
    if (!line.trim()) continue;
    const read = lineOf(line);
    if (!read) return null;
    if ("stop" in read) {
      stop = read.stop;
      continue;
    }
    outcomes.push(read.outcome);
    stop = null;
  }
  return { outcomes, stop };
}

/**
 * The outcomes the script finished, in the order of the batch: one per answer line, the text after
 * the last line break left out (a batch stopped mid-line), each line saying what an edit was doing
 * passed over. Null for anything else, a batch refused whole among it.
 */
export function folderAceProgress(stdout: string): FolderAceOutcome[] | null {
  return progressOf(stdout)?.outcomes ?? null;
}

/** What the edit a batch stopped on was doing, as the script last said; null when it said nothing. */
export function folderAceStop(stdout: string): FolderAceStop | null {
  return progressOf(stdout)?.stop ?? null;
}

/** The script's answer, when it is one outcome per edit; anything else is null. */
export function folderAceOutcomes(stdout: string, count: number): FolderAceOutcome[] | null {
  const outcomes = folderAceProgress(stdout);
  return outcomes?.length === count ? outcomes : null;
}

/** The `icacls` arguments that make the same change, walking everything under the folder. */
export function icaclsArgs(edit: FolderAceEdit): string[] {
  return edit.op === FolderAceOp.Grant
    ? [edit.dir, "/grant", `*${edit.sid}:(S,RA)`]
    : [edit.dir, "/remove:g", `*${edit.sid}`];
}

/**
 * A failed icacls call's own words: Node's message names only the command, icacls writes to stdout.
 * One stopped for time says so: icacls walks everything under the folder, so a large one (AppData)
 * can outlast {@link TOOL_TIMEOUT_MS}, and its message alone reads like any other failure.
 */
function icaclsFailure(error: unknown): string {
  const fields = typeof error === "object" && error !== null ? error : {};
  const stdout = "stdout" in fields ? String(fields.stdout).trim() : "";
  const stopped = "killed" in fields && fields.killed === true ? MESSAGE.IcaclsStopped(TOOL_TIMEOUT_MS) : "";
  return [errorMessage(error), stopped, stdout].filter(Boolean).join(": ");
}

/** What an editor runs; each default is the real program, with `env` (default: this process's). */
export interface FolderAceTools {
  env?: NodeJS.ProcessEnv;
  /**
   * Runs PowerShell, stopped as `run` says, and answers what it wrote; rejects when it fails or does
   * not finish, with what it wrote by then as the error's `stdout`.
   */
  powershell?: (file: string, args: string[], env: NodeJS.ProcessEnv, run?: FolderOwnRun) => Promise<string>;
  /** Runs `icacls`; rejects with its output when it fails. */
  icacls?: (args: string[]) => Promise<void>;
}

async function runPowerShell(
  file: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  { timeoutMs = FOLDER_ACE_TIMEOUT_MS, signal }: FolderOwnRun = {},
): Promise<string> {
  const stop = signal ? { signal } : {};
  const running = run(file, args, { env, timeout: timeoutMs, windowsHide: true, encoding: "utf8", ...stop });
  // PowerShell may wait for its input to end before it exits; it reads none.
  running.child.stdin?.end();
  return (await running).stdout;
}

async function runIcacls(args: string[]): Promise<void> {
  await run("icacls", args, { timeout: TOOL_TIMEOUT_MS, windowsHide: true });
}

/** Each edit through `icacls`, one call each, but for a folder icacls must not walk ({@link FolderAceEdit.ifUnlisted}), left as it is and refused. */
async function viaIcacls(icacls: (args: string[]) => Promise<void>, edits: readonly FolderAceEdit[]) {
  const outcomes: FolderAceOutcome[] = [];
  for (const edit of edits) {
    if (edit.ifUnlisted) {
      outcomes.push({ ok: false, error: MESSAGE.NotWithIcacls });
      continue;
    }
    try {
      await icacls(icaclsArgs(edit));
      outcomes.push({ ok: true });
    } catch (error) {
      outcomes.push({ ok: false, error: icaclsFailure(error) });
    }
  }
  return outcomes;
}

/**
 * An editor that runs one PowerShell batch, and `icacls` for the batch when PowerShell cannot. A
 * batch that runs past {@link FOLDER_ACE_TIMEOUT_MS} keeps the edits it finished and answers the
 * rest as `timedOut`: PowerShell there is slow, not locked down, and icacls, which walks
 * everything under each folder, would be slower still.
 */
export function folderAceEditor(tools: FolderAceTools = {}): FolderAceEditor {
  const powershellRun = tools.powershell ?? runPowerShell;
  const icacls = tools.icacls ?? runIcacls;
  return async (edits) => {
    if (edits.length === 0) return [];
    const command = folderAceCommand(edits, tools.env);
    let stdout = "";
    try {
      stdout = await powershellRun(command.file, command.args, command.env, { timeoutMs: FOLDER_ACE_TIMEOUT_MS });
    } catch (error) {
      if (ranOutOfTime(error)) {
        const finished = folderAceProgress(writtenBefore(error)) ?? [];
        return stoppedOutcomes(edits, finished, FOLDER_ACE_TIMEOUT_MS, MESSAGE.PowerShellSlow);
      }
    }
    return folderAceOutcomes(stdout, edits.length) ?? viaIcacls(icacls, edits);
  };
}

/** One batch through PowerShell, synchronously: its outcomes, or null when it gave none. */
function batchSync(
  edits: readonly (FolderAceEdit | FolderOwnEdit)[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): FolderAceOutcome[] | null {
  const command = folderAceCommand(edits, env);
  try {
    const stdout = execFileSync(command.file, command.args, {
      env: command.env,
      timeout: timeoutMs,
      windowsHide: true,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return folderAceOutcomes(stdout, edits.length);
  } catch {
    return null;
  }
}

/** {@link folderAceEditor} for process exit, with the real programs. */
export function folderAceEditorSync(env: NodeJS.ProcessEnv = process.env): FolderAceEditorSync {
  const options = { env, timeout: TOOL_TIMEOUT_MS, windowsHide: true, stdio: "pipe" } as const;
  return (edits) => {
    if (edits.length === 0) return [];
    const outcomes = batchSync(edits, env, TOOL_TIMEOUT_MS);
    if (outcomes) return outcomes;
    return edits.map((edit): FolderAceOutcome => {
      if (edit.ifUnlisted) return { ok: false, error: MESSAGE.NotWithIcacls };
      try {
        execFileSync("icacls", icaclsArgs(edit), options);
        return { ok: true };
      } catch (error) {
        return { ok: false, error: icaclsFailure(error) };
      }
    });
  };
}

/** Whether a PowerShell run was stopped for running past its deadline (Node's `timeout` kills it). */
function ranOutOfTime(error: unknown): boolean {
  return typeof error === "object" && error !== null && "killed" in error && error.killed === true;
}

/** What a stopped run wrote before it was stopped. */
function writtenBefore(error: unknown): string {
  return typeof error === "object" && error !== null && "stdout" in error ? String(error.stdout) : "";
}

/** Why an own batch stopped on its edit, by what the script said that edit was doing ({@link folderAceStop}). */
function stoppedOn(stop: FolderAceStop | null): (ms: number) => string {
  if (stop?.phase === FolderAcePhase.Walk) return (ms) => MESSAGE.TimedOut(ms, stop.open);
  if (stop?.phase === FolderAcePhase.Scan) return MESSAGE.StillChecking;
  return MESSAGE.StillOnFolder;
}

/**
 * Every edit of a batch stopped after `ms`: the outcomes it finished, then the edit it was still
 * on (`current` says why) and those it never reached, refused as `timedOut`.
 */
function stoppedOutcomes(
  edits: readonly unknown[],
  finished: readonly FolderAceOutcome[],
  ms: number,
  current: (ms: number) => string,
) {
  return edits.map((_, i): FolderAceOutcome => {
    const outcome = finished[i];
    if (outcome) return outcome;
    const error = i === finished.length ? current(ms) : MESSAGE.NotReached(ms);
    return { ok: false, error, timedOut: true };
  });
}

/**
 * An editor for Genex's own entries: one PowerShell batch, with no `icacls` to fall back to (it
 * would walk everything under each denied path's parent); null where PowerShell cannot apply the
 * batch or the run's signal stopped it. A batch that runs past its deadline ({@link OWN_TIMEOUT_MS}
 * unless the run says) keeps what it finished, and the rest are refused as `timedOut`.
 */
export function folderOwnEditor(tools: Pick<FolderAceTools, "env" | "powershell"> = {}): FolderOwnEditor {
  const powershellRun = tools.powershell ?? runPowerShell;
  return async (edits, run = {}) => {
    if (edits.length === 0) return [];
    const timeoutMs = run.timeoutMs ?? OWN_TIMEOUT_MS;
    const command = folderAceCommand(edits, tools.env);
    try {
      const stdout = await powershellRun(command.file, command.args, command.env, { ...run, timeoutMs });
      return folderAceOutcomes(stdout, edits.length);
    } catch (error) {
      if (!ranOutOfTime(error)) return null;
      const written = writtenBefore(error);
      return stoppedOutcomes(edits, folderAceProgress(written) ?? [], timeoutMs, stoppedOn(folderAceStop(written)));
    }
  };
}

/** {@link folderOwnEditor} for process exit, with the real program. */
export function folderOwnEditorSync(env: NodeJS.ProcessEnv = process.env): FolderOwnEditorSync {
  return (edits) => (edits.length === 0 ? [] : batchSync(edits, env, OWN_TIMEOUT_MS));
}

/** The editor the sandbox uses. */
export const editFolderAces: FolderAceEditor = folderAceEditor();
/** The editor the sandbox uses on process exit. */
export const editFolderAcesSync: FolderAceEditorSync = folderAceEditorSync();
/** The deny editor the sandbox uses. */
export const editFolderOwn: FolderOwnEditor = folderOwnEditor();
/** The deny editor the sandbox uses on process exit. */
export const editFolderOwnSync: FolderOwnEditorSync = folderOwnEditorSync();
