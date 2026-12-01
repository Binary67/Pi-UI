import type { Project, SessionSummary, TaskSummary } from "../shared/protocol.ts";

type SidebarSession = SessionSummary & { children?: SessionSummary[] };

/** Rank each conversation by its latest activity, including messages from its tasks. */
export function sidebarSessions(project: Project, tasks: Record<string, TaskSummary[]>): SidebarSession[] {
  const singles = new Map(project.sessions.map((item) => [item.file, item]));
  const groups = project.orchestrators.map((item): SidebarSession => {
    const children: SessionSummary[] = [];
    let modified = item.modified;
    for (const task of tasks[item.file] ?? []) {
      const child = task.file && singles.get(task.file);
      if (!child) continue;
      children.push(child);
      singles.delete(child.file);
      modified = Math.max(modified, child.modified);
    }
    return { ...item, modified, children };
  });
  return groups.concat(Array.from(singles.values())).sort((a, b) => b.modified - a.modified);
}
