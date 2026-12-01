import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Project, TaskSummary, Workspace } from "../shared/protocol.ts";
import { listSessions } from "./session-files.ts";
import { isActive } from "./tasks.ts";

const FILE = join(homedir(), ".pi-ui", "projects.json");

/**
 * A task of an orchestrator: its prompt, and where its subagent works. A task with a worktree works in its own git
 * worktree. A task without one works in the project folder. `additions` are the instructions that the orchestrator sent
 * to the subagent.
 */
export type Task = Omit<TaskSummary, "activity"> & {
  /** The task, as free text. */
  prompt: string;
  /** The owned files. Empty when the task gives none. */
  files: string[];
  /** The shared contract of the tasks that started together. */
  contract?: string;
  /** The shell command that prepares the worktree. Only a task with a worktree has it. */
  setup?: string;
  additions: string[];
  /** The worktree folder, its branch, and the commit that the branch starts from. Absent when the subagent works in the project folder. */
  worktree?: { dir: string; branch: string; base: string };
  /** When the last run of the task started. */
  started?: number;
  /** True when the user sent a message to the subagent after the last task update. */
  direct?: boolean;
  /** True while the task update of the last run is not delivered to the orchestrator. */
  pending?: boolean;
  /** Snapshot of the run whose update is pending; a later run collects its own direct messages. */
  pendingResult?: { answer?: string; direct?: boolean };
};

/** An orchestrator session, and its tasks in start order. `id` names its worktrees and branches. */
export type Orchestrator = { id: string; file: string; created?: number; tasks: Task[] };

/**
 * A project folder, its display name, the session files that the UI keeps for it, its orchestrators in start order, and
 * the files with a run that ended unseen. Each orchestrator solves one problem. A project without `name` shows its folder name.
 * `workspace` is the id of the workspace of the project.
 */
type StoredProject = {
  path: string;
  name?: string;
  workspace?: string;
  sessions: string[];
  unread: string[];
  orchestrators: Orchestrator[];
};

let projects: StoredProject[] = [];
let workspaces: Workspace[] = [];

export function loadProjects(): void {
  try {
    const data = JSON.parse(readFileSync(FILE, "utf8"));
    const loaded: StoredProject[] = data.projects;
    // The Pi processes of the last server run have stopped. A task that was running then waits for review.
    for (const task of loaded.flatMap((project) => project.orchestrators.flatMap((item) => item.tasks))) {
      if (task.status === "running") Object.assign(task, { status: "review", note: "Interrupted by a server restart.", pending: true, pendingResult: undefined });
    }
    projects = loaded;
    // The file has no workspaces until its first save after the first workspace.
    workspaces = data.workspaces ?? [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

// Synchronous writes, so two quick changes cannot interleave in the file. The rename is atomic: a crash cannot leave a
// broken file.
function save(): void {
  mkdirSync(dirname(FILE), { recursive: true });
  const temporary = `${FILE}.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ projects, workspaces }, null, 2)}\n`);
  renameSync(temporary, FILE);
}

/** Add the project folder `path`. Returns true when it was not a project yet. */
export function addProject(path: string): boolean {
  if (projects.some((project) => project.path === path)) return false;
  projects = [...projects, { path, sessions: [], unread: [], orchestrators: [] }];
  save();
  return true;
}

export function removeProject(path: string): void {
  projects = projects.filter((project) => project.path !== path);
  save();
}

/** Set the display name of the project in `path`. An empty name resets it to the folder name. */
export function renameProject(path: string, name: string): void {
  const project = projects.find((item) => item.path === path);
  if (!project) return;
  const trimmed = name.trim();
  if (trimmed) project.name = trimmed;
  else delete project.name;
  save();
}

/**
 * Put the project in `path` into `workspace`, or out of its workspace when `workspace` is undefined. Returns true when
 * the project moved.
 */
export function moveProject(path: string, workspace: string | undefined): boolean {
  const project = projects.find((item) => item.path === path);
  if (!project || project.workspace === workspace) return false;
  if (workspace !== undefined && !workspaces.some((item) => item.id === workspace)) return false;
  project.workspace = workspace;
  save();
  return true;
}

/** The workspaces, in creation order. */
export function listWorkspaces(): Workspace[] {
  return workspaces;
}

/** Add a workspace with the trimmed `name`. An empty name adds nothing. */
export function createWorkspace(name: string): void {
  const trimmed = name.trim();
  if (!trimmed) return;
  workspaces = [...workspaces, { id: randomUUID().slice(0, 8), name: trimmed }];
  save();
}

/** Set the name of the workspace `id`. An empty name changes nothing. */
export function renameWorkspace(id: string, name: string): void {
  const workspace = workspaces.find((item) => item.id === id);
  const trimmed = name.trim();
  if (!workspace || !trimmed) return;
  workspace.name = trimmed;
  save();
}

/** Remove the workspace `id`. Its projects stay, without a workspace. */
export function removeWorkspace(id: string): void {
  workspaces = workspaces.filter((item) => item.id !== id);
  for (const project of projects) if (project.workspace === id) delete project.workspace;
  save();
}

export function keepSession(path: string, file: string): void {
  const project = projects.find((item) => item.path === path);
  if (!project || project.sessions.includes(file)) return;
  project.sessions.push(file);
  save();
}

/** True when the UI keeps the session in `file`, as a session or as an orchestrator of a project. */
export function isKept(file: string): boolean {
  return projects.some(
    (project) => project.sessions.includes(file) || project.orchestrators.some((item) => item.file === file),
  );
}

/** The paths of all projects. */
export function projectPaths(): string[] {
  return projects.map((project) => project.path);
}

/** The orchestrators of the project in `path`. */
export function getOrchestrators(path: string): Orchestrator[] {
  return projects.find((project) => project.path === path)?.orchestrators ?? [];
}

// Closing tasks keep their files until their processes actually stop, even after removal from the sidebar.
export const closingTasks = new Map<Task, string>();

export function activeProjectTasks(path: string): Task[] {
  const active = getOrchestrators(path).flatMap(({ tasks }) => tasks.filter(isActive));
  for (const [task, project] of closingTasks) if (project === path) active.push(task);
  return active;
}

/** The orchestrator in `file`, and its project path. The server changes its tasks in place, then calls `saveTasks`. */
export function findOrchestrator(file: string): { path: string; orchestrator: Orchestrator } | undefined {
  for (const { path, orchestrators } of projects) {
    const orchestrator = orchestrators.find((item) => item.file === file);
    if (orchestrator) return { path, orchestrator };
  }
  return undefined;
}

/** Add the new session in `file` as an orchestrator of the project in `path`. */
export function addOrchestrator(path: string, file: string): void {
  const project = projects.find((item) => item.path === path);
  if (!project) return;
  project.orchestrators.push({ id: randomUUID().slice(0, 8), file, created: Date.now(), tasks: [] });
  save();
}

/** Remove the orchestrator in `file`, with the sessions of its tasks. Returns it, with its project path. */
export function removeOrchestrator(file: string): { path: string; orchestrator: Orchestrator } | undefined {
  const found = findOrchestrator(file);
  const project = found && projects.find((item) => item.path === found.path);
  if (!found || !project) return undefined;
  const { orchestrator } = found;
  const files = new Set([orchestrator.file, ...orchestrator.tasks.flatMap((task) => task.file ?? [])]);
  Object.assign(project, {
    orchestrators: project.orchestrators.filter((item) => item !== orchestrator),
    sessions: project.sessions.filter((item) => !files.has(item)),
    unread: project.unread.filter((item) => !files.has(item)),
  });
  save();
  return found;
}

/** The project path and the task of the subagent session in `file`. */
export function findTask(file: string): { path: string; task: Task } | undefined {
  for (const { path, orchestrators } of projects) {
    const task = orchestrators.flatMap((orchestrator) => orchestrator.tasks).find((item) => item.file === file);
    if (task) return { path, task };
  }
  return undefined;
}

/** The tasks of each orchestrator, by its session file. */
export function allTasks(): [string, Task[]][] {
  return projects.flatMap(({ orchestrators }) =>
    orchestrators.map(({ file, tasks }): [string, Task[]] => [file, tasks]),
  );
}

/** Save the tasks after the server changed them. */
export function saveTasks(): void {
  save();
}

export function removeSession(file: string): void {
  projects = projects.map((project) => ({
    ...project,
    sessions: project.sessions.filter((item) => item !== file),
    unread: project.unread.filter((item) => item !== file),
  }));
  save();
}

/** Mark the session in `file` as unread: its run ended while no page showed it. */
export function markUnread(path: string, file: string): void {
  const project = projects.find((item) => item.path === path);
  if (!project || project.unread.includes(file)) return;
  project.unread.push(file);
  save();
}

/** Mark the session in `file` as read. Returns true when it was unread. */
export function markRead(file: string): boolean {
  if (!projects.some((project) => project.unread.includes(file))) return false;
  projects = projects.map((project) => ({ ...project, unread: project.unread.filter((item) => item !== file) }));
  save();
  return true;
}

/** Projects with their kept sessions, newest session first. Titles come from Pi's session files. */
export async function listProjects(): Promise<Project[]> {
  return Promise.all(
    projects.map(async ({ path, name, workspace, sessions, unread, orchestrators }) => {
      const listed = await listSessions(orchestrators.map(({ file }) => file));
      const byFile = new Map(listed.map((info) => [info.path, info]));
      return {
        path,
        name,
        workspace,
        sessions: (await listSessions(sessions)).map((info) => ({
          file: info.path,
          title: info.title,
          modified: info.modified,
          unread: unread.includes(info.path),
        })),
        // Pi saves the session file of an orchestrator only after its first message.
        orchestrators: orchestrators.toReversed().map(({ file, created }) => {
          const info = byFile.get(file);
          return {
            file,
            title: info?.title ?? "New multi-agent session",
            modified: info?.modified ?? created ?? 0,
            unread: unread.includes(file),
          };
        }),
      };
    }),
  );
}
