import assert from "node:assert/strict";
import { appendFile, copyFile, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { forkSession, listSessions, moveSession, savedAnswer } from "./session-files.ts";

async function fixture(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pi-ui-sessions-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function writeSession(dir: string, name: string, entries: unknown[], timestamp = "2026-11-13T00:00:00.000Z"): Promise<string> {
  const file = join(dir, `${name}.jsonl`);
  const header = { type: "session", version: 3, id: name, timestamp, cwd: dir };
  await writeFile(file, [header, ...entries].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  return file;
}

function message(id: string, parentId: string | null, value: { role: string; timestamp: number; [key: string]: unknown }) {
  return { type: "message", id, parentId, timestamp: new Date(value.timestamp).toISOString(), message: value };
}

test("report recovery follows the saved branch and skips answers before the interrupted run", async (t) => {
  const file = await writeSession(await fixture(t), "task", [
    message("u", null, { role: "user", content: "Research", timestamp: 100 }),
    message("a", "u", { role: "assistant", content: [{ type: "text", text: "Result" }], timestamp: 105 }),
    message("b", "u", { role: "assistant", content: [{ type: "text", text: "Other branch" }], timestamp: 106 }),
    { type: "session_info", id: "name", parentId: "a", name: "task" },
  ]);
  assert.equal(await savedAnswer(file, 100), "Result");
  assert.equal(await savedAnswer(file, 110), undefined);
});

test("session listing uses message activity, titles, and strict LF framing", async (t) => {
  const dir = await fixture(t);
  const newer = await writeSession(dir, "newer", [
    message("u1", null, { role: "user", content: "Original\u2028prompt\u2029text", timestamp: 1000 }),
    message("a1", "u1", { role: "assistant", content: [{ type: "text", text: "Reply" }], timestamp: 5000 }),
    { type: "session_info", id: "name", parentId: "a1", timestamp: "2026-11-13T01:00:00.000Z", name: " Named chat " },
  ], "1970-01-01T00:00:00.000Z");
  const older = await writeSession(dir, "older", [
    message("u2", null, {
      role: "user",
      content: [
        { type: "image", data: "aA==", mimeType: "image/png" },
        { type: "text", text: "First" },
        { type: "text", text: "prompt" },
      ],
      timestamp: 2000,
    }),
    { type: "custom", id: "metadata", parentId: "u2", timestamp: "2026-11-13T23:00:00.000Z", data: "not activity" },
  ], "1970-01-01T00:00:00.000Z");
  await writeFile(newer, (await readFile(newer, "utf8")) + '{"type":"session_info","name":"Incomplete');
  const invalid = join(dir, "invalid.jsonl");
  await writeFile(invalid, "{}\n");
  await writeSession(dir, "not-kept", []);
  const sessions = await listSessions([older, invalid, join(dir, "missing.jsonl"), newer]);
  assert.deepEqual(sessions, [
    { path: newer, title: "Named chat", modified: 5000 },
    { path: older, title: "First prompt", modified: 2000 },
  ]);
});

test("cleared titles use the first user text; empty and image-only chats have a placeholder", async (t) => {
  const dir = await fixture(t);
  const cleared = await writeSession(dir, "cleared", [
    message("u1", null, { role: "user", content: "Original\u2028prompt", timestamp: 1000 }),
    { type: "session_info", id: "n1", parentId: "u1", timestamp: "2026-11-13T01:00:00.000Z", name: "Old name" },
    { type: "session_info", id: "n2", parentId: "n1", timestamp: "2026-11-13T02:00:00.000Z", name: "" },
  ]);
  const images = await writeSession(dir, "images", [
    message("u2", null, { role: "user", content: [{ type: "image", data: "aA==", mimeType: "image/png" }], timestamp: 2000 }),
  ]);
  const empty = await writeSession(dir, "empty", []);
  const sessions = await listSessions([cleared, images, empty]);
  assert.equal(sessions.find((session) => session.path === cleared)?.title, "Original\u2028prompt");
  assert.equal(sessions.find((session) => session.path === images)?.title, "(no messages)");
  assert.equal(sessions.find((session) => session.path === empty)?.modified, Date.parse("2026-11-13T00:00:00.000Z"));
});

test("forks preserve ancestry, images, opaque metadata, compaction references, and latest labels", async (t) => {
  const dir = await fixture(t);
  const user = message("u1", null, {
    role: "user",
    content: [{ type: "text", text: "First prompt" }, { type: "image", data: "aA==", mimeType: "image/png" }],
    timestamp: 1000,
  });
  const assistant = message("a1", "u1", {
    role: "assistant",
    content: [{ type: "text", text: "Reply", textSignature: "opaque" }],
    provider: "fixture",
    model: "fixture",
    usage: { input: 1, output: 2 },
    timestamp: 2000,
  });
  const source = await writeSession(dir, "source", [
    user,
    assistant,
    { type: "label", id: "l1", parentId: "a1", targetId: "u1", label: "Old", timestamp: "2026-11-13T01:00:00.000Z" },
    { type: "label", id: "l2", parentId: "l1", targetId: "a1", label: "Clear me", timestamp: "2026-11-13T02:00:00.000Z" },
    { type: "custom", id: "custom", parentId: "l2", customType: "fixture", data: { opaque: true }, timestamp: "2026-11-13T03:00:00.000Z" },
    { type: "compaction", id: "compact", parentId: "custom", firstKeptEntryId: "l1", summary: "Summary", tokensBefore: 123, systemMessage: { role: "system", content: "Checkpoint" }, timestamp: "2026-11-13T04:00:00.000Z" },
    { type: "context_edit", id: "edit", parentId: "compact", targetId: "u1", replacement: null, timestamp: "2026-11-13T05:00:00.000Z" },
    message("target", "edit", { role: "user", content: "Selected prompt", timestamp: 3000 }),
    message("future", "target", { role: "assistant", content: [], timestamp: 4000 }),
    message("other-branch", "u1", { role: "user", content: "Do not copy", timestamp: 5000 }),
    { type: "session_info", id: "name", parentId: "other-branch", name: "Current\ntitle", timestamp: "2026-11-13T06:00:00.000Z" },
    { type: "label", id: "updated", parentId: "name", targetId: "u1", label: "Updated", timestamp: "2026-11-13T07:00:00.000Z" },
    { type: "label", id: "cleared", parentId: "updated", targetId: "a1", timestamp: "2026-11-13T08:00:00.000Z" },
    { type: "label", id: "dropped", parentId: "cleared", targetId: "target", label: "Not retained", timestamp: "2026-11-13T09:00:00.000Z" },
  ]);
  const original = await readFile(source, "utf8");
  const forked = await forkSession(source, 3000, []);
  assert.ok(forked);
  const [header, ...entries] = (await readFile(forked, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(header.version, 3);
  assert.equal(header.cwd, dir);
  assert.equal(header.parentSession, source);
  assert.notEqual(header.id, "source");
  assert.deepEqual(entries.slice(0, 5).map((entry) => entry.id), ["u1", "a1", "custom", "compact", "edit"]);
  assert.deepEqual(entries[0], user);
  assert.deepEqual(entries[1], assistant);
  assert.deepEqual(entries[2].data, { opaque: true });
  assert.equal(entries[3].firstKeptEntryId, "custom");
  assert.equal(entries[3].systemMessage.content, "Checkpoint");
  assert.equal(entries[4].replacement, null);
  assert.equal(entries[5].type, "label");
  assert.equal(entries[5].targetId, "u1");
  assert.equal(entries[5].label, "Updated");
  assert.equal(entries[5].timestamp, "2026-11-13T07:00:00.000Z");
  assert.equal(entries[6].name, "Fork: Current title");
  assert.equal(entries.length, 7);
  for (let index = 0; index < entries.length; index++) {
    assert.equal(entries[index].parentId, index === 0 ? null : entries[index - 1].id);
  }
  assert.equal(await readFile(source, "utf8"), original);
});

test("forking the first prompt creates no file, and a missing prompt is reported", async (t) => {
  const dir = await fixture(t);
  const source = await writeSession(dir, "source", [
    message("system", null, { role: "system", content: "Prompt", timestamp: 500 }),
    { type: "model_change", id: "model", parentId: "system", provider: "fixture", modelId: "fixture", timestamp: "2026-11-13T01:00:00.000Z" },
    message("u1", "model", { role: "user", content: "First prompt", timestamp: 1000 }),
  ]);
  const original = await readFile(source, "utf8");
  assert.equal(await forkSession(source, 1000, []), undefined);
  await assert.rejects(forkSession(source, 9999, []), /message is not in the session file/);
  assert.deepEqual(await readdir(dir), ["source.jsonl"]);
  assert.equal(await readFile(source, "utf8"), original);
});

test("forks retain a compaction's self-reference and fall back to the prior prompt for the name", async (t) => {
  const dir = await fixture(t);
  const source = await writeSession(dir, "source", [
    message("u1", null, { role: "user", content: "First\nprompt", timestamp: 1000 }),
    { type: "compaction", id: "compact", parentId: "u1", firstKeptEntryId: "compact", summary: "Retain none", timestamp: "2026-11-13T01:00:00.000Z" },
    message("u2", "compact", { role: "user", content: "Selected", timestamp: 2000 }),
  ]);
  const forked = await forkSession(source, 2000, []);
  assert.ok(forked);
  const records = (await readFile(forked, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(records[2].firstKeptEntryId, "compact");
  assert.equal(records.at(-1).name, "Fork: First prompt");
});

async function namedChat(dir: string, file: string, name: string): Promise<string> {
  return writeSession(dir, file, [
    message("u1", null, { role: "user", content: "One", timestamp: 1000 }),
    message("a1", "u1", { role: "assistant", content: [], timestamp: 2000 }),
    message("u2", "a1", { role: "user", content: "Two", timestamp: 3000 }),
    { type: "session_info", id: "name", parentId: "u2", timestamp: "2026-11-13T01:00:00.000Z", name },
  ]);
}

async function forkName(source: string, taken: string[]): Promise<string> {
  const forked = await forkSession(source, 3000, taken);
  assert.ok(forked);
  return JSON.parse((await readFile(forked, "utf8")).trim().split("\n").at(-1)!).name;
}

test("a fork of a fork is named without a stacked prefix", async (t) => {
  const dir = await fixture(t);
  const source = await namedChat(dir, "source", "X");
  const forked = await forkSession(source, 3000, []);
  assert.ok(forked);
  const [, ...entries] = (await readFile(forked, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(entries.at(-1).name, "Fork: X");
  assert.equal(await forkName(await namedChat(dir, "second", "Fork: X"), []), "Fork: X");
});

test("a fork name that is taken gets the smallest free number", async (t) => {
  const dir = await fixture(t);
  const source = await namedChat(dir, "source", "X");
  assert.equal(await forkName(source, ["Fork: X"]), "Fork: X (2)");
  assert.equal(await forkName(source, ["Fork: X", "Fork: X (2)"]), "Fork: X (3)");
  assert.equal(await forkName(source, ["Fork: X", "Fork: X (3)"]), "Fork: X (2)");
});

test("a fork of a numbered fork drops its number, and a title without the prefix keeps its number", async (t) => {
  const dir = await fixture(t);
  const numbered = await namedChat(dir, "numbered", "Fork: X (2)");
  assert.equal(await forkName(numbered, ["Fork: X", "Fork: X (2)"]), "Fork: X (3)");
  const plan = await namedChat(dir, "plan", "Plan (2)");
  assert.equal(await forkName(plan, []), "Fork: Plan (2)");
});

// A fresh path has no cached listing, so a copy of the file gives the result of a full read.
async function fullListing(file: string): ReturnType<typeof listSessions> {
  const copy = `${file}.copy.jsonl`;
  await copyFile(file, copy);
  return (await listSessions([copy])).map((session) => ({ ...session, path: file }));
}

function lines(...entries: unknown[]): string {
  return entries.map((entry) => JSON.stringify(entry) + "\n").join("");
}

test("a file that grew is listed like a full read, with a later name and message timestamp", async (t) => {
  const file = await writeSession(await fixture(t), "grow", [
    message("u1", null, { role: "user", content: "First", timestamp: 1000 }),
    { type: "session_info", id: "n1", parentId: "u1", timestamp: "2026-11-13T01:00:00.000Z", name: "Early" },
  ], "1970-01-01T00:00:00.000Z");
  assert.deepEqual(await listSessions([file]), [{ path: file, title: "Early", modified: 1000 }]);
  await appendFile(file, lines(
    message("a1", "u1", { role: "assistant", content: [], timestamp: 7000 }),
    message("u2", "a1", { role: "user", content: "Second", timestamp: 3000 }),
    { type: "session_info", id: "n2", parentId: "u2", timestamp: "2026-11-13T02:00:00.000Z", name: " Later " },
  ));
  const grown = await listSessions([file]);
  assert.deepEqual(grown, [{ path: file, title: "Later", modified: 7000 }]);
  assert.deepEqual(grown, await fullListing(file));
  await appendFile(file, lines({ type: "session_info", id: "n3", parentId: "n2", timestamp: "2026-11-13T03:00:00.000Z", name: "" }));
  assert.deepEqual(await listSessions([file]), [{ path: file, title: "First", modified: 7000 }]);
});

test("a partial last line is read again when it is complete, and counted once", async (t) => {
  const file = await writeSession(await fixture(t), "partial", [
    message("u1", null, { role: "user", content: "First", timestamp: 1000 }),
  ], "1970-01-01T00:00:00.000Z");
  await listSessions([file]);
  const line = JSON.stringify(message("a1", "u1", { role: "assistant", content: [], timestamp: 5000 }));
  await appendFile(file, line.slice(0, 20));
  assert.deepEqual(await listSessions([file]), [{ path: file, title: "First", modified: 1000 }]);
  await appendFile(file, line.slice(20));
  // The line is valid JSON, so a full read counts it before its LF is written.
  assert.deepEqual(await listSessions([file]), [{ path: file, title: "First", modified: 5000 }]);
  assert.deepEqual(await listSessions([file]), await fullListing(file));
  await appendFile(file, "\n" + lines({ type: "session_info", id: "n1", parentId: "a1", timestamp: "2026-11-13T01:00:00.000Z", name: "Named" }));
  const completed = await listSessions([file]);
  assert.deepEqual(completed, [{ path: file, title: "Named", modified: 5000 }]);
  assert.deepEqual(completed, await fullListing(file));
});

test("a file that was rewritten shorter, or with another header, is read in full", async (t) => {
  const dir = await fixture(t);
  const file = await namedChat(dir, "rewritten", "A long name that makes the file longer");
  assert.equal((await listSessions([file]))[0].title, "A long name that makes the file longer");
  await writeSession(dir, "rewritten", [message("u1", null, { role: "user", content: "Short", timestamp: 9000 })], "1970-01-01T00:00:00.000Z");
  assert.deepEqual(await listSessions([file]), [{ path: file, title: "Short", modified: 9000 }]);
  assert.deepEqual(await listSessions([file]), await fullListing(file));
  // Longer than the cached file, but not the cached header: the appended part alone would give wrong data.
  await writeSession(dir, "rewritten", [
    message("u1", null, { role: "user", content: "Other first message", timestamp: 100 }),
    message("a1", "u1", { role: "assistant", content: [], timestamp: 200 }),
    message("u2", "a1", { role: "user", content: "Other second message", timestamp: 300 }),
  ], "1970-01-02T00:00:00.000Z");
  const other = await listSessions([file]);
  assert.deepEqual(other, [{ path: file, title: "Other first message", modified: 86400000 }]);
  assert.deepEqual(other, await fullListing(file));
});

test("multi-byte text before and inside the appended part is read by bytes", async (t) => {
  const file = await writeSession(await fixture(t), "multibyte", [
    message("u1", null, { role: "user", content: "日本語 😀 text", timestamp: 1000 }),
    { type: "session_info", id: "n1", parentId: "u1", timestamp: "2026-11-13T01:00:00.000Z", name: "名前 🎉" },
  ], "1970-01-01T00:00:00.000Z");
  assert.deepEqual(await listSessions([file]), [{ path: file, title: "名前 🎉", modified: 1000 }]);
  // Split the next line inside the 4 bytes of an emoji.
  const next = Buffer.from(lines(
    message("a1", "u1", { role: "assistant", content: [{ type: "text", text: "返事 🚀" }], timestamp: 4000 }),
    { type: "session_info", id: "n2", parentId: "a1", timestamp: "2026-11-13T02:00:00.000Z", name: "新しい名前 🚀" },
  ));
  const split = next.indexOf("🚀") + 2;
  await appendFile(file, next.subarray(0, split));
  assert.deepEqual(await listSessions([file]), [{ path: file, title: "名前 🎉", modified: 1000 }]);
  await appendFile(file, next.subarray(split));
  const grown = await listSessions([file]);
  assert.deepEqual(grown, [{ path: file, title: "新しい名前 🚀", modified: 4000 }]);
  assert.deepEqual(grown, await fullListing(file));
});

test("a new fork is listed before its source", async (t) => {
  const dir = await fixture(t);
  const source = await namedChat(dir, "source", "X");
  const forked = await forkSession(source, 3000, []);
  assert.ok(forked);
  const sessions = await listSessions([source, forked]);
  assert.deepEqual(sessions.map((session) => session.path), [forked, source]);
});

test("a moved session gets the new working folder and keeps its entries, and a missing file stays absent", async (t) => {
  const dir = await fixture(t);
  const file = await writeSession(dir, "moved", [
    message("u1", null, { role: "user", content: "Prompt", timestamp: 1000 }),
  ]);
  const before = (await readFile(file, "utf8")).split("\n");
  await moveSession(file, "/projects/app");
  const after = (await readFile(file, "utf8")).split("\n");
  assert.deepEqual(JSON.parse(after[0]), { ...JSON.parse(before[0]), cwd: "/projects/app" });
  assert.deepEqual(after.slice(1), before.slice(1));
  assert.deepEqual(await readdir(dir), ["moved.jsonl"]);

  await moveSession(join(dir, "missing.jsonl"), "/projects/app");
  assert.deepEqual((await readdir(dir)).sort(), ["moved.jsonl"]);
});
