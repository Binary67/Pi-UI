import {
  Brain,
  Check,
  ChevronRight,
  CircleAlert,
  Copy,
  FilePen,
  FileText,
  FolderOpen,
  GitFork,
  Globe,
  ListChecks,
  LoaderCircle,
  type LucideIcon,
  Minus,
  Pencil,
  Search,
  Share,
  Terminal,
  Wrench,
  X,
} from "lucide-react";
import { memo, type ReactNode, useEffect, useRef, useState } from "react";
import Markdown, { type Components, defaultUrlTransform, type UrlTransform } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import type { AgentMessage, AssistantMessage } from "../shared/chat-state.ts";
import type { CustomMessage } from "../shared/pi-rpc.ts";
import type { PromptImage, TaskStatus, TaskSummary } from "../shared/protocol.ts";
import { ImageViewer } from "./ImageViewer.tsx";
import { describeRun, groupSteps, type Step, type ToolCall } from "./steps.ts";
import { TASK_LABELS } from "./TaskBoard.tsx";

type ToolResult = Extract<AgentMessage, { role: "toolResult" }>;
/** Tool results by `toolCallId`. */
export type ToolResults = Map<string, ToolResult>;

const TOOL_ICONS: Record<string, LucideIcon> = {
  bash: Terminal,
  read: FileText,
  edit: FilePen,
  write: FilePen,
  grep: Search,
  find: Search,
  ls: FolderOpen,
  web_search: Globe,
  fetch_content: Globe,
};
const SUMMARY_KEYS = ["command", "path", "pattern", "url", "query"];
const REMARK_PLUGINS = [remarkGfm];
const REHYPE_PLUGINS = [rehypeHighlight];
/** The longest time in milliseconds that the markdown of a streaming text shows an old text. */
const STREAM_THROTTLE = 100;

/** The default transform drops `data:` URLs. An image source keeps its `data:image/` URL, so the `img` component shows it. */
const urlTransform: UrlTransform = (url, key, node) =>
  key === "src" && node.tagName === "img" && /^data:image\//i.test(url) ? url : defaultUrlTransform(url);

const MARKDOWN_COMPONENTS: Components = {
  a: ({ node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
  // A remote image loads with no click, so model output could leak data through its URL. Only `data:` images load.
  img: ({ src, alt }) =>
    typeof src === "string" && src.startsWith("data:") ? (
      <img src={src} alt={alt} />
    ) : src ? (
      <a href={src} target="_blank" rel="noreferrer">
        {alt || src}
      </a>
    ) : (
      alt
    ),
  pre: ({ node, children }) => {
    const code = node?.children[0];
    const className = code?.type === "element" ? String(code.properties.className ?? "") : "";
    return <CodeBlock language={/language-([\w-]+)/.exec(className)?.[1]}>{children}</CodeBlock>;
  },
};

/** An error. With `onClose`, a button removes it. */
export function Banner({ children, onClose }: { children: ReactNode; onClose?: () => void }) {
  return (
    <div className="banner">
      <CircleAlert size={16} />
      <div>{children}</div>
      {onClose && (
        <button className="banner-close" onClick={onClose} title="Dismiss">
          <X size={16} />
        </button>
      )}
    </div>
  );
}

export function Working() {
  return (
    <div className="working">
      <LoaderCircle size={16} className="spin" />
      <span className="shimmer">Working…</span>
    </div>
  );
}

const SKELETON_LINES = ["100%", "90%", "60%"];

/** A grey outline of the chat screen, shown while a new Pi process starts. */
export function Skeleton() {
  return (
    <>
      <main className="thread" aria-busy="true" aria-label="Loading session">
        <div className="column">
          <div className="skeleton skeleton-bubble" />
          {SKELETON_LINES.map((width) => (
            <div key={width} className="skeleton skeleton-line" style={{ width }} />
          ))}
        </div>
      </main>
      <div className="dock">
        <div className="column">
          <div className="skeleton skeleton-composer" />
        </div>
      </div>
    </>
  );
}

export function CopyButton({ getText, label }: { getText: () => string; label?: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    await navigator.clipboard.writeText(getText());
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <button className="ghost-button" onClick={copy} title="Copy">
      {copied ? <Check size={14} /> : <Copy size={14} />}
      {label && <span>{copied ? "Copied" : label}</span>}
    </button>
  );
}

function CodeBlock({ language, children }: { language?: string; children: ReactNode }) {
  const preRef = useRef<HTMLPreElement>(null);
  return (
    <div className="code-block">
      <div className="code-header">
        <span>{language ?? "text"}</span>
        <CopyButton getText={() => preRef.current?.textContent ?? ""} label="Copy" />
      </div>
      <pre ref={preRef}>{children}</pre>
    </div>
  );
}

/** Memoized, so a render with the same text does not parse and highlight the text again. */
const Rendered = memo(function Rendered({ text }: { text: string }) {
  return (
    <div className="markdown">
      <Markdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={REHYPE_PLUGINS} components={MARKDOWN_COMPONENTS} urlTransform={urlTransform}>
        {text}
      </Markdown>
    </div>
  );
});

/**
 * The text itself, or while `live` is true, the text as of the last `STREAM_THROTTLE` milliseconds. A text that streams
 * changes every frame, and a full parse of it is slow. The final text shows at once, when `live` turns false.
 */
function useThrottled(text: string, live: boolean): string {
  const [shown, setShown] = useState(text);
  const latest = useRef(text);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  latest.current = text;
  useEffect(() => {
    if (!live || timer.current !== undefined) return;
    timer.current = setTimeout(() => {
      timer.current = undefined;
      setShown(latest.current);
    }, STREAM_THROTTLE);
  }, [text, live]);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      timer.current = undefined;
    },
    [],
  );
  return live ? shown : text;
}

/** Memoized, so a streamed update does not render the unchanged messages again. `live` is true while the text streams. */
const MarkdownText = memo(function MarkdownText({ text, live = false }: { text: string; live?: boolean }) {
  return <Rendered text={useThrottled(text, live)} />;
});

function ThinkingBlock({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button className="step" onClick={() => setOpen(!open)} aria-expanded={open}>
        <Brain size={14} />
        <span>Thought</span>
      </button>
      {open && <div className="thinking-text">{text.trim()}</div>}
    </div>
  );
}

/** The number of failed tool calls in red, after a summary, such as ` · 2 errors`. Nothing shows for 0. */
function ErrorCount({ count }: { count: number }) {
  if (!count) return null;
  return (
    <span className="work-errors">
      {" "}
      · {count} {count === 1 ? "error" : "errors"}
    </span>
  );
}

/**
 * One step of a group, with a dot on the rail: its notes, a line with its tool calls, and its errors. The notes show at
 * most 2 lines. A click on the notes or on the line shows the full notes and each tool call. The dot pulses while the
 * step works.
 */
function WorkStep({ step, results, running }: { step: Step; results: ToolResults; running: boolean }) {
  const [open, setOpen] = useState(false);
  const { notes, calls, errors, streaming } = step;
  const failed = calls.filter((call) => results.get(call.id)?.isError).length;
  const busy = running && (streaming || calls.some((call) => !results.has(call.id)));
  return (
    <div className={busy ? "work-step busy" : "work-step"}>
      {notes.length > 0 && (
        <div
          className={open ? "work-notes open" : "work-notes"}
          onClick={() => {
            // A click that ends a text selection keeps the step as it is.
            if (getSelection()?.isCollapsed !== false) setOpen(!open);
          }}
        >
          <MarkdownText text={notes.join("\n\n")} live={streaming} />
        </div>
      )}
      {!notes.length && !calls.length && streaming && <span className="shimmer">Thinking…</span>}
      {calls.length > 0 && (
        <button className="work-tools" onClick={() => setOpen(!open)} aria-expanded={open}>
          <span className="work-summary">
            {describeRun(calls)}
            <ErrorCount count={failed} />
          </span>
          <ChevronRight size={14} className="chevron" />
        </button>
      )}
      {open && calls.length > 0 && (
        <div className="work-calls">
          {calls.map((call) => (
            <ToolCard key={call.id} call={call} result={results.get(call.id)} running={running} />
          ))}
        </div>
      )}
      {errors.map((error, index) => (
        <div key={index} className="work-alert">
          {error}
        </div>
      ))}
    </div>
  );
}

/**
 * The steps of collapsed messages, on a rail. When `answer` is true, the last message is the answer, and only its
 * thoughts show.
 */
export function Steps({
  messages,
  results,
  running,
  streaming,
  answer,
}: {
  messages: AgentMessage[];
  results: ToolResults;
  running: boolean;
  streaming: AssistantMessage | null;
  answer?: boolean;
}) {
  return groupSteps(messages, streaming, answer).map((step) => (
    <WorkStep key={step.key} step={step} results={results} running={running} />
  ));
}

function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

/**
 * The steps of a turn, collapsed into one row above the answer. The duration is absent while the turn runs. `summary`
 * counts the work of the steps, such as `7 commands, 2 thoughts`. The group is open while the turn runs, and closed
 * after it, until a click on the row.
 */
export function WorkGroup({
  duration,
  summary,
  errors,
  children,
}: {
  duration?: number;
  summary: string;
  errors: number;
  children: ReactNode;
}) {
  // Absent until a click on the row.
  const [toggled, setOpen] = useState<boolean>();
  const open = toggled ?? duration === undefined;
  return (
    <div>
      <button className="disclosure" onClick={() => setOpen(!open)} aria-expanded={open}>
        <ChevronRight size={14} className="chevron" />
        <span>
          {duration === undefined ? (
            <span className="shimmer">Working…</span>
          ) : (
            `Worked for ${formatDuration(duration)}`
          )}
          {summary && ` · ${summary}`}
          <ErrorCount count={errors} />
        </span>
      </button>
      {open && <div className="work-steps">{children}</div>}
    </div>
  );
}

function summarize(args: Record<string, unknown>): string {
  const value =
    SUMMARY_KEYS.map((key) => args[key]).find((item) => typeof item === "string") ??
    Object.values(args).find((item) => typeof item === "string");
  return typeof value === "string" ? value : "";
}

/**
 * Pi's display diff. Each line is a sign (`+`, `-`, or space), a padded line number, and the text. A line in another
 * format shows as plain text.
 */
function DiffView({ diff }: { diff: string }) {
  return (
    <pre>
      {diff.split("\n").map((line, index) => {
        const [, sign = "", number = "", text = line] = /^([+\- ])( *\d*) (.*)$/s.exec(line) ?? [];
        return (
          <div key={index} className={`diff-line${sign === "+" ? " add" : sign === "-" ? " del" : ""}`}>
            <span className="diff-num">{number}</span>
            <span className="diff-sign">{sign}</span>
            <span>{text}</span>
          </div>
        );
      })}
    </pre>
  );
}

function ToolCard({ call, result, running }: { call: ToolCall; result?: ToolResult; running: boolean }) {
  const [open, setOpen] = useState(false);
  const diff = result?.details?.diff;
  const Icon = TOOL_ICONS[call.name] ?? Wrench;
  const status = result ? (result.isError ? "error" : "done") : running ? "running" : "stopped";
  return (
    <div>
      <button className="step" onClick={() => setOpen(!open)} aria-expanded={open}>
        <Icon size={14} />
        <span className="tool-name">{call.name}</span>
        <span className="tool-summary">{summarize(call.arguments)}</span>
        <span className={`tool-status ${status}`}>
          {status === "running" && <LoaderCircle size={14} className="spin" />}
          {status === "done" && <Check size={14} />}
          {status === "error" && <X size={14} />}
          {status === "stopped" && <Minus size={14} />}
        </span>
      </button>
      {open && (
        <div className="tool-body">
          {diff ? (
            <>
              <div className="tool-label">Diff</div>
              <DiffView diff={diff} />
            </>
          ) : (
            <>
              <div className="tool-label">Arguments</div>
              <pre>{JSON.stringify(call.arguments, null, 2)}</pre>
            </>
          )}
          {result && (
            <>
              <div className="tool-label">{result.isError ? "Error" : "Output"}</div>
              <pre className={result.isError ? "error" : undefined}>
                {result.content.map((block) => (block.type === "text" ? block.text : "[image]")).join("\n")}
              </pre>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** The copy button of a message action row. The CSS shows the `aria-label` of an action button as its tooltip. */
function CopyAction({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <button className="action-button" onClick={copy} aria-label={copied ? "Copied" : "Copy"}>
      {copied ? <Check size={18} /> : <Copy size={18} />}
    </button>
  );
}

/** The image thumbnails of a user message. A click opens the image at full size. */
function UserImages({ images }: { images: PromptImage[] }) {
  const [viewing, setViewing] = useState<number | null>(null);
  return (
    <>
      <div className="user-images">
        {images.map((image, index) => (
          <button key={index} onClick={() => setViewing(index)} aria-label="View image">
            <img src={`data:${image.mimeType};base64,${image.data}`} alt="" />
          </button>
        ))}
      </div>
      {viewing !== null && <ImageViewer images={images} start={viewing} onClose={() => setViewing(null)} />}
    </>
  );
}

/**
 * A task update in the orchestrator chat: one row with the task and its status. The badge shows the status of the
 * update. When the live status `taskStatus` is different, a second badge shows it, and the first badge is muted.
 * A click shows the full update, then the `children`: the other messages of a collapsed turn.
 */
function TaskUpdate({
  message,
  taskStatus,
  children,
}: {
  message: CustomMessage;
  taskStatus?: TaskStatus;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const { id, title, status } = (message.details ?? {}) as Pick<TaskSummary, "id" | "title" | "status">;
  const text =
    typeof message.content === "string"
      ? message.content
      : message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
  return (
    <div className="task-update">
      <button className="disclosure" onClick={() => setOpen(!open)} aria-expanded={open}>
        <ChevronRight size={14} className="chevron" />
        <ListChecks size={14} />
        <span>
          Task {id} · {title}
        </span>
        {taskStatus && taskStatus !== status ? (
          <>
            <span className="badge past">{TASK_LABELS[status]}</span>
            <span className="badge-arrow">→</span>
            <span className={`badge ${taskStatus}`}>{TASK_LABELS[taskStatus]}</span>
          </>
        ) : (
          <span className={`badge ${status}`}>{TASK_LABELS[status]}</span>
        )}
      </button>
      {open && (
        <>
          <div className="thinking-text">{text}</div>
          {children && <div className="work-steps">{children}</div>}
        </>
      )}
    </div>
  );
}

export type MessageViewProps = {
  message: AgentMessage;
  results: ToolResults;
  /** True while the session runs. */
  running: boolean;
  /** True when this message is still streaming. */
  streaming: boolean;
  /** Show only the text blocks of an assistant message. */
  part?: "text";
  /** The other messages of a collapsed turn. A task update shows them when it is open. */
  children?: ReactNode;
  /** The live status of the task of a task update. */
  taskStatus?: TaskStatus;
  /** Fork the session before a user message. Gets the timestamp, text, and images of the message. Absent when the session cannot be forked. */
  onFork?: (timestamp: number, text: string, images: PromptImage[]) => void;
};

export const MessageView = memo(function MessageView({
  message,
  results,
  running,
  streaming,
  part,
  children,
  taskStatus,
  onFork,
}: MessageViewProps) {
  if (message.role === "user") {
    const text =
      typeof message.content === "string"
        ? message.content
        : message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
    const images =
      typeof message.content === "string"
        ? []
        : message.content.flatMap((block) => (block.type === "image" ? [block] : []));
    return (
      <div className="message user">
        {images.length > 0 && <UserImages images={images} />}
        {text && <div className="user-text">{text}</div>}
        <div className="message-actions">
          {text && <CopyAction text={text} />}
          {onFork && (
            <button
              className="action-button"
              onClick={() => onFork(message.timestamp, text, images)}
              aria-label="Fork from here"
            >
              <GitFork size={18} />
            </button>
          )}
          <button className="action-button" aria-label="Share · Soon" disabled>
            <Share size={18} />
          </button>
          <button className="action-button" aria-label="Edit message · Soon" disabled>
            <Pencil size={18} />
          </button>
        </div>
      </div>
    );
  }
  if (message.role === "custom") return message.customType === "task_update" ? <TaskUpdate message={message} taskStatus={taskStatus}>{children}</TaskUpdate> : null;
  if (message.role !== "assistant") return null;

  const text = message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n\n");
  return (
    <div className="message assistant">
      {message.content.map((block, index) => {
        if (part && block.type !== part) return null;
        if (block.type === "text") return block.text.trim() && <MarkdownText key={index} text={block.text} live={streaming} />;
        if (block.type === "thinking") return block.thinking.trim() && <ThinkingBlock key={index} text={block.thinking} />;
        return <ToolCard key={index} call={block} result={results.get(block.id)} running={running} />;
      })}
      {message.errorMessage && <Banner>{message.errorMessage}</Banner>}
      {!streaming && message.stopReason !== "toolUse" && text.trim() && (
        <div className="message-actions">
          <CopyAction text={text} />
        </div>
      )}
    </div>
  );
});
