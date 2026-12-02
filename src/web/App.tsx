import { ArrowDown, ArrowLeft, CornerLeftUp, Folder, ListTodo, Menu, SquarePen, Workflow } from "lucide-react";
import { type ChangeEvent, type FormEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { AgentMessage, AssistantMessage } from "../shared/chat-state.ts";
import type { Project, PromptImage, SessionSnapshot, TaskSummary, UsageDay } from "../shared/protocol.ts";
import { Composer, TOUCH, scrollToBottom } from "./Composer.tsx";
import { createDraft } from "./composerDraft.ts";
import { Dashboard } from "./Dashboard.tsx";
import { groupTurns, lastTurnStart, type Turn } from "./groupTurns.ts";
import {
  Banner,
  MessageView,
  type MessageViewProps,
  Skeleton,
  Steps,
  type ToolResults,
  WorkGroup,
  Working,
} from "./Message.tsx";
import { SessionFooter } from "./SessionFooter.tsx";
import { Settings } from "./Settings.tsx";
import { folderName, Sidebar } from "./Sidebar.tsx";
import { describeWork } from "./steps.ts";
import { TaskBoard } from "./TaskBoard.tsx";
import { useServerConnection, VIEW_KEY } from "./useServerConnection.ts";

/** Distance in pixels from the page bottom that still counts as "at the bottom". */
const BOTTOM_SLACK = 80;
const NO_TASKS: TaskSummary[] = [];
function greeting(): string {
  const hour = new Date().getHours();
  return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

function isAtBottom(): boolean {
  const root = document.documentElement;
  return root.scrollHeight - root.scrollTop - root.clientHeight < BOTTOM_SLACK;
}

export function App() {
  const [draft] = useState(createDraft);
  const [cwd, setCwd] = useState("");
  /** The paths of the projects that show their sessions. All projects start collapsed. */
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  /** The session files of the orchestrators that show their task sessions. All orchestrators start folded. */
  const [unfolded, setUnfolded] = useState<Set<string>>(new Set());
  /** True when the sidebar shows as a drawer over the page, on a narrow screen. */
  const [drawer, setDrawer] = useState(false);
  /** True when the task board shows as a drawer, on a medium or narrow screen. */
  const [board, setBoard] = useState(false);
  const [session, setSession] = useState<SessionSnapshot | null>(null);
  /** The start screen shows to choose a folder for a new session. */
  const [picking, setPicking] = useState(false);
  /** The id of the workspace that gets the project of the folder that the user picks. Undefined for no workspace. */
  const [target, setTarget] = useState<string>();
  /** The settings page or the dashboard shows. It replaces the chat and the start screen. */
  const [page, setPage] = useState<"settings" | "dashboard" | null>(null);
  /** The usage of the last 30 days. Null while the page waits for the server. */
  const [usage, setUsage] = useState<UsageDay[] | null>(null);
  // A saved session opens at once. The skeleton shows until it opens, so the welcome screen does not flash.
  const [loading, setLoading] = useState(() => sessionStorage.getItem(VIEW_KEY) !== null);
  const [errors, setErrors] = useState<string[]>([]);
  const [atBottom, setAtBottom] = useState(true);
  const running = session?.state.running ?? false;
  const showChat = session && !picking && page === null && !loading;

  const { send, connected, remoteUrl, listing, projects, workspaces, statuses, branchBlocks, tasks, branchState, subagent, favourites, recentLimit } =
    useServerConnection({ draft, setSession, setLoading, setErrors, setPicking, setCwd, setUsage });

  useEffect(() => {
    const onScroll = () => setAtBottom(isAtBottom());
    window.addEventListener("scroll", onScroll);
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // Esc stops the run, as in the TUI. A menu that closes on Esc handles the key first and prevents the default.
  const runningFile = running ? session?.file : undefined;
  useEffect(() => {
    if (!runningFile) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      // Esc that only cancels an IME composition does not stop the run.
      if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing) send({ type: "abort", file: runningFile });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [runningFile]);

  // A newly opened session shows at its bottom. A live session sends no `starting` message, so the old position would stay.
  const sessionFile = session?.file;
  useLayoutEffect(() => {
    scrollToBottom("instant");
    setAtBottom(true);
  }, [sessionFile]);

  // Follow new content only when the reader is already at the bottom. The scroll comes before the paint, so the new
  // content does not show first at the old position. It comes after the composer height, which changes the page height.
  useLayoutEffect(() => {
    if (atBottom) scrollToBottom("instant");
  }, [session, errors, atBottom]);

  function start(path: string, file?: string, workspace?: string) {
    setErrors([]);
    setPage(null);
    setDrawer(false);
    send({ type: "start", cwd: path.trim(), file, workspace });
  }

  /**
   * Show the empty orchestrator of the project in `path`, or a new one when it has none. The other orchestrators of
   * the project stay.
   */
  function startOrchestrator(path: string) {
    setErrors([]);
    setPage(null);
    setDrawer(false);
    setBoard(false);
    send({ type: "orchestrator", cwd: path.trim() });
  }

  /**
   * True when the orchestrators in `files` have no running task and no task in review, or the user agrees to lose their
   * work.
   */
  function confirmDrop(files: string[]): boolean {
    const active = files.some((file) =>
      (tasks[file] ?? []).some((task) => task.status === "running" || task.status === "review"),
    );
    return (
      !active ||
      confirm("Tasks of the orchestrator are still running or in review. Their unfinished work will be lost. Continue?")
    );
  }

  /** Remove the orchestrator in `file`. It and the sessions of its tasks leave the sidebar. */
  function removeOrchestrator(file: string) {
    if (confirmDrop([file])) send({ type: "remove_session", file });
  }

  function removeProject(project: Project) {
    if (!confirmDrop(project.orchestrators.map((item) => item.file))) return;
    send({ type: "remove_project", path: project.path });
  }

  /** Show the session in `file`, or go back to it when the page already shows it. */
  function openSession(path: string, file: string) {
    setBoard(false);
    if (file !== session?.file) return start(path, file);
    setPicking(false);
    setPage(null);
    setDrawer(false);
  }

  /** Show the start screen. The project of the folder that the user picks goes into `workspace`. */
  function pick(workspace?: string) {
    setTarget(workspace);
    setCwd("");
    setPicking(true);
    setPage(null);
    setDrawer(false);
    send({ type: "list_folders", path: "" });
  }

  function openSettings() {
    setPage("settings");
    setPicking(false);
    setDrawer(false);
    setBoard(false);
  }

  function openDashboard() {
    setPage("dashboard");
    setUsage(null);
    setPicking(false);
    setDrawer(false);
    setBoard(false);
    send({ type: "get_usage" });
  }

  function toggleProject(path: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  }

  function toggleOrchestrator(file: string) {
    setUnfolded((current) => {
      const next = new Set(current);
      if (!next.delete(file)) next.add(file);
      return next;
    });
  }

  function browse(path: string) {
    setCwd(path);
    send({ type: "list_folders", path });
  }

  function onPathChange(event: ChangeEvent<HTMLInputElement>) {
    const path = event.target.value;
    setCwd(path);
    if (path.trim()) send({ type: "list_folders", path });
  }

  // The requests of the page that shows go out again when the socket opens again. The folder listing for an empty path
  // goes out when the socket opens.
  useEffect(() => {
    if (!connected) return;
    if (page === "dashboard") send({ type: "get_usage" });
    if (picking && cwd.trim()) send({ type: "list_folders", path: cwd });
  }, [connected]);

  // The workspace counts only while the start screen shows for the pick. The start screen also shows without a session.
  const targetWorkspace = picking ? workspaces.find((item) => item.id === target) : undefined;

  function onStart(event: FormEvent) {
    event.preventDefault();
    start(cwd, undefined, targetWorkspace?.id);
  }

  // As with the TUI `/fork`, the text and images of the message replace the composer content.
  const fork = useCallback(
    (timestamp: number, forkText: string, forkImages: PromptImage[]) => {
      if (!sessionFile) return;
      const id = crypto.randomUUID();
      if (send({ type: "fork", id, file: sessionFile, timestamp })) draft.holdFork(id, forkText, forkImages);
      else setErrors((current) => [...current, "The fork request could not be sent."]);
    },
    [sessionFile],
  );

  const messages = session?.state.messages ?? [];
  const streaming = session?.state.streaming ?? null;
  const queued = session
    ? [
        ...session.state.steering.map((text) => ({ kind: "Steering", text })),
        ...session.state.followUp.map((text) => ({ kind: "Follow-up", text })),
      ]
    : [];
  // The streamed message belongs to the last turn. The turns before it depend only on `messages`, which changes only on
  // `message_end`. The first message of the last turn goes into the group, so the last finished turn has its successor.
  const tailStart = useMemo(() => lastTurnStart(messages), [messages]);
  const finished = useMemo(
    () => groupTurns(messages.slice(0, tailStart + 1), null, false).slice(0, -1),
    [messages, tailStart],
  );
  // One list, so a streamed message keeps its element when it completes.
  const tail = groupTurns(streaming ? [...messages.slice(tailStart), streaming] : messages.slice(tailStart), streaming, running).map(
    (turn) => ({ ...turn, start: turn.start + tailStart }),
  );
  // The messages array changes only on `message_end`, so the map stays the same while streaming.
  const sessionMessages = session?.state.messages;
  const results = useMemo(() => {
    const map: ToolResults = new Map();
    for (const message of sessionMessages ?? []) {
      if (message.role === "toolResult") map.set(message.toolCallId, message);
    }
    return map;
  }, [sessionMessages]);
  // The orchestrator that the page shows, or the orchestrator of the subagent session that the page shows.
  const orchestrator =
    session &&
    projects
      .find((project) => project.path === session.cwd)
      ?.orchestrators.find(
        (item) => item.file === session.file || tasks[item.file]?.some((task) => task.file === session.file),
      );
  const taskSession = session && Object.values(tasks).flat().find((task) => task.file === session.file);
  // The server rejects a fork of an orchestrator or a task session.
  const canFork = session && orchestrator?.file !== session.file && !taskSession;
  const orchestratorTasks = (orchestrator && tasks[orchestrator.file]) || NO_TASKS;
  /** The elements of the turns. `live` is the streamed message, which only the last turn has. */
  const renderTurns = (list: Turn[], live: AssistantMessage | null) => {
    const view = (message: AgentMessage, key: number, extra?: Pick<MessageViewProps, "part" | "children">) => (
      <MessageView
        key={key}
        message={message}
        results={results}
        running={running}
        streaming={message === live}
        taskStatus={
          message.role === "custom" && message.customType === "task_update"
            ? orchestratorTasks.find((task) => task.id === (message.details as { id: number }).id)?.status
            : undefined
        }
        onFork={canFork ? fork : undefined}
        {...extra}
      />
    );
    // The keys stay the item indexes, so the answer keeps its element when the turn collapses.
    const thread: ReactNode[] = [];
    for (const { start, messages: turn, work } of list) {
      if (!work) {
        thread.push(...turn.map((message, index) => view(message, start + index)));
      } else if (work.earlier && work.first === 1 && turn[0].role === "custom") {
        const children = <Steps messages={turn.slice(1)} results={results} running={running} streaming={live} />;
        thread.push(view(turn[0], start, { children }));
      } else {
        const { first, last, errors, duration, thinking } = work;
        // The steps of the group. With thinking, the answer is the last message, and only its thoughts show.
        const steps = turn.slice(first, thinking ? last + 1 : last);
        thread.push(
          ...turn.slice(0, first).map((message, index) => view(message, start + index)),
          <WorkGroup key={`work-${start}`} duration={duration} summary={describeWork(steps)} errors={errors}>
            <Steps
              messages={steps}
              results={results}
              running={running}
              streaming={live}
              answer={thinking}
            />
          </WorkGroup>,
          ...turn.slice(last).map((message, index) => {
            // The thinking of the answer shows in the group, so only its text shows here.
            const showText = index === 0 && thinking;
            return view(message, start + last + index, showText ? { part: "text" } : undefined);
          }),
        );
      }
    }
    return thread;
  };
  // The elements of the finished turns stay the same objects while streaming, so React skips them.
  const finishedThread = useMemo(
    () => renderTurns(finished, null),
    [finished, results, running, orchestratorTasks, canFork, fork],
  );
  const thread = [...finishedThread, ...renderTurns(tail, streaming)];

  // The task board shows with the orchestrator, and with the subagent sessions of its tasks.
  const showBoard = showChat && orchestrator;

  const branch = session && branchState?.file === session.file ? branchState.branch : null;
  const sessionProject = session && projects.find((item) => item.path === session.cwd);
  const branchBlock = taskSession ? "A task session cannot switch the branch." : session && (branchBlocks[session.file] ?? null);
  const closedTask = taskSession?.status === "done" || taskSession?.status === "cancelled" ? taskSession.status : undefined;

  return (
    <div className="app">
      <Sidebar
        drawer={drawer}
        remoteUrl={remoteUrl}
        projects={projects}
        workspaces={workspaces}
        tasks={tasks}
        statuses={statuses}
        recentLimit={recentLimit}
        expanded={expanded}
        unfolded={unfolded}
        sessionFile={session?.file}
        sessionCwd={session?.cwd}
        send={send}
        onDashboard={openDashboard}
        onSettings={openSettings}
        onPick={pick}
        onStart={start}
        onStartOrchestrator={startOrchestrator}
        onOpenSession={openSession}
        onToggleProject={toggleProject}
        onToggleOrchestrator={toggleOrchestrator}
        onRemoveProject={removeProject}
        onRemoveOrchestrator={removeOrchestrator}
      />
      {drawer && <div className="backdrop" onClick={() => setDrawer(false)} />}

      <div className="main">
        <header className="header">
          <button className="icon-button menu-button" onClick={() => setDrawer(true)} title="Open sidebar">
            <Menu size={18} />
          </button>
          {loading && page === null && <span className="skeleton skeleton-chip" />}
          {showChat && (
            <span className="chip" title={session.cwd}>
              <Folder size={14} />
              <span>{sessionProject?.name ?? folderName(session.cwd)}</span>
            </span>
          )}
          <div className="header-actions">
            {showBoard && (
              <button className="icon-button board-button" onClick={() => setBoard(true)} title="Show tasks">
                <ListTodo size={18} />
              </button>
            )}
            {showChat && orchestrator?.file === session.file && (
              <button className="icon-button" onClick={() => startOrchestrator(session.cwd)} title="New multi-agent session">
                <Workflow size={18} />
              </button>
            )}
            {showChat && (
              <button className="icon-button" onClick={() => start(session.cwd)} title="New session">
                <SquarePen size={18} />
              </button>
            )}
          </div>
        </header>

        {!connected && (
          <div className="column notice">
            <Banner>
              Not connected. Reconnecting… If the server is not running, run <code>npm run dev:server</code>.
            </Banner>
          </div>
        )}

        {page === "settings" ? (
          <Settings connected={connected} subagent={subagent} favourites={favourites} recentLimit={recentLimit} send={send} onBack={session ? () => setPage(null) : undefined} />
        ) : page === "dashboard" ? (
          <Dashboard days={usage} onBack={session ? () => setPage(null) : undefined} />
        ) : loading ? (
          <Skeleton />
        ) : showChat ? (
          <>
            <main className="thread">
              <div className="column">
                {thread}
                {running && !streaming?.content.length && !tail.at(-1)?.work && <Working />}
                {errors.map((error, index) => (
                  <Banner key={index} onClose={() => setErrors((current) => current.filter((_, i) => i !== index))}>
                    {error}
                  </Banner>
                ))}
              </div>
            </main>
            <div className="dock">
              <div className="column">
                {!atBottom && (
                  <button className="scroll-down" onClick={() => scrollToBottom("smooth")} title="Scroll to bottom">
                    <ArrowDown size={18} />
                  </button>
                )}
                {queued.length > 0 && (
                  <ul className="queue">
                    {queued.map((item, index) => (
                      <li key={index}>
                        <span className="queue-kind">{item.kind}</span>
                        <span className="queue-text">{item.text}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <Composer
                  key={session.file}
                  draft={draft}
                  connected={connected}
                  running={running}
                  sessionFile={session.file}
                  atBottom={atBottom}
                  closedTask={closedTask}
                  send={send}
                  onError={(message) => setErrors((current) => [...current, message])}
                />
                <SessionFooter
                  info={session.info}
                  disabled={running}
                  onSetModel={(model) =>
                    send({ type: "set_model", file: session.file, provider: model.provider, modelId: model.id })
                  }
                  favourites={favourites}
                  onFavourite={(key, favourite) => send({ type: "set_favourite", key, favourite })}
                  onSetThinkingLevel={(level) => send({ type: "set_thinking_level", file: session.file, level })}
                  branch={branch}
                  branchBlock={branchBlock}
                  onListBranches={() => send({ type: "list_branches", file: session.file })}
                  onSwitchBranch={(name, create) =>
                    send({ type: "switch_branch", file: session.file, branch: name, create })
                  }
                />
              </div>
            </div>
          </>
        ) : (
          <main className="welcome">
            <div className="welcome-inner">
              <h1>{greeting()}</h1>
              <p className="welcome-sub">
                {targetWorkspace
                  ? `Choose a project folder to add to ${targetWorkspace.name}.`
                  : "Choose a project folder to start a session."}
              </p>
              <form className="folder-card" onSubmit={onStart}>
                <Folder size={18} />
                <input
                  value={cwd}
                  onChange={onPathChange}
                  placeholder="~/Projects/my-app"
                  disabled={!connected}
                  autoFocus={!TOUCH}
                />
                <button type="submit" className="primary" disabled={!connected || !cwd.trim()}>
                  Start
                </button>
              </form>
              {errors.map((error, index) => (
                <Banner key={index} onClose={() => setErrors((current) => current.filter((_, i) => i !== index))}>
                  {error}
                </Banner>
              ))}
              {connected && listing && (
                <ul className="folders">
                  {listing.parent !== listing.path && (
                    <li>
                      <button onClick={() => browse(listing.parent)} title={listing.parent}>
                        <CornerLeftUp size={16} />
                        <span>..</span>
                      </button>
                    </li>
                  )}
                  {listing.folders.map((folder) => (
                    <li key={folder.path}>
                      <button onClick={() => browse(folder.path)} title={folder.path}>
                        <Folder size={16} />
                        <span>{folder.name}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {session && (
                <button className="link" onClick={() => setPicking(false)}>
                  <ArrowLeft size={14} />
                  Back to session
                </button>
              )}
            </div>
          </main>
        )}
      </div>

      {showBoard && (
        <TaskBoard
          tasks={orchestratorTasks}
          active={session.file}
          open={board}
          onOpen={(file) => openSession(session.cwd, file)}
          onClose={() => setBoard(false)}
          onOrchestrator={
            orchestrator.file === session.file ? undefined : () => openSession(session.cwd, orchestrator.file)
          }
        />
      )}
      {showBoard && board && <div className="board-backdrop" onClick={() => setBoard(false)} />}
    </div>
  );
}
