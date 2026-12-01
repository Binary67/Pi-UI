import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionSummary, TaskSummary } from "../shared/protocol.ts";
import { sidebarSessions } from "./sidebarSessions.ts";

function session(file: string, modified: number): SessionSummary {
  return { file, title: file, unread: false, modified };
}

test("single and multi-agent conversations share one activity order; tasks stay in start order", () => {
  const project = {
    path: "project",
    sessions: [session("single", 8), session("first task", 6), session("second task", 9), session("older", 3)],
    orchestrators: [session("empty group", 5), session("group", 2)],
  };
  const tasks: TaskSummary[] = ["first task", undefined, "second task"].map((file, id) => ({
    id, file, title: "task", status: "running",
  }));
  const rows = sidebarSessions(project, { group: tasks });
  assert.deepEqual(rows.map((row) => row.file), ["group", "single", "empty group", "older"]);
  assert.deepEqual(rows[0].children?.map((child) => child.file), ["first task", "second task"]);
  assert.deepEqual(rows[2].children, []);
});
