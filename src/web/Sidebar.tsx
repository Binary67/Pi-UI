import {
  Bot,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Layers,
  LayersPlus,
  LayoutDashboard,
  Pi,
  Puzzle,
  Settings as SettingsIcon,
  SquarePen,
  Workflow,
  X,
} from "lucide-react";
import { Fragment, useRef, useState } from "react";
import type {
  ClientMessage,
  Project,
  RecentLimit,
  SessionStatus,
  SessionSummary,
  TaskSummary,
  Workspace,
} from "../shared/protocol.ts";
import { Menu } from "./Menu.tsx";
import { Remote } from "./Remote.tsx";
import { sidebarSessions } from "./sidebarSessions.ts";

export function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

function titleClass(status: SessionStatus | undefined): string {
  return status === "running" ? "session-title shimmer" : status ? "session-title" : "session-title cold";
}

type SidebarProps = {
  /** True when the sidebar shows as a drawer over the page, on a narrow screen. */
  drawer: boolean;
  remoteUrl: string | null;
  projects: Project[];
  workspaces: Workspace[];
  /** The tasks of each orchestrator, by the session file of the orchestrator. */
  tasks: Record<string, TaskSummary[]>;
  statuses: Record<string, SessionStatus>;
  /** The number of recent conversations that each project shows. */
  recentLimit: RecentLimit;
  /** The paths of the projects that show their sessions. */
  expanded: Set<string>;
  /** The session files of the orchestrators that show their task sessions. */
  unfolded: Set<string>;
  /** The session that the page shows. */
  sessionFile: string | undefined;
  sessionCwd: string | undefined;
  send: (message: ClientMessage) => void;
  onDashboard: () => void;
  onSettings: () => void;
  /** Show the start screen. The project of the folder that the user picks goes into `workspace`. */
  onPick: (workspace?: string) => void;
  onStart: (path: string, file?: string) => void;
  onStartOrchestrator: (path: string) => void;
  onOpenSession: (path: string, file: string) => void;
  onToggleProject: (path: string) => void;
  onToggleOrchestrator: (file: string) => void;
  onRemoveProject: (project: Project) => void;
  onRemoveOrchestrator: (file: string) => void;
};

export function Sidebar({
  drawer,
  remoteUrl,
  projects,
  workspaces,
  tasks,
  statuses,
  recentLimit,
  expanded,
  unfolded,
  sessionFile,
  sessionCwd,
  send,
  onDashboard,
  onSettings,
  onPick,
  onStart,
  onStartOrchestrator,
  onOpenSession,
  onToggleProject,
  onToggleOrchestrator,
  onRemoveProject,
  onRemoveOrchestrator,
}: SidebarProps) {
  /**
   * The path of the project or the id of the workspace whose name the user edits. An empty string for the name of a
   * new workspace.
   */
  const [editing, setEditing] = useState<string | null>(null);
  // Set by Escape, so that the blur of the closing input does not commit.
  const cancelled = useRef(false);
  /** The ids of the workspaces that show their projects. All workspaces start folded. */
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const [showAll, setShowAll] = useState<Set<string>>(new Set());

  function edit(key: string) {
    cancelled.current = false;
    setEditing(key);
  }

  function openWorkspace(id: string, open: boolean) {
    setOpened((current) => {
      const next = new Set(current);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  /** The input of a name. Enter or a blur commits the trimmed name when it changed. Escape cancels. */
  function nameInput(value: string, commit: (name: string) => void, placeholder?: string) {
    return (
      <input
        className="project-name-input"
        defaultValue={value}
        placeholder={placeholder}
        autoFocus
        onFocus={(event) => event.currentTarget.select()}
        onBlur={(event) => {
          setEditing(null);
          const name = event.currentTarget.value.trim();
          if (!cancelled.current && name !== value) commit(name);
        }}
        onKeyDown={(event) => {
          // Esc only cancels the edit. It does not stop the run.
          if (event.key === "Escape") {
            cancelled.current = true;
            event.preventDefault();
          }
          if (event.key === "Enter" || event.key === "Escape") event.currentTarget.blur();
        }}
      />
    );
  }

  /** The row of a session in the sidebar, for a normal session and for a task session of an orchestrator. */
  function sessionRow(project: Project, item: SessionSummary) {
    const status = statuses[item.file];
    // The X of a task session is hidden while its task is running or in review.
    const activeTask = Object.values(tasks).some((list) =>
      list.some((task) => task.file === item.file && (task.status === "running" || task.status === "review")),
    );
    return (
      <li key={item.file} className={item.file === sessionFile ? "session-row active" : "session-row"}>
        <button className="session-open" onClick={() => onOpenSession(project.path, item.file)} title={item.title}>
          <span className={titleClass(status)}>{item.title}</span>
        </button>
        <span className="session-status">
          {status !== "running" && (
            <>
              {!activeTask && (
                <button
                  className="row-action"
                  onClick={() => send({ type: "remove_session", file: item.file })}
                  title="Remove session"
                >
                  <X size={14} />
                </button>
              )}
              {item.unread && <span className="unread-dot" />}
            </>
          )}
        </span>
      </li>
    );
  }

  /** The section of a project: its row, and its sessions while it is expanded. */
  function projectSection(project: Project) {
    const conversations = expanded.has(project.path) ? sidebarSessions(project, tasks) : [];
    const all = showAll.has(project.path);
    // One hidden session takes the same space as the button, so the list folds only when it hides two or more.
    const foldable = conversations.length > recentLimit + 1;
    // An open folder shows that the project shows its sessions.
    const folder = expanded.has(project.path) ? (
      <FolderOpen size={14} className="project-icon" />
    ) : (
      <Folder size={14} className="project-icon" />
    );
    return (
      <section key={project.path} className="project">
        <div className="project-row">
          {editing === project.path ? (
            <div className="project-toggle">
              {folder}
              {nameInput(project.name ?? folderName(project.path), (name) =>
                send({ type: "rename_project", path: project.path, name }),
              )}
            </div>
          ) : (
            // The title is on the toggle, so that the path does not show over the list of the move menu.
            <button className="project-toggle" onClick={() => onToggleProject(project.path)} title={project.path}>
              {folder}
              <span className="project-name" onDoubleClick={() => edit(project.path)}>
                {project.name ?? folderName(project.path)}
              </span>
            </button>
          )}
          {editing !== project.path && (
            <>
              {workspaces.length > 0 && (
                <Menu
                  className="move-menu"
                  icon={<FolderInput size={14} />}
                  title="Move to workspace"
                  items={[
                    { key: "", label: "No workspace" },
                    ...workspaces.map((item) => ({ key: item.id, label: item.name, group: "Workspaces" })),
                  ]}
                  selected={project.workspace ?? ""}
                  disabled={false}
                  onSelect={(key) => send({ type: "move_project", path: project.path, workspace: key || undefined })}
                />
              )}
              {project.path !== sessionCwd &&
                !project.sessions.some((item) => statuses[item.file] === "running") &&
                !project.orchestrators.some((item) => statuses[item.file] === "running") && (
                  <button className="row-action" onClick={() => onRemoveProject(project)} title="Remove project">
                    <X size={14} />
                  </button>
                )}
              <Menu
                className="new-session"
                icon={<SquarePen size={14} />}
                title="New session"
                items={[
                  { key: "single", label: "Single agent" },
                  { key: "multi", label: "Multi-agent" },
                ]}
                selected=""
                disabled={false}
                onSelect={(key) => (key === "multi" ? onStartOrchestrator : onStart)(project.path)}
              />
            </>
          )}
        </div>
        {expanded.has(project.path) && (
          <ul className="sessions">
            {(all || !foldable ? conversations : conversations.slice(0, recentLimit)).map((item) => {
              const { children } = item;
              if (!children) return sessionRow(project, item);
              // The orchestrator also shows its children while the page shows one of them.
              const open = unfolded.has(item.file) || children.some((child) => child.file === sessionFile);
              return (
                <Fragment key={item.file}>
                  <li className={item.file === sessionFile ? "session-row active" : "session-row"}>
                    {children.length > 0 ? (
                      <button
                        className="session-toggle"
                        onClick={() => onToggleOrchestrator(item.file)}
                        title={open ? "Fold tasks" : "Unfold tasks"}
                      >
                        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      </button>
                    ) : (
                      <span className="session-toggle" />
                    )}
                    <button
                      className="session-open"
                      onClick={() => onOpenSession(project.path, item.file)}
                      title={item.title}
                    >
                      <Workflow size={14} className="session-icon" />
                      <span className={titleClass(statuses[item.file])}>{item.title}</span>
                    </button>
                    <span className="session-status">
                      {statuses[item.file] !== "running" && (
                        <>
                          <button
                            className="row-action"
                            onClick={() => onRemoveOrchestrator(item.file)}
                            title="Remove multi-agent session"
                          >
                            <X size={14} />
                          </button>
                          {item.unread && <span className="unread-dot" />}
                        </>
                      )}
                    </span>
                  </li>
                  {open && children.length > 0 && (
                    <li className="session-group">
                      <ul className="sessions">{children.map((child) => sessionRow(project, child))}</ul>
                    </li>
                  )}
                </Fragment>
              );
            })}
            {foldable && (
              <li>
                <button
                  className="session-more"
                  aria-expanded={all}
                  onClick={() => setShowAll((current) => {
                    const next = new Set(current);
                    if (next.has(project.path)) next.delete(project.path);
                    else next.add(project.path);
                    return next;
                  })}
                >
                  {all ? "Show less" : `Show ${conversations.length - recentLimit} more`}
                </button>
              </li>
            )}
          </ul>
        )}
      </section>
    );
  }

  return (
    <aside className={drawer ? "sidebar open" : "sidebar"}>
      <div className="sidebar-body">
        <div className="brand">
          <span className="brand-mark">
            <Pi size={16} />
          </span>
          Pi
        </div>
        <Remote url={remoteUrl} />
        <button className="nav-item" disabled>
          <Puzzle size={16} />
          Plugins
          <span className="soon">Soon</span>
        </button>
        <button className="nav-item" disabled>
          <Bot size={16} />
          Bots
          <span className="soon">Soon</span>
        </button>
        <button className="nav-item" onClick={onDashboard}>
          <LayoutDashboard size={16} />
          Dashboard
        </button>
        <div className="sidebar-heading">
          <span className="project-name">Projects</span>
          <button className="row-action" onClick={() => edit("")} title="New workspace">
            <LayersPlus size={14} />
          </button>
          <button className="row-action" onClick={() => onPick()} title="Add project">
            <FolderPlus size={14} />
          </button>
        </div>
        {editing === "" && (
          <section className="workspace">
            <div className="project-row workspace-row">
              <div className="project-toggle">
                <Layers size={14} />
                {nameInput("", (name) => send({ type: "create_workspace", name }), "Workspace name")}
              </div>
            </div>
          </section>
        )}
        {workspaces.map((workspace) => {
          const members = projects.filter((project) => project.workspace === workspace.id);
          const open = opened.has(workspace.id);
          return (
            // A box around the header and the projects of the workspace.
            <section key={workspace.id} className="workspace">
              <div className="project-row workspace-row">
                {editing === workspace.id ? (
                  <div className="project-toggle">
                    <Layers size={14} />
                    {nameInput(workspace.name, (name) => {
                      if (name) send({ type: "rename_workspace", id: workspace.id, name });
                    })}
                  </div>
                ) : (
                  <>
                    <button
                      className="project-toggle"
                      onClick={() => openWorkspace(workspace.id, !open)}
                      aria-expanded={open}
                    >
                      <Layers size={14} />
                      <span className="project-name" onDoubleClick={() => edit(workspace.id)}>
                        {workspace.name}
                      </span>
                      <span className="workspace-count">{members.length}</span>
                    </button>
                    <button
                      className="row-action"
                      onClick={() => send({ type: "remove_workspace", id: workspace.id })}
                      title="Remove workspace"
                    >
                      <X size={14} />
                    </button>
                    <button
                      className="row-action"
                      onClick={() => {
                        openWorkspace(workspace.id, true);
                        onPick(workspace.id);
                      }}
                      title="Add project"
                    >
                      <FolderPlus size={14} />
                    </button>
                    <button
                      className="row-action workspace-chevron"
                      onClick={() => openWorkspace(workspace.id, !open)}
                      title={open ? "Fold workspace" : "Unfold workspace"}
                    >
                      {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    </button>
                  </>
                )}
              </div>
              {open && (
                <div className="workspace-projects">
                  {members.length > 0 ? members.map(projectSection) : <p className="workspace-empty">No projects</p>}
                </div>
              )}
            </section>
          );
        })}
        {projects.filter((project) => !project.workspace).map(projectSection)}
      </div>
      <button className="nav-item" onClick={onSettings}>
        <SettingsIcon size={16} />
        Settings
      </button>
    </aside>
  );
}
