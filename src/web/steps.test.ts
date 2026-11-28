import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentMessage, AssistantMessage } from "../shared/chat-state.ts";
import { describeRun, describeWork, groupSteps, type Step, type ToolCall } from "./steps.ts";

let id = 0;

function call(name: string, args: Record<string, unknown> = {}): ToolCall {
  return { type: "toolCall", id: `t${(id += 1)}`, name, arguments: args };
}

function result(): AgentMessage {
  return { role: "toolResult", toolCallId: "t", content: [], timestamp: 0 } as unknown as AgentMessage;
}

/** An assistant message. A block is a tool call, a text, or `think:` and a thinking text. */
function assistant(blocks: (string | ToolCall)[], errorMessage?: string): AssistantMessage {
  const content = blocks.map((block) =>
    typeof block !== "string"
      ? block
      : block.startsWith("think:")
        ? { type: "thinking", thinking: block.slice(6) }
        : { type: "text", text: block },
  );
  return { role: "assistant", content, errorMessage, timestamp: 0 } as unknown as AssistantMessage;
}

/** An expected step. */
function step(key: string, fields: Partial<Step>): Step {
  return { key, notes: [], calls: [], errors: [], streaming: false, ...fields };
}

test("a note and the tool calls after it form one step, also across messages", () => {
  const [a, b, c] = [call("read"), call("read"), call("bash")];
  const steps = groupSteps([assistant(["think:Look", a, b]), result(), result(), assistant([c]), result()], null);
  assert.deepEqual(steps, [step("0-0", { notes: ["Look"], calls: [a, b, c] })]);
});

test("consecutive notes join one step", () => {
  const a = call("read");
  const steps = groupSteps([assistant(["think:Plan", "I read the file.", a])], null);
  assert.deepEqual(steps, [step("0-0", { notes: ["Plan", "I read the file."], calls: [a] })]);
});

test("a note after a tool call starts a new step, and a blank note does not", () => {
  const [a, b, c] = [call("read"), call("read"), call("bash")];
  const steps = groupSteps([assistant([a, " "]), assistant(["think: ", b, "Now run.", c])], null);
  assert.deepEqual(steps, [step("0-0", { calls: [a, b] }), step("1-2", { notes: ["Now run."], calls: [c] })]);
});

test("a streaming thought shows also when it is empty", () => {
  const streaming = assistant(["think:"]);
  assert.deepEqual(groupSteps([streaming], streaming), [step("0-0", { streaming: true })]);
});

test("an error ends its step", () => {
  const a = call("read");
  const steps = groupSteps([assistant(["Partial."], "Aborted"), assistant([a])], null);
  assert.deepEqual(steps, [step("0-0", { notes: ["Partial."], errors: ["Aborted"] }), step("1-0", { calls: [a] })]);
});

test("only the thoughts of the answer show", () => {
  const a = call("read");
  const steps = groupSteps([assistant([a]), result(), assistant(["think:Done", "The answer."])], null, true);
  assert.deepEqual(steps, [step("0-0", { calls: [a] }), step("2-0", { notes: ["Done"] })]);
});

test("a summary names the first targets of each verb, in the order of the calls", () => {
  const calls = [
    call("read", { path: "/project/src/a.ts" }),
    call("grep", { pattern: "foo" }),
    call("bash", { command: "npm test" }),
    call("read", { path: "b.ts" }),
    call("read", { path: "c.ts" }),
    call("edit", { path: "a.ts" }),
  ];
  assert.equal(describeRun(calls), "Read a.ts, b.ts +1 · Searched “foo” · Ran 1 command · Edited a.ts");
});

test("a summary names a target that repeats once", () => {
  const calls = [call("edit", { path: "a.ts" }), call("write", { path: "a.ts" }), call("edit", { path: "b.ts" })];
  assert.equal(describeRun(calls), "Edited a.ts, b.ts");
});

test("a summary counts the commands", () => {
  const calls = [call("bash", { command: "git status" }), call("bash", { command: "npm test" })];
  assert.equal(describeRun(calls), "Ran 2 commands");
});

test("a summary shortens a URL and a long target", () => {
  assert.equal(describeRun([call("fetch_content", { url: "https://www.example.com/page" })]), "Fetched example.com/page");
  const long = "x".repeat(50);
  assert.equal(describeRun([call("read", { path: long })]), `Read ${"x".repeat(39)}…`);
});

test("a summary names each item of a list argument", () => {
  assert.equal(describeRun([call("web_search", { queries: ["a", "b", "c"] })]), "Searched the web for “a”, “b” +1");
});

test("a summary counts the calls without a target", () => {
  assert.equal(describeRun([call("ls", { path: "src" }), call("ls")]), "Listed src +1");
  assert.equal(describeRun([call("ls"), call("ls")]), "Listed ×2");
});

test("a summary names an unknown tool", () => {
  assert.equal(describeRun([call("subagent"), call("subagent")]), "Used subagent");
});

test("a work count counts the thoughts and the tool calls by noun, in a fixed order", () => {
  const messages = [
    assistant(["think:Look", call("read"), call("ls"), call("grep")]),
    result(),
    assistant(["think: ", "Run it.", call("bash"), call("bash"), call("edit"), call("subagent")]),
    result(),
  ];
  assert.equal(describeWork(messages), "2 commands, 1 thought, 2 reads, 1 search, 1 edit, 1 tool");
  assert.equal(describeWork([assistant(["Only text."])]), "");
});
