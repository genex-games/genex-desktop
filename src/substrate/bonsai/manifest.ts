/**
 * The local models Studio downloads and runs itself on a llama.cpp server: their pinned files,
 * and the pinned llama.cpp build each runs on per kind of machine. Never resolve latest at install
 * time. Bonsai 2 runs on PrismML's fork on Apple Silicon (weights Apache-2.0, runtime MIT);
 * Inkling 2 Mini runs on mainline llama.cpp on Windows and Linux PCs, and Qwen 4 and Muse Glimmer
 * 1.5 on a newer mainline llama.cpp on Apple Silicon and those PCs (weights Apache-2.0, runtime MIT).
 */
import path from "node:path";
import { StudioPlatform } from "../../shared/boot.ts";

export const BONSAI_REVISION = "6ed5e12bf84b7a63069882c91dd9e9218647d17b";
export const BONSAI_RUNTIME = "prism-b10709-9a9394a";
/** Mainline llama.cpp: Inkling 2 Mini needs b12600 or newer (ggml-org/llama.cpp #32704). */
export const LLAMA_CPP_RELEASE = "b12631";
/**
 * The newer mainline llama.cpp Qwen 4 and Muse Glimmer 1.5 run on: Qwen 4 needs b12973 or newer
 * (`--lazy-mode` reads its n-gram table from disk), Muse Glimmer 1.5's projector and its DFlash-2
 * drafter need ggml-org/llama.cpp #35153, in b13511. Its own pin, so an Inkling a PC already
 * installed keeps the build its receipt names.
 */
export const MAINLINE_LLAMA_CPP_RELEASE = "b13511";
/**
 * AtomicChat's Inkling 2 Mini GGUF: requantized from BF16 to plain k-quants, so no NVFP4 tensor needs
 * a GPU that runs it. On 2026-12-08 the repository rewrote its history into this one commit, with
 * the same files (sizes and digests unchanged); the revision before it no longer resolves.
 */
export const INKLING_REVISION = "412917a4dbf42232b5366e00e5913926e63f2973";
/** Unsloth's Qwen4-35B-A3B GGUF: per quant, the weights then the n-gram (Engram) table as a second shard. */
export const QWEN4_REVISION = "85a51187d937d87d799be9a10fa30732ee31432c";
/** Unsloth's Muse Glimmer 1.5 GGUF: the weights of every version and the projector. */
export const GLIMMER_REVISION = "2f2d818a542e31d00203291df69713c8fbbf11bf";
/** ggml-org's Muse Glimmer 1.5 GGUF: the Q4_0 DFlash-2 drafter, the one measured on a 32 GB Mac. */
export const GLIMMER_DRAFTER_REVISION = "4d7120d7c9272fb8b6a99856c30d1a551dcbc2aa";
const MESSAGE = {
  UnknownModel: (id: string) => `Unknown local model: ${id}`,
} as const;
export interface DownloadFile {
  name: string;
  url: string;
  bytes: number;
  sha256: string;
}
/** The kind of model a managed model is: it picks the server's flags, sampling and reasoning control. */
export const ManagedFamily = {
  Bonsai: "bonsai",
  Inkling: "inkling",
  Qwen4: "qwen4",
  Glimmer: "glimmer",
} as const;
export type ManagedFamily = (typeof ManagedFamily)[keyof typeof ManagedFamily];

/** One pinned llama.cpp build: its archives unpack together into a folder named after it. */
export interface RuntimeBuild {
  name: string;
  archives: readonly DownloadFile[];
}
/** What a machine is, for choosing the build it runs. */
export interface RuntimeHost {
  platform: string;
  arch: string;
  appleSilicon: boolean;
}
/** A model Studio downloads and runs on its own llama.cpp server. */
export interface ManagedModel {
  id: string;
  label: string;
  family: ManagedFamily;
  file: DownloadFile;
  /** The weights' other GGUF shards, loaded with `--shard`; most models have none. */
  shards: readonly DownloadFile[];
  /** The vision projector the server loads beside the weights. */
  projector: DownloadFile;
  /** The small model that drafts tokens for the weights to check (`--spec-draft-model`); most have none. */
  drafter: DownloadFile | null;
  /** License files kept beside the weights. */
  notices: readonly DownloadFile[];
  /** The build this model runs on on `host`, or null when that machine cannot run it. */
  runtimeFor: (host: RuntimeHost) => RuntimeBuild | null;
}

const bonsaiFile = (name: string, bytes: number, sha256: string): DownloadFile => ({
  name,
  bytes,
  sha256,
  url: `https://huggingface.co/prism-ml/Ternary-Bonsai-2-27B-gguf/resolve/${BONSAI_REVISION}/${name}`,
});
const inklingFile = (name: string, bytes: number, sha256: string): DownloadFile => ({
  name,
  bytes,
  sha256,
  url: `https://huggingface.co/AtomicChat/Inkling-2-Mini-GGUF/resolve/${INKLING_REVISION}/${name}`,
});
/** A file of Unsloth's Qwen 4 repository, kept under its own name without the quant's folder. */
const qwen4File = (repoPath: string, bytes: number, sha256: string): DownloadFile => ({
  name: path.posix.basename(repoPath),
  bytes,
  sha256,
  url: `https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/${QWEN4_REVISION}/${repoPath}`,
});
const glimmerFile = (name: string, bytes: number, sha256: string): DownloadFile => ({
  name,
  bytes,
  sha256,
  url: `https://huggingface.co/unsloth/Muse-Glimmer-1.5-30B-GGUF/resolve/${GLIMMER_REVISION}/${name}`,
});
const llamaCppArchive = (name: string, bytes: number, sha256: string, release = LLAMA_CPP_RELEASE): DownloadFile => ({
  name,
  bytes,
  sha256,
  url: `https://github.com/ggml-org/llama.cpp/releases/download/${release}/${name}`,
});
/** One build of the newer mainline release: `kind` is the archive's platform word, as llama.cpp names it. */
const mainlineBuild = (kind: string, extension: string, bytes: number, sha256: string): RuntimeBuild => ({
  name: `llama-${MAINLINE_LLAMA_CPP_RELEASE}-${kind}`,
  archives: [
    llamaCppArchive(
      `llama-${MAINLINE_LLAMA_CPP_RELEASE}-bin-${kind}.${extension}`,
      bytes,
      sha256,
      MAINLINE_LLAMA_CPP_RELEASE,
    ),
  ],
});

export const BONSAI_BINARY: DownloadFile = {
  name: `llama-${BONSAI_RUNTIME}-bin-macos-arm64.tar.gz`,
  bytes: 11500187,
  sha256: "f9cdf245fb7b832f1996dd776b321d4ae1f23b6d88c380100f636742c3a980ff",
  url: `https://github.com/PrismML-Eng/llama.cpp/releases/download/${BONSAI_RUNTIME}/llama-${BONSAI_RUNTIME}-bin-macos-arm64.tar.gz`,
};
/** PrismML's fork on Apple Silicon: the only build that reads Bonsai's PQ2_0 and PTQ1_0 packing. */
export const PRISM_MAC_BUILD: RuntimeBuild = { name: BONSAI_RUNTIME, archives: [BONSAI_BINARY] };
/**
 * Mainline llama.cpp's Vulkan builds: one archive per platform that runs on NVIDIA, AMD and Intel
 * graphics alike, with the driver the PC already has. llama-server's `--fit` (on by default) keeps
 * on the card what fits and the rest of the experts in RAM.
 */
export const LLAMA_CPP_WINDOWS_BUILD: RuntimeBuild = {
  name: `llama-${LLAMA_CPP_RELEASE}-win-vulkan-x64`,
  archives: [
    llamaCppArchive(
      `llama-${LLAMA_CPP_RELEASE}-bin-win-vulkan-x64.zip`,
      38879485,
      "f54121061f29cfcd59a3e3ca17870c41957f4a226146185ab6c5297258203fc4",
    ),
  ],
};
export const LLAMA_CPP_LINUX_BUILD: RuntimeBuild = {
  name: `llama-${LLAMA_CPP_RELEASE}-ubuntu-vulkan-x64`,
  archives: [
    llamaCppArchive(
      `llama-${LLAMA_CPP_RELEASE}-bin-ubuntu-vulkan-x64.tar.gz`,
      36909311,
      "ddaa5ca038cafffd4a858488a2ca6e2b703077e4cfa55b4d3f96f8a5590afa51",
    ),
  ],
};
/**
 * The newer mainline builds: Metal on Apple Silicon (neither Qwen 4 nor Muse Glimmer is in
 * PrismML's fork), Vulkan on a PC.
 */
export const MAINLINE_MAC_BUILD = mainlineBuild(
  "macos-arm64",
  "tar.gz",
  17855484,
  "f7ec67d4152caab7738b8fb910cf279b989fb8efb8a12da475c016107fb00b39",
);
export const MAINLINE_WINDOWS_BUILD = mainlineBuild(
  "win-vulkan-x64",
  "zip",
  31040244,
  "11ed6c8a0a553773d77baab9fbf06d39200356b7f54c8f6ba600a54cd106050a",
);
export const MAINLINE_LINUX_BUILD = mainlineBuild(
  "ubuntu-vulkan-x64",
  "tar.gz",
  29359952,
  "e2739ec897afbad55af78dd0f72746b24a426ff3b802ccf915521d0674c29000",
);
/** Every pinned build, so a delete can tell which of their files no model needs any more. */
export const RUNTIME_BUILDS: readonly RuntimeBuild[] = [
  PRISM_MAC_BUILD,
  LLAMA_CPP_WINDOWS_BUILD,
  LLAMA_CPP_LINUX_BUILD,
  MAINLINE_MAC_BUILD,
  MAINLINE_WINDOWS_BUILD,
  MAINLINE_LINUX_BUILD,
];

const onAppleSilicon = (host: RuntimeHost): RuntimeBuild | null => (host.appleSilicon ? PRISM_MAC_BUILD : null);
/** An x64 Windows or Linux PC; Macs run Inkling through Ollama's MLX build instead. */
function onPc(host: RuntimeHost): RuntimeBuild | null {
  if (host.arch !== "x64") return null;
  if (host.platform === StudioPlatform.Windows) return LLAMA_CPP_WINDOWS_BUILD;
  if (host.platform === StudioPlatform.Linux) return LLAMA_CPP_LINUX_BUILD;
  return null;
}

export const BONSAI_PROJECTOR = bonsaiFile(
  "Ternary-Bonsai-2-27B-mmproj-Q8_0.gguf",
  629246976,
  "6807ede61d570bb86ba34b756a0fa109edc33668604de867c6ea6d8f1d631903",
);
export const BONSAI_NOTICES: DownloadFile[] = [
  bonsaiFile("LICENSE", 10174, "69849221bfb90053de2134ef5e6d540287b4b98062326492f1f96f5da685524b"),
  bonsaiFile("NOTICE.txt", 411, "de0e0c48fb6f691a31e74f338e3ccf93f9ecdfe2866ab769c4bf8b79a7636a30"),
];
const bonsai = (id: string, label: string, file: DownloadFile): ManagedModel => ({
  id,
  label,
  family: ManagedFamily.Bonsai,
  file,
  shards: [],
  projector: BONSAI_PROJECTOR,
  drafter: null,
  notices: BONSAI_NOTICES,
  runtimeFor: onAppleSilicon,
});
export const BONSAI_MODELS = [
  bonsai(
    "bonsai-2:27b-pq2_0",
    "Bonsai 2 27B",
    bonsaiFile(
      "Ternary-Bonsai-2-27B-PQ2_0.gguf",
      7206168928,
      "3907dc1658db1f78a9826bf8d5bcb8dc65db0d466388937af57f2294fae62ec1",
    ),
  ),
  bonsai(
    "bonsai-2:27b-ptq1_0",
    "Bonsai 2 27B Lite",
    bonsaiFile(
      "Ternary-Bonsai-2-27B-PTQ1_0.gguf",
      5946648928,
      "53107f530aa52eb00912263ab1ee29bd199261c87cd7b4ad4ca1318c1fe33ee3",
    ),
  ),
] as const;

/** Inkling's projector: the Q8_0 one its quantizer checked against these weights. */
export const INKLING_PROJECTOR = inklingFile(
  "mmproj-Inkling-2-Mini-Q8_0.gguf",
  345911008,
  "f0c269cdbffdeb2d8bdabd9d859d1ea0874f58e7783913d7ce75028eb9425d97",
);
export const INKLING_NOTICES: DownloadFile[] = [];
/** AD-Q4_K: 96.3% of next tokens the same as the BF16 original, the best quality under 20 GB. */
export const INKLING_MODELS = [
  {
    id: "inkling-2-mini:gguf-q4_k",
    label: "Inkling 2 Mini",
    family: ManagedFamily.Inkling,
    file: inklingFile(
      "Inkling-2-Mini-AD-Q4_K.gguf",
      16525559776,
      "2bfc233e10925297cc79dffce5d9be4f2a2b43e499ea6a1bf03b9242867dce9e",
    ),
    shards: [],
    projector: INKLING_PROJECTOR,
    drafter: null,
    notices: INKLING_NOTICES,
    runtimeFor: onPc,
  },
] as const satisfies readonly ManagedModel[];

/** The newer mainline build: Metal on Apple Silicon, Vulkan on an x64 Windows or Linux PC. */
function mainlineBuildFor(host: RuntimeHost): RuntimeBuild | null {
  if (host.appleSilicon) return MAINLINE_MAC_BUILD;
  if (host.arch !== "x64") return null;
  if (host.platform === StudioPlatform.Windows) return MAINLINE_WINDOWS_BUILD;
  if (host.platform === StudioPlatform.Linux) return MAINLINE_LINUX_BUILD;
  return null;
}
/**
 * UD-IQ4_XS, the quant Unsloth names for 24 GB: 20.5 GB of weights and MTP head on the GPU, and
 * an 11.5 GB n-gram table llama.cpp reads from disk row by row, so a 32 GB Mac can hold it.
 */
export const QWEN4_MODELS = [
  {
    id: "qwen4:gguf-iq4_xs",
    label: "Qwen 4 35B",
    family: ManagedFamily.Qwen4,
    file: qwen4File(
      "UD-IQ4_XS/Qwen4-35B-A3B-UD-IQ4_XS-00001-of-00002.gguf",
      20516282464,
      "513d029c8c267ee07c9d6742dd9958629bb73d4046604524ce3a6734b813120c",
    ),
    shards: [
      qwen4File(
        "UD-IQ4_XS/Qwen4-35B-A3B-UD-IQ4_XS-00002-of-00002.gguf",
        11520258240,
        "419b93856e79a6f2338160d98d3b6b75042c57786af92c3010405b7b808dc4b4",
      ),
    ],
    projector: qwen4File(
      "mmproj-BF16.gguf",
      902822144,
      "db3ccef727493272bd338ca87a3e186caaf5fe442118de1c561f7e07ac15a70e",
    ),
    drafter: null,
    notices: [],
    runtimeFor: mainlineBuildFor,
  },
] as const satisfies readonly ManagedModel[];

/** Muse Glimmer 1.5's Q8_0 projector, the same file in Unsloth's and ggml-org's repositories. */
export const GLIMMER_PROJECTOR = glimmerFile(
  "mmproj-Muse-Glimmer-1.5-30B-Q8_0.gguf",
  2055298080,
  "c4710bf65bd1434e801932207a8912944b0b00153c748949fd76b266f7e5eb48",
);
/** Its DFlash-2 drafter: about twice the speed on code on a 32 GB Mac, 79% of its tokens kept. */
export const GLIMMER_DRAFTER: DownloadFile = {
  name: "dflash-Muse-Glimmer-1.5-30B-Q4_0.gguf",
  bytes: 1573620736,
  sha256: "ade49be1cfe1eb9c697431ebd0c86533529207ce19bebc8b98d1ecabe755611a",
  url: `https://huggingface.co/ggml-org/Muse-Glimmer-1.5-30B-GGUF/resolve/${GLIMMER_DRAFTER_REVISION}/dflash-Muse-Glimmer-1.5-30B-Q4_0.gguf`,
};
const glimmer = (id: string, label: string, file: DownloadFile): ManagedModel => ({
  id,
  label,
  family: ManagedFamily.Glimmer,
  file,
  shards: [],
  projector: GLIMMER_PROJECTOR,
  drafter: GLIMMER_DRAFTER,
  notices: [],
  runtimeFor: mainlineBuildFor,
});
/**
 * Two versions of one dense 30B model, sharing the projector and the drafter: UD-Q4_K_XL for a
 * 32 GB Mac or a 24 GB card (measured on an M2 Max), UD-Q6_K_XL from a 48 GB Mac up.
 */
export const GLIMMER_MODELS = [
  glimmer(
    "muse-glimmer-1.5:gguf-q4_k_xl",
    "Muse Glimmer 1.5",
    glimmerFile(
      "Muse-Glimmer-1.5-30B-UD-Q4_K_XL.gguf",
      15686273120,
      "638bff03d01a73b9a6efb869f8044e629f42664e947d1fc41956cdc192d584fa",
    ),
  ),
  glimmer(
    "muse-glimmer-1.5:gguf-q6_k_xl",
    "Muse Glimmer 1.5 Plus",
    glimmerFile(
      "Muse-Glimmer-1.5-30B-UD-Q6_K_XL.gguf",
      26245435936,
      "0ebdc4f468f57a18a26afb9bb1d62cef9afb8d98d88c2dc669a6632412606bfc",
    ),
  ),
] as const;

/** Every model Studio downloads and runs itself, in the order Settings lists them. */
export const MANAGED_MODELS: readonly ManagedModel[] = [
  ...BONSAI_MODELS,
  ...INKLING_MODELS,
  ...QWEN4_MODELS,
  ...GLIMMER_MODELS,
];

/** Every Bonsai id starts with this, pinned or not. */
const BONSAI_ID_PREFIX = "bonsai-2:";
/**
 * Whether `id` names a model Studio runs itself: such an id is the managed runtime's to answer
 * for, never Ollama's. Any Bonsai id counts, pinned or not.
 */
export const isManagedModelId = (id: string): boolean =>
  id.startsWith(BONSAI_ID_PREFIX) || MANAGED_MODELS.some((model) => model.id === id);
/** The pinned model with this id; an unknown id is refused. */
export function managedModel(id: string): ManagedModel {
  const model = MANAGED_MODELS.find((m) => m.id === id);
  if (!model) throw new Error(MESSAGE.UnknownModel(id));
  return model;
}
