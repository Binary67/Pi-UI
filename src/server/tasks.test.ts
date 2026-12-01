import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyChatState } from "../shared/chat-state.ts";
import type { Task } from "./projects.ts";
import { checkTaskPrompt, taskTool } from "./sessions.ts";
import { sessions, type Session } from "./state.ts";
import { allocateTasks, describeTask, lastAnswer, outside, overlap, runningText, taskPrompt, updateText } from "./tasks.ts";

function task(id: number, additions: string[] = []): Task {
  return {
    id,
    title: `Task ${id}`,
    status: "review",
    prompt: `Do ${id}.`,
    files: ["src/a.ts", "docs/"],
    contract: "Shared types.",
    additions,
    worktree: { dir: `/worktrees/task-${id}`, branch: `pi-ui/x/task-${id}`, base: "abc" },
  };
}

/** A task without a worktree, without owned files, and without a contract. */
function plain(id: number, additions: string[] = []): Task {
  return { id, title: `Task ${id}`, status: "review", prompt: `Do ${id}.`, files: [], additions };
}

test("owned files overlap when they are equal, or when a folder covers a file", () => {
  assert.equal(overlap([{ title: "A", files: ["src/a.ts"] }, { title: "B", files: ["src/b.ts"] }]), undefined);
  assert.equal(overlap([{ title: "A", files: ["src/a.ts"] }, { title: "B", files: ["src/a.ts"] }]), `"src/a.ts" of "A" and "src/a.ts" of "B"`);
  assert.equal(overlap([{ title: "A", files: ["src/a.ts"] }, { title: "B", files: ["src/"] }]), `"src/a.ts" of "A" and "src/" of "B"`);
  // Only a path that ends with / covers a folder.
  assert.equal(overlap([{ title: "A", files: ["src"] }, { title: "B", files: ["src/a.ts"] }]), undefined);
  assert.equal(
    overlap([{ title: "A", files: ["a"] }, { title: "B", files: ["b"] }, { title: "C", files: ["b"] }]),
    `"b" of "B" and "b" of "C"`,
  );
  // A task with no owned files never overlaps.
  assert.equal(overlap([{ title: "A", files: [] }, { title: "B", files: ["src/"] }, { title: "C", files: [] }]), undefined);
});

test("the changed files outside the owned files", () => {
  assert.deepEqual(outside(task(1), ["src/a.ts", "docs/guide.md", "src/b.ts", "package.json"]), ["src/b.ts", "package.json"]);
});

test("concurrent allocations check published owners before starting, and a conflict does not block the next batch", async () => {
  const owners: Task[] = [];
  const start = (task: Task) => allocateTasks("project", async () => {
    const conflict = overlap([task], owners);
    if (conflict) throw new Error(conflict);
    await Promise.resolve(); // Provision the worktree before publishing its task.
    owners.push(task);
    return task.title;
  });
  const first = start({ ...plain(1), files: ["src/"] });
  const conflicting = start({ ...plain(2), files: ["src/app.ts"] });
  const disjoint = start({ ...plain(3), files: ["docs/"] });
  assert.equal(await first, "Task 1");
  await assert.rejects(conflicting, /Task 1/);
  assert.equal(await disjoint, "Task 3");
  assert.deepEqual(owners.map(({ id }) => id), [1, 3]);
});

test("the first prompt of a task with a worktree has its sections in order", () => {
  const prompt = taskPrompt(task(1));
  const headings = [
    "# Task 1: Task 1",
    "## Shared contract\n\nShared types.",
    "## Task\n\nDo 1.",
    "## Owned files\n\nChange only these files. A path that ends with / covers its folder.\n\n- src/a.ts\n- docs/",
    "## Work folder\n\nYou work in a git worktree of the project, on the branch pi-ui/x/task-1. Other subagents work in parallel, in other worktrees. Pi UI commits your changes when your run ends.",
  ];
  const positions = headings.map((heading) => prompt.indexOf(heading));
  assert.ok(positions.every((position) => position >= 0), prompt);
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
  assert.ok(!prompt.includes("Additional instructions"));
  assert.ok(!prompt.includes("Pi UI does not commit"));
});

test("the first prompt of a task without a worktree leaves out the empty sections", () => {
  const prompt = taskPrompt(plain(2));
  assert.equal(
    prompt,
    "# Task 2: Task 2\n\n## Task\n\nDo 2.\n\n## Work folder\n\nYou work in the project folder itself. Other sessions can work in this folder at the same time. Pi UI does not commit your changes.",
  );
  assert.ok(!prompt.includes("Shared contract"));
  assert.ok(!prompt.includes("Owned files"));
});

test("the added instructions are the last section", () => {
  assert.ok(taskPrompt(task(1, ["Also A.", "Also B."])).endsWith("## Additional instructions\n\nAlso A.\n\nAlso B."));
  assert.ok(taskPrompt(plain(2, ["Also A."])).endsWith("## Work folder\n\nYou work in the project folder itself. Other sessions can work in this folder at the same time. Pi UI does not commit your changes.\n\n## Additional instructions\n\nAlso A."));
});

test("inspect_tasks lists all tasks or selects one by id, not by position", async () => {
  const board = { id: "board", file: "board", tasks: [{ ...task(1), note: "Setup failed:\nnot found" }, plain(3)] };
  const inspect = (id?: number) => taskTool(".", board, { name: "inspect_tasks", params: { id } });
  assert.equal(await inspect(), "1. [review] Task 1 · note: Setup failed: not found\n3. [review] Task 3");
  const detail = await inspect(3);
  assert.match(detail, /Task 3: Task 3/);
  assert.doesNotMatch(detail, /Task 1/);
  await assert.rejects(inspect(2), /Task 2 does not exist/);
});

test("inspect_tasks shows a note instead of failing when git fails", async () => {
  const board = { id: "board", file: "board", tasks: [task(1)] };
  const detail = await taskTool(".", board, { name: "inspect_tasks", params: { id: 1 } });
  assert.match(detail, /Note: The server could not read the changes: /);
  assert.match(detail, /Task 1: Task 1/);
});

test("inspection shows the latest subagent text and worktree metadata without the conversation or a patch", () => {
  const detail = describeTask(task(3), {
    ...emptyChatState,
    messages: [
      { role: "user", content: "Earlier question", timestamp: 1 },
      { role: "assistant", content: [{ type: "text", text: "Earlier answer" }], timestamp: 2, stopReason: "stop" },
      { role: "assistant", content: [{ type: "text", text: "Latest answer" }], timestamp: 3, stopReason: "stop" },
    ],
  }, undefined, { files: ["src/b.ts"], outside: ["src/b.ts"] });
  assert.match(detail, /Branch: pi-ui\/x\/task-3\nBase commit: abc/);
  assert.match(detail, /Changed files: src\/b.ts\nChanged files outside the owned files: src\/b.ts/);
  assert.match(detail, /Latest assistant text:\nLatest answer/);
  assert.doesNotMatch(detail, /Earlier|Diff since/);
});

test("close_task requires an explicit outcome and only finishes tasks in review", async () => {
  const running = plain(1);
  running.status = "running";
  const board = { id: "board", file: "board", tasks: [running, plain(3)] };
  const close = (id: number, outcome: "finish" | "cancel") => taskTool(".", board, { name: "close_task", params: { id, outcome } });
  // @ts-expect-error A malformed RPC request must never cancel the task by default.
  await assert.rejects(close(1), /outcome/);
  await assert.rejects(close(1, "finish"), /Only a task in review can finish/);
  assert.equal(running.status, "running");
  assert.equal(await close(1, "cancel"), "Task 1 is cancelled.");
  assert.equal(await close(3, "finish"), "Task 3 is done.");
  await assert.rejects(close(3, "cancel"), /already done/);
});

test("finish blocks new prompts during Git checks and releases the task when a check fails", async () => {
  const reviewed = task(1);
  reviewed.worktree!.dir = import.meta.filename; // Not a directory. The branch check must fail without changing a repo.
  const board = { id: "board", file: "board", tasks: [reviewed] };
  const closing = taskTool(".", board, { name: "close_task", params: { id: 1, outcome: "finish" } });
  assert.throws(() => checkTaskPrompt(reviewed), /is closing/);
  await assert.rejects(taskTool(".", board, { name: "message_task", params: { id: 1, text: "More", mode: "steer" } }), /is closing/);
  assert.deepEqual(reviewed.additions, []);
  await assert.rejects(closing, /not in a git repository/);
  assert.equal(reviewed.status, "review");
  assert.doesNotThrow(() => checkTaskPrompt(reviewed));
});

test("finish refuses a submitted prompt before acknowledgment, before agent_start, and during its run", async (t) => {
  const reviewed = { ...plain(1), file: "reviewed" };
  const board = { id: "board", file: "board", tasks: [reviewed] };
  const session = { pendingPrompts: 1, awaitingRun: false, state: { running: false } } as Session;
  sessions.set(reviewed.file, session);
  t.after(() => { sessions.delete(reviewed.file); });
  const finish = () => taskTool(".", board, { name: "close_task", params: { id: 1, outcome: "finish" } });
  await assert.rejects(finish(), /prompt or run in progress/);
  session.pendingPrompts = 0;
  session.awaitingRun = true;
  await assert.rejects(finish(), /prompt or run in progress/);
  session.awaitingRun = false;
  session.state.running = true;
  await assert.rejects(finish(), /prompt or run in progress/);
  assert.equal(reviewed.status, "review");
});

test("the task update has the branch and the changed files", () => {
  const text = updateText(task(1), { files: ["src/a.ts"], outside: [] });
  assert.ok(text.startsWith(`Task 1 "Task 1" is now in review.`));
  assert.ok(text.includes("Branch: pi-ui/x/task-1"));
  assert.ok(text.includes("Changed files: src/a.ts"));
  assert.ok(!text.includes("Tasks that still run"));
});

test("the running text lists the tasks that still run", () => {
  assert.equal(runningText([plain(2), plain(3)]), "Tasks that still run: 2. Task 2, 3. Task 3");
  assert.equal(runningText([]), undefined);
});

test("the task update of a task without a worktree has no branch and no changed files", () => {
  const text = updateText({ ...plain(2), pendingResult: { answer: "Done." } });
  assert.equal(text, `Task 2 "Task 2" is now in review.\n\nLast answer of the subagent:\n\nDone.`);
  assert.ok(!text.includes("Branch:"));
  assert.ok(!text.includes("hanged files"));
});

test("a persisted pending update retains the full answer and the direct-message flag of that run", () => {
  const long = "x".repeat(5000);
  const answer = lastAnswer([{ role: "assistant", content: [{ type: "text", text: long }], timestamp: 10, stopReason: "stop" }]);
  const task = { ...plain(2), pending: true, direct: false, pendingResult: { answer, direct: true } };
  const text = updateText(JSON.parse(JSON.stringify(task)));
  assert.match(text, /sent messages to this subagent directly/);
  assert.ok(text.endsWith(`\n\n${long}`));
});
