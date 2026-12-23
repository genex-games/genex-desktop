// Every file a managed local model downloads (Settings → Local Models: Bonsai, Inkling, Qwen 4, Muse
// Glimmer and their llama.cpp builds) still answers at its pinned address with its pinned size. A
// Hugging Face repository that rewrites its history drops the pinned revision, and every download
// of that model then fails at once with HTTP 404. Opt-in (`STUDIO_NETWORK_TESTS=1`): it reaches
// huggingface.co and github.com, one byte per file.
import assert from "node:assert/strict";
import { it } from "node:test";
import { type DownloadFile, MANAGED_MODELS, RUNTIME_BUILDS } from "../../src/substrate/bonsai/manifest.ts";

/** How long one file's first byte may take, redirects included. */
const ANSWER_TIMEOUT_MS = 30_000;

/** Every pinned file of every managed model and runtime build, each once. */
function pinnedFiles(): DownloadFile[] {
  const files = [
    ...RUNTIME_BUILDS.flatMap((build) => build.archives),
    ...MANAGED_MODELS.flatMap((model) => [
      ...model.notices,
      model.file,
      ...model.shards,
      model.projector,
      ...(model.drafter ? [model.drafter] : []),
    ]),
  ];
  return [...new Map(files.map((file) => [file.url, file])).values()];
}

/** The size a ranged answer names (`bytes 0-0/<size>`), or null when it names none. */
function rangedSize(response: Response): number | null {
  const total = /\/(\d+)$/.exec(response.headers.get("content-range") ?? "")?.[1];
  return total ? Number(total) : null;
}

it("every managed model's pinned file still answers with its pinned size", {
  skip: process.env.STUDIO_NETWORK_TESTS !== "1" && "opens the real network; set STUDIO_NETWORK_TESTS=1 to run",
  timeout: 10 * 60_000,
}, async () => {
  const missing: string[] = [];
  for (const file of pinnedFiles()) {
    const response = await fetch(file.url, {
      headers: { Range: "bytes=0-0" },
      signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS),
    });
    await response.body?.cancel();
    const size = rangedSize(response);
    if (!response.ok || size !== file.bytes)
      missing.push(`${response.status} ${size ?? "?"}/${file.bytes} ${file.url}`);
  }
  assert.deepEqual(missing, [], "each pinned file answers at its address with its pinned size");
});
