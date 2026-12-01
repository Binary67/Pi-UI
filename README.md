# Pi UI

A personal web UI for the Pi coding agent already installed on your Mac. It runs
`pi --mode rpc` from `PATH`; it does not install or bundle another copy of Pi.
The RPC and session-file integration targets Pi 1.5.2.

## Dependencies

Use Node.js 22.19 or newer, with `pi` available in the terminal where you start
the backend. Pi keeps using its normal settings and credentials in
`~/.pi/agent` (or your configured agent directory).

```bash
npm ci
```

## Run

From this project directory, start the backend and the web UI together:

```bash
npm run dev
```

Ctrl+C stops both. To run them separately, use `npm run dev:server` and
`npm run dev:web` in separate terminals.

Open http://localhost:5173. The backend listens on `127.0.0.1:3001`.
Your terminal Pi continues to work normally; the UI starts separate processes
from the same installation. Pi upgrades may require updating this integration.

If a prompt is rejected or its delivery is uncertain after a disconnect, **Restore draft** recovers its text and
attachments alongside any newer edits. Check the chat before resending. Drafts stay in the open browser tab.

## Workspaces

A workspace groups projects in the sidebar, such as the repositories of one product. It changes only the sidebar.
The folders on disk do not move, and each project keeps its own sessions, multi-agent sessions, and branch.

- The layers button in the **Projects** heading creates a workspace. Type its name, then press Enter.
- The folder button of a workspace row opens the start screen. The project of the folder that you pick goes into the
  workspace.
- The move button of a project row puts the project into a workspace, or takes it out with **No workspace**. It shows
  only when a workspace exists.
- Double-click the name of a workspace to rename it.
- The **X** of a workspace row removes the workspace. Its projects stay in the sidebar, without a workspace.

Workspaces start folded. Projects without a workspace show below the workspaces. Pi-UI keeps the workspaces in
`~/.pi-ui/projects.json`.

## Multi-agent sessions

A multi-agent session solves one problem of a project with subagents. You talk to its orchestrator. The orchestrator
plans the work and gives tasks to subagents.

The new session button in a project row of the sidebar opens a menu. **Single agent** starts a session of that project.
**Multi-agent** opens the empty multi-agent session of the project when it has one (a multi-agent session without a
message). Otherwise it starts a new multi-agent session. For the next problem, start a new multi-agent session with a
fresh context.

The sidebar shows the five conversations with the most recent activity in each project. To show three, change
**Settings > Sidebar > Recent conversations**. **Show _n_ more** lists the
other conversations in that project. **Show less** restores the limit. A multi-agent session counts as one conversation.
Activity in any of its tasks counts toward its position in the list.

A multi-agent session has a workflow icon. Its row shows "New multi-agent session" until the first message gives it a title.
**New multi-agent session** in the header of a multi-agent session works the same way. So a project has at most 1
empty multi-agent session. The other multi-agent sessions stay.

The subagent sessions of a multi-agent session show as child rows under its row, in the start order of the tasks. They
do not show in the list of sessions. A multi-agent session with child rows has a chevron. The chevron folds and unfolds
the child rows, and a click on the title still opens the multi-agent session. Multi-agent sessions start folded. A
multi-agent session also shows its child rows while the page shows one of its task sessions. A child row works like a
session row, with its own **X**. The **X** of a child row is hidden while its task is running or in review. A
multi-agent session and the sessions of its tasks cannot be forked.

The **X** of a multi-agent session row removes the multi-agent session from the sidebar, with the sessions of its tasks.
When tasks are running or in review, the UI asks first, because their unfinished work is lost. The server cancels the
active tasks: their subagents stop, and the worktrees and branches of the tasks that have them are deleted. The session
files stay. The **X** is hidden while the orchestrator runs. When you remove a project, its multi-agent sessions are
removed in the same way.

1. You discuss the problem with the orchestrator. It can investigate directly or delegate, for example when independent
   questions can be answered in parallel. It verifies findings that affect important decisions. It delegates all file
   edits to subagents. Each task has a title and a free-text prompt.
2. The orchestrator decides for each task if it gets a git worktree. It uses a worktree when two or more tasks change
   project files at the same time, or when a change needs a review before it enters the project branch. It uses no
   worktree for a task that changes nothing, or when the project is not a git repository. A task without a worktree that
   changes files must be the only active task that changes files. The orchestrator does not merge a branch while it
   runs.
3. Each task prompt stands alone. It names the result and how to check it. Tasks share a contract only when they depend
   on the same interface or decision. A task that edits files while another task is active declares its owned paths.
   Only one active task across all orchestrators of the project may own a file. A verified research finding, for example,
   can start dependent work while the research task is still in review. A task that needs merged code waits for the merge.
   A task that needs to edit a file another task owns waits for that task to close.
4. Read-only research needs no approval. A read-only task's prompt says `Do not change files.` Before implementation,
   the orchestrator explains the goal, scope, intended changes, checks, and any setup command. It waits for your explicit
   approval. Subagents then work without asking you again. The orchestrator can split or reorder tasks and request
   corrections without new approval. If the scope or risk changes, it asks you before proceeding with that change.
5. A task with a worktree gets a new git worktree in `~/.pi-ui/worktrees/<orchestrator id>/task-<task id>` and a new
   branch from the last commit. The server runs the setup command of the plan in the worktree, such as `npm ci`, and
   then starts the subagent there. When a run ends, the server commits the changes on the task branch. The task goes
   to review. The orchestrator reads `git diff HEAD...<branch>` from the project folder (the changes of the branch
   since its merge base with the current branch), then sends corrections or merges the branch. After the merge, it
   calls `close_task` with outcome `finish`. The server stops the subagent and deletes the worktree and branch. With
   your approval, the orchestrator can use outcome `cancel` to discard an unmerged task. Removing the multi-agent
   session or project also deletes its task worktrees and branches. If cleanup fails,
   the task returns to review. The orchestrator can retry cleanup with outcome `cancel` after your approval.
6. A task without a worktree starts the subagent in the project folder. The server makes no commit and reads no diff.
   When a run ends, the task goes to review, and the orchestrator gets the answer of the subagent. The orchestrator
   uses `close_task` with outcome `finish`. The changes stay uncommitted in the project folder. The orchestrator
   reviews them with `git status` and `git diff`, and commits them only when the approved plan says so.
7. Each task update has the full last answer of the subagent and the tasks that still run. For a task with a worktree,
   it also has the branch and the changed files, with the changed files outside the owned files. The server holds the
   updates while the orchestrator runs, and sends them one at a time when it is idle. It drops an update when its task
   has left review in the meantime, for example after cancellation. If a needed result is missing, the orchestrator waits
   for an update instead of polling. After a server restart, the orchestrator gets the task updates
   that it did not get before. `close_task` with outcome `finish` refuses a worktree that is not on its task branch.
8. For a status check, `inspect_tasks` gives one line per task. With a task id, it shows that task's details and its
   subagent's latest text. For an active worktree it lists the branch, base commit, and changed file names, not the diff.
   Inspection does not ask the subagent for another answer.

- At startup, the server deletes each worktree folder and each `pi-ui/*` branch that no running task or task in review
  owns. This removes what a crash or a failed cleanup left behind.
- A task with a worktree needs a project that is the top folder of a git repository, with at least one commit and no
  uncommitted changes. A task without a worktree has no such need. A project with uncommitted changes from a task
  without a worktree cannot start a task with a worktree until you commit or discard them.
- The task board on the right shows the tasks of the multi-agent session on the page, or of the multi-agent session of
  the subagent session on the page. A click on a card opens the session of its task. You can type in the session of a running task
  or a task in review. A done or cancelled task accepts no prompts.
- The orchestrator has read tools, `bash` for git, merges, and checks, and its task tools. It does not edit files.
- Subagents have all tools. There are no agent types: the prompt of a task gives the role of its subagent. Only an
  orchestrator can start subagents.

The orchestrator loads the Pi extension in `src/orchestrator/extension.ts`, with the instructions in
`src/orchestrator/orchestrator.md`. Subagents get the instructions in `src/orchestrator/subagent.md`. They tell a
subagent to skip the discussion step of an `AGENTS.md`, because the orchestrator handles the approval of the user.

Subagents use the model and thinking level from **Settings > Subagents**. Pi uses its default while a value is not set.
The choice applies to new subagents. A subagent session keeps its model when it opens again.

Pi-UI also remembers the last model and thinking level of sessions and of multi-agent sessions, in
`~/.pi-ui/settings.json`. It uses them for new sessions of that kind.

## Git branch

The branch picker in the footer of the composer shows the git branch of the
project. Open it to switch to a local branch. To make a new branch from the
current commit, type its name in the search field and choose **Create branch**.
The picker does not show when the folder is not in a git repository.

All sessions in a Git checkout share its files, even when opened from different
subfolders. A switch is blocked while a session in that checkout starts or runs, or while
an orchestrator in the checkout has tasks that are running or in review. The
picker is then disabled, and its tooltip gives the reason.

A subagent session of a task shows the branch of its work folder: the task branch for a task with a worktree, and
the project branch for a task without one. It allows no change.

## Remote access with Tailscale

Open the UI from another device in your tailnet, such as a laptop or a phone.
The UI has no login: a device that can open it can run any command on this Mac
through Pi.

1. In the Tailscale admin console, on the DNS page, turn on MagicDNS and HTTPS
   certificates.
2. On this Mac, share the Vite dev server in your tailnet:

   ```bash
   tailscale serve --bg http://localhost:5173
   ```

   On macOS, the CLI is `/Applications/Tailscale.app/Contents/MacOS/Tailscale`
   unless you installed it on your `PATH`. The command prints the URL, such as
   `https://my-mac.tail1234.ts.net`.
3. Put the URL in `.env` in this project (git ignores the file):

   ```bash
   PI_UI_REMOTE_URL=https://my-mac.tail1234.ts.net
   ```

4. Restart both servers. **Remote** in the sidebar then shows a QR code of the URL.

Use `tailscale serve`, never `tailscale funnel`: Funnel makes the URL public on
the internet. To limit which devices and users can open the URL, use Tailscale
access controls. The URL stays the same unless you rename this Mac or your
tailnet. This Mac must stay awake, with both servers running.

## Voice input

The microphone button in the composer records your voice. A second tap stops the
recording. The server sends the audio to an Azure OpenAI `gpt-4o-transcribe`
deployment, and the text goes to the end of the composer. It does not send.
Transcription is English only.

During a recording, a waveform left of the button shows the level of your voice.
When you speak, the bars get taller. The tooltip of the waveform shows the name
of the microphone.

The microphone menu on the Settings page sets the microphone for this browser.
Open the page with the **Settings** button at the bottom of the sidebar.
**System default** uses the default microphone of the system. The browser shows
the names of its microphones only with permission for the microphone. When you
open the menu without the names, the browser asks for this permission. The
microphone turns on for a moment and then off.

When the microphone gives no sound at all, the chat shows an error and does not
send the recording. The known cause is that the browser has no macOS access to
the microphone. Open macOS System Settings → Privacy & Security → Microphone,
and turn on the browser. An app gets into this list only through the macOS
prompt. To make macOS ask Safari again, run
`tccutil reset Microphone com.apple.Safari` and restart Safari.

Voice input records without echo cancellation. The microphone and the sound
output can be different devices, such as two Bluetooth devices. Use headphones,
so that the microphone does not record sound from the speakers.

Put the deployment in `.env`:

```bash
PI_UI_TRANSCRIBE_URL=https://<resource>.openai.azure.com/openai/deployments/<deployment>/audio/transcriptions?api-version=2025-03-01-preview
PI_UI_TRANSCRIBE_KEY=<Azure API key>
```

The URL is the Target URI of the deployment in the Azure portal. Restart both
servers after a change. Without the variables, the chat shows an error after a
recording.

Voice input also works from a remote device through the Tailscale HTTPS URL.
The browser opens the microphone only on a secure page (HTTPS or localhost). The
key stays on this Mac: only the server calls Azure. Safari can ask again for
microphone permission.

## Checks

```bash
npm run typecheck
node --test src/server/*.test.ts
```

The focused tests use temporary files, temporary git repositories, and a fake Pi
executable, not real sessions or model requests.
