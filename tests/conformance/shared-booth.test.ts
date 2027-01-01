/**
 * The booth model thumbnails share: a page of cards opens one graphics context however many models
 * it draws, and the context closes once no card needs it.
 */
import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { BOOTH_IDLE_MS, type Booth, sharedBooth } from "../../src/renderer/shared-booth.ts";

/** A booth that counts its closes and can lose its context. */
interface TestBooth extends Booth {
  lost: boolean;
  closed: number;
}

/** A lender over test booths, every booth it opened, and a clock the test moves. */
function lender(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const opened: TestBooth[] = [];
  const lend = sharedBooth(() => {
    const booth: TestBooth = {
      lost: false,
      closed: 0,
      close: () => {
        booth.closed++;
      },
    };
    opened.push(booth);
    return booth;
  });
  return { lend, opened, pass: (ms: number) => t.mock.timers.tick(ms) };
}

const picture = async (): Promise<string> => "picture";

describe("the shared thumbnail booth", () => {
  it("opens once for a page of models drawn one after another", async (t) => {
    const { lend, opened, pass } = lender(t);
    for (let card = 0; card < 15; card++) {
      assert.equal(await lend(picture), "picture");
      pass(BOOTH_IDLE_MS - 1);
    }
    assert.equal(opened.length, 1);
    assert.equal(opened[0]?.closed, 0);
  });

  it("closes after its last picture, and the next one opens another", async (t) => {
    const { lend, opened, pass } = lender(t);
    await lend(picture);
    pass(BOOTH_IDLE_MS);
    assert.equal(opened[0]?.closed, 1);
    await lend(picture);
    assert.equal(opened.length, 2);
    assert.equal(opened[1]?.closed, 0);
  });

  it("stays open while a slow picture is still being drawn", async (t) => {
    const { lend, opened, pass } = lender(t);
    let finish = (_picture: string): void => {};
    const drawn = lend(() => new Promise<string>((resolve) => (finish = resolve)));
    await lend(picture);
    pass(2 * BOOTH_IDLE_MS);
    assert.equal(opened[0]?.closed, 0);
    finish("slow");
    assert.equal(await drawn, "slow");
    pass(BOOTH_IDLE_MS);
    assert.equal(opened[0]?.closed, 1);
  });

  it("keeps serving after a model that cannot be drawn", async (t) => {
    const { lend, opened } = lender(t);
    await assert.rejects(
      lend(() => Promise.reject(new Error("broken model"))),
      /broken model/,
    );
    assert.equal(await lend(picture), "picture");
    assert.equal(opened.length, 1);
  });

  it("opens another once its graphics context was lost", async (t) => {
    const { lend, opened } = lender(t);
    await lend(async (booth) => {
      booth.lost = true;
    });
    await lend(picture);
    assert.equal(opened.length, 2);
  });
});
