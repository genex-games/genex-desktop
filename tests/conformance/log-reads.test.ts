/**
 * How the loop reads a chat's log (loop/log-reads.ts, #933): without an engine's telemetry, except
 * where a chat from before the session bookmark finds its session only in the engine's trace.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { lastContractorSession } from "../../src/harness-seed/loop/chat-session.ts";
import { ENGINE_TELEMETRY, readChatLog, readSessionLog } from "../../src/harness-seed/loop/log-reads.ts";
import { kindListed, recordKindOf } from "../../src/shared/event-log.ts";

type Logged = { id: string; data: { type: string; event_type?: string; payload?: Record<string, unknown> } };

/** A host whose `events.list` honours `omit` as the app's does, and that counts the reads. */
function hostOver(log: Logged[]) {
  const reads: Array<{ threadId?: string; after?: string; omit?: string[] }> = [];
  const call = async (_method: string, params: { omit?: string[]; after?: string } = {}) => {
    reads.push(params);
    const from = params.after ? log.findIndex((event) => event.id === params.after) + 1 : 0;
    return log.slice(from).filter((event) => !kindListed(recordKindOf(event.data), params.omit ?? []));
  };
  return { caller: { call } as never, reads };
}

const init = (id: string, session: string): Logged => ({
  id,
  data: {
    type: "custom",
    event_type: "delegated.codex",
    payload: { kind: "system", data: { subtype: "init", session_id: session } },
  },
});
const said: Logged = { id: "e1", data: { type: "messages" } };
const activity: Logged = { id: "e3", data: { type: "custom", event_type: "session_activity", payload: {} } };

describe("reading a chat's log (#933)", () => {
  it("a chat read leaves the engine's trace, activity and context readings out", async () => {
    const usage: Logged = { id: "e4", data: { type: "custom", event_type: "context_usage", payload: {} } };
    const { caller, reads } = hostOver([said, init("e2", "s1"), activity, usage]);
    assert.deepEqual(
      (await readChatLog(caller, "t")).map((event) => event.id),
      ["e1"],
    );
    assert.equal(reads.length, 1);
    assert.deepEqual(reads[0], { threadId: "t", omit: [...ENGINE_TELEMETRY] });
    await readChatLog(caller, "t", "e1");
    assert.equal(reads.at(-1)?.after, "e1", "a cursor goes with it");
  });

  it("a chat with its session's bookmark finds that session without the engine's trace", async () => {
    const bookmark: Logged = {
      id: "e5",
      data: { type: "custom", event_type: "contractor_session", payload: { engine: "codex", sessionId: "s2" } },
    };
    const { caller, reads } = hostOver([said, init("e2", "s1"), activity, bookmark, init("e6", "s3")]);
    const log = await readSessionLog(caller, "t");
    assert.equal(lastContractorSession(log)?.sessionId, "s2");
    assert.equal(reads.length, 1, "one read, the lean one");
  });

  it("a chat whose bookmark a compaction or a rewind emptied is still read without the engine's trace", async () => {
    const emptied: Logged = {
      id: "e5",
      data: { type: "custom", event_type: "contractor_session", payload: { engine: "codex" } },
    };
    const { caller, reads } = hostOver([said, init("e2", "s1"), activity, emptied]);
    await readSessionLog(caller, "t");
    assert.equal(reads.length, 1, "no second read of the whole log");
  });

  it("a chat from before the bookmark still finds its session in the engine's mirrored start", async () => {
    const { caller, reads } = hostOver([said, init("e2", "s1"), activity]);
    const log = await readSessionLog(caller, "t");
    assert.equal(lastContractorSession(log)?.sessionId, "s1");
    assert.deepEqual(reads.at(-1), { threadId: "t" }, "the whole log, read as before");
  });
});
