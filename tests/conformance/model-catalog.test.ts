/**
 * Model recommendations.
 *
 * The catalog is data the user acts on: it decides which model the studio installs and defaults
 * to. Two ways it can lie, both of which happened before these tests existed:
 *   - it recommended a model that had been superseded (and, once deleted, told the user to
 *     re-download it);
 *   - the fit rule was tuned for discrete GPUs and declared the studio's own verified default
 *     model too large for the machine it was measured on;
 *   - on a PC it counted RAM alone, so a 24 GB graphics card could not download a 21.7 GB model,
 *     and the row said it needed a Mac.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  catalogModels,
  detectHardware,
  fitFor,
  hardwareOf,
  recommendModels,
  supersededBy,
  tiers,
  tierFor,
  type HardwareInfo,
} from "../../src/substrate/hardware.ts";
import type { GpuInfo } from "../../src/substrate/gpu-memory.ts";

/** A machine fixture built the way detectHardware() builds one, so the fit budget matches. */
function machine(ramGb: number, appleSilicon: boolean): HardwareInfo {
  return hardwareOf({
    cpu: appleSilicon ? "Apple M2 Max" : "Intel Core i9",
    ramBytes: ramGb * 1024 ** 3,
    platform: appleSilicon ? "darwin" : "linux",
    arch: appleSilicon ? "arm64" : "x64",
    gpus: [],
  });
}

/** A Windows PC with `ramGb` of RAM and these graphics cards. */
function pc(ramGb: number, gpus: GpuInfo[]): HardwareInfo {
  return hardwareOf({ cpu: "AMD Ryzen 9 7950X", ramBytes: ramGb * 1024 ** 3, platform: "win32", arch: "x64", gpus });
}

const RTX_24 = { name: "NVIDIA GeForce RTX 4090", memoryGb: 24 };

describe("model catalog", () => {
  it("every tier's first-ranked model fits the machine that tier describes", async () => {
    // A Best fit the studio cannot run is worse than none: it is confident, and wrong.
    for (const tier of tiers()) {
      const { defaultModel, picks } = await recommendModels(machine(tier.minRamGb, true));
      assert.equal(
        defaultModel,
        tier.picks[0],
        `${tier.label}: its first-ranked model ${tier.picks[0]} does not fit — ${picks[0]?.reason}`,
      );
    }
  });

  it("ranks every tier with real catalog models and short, displayable lines", () => {
    const models = catalogModels();
    for (const tier of tiers())
      for (const id of tier.picks) assert.ok(models[id], `${tier.label} ranks unknown model ${id}`);
    for (const [id, model] of Object.entries(models)) {
      assert.ok(model.about.length > 0 && model.about.length <= 60, `${id}: about must be one short line`);
      assert.ok(model.sizeGb > 0, `${id}: size`);
      if (model.mlx) assert.ok(models[model.mlx]?.appleSilicon, `${id}: its MLX sibling must be Apple-Silicon only`);
    }
  });

  it("recommends Muse Glimmer 1.5 by default on a 32 GB Apple Silicon Mac, Bonsai PQ2_0 next", async () => {
    // The owner's pick (19 Dec 2026): a slower first answer, but better games than Bonsai.
    const { defaultModel, hardware, picks } = await recommendModels(machine(32, true));
    assert.equal(defaultModel, "muse-glimmer-1.5:gguf-q4_k_xl");
    assert.equal(picks[1]?.model, "bonsai-2:27b-pq2_0");
    assert.equal(picks[0]?.model, defaultModel);
    assert.ok(hardware.usableModelGb >= 23, `Metal is handed ~76% of unified memory, got ${hardware.usableModelGb}`);
  });

  it("makes Inkling 2 Mini the Best fit on Apple Silicon Macs from 48 GB, Muse Glimmer 1.5 next", async () => {
    for (const ram of [48, 64, 96, 128, 192]) {
      const { defaultModel, picks } = await recommendModels(machine(ram, true));
      assert.equal(defaultModel, "inkling-2-mini:26b-a5b", `${ram} GB`);
      assert.ok(picks[0]?.vision && picks[0].tools, "the Best fit must build and see the game");
    }
    assert.equal((await recommendModels(machine(48, true))).picks[1]?.model, "muse-glimmer-1.5:gguf-q4_k_xl");
  });

  it("never offers Inkling 2 Mini below 48 GB, where it ran out of memory on Genex's first prompt", async () => {
    // Measured on a 32 GB M2 Max: the fit estimate said it fits, Metal failed at ~12K prompt tokens.
    const bestFit = { 16: "bonsai-2:27b-pq2_0", 24: "bonsai-2:27b-pq2_0", 32: "muse-glimmer-1.5:gguf-q4_k_xl" };
    for (const ram of [16, 24, 32, 36] as const) {
      const { defaultModel, picks, more } = await recommendModels(machine(ram, true));
      assert.equal(defaultModel, bestFit[ram === 36 ? 32 : ram], `${ram} GB`);
      assert.ok(![...picks, ...more].some((p) => p.model.startsWith("inkling-2-mini")), `${ram} GB offers Inkling`);
    }
  });

  it("never makes a model the running Ollama is too old to pull the Best fit", async () => {
    // Ollama 0.32.14 refuses Inkling's pull (HTTP 412): Download would fail where Bonsai installs.
    const old = await recommendModels(machine(64, true), "0.32.14");
    assert.equal(old.defaultModel, "muse-glimmer-1.5:gguf-q4_k_xl", "Studio runs it on its own llama.cpp");
    assert.ok(!old.picks.some((p) => p.model === "inkling-2-mini:26b-a5b"));
    assert.ok(
      old.more.some((p) => p.model === "inkling-2-mini:26b-a5b"),
      "still listed under More models",
    );
    for (const version of ["0.40.17", "0.41.0", null]) {
      // No Ollama running: installing it now brings a version that can pull it.
      const { defaultModel } = await recommendModels(machine(64, true), version);
      assert.equal(defaultModel, "inkling-2-mini:26b-a5b", String(version));
    }
  });

  it("offers Inkling 2 Mini to an x64 PC as Studio's own llama.cpp download, under More models", async () => {
    // Ollama ships only its MLX build, so a PC gets the GGUF Studio runs itself. Not measured on a
    // PC yet, so it ranks in no tier: never a Best fit, a Download where it fits.
    for (const hw of [
      machine(64, false),
      pc(32, [RTX_24]),
      pc(64, [RTX_24]),
      pc(32, [{ name: "RTX 3060", memoryGb: 12 }]),
    ]) {
      const { picks, more } = await recommendModels(hw);
      const inkling = [...picks, ...more].filter((p) => p.model.startsWith("inkling-2-mini"));
      assert.deepEqual(
        inkling.map((p) => [p.model, p.engine, p.name]),
        [["inkling-2-mini:gguf-q4_k", "bonsai", "Inkling 2 Mini"]],
      );
      assert.ok(!picks.includes(inkling[0]), "never ranked");
      assert.equal(inkling[0]?.fits, true, `${hw.platform} ${hw.ramGb} GB fits it`);
    }
    const twelve = await recommendModels(pc(32, [{ name: "RTX 3060", memoryGb: 12 }]));
    assert.equal(twelve.more.find((p) => p.model === "inkling-2-mini:gguf-q4_k")?.split, true);
    const small = await recommendModels(pc(16, [{ name: "GTX 1060", memoryGb: 6 }]));
    assert.equal(small.more.find((p) => p.model === "inkling-2-mini:gguf-q4_k")?.fits, false, "16 GB and a 6 GB card");
  });

  it("never offers the PC build of Inkling to a Mac or an Arm PC", async () => {
    const intelMac = hardwareOf({ cpu: "Intel", ramBytes: 64 * 1024 ** 3, platform: "darwin", arch: "x64", gpus: [] });
    const armPc = hardwareOf({
      cpu: "Snapdragon",
      ramBytes: 64 * 1024 ** 3,
      platform: "win32",
      arch: "arm64",
      gpus: [],
    });
    for (const hw of [machine(64, true), machine(128, true), intelMac, armPc]) {
      const { picks, more } = await recommendModels(hw);
      assert.ok(![...picks, ...more].some((p) => p.model === "inkling-2-mini:gguf-q4_k"), `${hw.platform}/${hw.arch}`);
    }
  });

  it("shows one build per model: MLX on Apple Silicon, the portable build elsewhere", async () => {
    const apple = await recommendModels(machine(64, true));
    const appleIds = [...apple.picks, ...apple.more].map((p) => p.model);
    assert.ok(appleIds.includes("qwen3.8:27b-mlx"));
    assert.ok(!appleIds.includes("qwen3.8:27b"), "the GGUF sibling is hidden where the MLX build runs");

    const other = await recommendModels(machine(64, false));
    const otherIds = [...other.picks, ...other.more].map((p) => p.model);
    assert.ok(otherIds.includes("qwen3.8:27b"));
    assert.ok(!otherIds.some((id) => id.includes("-mlx")), "an MLX build was offered to a non-Apple machine");
    assert.ok(!other.defaultModel?.includes("-mlx"));
  });

  it("ranks Qwen 4 right after the Best fit from 64 GB, and only where Ollama can pull it", async () => {
    // Ollama loads its 20B n-gram table with the weights: 34.4 GB does not fit a 48 GB Mac's budget.
    for (const ram of [64, 96, 128, 192]) {
      const { defaultModel, picks } = await recommendModels(machine(ram, true), "0.40.21");
      assert.equal(defaultModel, "inkling-2-mini:26b-a5b", `${ram} GB`);
      assert.equal(picks[1]?.model, "qwen4:35b-a3b-nvfp4", `${ram} GB`);
    }
    // Unmeasured on any PC: the portable build is under More models there, never ranked.
    for (const hw of [machine(64, false), machine(192, false), pc(64, [RTX_24, RTX_24]), pc(192, [RTX_24, RTX_24])]) {
      const { picks, more } = await recommendModels(hw, "0.40.21");
      assert.ok(!picks.some((p) => p.model.startsWith("qwen4:")), `${hw.platform} ${hw.ramGb} GB ranks Qwen 4`);
      assert.ok(
        more.some((p) => p.model === "qwen4:35b-a3b"),
        `${hw.platform} ${hw.ramGb} GB lists it`,
      );
    }
    const mac48 = await recommendModels(machine(48, true));
    const qwen48 = mac48.more.find((p) => p.model === "qwen4:35b-a3b-nvfp4");
    assert.equal(qwen48?.fits, false);
    assert.equal(qwen48?.needsRamGb, 64);
    // Ollama 0.40.17 cannot pull it: still listed, never ranked.
    const old = await recommendModels(machine(64, true), "0.40.17");
    assert.ok(!old.picks.some((p) => p.model.startsWith("qwen4:")));
    assert.ok(old.more.some((p) => p.model === "qwen4:35b-a3b-nvfp4"));
  });

  it("offers Studio's own Qwen 4 to a 32 GB Mac and a 24 GB card under More models, where its build runs", async () => {
    // Its 11.5 GB n-gram table stays on disk, so the budget holds ~20.6 GB, not the 30.7 GB download.
    for (const hw of [machine(32, true), pc(32, [RTX_24]), pc(16, [RTX_24])]) {
      const { picks, more } = await recommendModels(hw);
      const own = more.find((p) => p.model === "qwen4:gguf-iq4_xs");
      assert.ok(!picks.some((p) => p.model === "qwen4:gguf-iq4_xs"), "never ranked until measured");
      assert.equal(own?.engine, "bonsai");
      assert.equal(own?.fits, true, `${hw.platform} ${hw.ramGb} GB`);
      assert.equal(own?.split, false, "on the card");
    }
    assert.equal(
      (await recommendModels(machine(24, true))).more.find((p) => p.model === "qwen4:gguf-iq4_xs")?.needsRamGb,
      32,
    );
    const intelMac = hardwareOf({ cpu: "Intel", ramBytes: 64 * 1024 ** 3, platform: "darwin", arch: "x64", gpus: [] });
    const armPc = hardwareOf({
      cpu: "Snapdragon",
      ramBytes: 64 * 1024 ** 3,
      platform: "win32",
      arch: "arm64",
      gpus: [],
    });
    for (const hw of [intelMac, armPc]) {
      const { picks, more } = await recommendModels(hw);
      assert.ok(![...picks, ...more].some((p) => p.model === "qwen4:gguf-iq4_xs"), `${hw.platform}/${hw.arch}`);
    }
  });

  it("ranks Muse Glimmer 1.5 on Macs, its unmeasured Plus version after it from 48 GB, and neither on a PC", async () => {
    const glimmer = "muse-glimmer-1.5:gguf-q4_k_xl";
    const plus = "muse-glimmer-1.5:gguf-q6_k_xl";
    const ranked = (rec: { picks: Array<{ model: string }> }) => rec.picks.map((p) => p.model);
    const mac32 = await recommendModels(machine(32, true));
    assert.equal(mac32.more.find((p) => p.model === plus)?.needsRamGb, 48);
    const mac48 = await recommendModels(machine(48, true));
    assert.deepEqual(ranked(mac48).slice(0, 3), ["inkling-2-mini:26b-a5b", glimmer, plus], "the measured one first");
    // The fit line the harness reads names what the model holds in memory, not the download.
    assert.match(mac48.picks[1]?.reason ?? "", /^~19\.5 GB in memory fits/);
    const mac24 = await recommendModels(machine(24, true));
    assert.equal(mac24.more.find((p) => p.model === glimmer)?.needsRamGb, 32, "a 24 GB Mac is told the Mac it needs");
    // Measured only on a Mac: a PC keeps its Best fit and finds both under More models.
    for (const hw of [pc(32, []), pc(32, [RTX_24]), pc(48, [RTX_24]), pc(192, [RTX_24, RTX_24])]) {
      const { picks, more } = await recommendModels(hw);
      assert.ok(!picks.some((p) => p.model === glimmer || p.model === plus), `${hw.ramGb} GB PC ranks Glimmer`);
      assert.ok(
        more.some((p) => p.model === glimmer),
        `${hw.ramGb} GB PC lists it`,
      );
    }
    // A 24 GB card holds the measured version whole; Plus runs split with RAM.
    const card = await recommendModels(pc(48, [RTX_24]));
    assert.equal(card.more.find((p) => p.model === glimmer)?.split, false);
    assert.equal(card.more.find((p) => p.model === plus)?.split, true);
    const intelMac = hardwareOf({ cpu: "Intel", ramBytes: 64 * 1024 ** 3, platform: "darwin", arch: "x64", gpus: [] });
    const { picks, more } = await recommendModels(intelMac);
    assert.ok(![...picks, ...more].some((p) => p.model === glimmer || p.model === plus), "no build for an Intel Mac");
  });

  it("lists Flint 1.1 and Nemotron 3.5 Bolt under More models only, until a machine measures them", async () => {
    for (const hw of [machine(48, true), machine(128, true), pc(32, [RTX_24])]) {
      const { picks, more } = await recommendModels(hw);
      for (const id of ["flint-1.1:40b-a2b", "nemotron-3.5-bolt:74b-a9b"]) {
        assert.ok(!picks.some((p) => p.model === id), `${id} is never ranked`);
        assert.equal(more.find((p) => p.model === id)?.fits, true, `${id} fits ${hw.platform} ${hw.ramGb} GB`);
      }
    }
  });

  it("puts every other runnable model under More models, with the Mac it needs", async () => {
    const { picks, more } = await recommendModels(machine(32, true));
    assert.ok(picks.every((p) => p.fits));
    const ids = new Set(picks.map((p) => p.model));
    assert.ok(
      more.every((p) => !ids.has(p.model)),
      "a model appears in both lists",
    );
    assert.deepEqual(
      more.map((p) => p.sizeGb),
      [...more.map((p) => p.sizeGb)].sort((a, b) => a - b),
      "More models is smallest first",
    );
    const big = more.find((p) => p.model === "qwen3.5:122b");
    assert.equal(big?.fits, false);
    assert.equal(big?.needsRamGb, 128);
    assert.equal(more.find((p) => p.model === "gemma4:31b")?.needsRamGb, 36);
    assert.equal(more.find((p) => p.model === "qwen3.8-flash-next:125b-mlx")?.needsRamGb, 192);
  });

  it("judges any looked-up size with the same fit rule", () => {
    const fit = fitFor(6.6, machine(32, true));
    assert.equal(fit.fits, true);
    assert.equal(fit.needGb, 8.9);
    assert.equal(fitFor(600, machine(32, true)).needsRamGb, null, "nothing common holds it");
  });

  it("flags a superseded install rather than leaving the user on an old model", () => {
    assert.equal(supersededBy("qwen3.6:27b"), "qwen3.8:27b");
    assert.equal(supersededBy("qwen3.8:27b-mlx"), null, "the current default is not stale");
  });

  it("never offers a superseded model", () => {
    // A stale flag that redirects to something also stale sends the user on a pointless download.
    for (const id of Object.keys(catalogModels()))
      assert.equal(supersededBy(id), null, `${id} is offered but marked superseded`);
  });

  it("adds a PC's graphics memory to its RAM's share, less 1 GB per card", async () => {
    // Detection hands its cards to the budget: the reported 24 GB card with 32 GB of RAM got 21.3 GB.
    const hw = await detectHardware(async () => [RTX_24]);
    assert.equal(hw.gpuModelGb, 23);
    assert.deepEqual(hw.gpus, [RTX_24]);
    const ramShare = hw.ramGb * (hw.appleSilicon ? 0.72 : 2 / 3);
    assert.ok(Math.abs(hw.usableModelGb - (ramShare + 23)) < 0.11, `got ${hw.usableModelGb} GB usable`);

    const two = pc(32, [RTX_24, { name: "NVIDIA GeForce RTX 3090", memoryGb: 24 }]);
    assert.equal(two.gpuModelGb, 46, "Ollama spreads a model over every card");
    assert.equal(pc(32, []).usableModelGb, 21.3, "a PC without a card keeps RAM's ⅔");
  });

  it("offers a model that fits a PC's graphics card, and runs it there", async () => {
    // The report: a 24 GB card with 32 GB of RAM showed no Download for gemma4:26b (21.7 GB).
    const { picks, more, defaultModel } = await recommendModels(pc(32, [RTX_24]));
    const gemma = [...picks, ...more].find((p) => p.model === "gemma4:26b");
    assert.equal(gemma?.needGb, 21.7);
    assert.equal(gemma?.fits, true);
    assert.equal(gemma?.split, false, "21.7 GB runs entirely on a 24 GB card");
    assert.equal(defaultModel, "qwen3.8:27b");
    assert.equal(picks[0]?.split, false, "Best fit runs on the card");
  });

  it("fits a model larger than the card when card and RAM hold it, and says it runs split", async () => {
    const { picks, more } = await recommendModels(pc(32, [RTX_24]));
    const all = [...picks, ...more];
    const nemotron = all.find((p) => p.model === "nemotron-3.5-lightning:30b");
    assert.equal(nemotron?.fits, true, "29.9 GB fits 23 GB on the card plus 21.3 GB of RAM");
    assert.equal(nemotron?.split, true);
    const coder = all.find((p) => p.model === "qwen3-coder-next");
    assert.equal(coder?.fits, false);
    assert.equal(coder?.split, false);
    assert.equal(coder?.needsRamGb, null, "a PC is never told which Mac it needs");
  });

  it("ranks a PC's tier by its graphics memory too", async () => {
    // RAM alone ranks 16 GB's small models first; a 24 GB card runs the 32 GB tier's Best fit.
    assert.equal((await recommendModels(pc(16, []))).defaultModel, "gemma4:12b");
    assert.equal((await recommendModels(pc(16, [RTX_24]))).defaultModel, "qwen3.8:27b");
    // A small card never lowers a large-RAM PC's tier below what its RAM ranks.
    assert.equal(
      (await recommendModels(pc(32, [{ name: "GeForce RTX 3060 Ti", memoryGb: 8 }]))).defaultModel,
      "qwen3.8:27b",
    );
  });

  it("makes Best fit a model that runs on the card, ahead of one that runs split", async () => {
    // Split with RAM, a 27B model answers many times slower than a 12B one on a 12 GB card.
    const small = await recommendModels(pc(16, [{ name: "GeForce RTX 3060", memoryGb: 12 }]));
    assert.equal(small.defaultModel, "gemma4:12b");
    assert.equal(small.picks[0]?.split, false);
    const big = await recommendModels(pc(64, [RTX_24]));
    assert.equal(big.defaultModel, "qwen3.8:27b", "gemma4:31b needs 23.8 GB: split on a 24 GB card");
    const firstSplit = big.picks.findIndex((p) => p.split);
    assert.ok(firstSplit > 0, "the split picks come after the ones on the card");
    assert.ok(big.picks.slice(firstSplit).every((p) => p.split));
  });

  it("keeps a PC without a graphics card on RAM alone, and never names a Mac", async () => {
    const { picks, more, defaultModel } = await recommendModels(pc(32, []));
    assert.equal(defaultModel, "qwen3.8:27b");
    const all = [...picks, ...more];
    assert.equal(all.find((p) => p.model === "gemma4:26b")?.fits, false);
    assert.ok(
      all.every((p) => !p.split),
      "nothing is split without a card",
    );
    assert.ok(all.every((p) => p.needsRamGb === null));
  });

  it("picks the tier the machine actually meets", () => {
    assert.equal(tierFor(32).minRamGb, 32);
    assert.equal(tierFor(16).minRamGb, 16);
    assert.equal(tierFor(192).minRamGb, 192);
    assert.ok(tierFor(8).minRamGb <= 8);
  });
});

it("offers both Bonsai packings on supported Macs and neither on 8 GB or other hardware", async () => {
  const supported = await recommendModels(machine(16, true));
  assert.deepEqual(
    supported.picks.filter((p) => p.engine === "bonsai").map((p) => p.model),
    ["bonsai-2:27b-pq2_0", "bonsai-2:27b-ptq1_0"],
  );
  for (const hw of [machine(8, true), machine(32, false)]) {
    const { picks, more } = await recommendModels(hw);
    assert.equal(
      [...picks, ...more].some((p) => p.model.startsWith("bonsai-2:")),
      false,
    );
  }
});
