/**
 * A native job on Linux runs in bubblewrap, as macOS's runs in Seatbelt: the system's own folders
 * read-only, the job's reads and its runtime read-only, only its outputs and scratch writable, no
 * network, a fresh /dev and /proc, and none of the person's home folder. A GPU job also gets the
 * graphics devices (DRM render nodes, NVIDIA's and AMD's compute nodes), which bubblewrap's fresh
 * /dev leaves out, so Vulkan, CUDA and ROCm find the card. The Studio's own process sandbox cannot
 * hand those devices over, so the job does not run there.
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import { ownBubblewrap } from "../linux-bubblewrap.ts";

/** System folders a job reads: programs, libraries, configuration (Vulkan's ICDs), /sys for the card. */
const LINUX_SYSTEM_READS = ["/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/libx32", "/etc", "/opt", "/sys"];
/** The `PATH` a job runs with. */
const LINUX_JOB_PATH = "/usr/bin:/bin";
/** Device nodes a GPU job needs beside /dev/dri: NVIDIA's (`nvidia0`, `nvidiactl`, `nvidia-uvm`…) and AMD's compute node. */
const GPU_DEVICE = /^(nvidia[\w-]*|kfd)$/;

/** What one confined Linux job is given. */
export interface LinuxJobConfinement {
  binary: string;
  args: string[];
  cwd: string;
  /** The job's home and temp folder. */
  scratch: string;
  /** Folders and files the job reads, beside the system's own. */
  reads: string[];
  /** Folders the job writes, beside its scratch. */
  writes: string[];
  gpu?: boolean;
}

/** The graphics devices on this computer a GPU job is handed, as absolute paths under /dev. */
export function gpuDevices(dev = "/dev"): string[] {
  let names: string[] = [];
  try {
    names = readdirSync(dev);
  } catch {
    return [];
  }
  const found = names.filter((name) => GPU_DEVICE.test(name)).map((name) => path.posix.join(dev, name));
  return names.includes("dri") ? [path.posix.join(dev, "dri"), ...found] : found;
}

/** The bubblewrap to run: the app's own copy beside its executable, else the system's on PATH. */
export const linuxBubblewrap = (): string => ownBubblewrap() ?? "bwrap";

/**
 * bubblewrap's arguments for `job`, the runtime and its arguments last. The home folder is never
 * mounted: what the job reads of it is bound in one by one, read-only, and only its outputs and
 * scratch are writable.
 */
export function bubblewrapArgs(job: LinuxJobConfinement, devices: readonly string[] = []): string[] {
  const args = ["--die-with-parent", "--new-session", "--unshare-all", "--clearenv"];
  for (const folder of LINUX_SYSTEM_READS) args.push("--ro-bind-try", folder, folder);
  args.push("--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp");
  if (job.gpu) for (const device of devices) args.push("--dev-bind-try", device, device);
  for (const read of job.reads) args.push("--ro-bind-try", read, read);
  for (const write of [...job.writes, job.scratch]) args.push("--bind", write, write);
  args.push("--chdir", job.cwd);
  const env = { HOME: job.scratch, TMPDIR: job.scratch, PATH: LINUX_JOB_PATH, LANG: "C.UTF-8" };
  for (const [key, value] of Object.entries(env)) args.push("--setenv", key, value);
  args.push("--", job.binary, ...job.args);
  return args;
}
