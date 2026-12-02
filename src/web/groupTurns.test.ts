import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentMessage, AssistantMessage } from "../shared/chat-state.ts";
import { groupTurns, lastTurnStart } from "./groupTurns.ts";

let time = 0;

function user(text: string): AgentMessage {
  return { role: "user", content: text, timestamp: (time += 1000) } as AgentMessage;
}

function update(id: number): AgentMessage {
  return { role: "custom", customType: "task_update", content: `Task ${id}`, timestamp: (time += 1000) } as AgentMessage;
}

function result(isError = false): AgentMessage {
  return { role: "toolResult", toolCallId: "t", content: [], isError, timestamp: (time += 1000) } as unknown as AgentMessage;
}

/** An assistant message. A block is a text, `tool` for a tool call, or `think:` and a thinking text. */
function assistant(blocks: string[], stopReason = "stop"): AssistantMessage {
  const content = blocks.map((block) =>
    block === "tool"
      ? { type: "toolCall", id: "t", name: "bash", arguments: {} }
      : block.startsWith("think:")
        ? { type: "thinking", thinking: block.slice(6) }
        : { type: "text", text: block },
  );
  return { role: "assistant", content, stopReason, timestamp: (time += 1000), durationMs: 500 } as unknown as AssistantMessage;
}

test("a plain done turn collapses its steps and keeps the answer below", () => {
  const items = [user("Hi"), assistant(["tool"], "toolUse"), result(), assistant(["Done."])];
  const [turn] = groupTurns(items, null, false);
  assert.deepEqual(turn.work, { first: 1, last: 3, errors: 0, duration: 3500, thinking: false, earlier: false });
});

test("a failed tool call counts as an error", () => {
  const items = [user("Hi"), assistant(["tool"], "toolUse"), result(true), assistant(["Done."])];
  assert.equal(groupTurns(items, null, false)[0].work?.errors, 1);
});

test("a turn with only an answer does not collapse", () => {
  assert.equal(groupTurns([user("Hi"), assistant(["Hello."])], null, false)[0].work, undefined);
});

test("the thinking of the answer goes into the group", () => {
  const [turn] = groupTurns([user("Hi"), assistant(["think:Hmm", "Hello."])], null, false);
  assert.deepEqual(turn.work, { first: 1, last: 1, errors: 0, duration: 1500, thinking: true, earlier: false });
  const [blank] = groupTurns([user("Hi"), assistant(["think: ", "Hello."])], null, false);
  assert.equal(blank.work, undefined);
});

test("a running turn collapses when the streaming message has text and no tool call", () => {
  const streaming = assistant(["think:Hmm", "Par"]);
  const items = [user("Hi"), assistant(["tool"], "toolUse"), result(), streaming];
  const [turn] = groupTurns(items, streaming, true);
  // The duration is unknown while the answer streams.
  assert.deepEqual(turn.work, { first: 1, last: 3, errors: 0, duration: undefined, thinking: true, earlier: false });
});

test("a running turn without an answer collapses all its steps", () => {
  const streaming = assistant(["Let me look.", "tool"]);
  const items = [user("Hi"), assistant(["tool"], "toolUse"), result(true), streaming];
  assert.deepEqual(groupTurns(items, streaming, true)[0].work, {
    first: 1,
    last: 4,
    errors: 1,
    duration: undefined,
    thinking: false,
    earlier: false,
  });
  // While a tool runs, no message streams.
  const waiting = [user("Hi"), assistant(["tool"], "toolUse")];
  assert.equal(groupTurns(waiting, null, true)[0].work?.last, 2);
});

test("a running turn collapses only when it has a step", () => {
  const empty = assistant([]);
  const items = [user("Hi"), assistant(["tool"], "toolUse"), result(), empty];
  assert.equal(groupTurns(items, empty, true)[0].work?.last, 4);
  // A streaming message has no blocks at its start.
  assert.equal(groupTurns([user("Hi"), empty], empty, true)[0].work, undefined);
});

test("a streaming message with only thinking collapses into a running group", () => {
  const streaming = assistant(["think:Hmm"]);
  assert.equal(groupTurns([user("Hi"), streaming], streaming, true)[0].work?.last, 2);
});

test("earlier turns of an exchange collapse fully, and the final turn shows its answer", () => {
  const items = [
    user("Start tasks"),
    assistant(["tool"], "toolUse"),
    result(),
    assistant(["Started."]),
    update(1),
    assistant(["think:Check", "Task 1 is fine."]),
    update(2),
    assistant(["tool"], "toolUse"),
    result(),
    assistant(["All done."]),
  ];
  const turns = groupTurns(items, null, false);
  assert.deepEqual(
    turns.map((turn) => turn.start),
    [0, 4, 6],
  );
  assert.deepEqual(turns[0].work, { first: 1, last: 4, errors: 0, duration: 3500, thinking: false, earlier: true });
  assert.deepEqual(turns[1].work, { first: 1, last: 2, errors: 0, duration: 1500, thinking: false, earlier: true });
  assert.deepEqual(turns[2].work, { first: 1, last: 3, errors: 0, duration: 3500, thinking: false, earlier: false });
});

test("an earlier turn without an assistant message does not collapse", () => {
  const turns = groupTurns([user("Start"), update(1), assistant(["Fine."])], null, false);
  assert.equal(turns[0].work, undefined);
  assert.equal(turns[1].work, undefined);
});

test("a new user message starts a new exchange", () => {
  const items = [user("One"), assistant(["tool"], "toolUse"), result(), assistant(["First."]), user("Two"), assistant(["Second."])];
  const turns = groupTurns(items, null, false);
  assert.equal(turns[0].work?.earlier, false);
  assert.equal(turns[1].work, undefined);
});

test("a turn before a steering message collapses fully", () => {
  const items = [user("Hi"), assistant(["tool"], "toolUse"), result(), assistant(["think:Hmm", "tool"], "toolUse"), result(), user("Also this")];
  const [turn] = groupTurns(items, null, false);
  assert.deepEqual(turn.work, { first: 1, last: 5, errors: 0, duration: 3500, thinking: false, earlier: true });
});

test("a turn that stops with no answer collapses its steps before its last message", () => {
  const items = [user("Hi"), assistant(["tool"], "toolUse"), result(), assistant(["Partial."], "error")];
  assert.deepEqual(groupTurns(items, null, false)[0].work, {
    first: 1,
    last: 3,
    errors: 0,
    duration: 3500,
    thinking: false,
    earlier: false,
  });
  // With no step before the last message, the turn does not collapse.
  assert.equal(groupTurns([user("Hi"), assistant(["tool"], "aborted")], null, false)[0].work, undefined);
  // An earlier turn collapses fully also when it ends with an error.
  const earlier = groupTurns([...items, update(1), assistant(["Fine."])], null, false);
  assert.equal(earlier[0].work?.earlier, true);
});

test("the turns before the last turn group the same without the streaming message", () => {
  const streaming = assistant(["Par"]);
  const messages = [
    user("Start tasks"),
    assistant(["tool"], "toolUse"),
    result(),
    update(1),
    assistant(["Task 1 is fine."]),
    user("More"),
    assistant(["tool"], "toolUse"),
    result(),
  ];
  const items = [...messages, streaming];
  const tailStart = lastTurnStart(items);
  assert.equal(tailStart, 5);
  const finished = groupTurns(messages.slice(0, tailStart + 1), null, false).slice(0, -1);
  const [tail] = groupTurns(items.slice(tailStart), streaming, true);
  assert.deepEqual([...finished, { ...tail, start: tail.start + tailStart }], groupTurns(items, streaming, true));
});

test("the last turn starts at its first message, or at 0 without a starting message", () => {
  assert.equal(lastTurnStart([]), 0);
  assert.equal(lastTurnStart([assistant(["Hi"])]), 0);
  assert.equal(lastTurnStart([user("Hi"), assistant(["Hi"]), update(1), assistant(["Hi"])]), 2);
});
