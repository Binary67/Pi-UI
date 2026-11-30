import type { AgentMessage, AssistantMessage } from "../shared/chat-state.ts";

export type ToolCall = Extract<AssistantMessage["content"][number], { type: "toolCall" }>;

/**
 * One step of a collapsed turn: the notes of the agent, then the tool calls after them, then the errors. A note is a
 * text or a thought. `key` is unique in the turn and stays the same while the turn grows. `streaming` is true while a
 * note of the step streams.
 */
export type Step = { key: string; notes: string[]; calls: ToolCall[]; errors: string[]; streaming: boolean };

/**
 * The steps of the messages, in order. A note after a tool call or an error starts a new step, and so does a tool call
 * after an error. A blank note does not show, except a thought that streams. When `answer` is true, the last message is
 * the answer: only its thoughts show.
 */
export function groupSteps(messages: AgentMessage[], streaming: AssistantMessage | null, answer = false): Step[] {
  const steps: Step[] = [];
  /** The step that gets the next block, which starts at `key`. */
  function stepFor(key: string, note: boolean): Step {
    const current = steps.at(-1);
    if (current && !current.errors.length && !(note && current.calls.length)) return current;
    const step: Step = { key, notes: [], calls: [], errors: [], streaming: false };
    steps.push(step);
    return step;
  }
  messages.forEach((message, index) => {
    if (message.role !== "assistant") return;
    const thoughtsOnly = answer && index === messages.length - 1;
    message.content.forEach((block, blockIndex) => {
      const key = `${index}-${blockIndex}`;
      if (block.type === "toolCall") {
        if (!thoughtsOnly) stepFor(key, false).calls.push(block);
        return;
      }
      if (thoughtsOnly && block.type === "text") return;
      const text = block.type === "text" ? block.text : block.thinking;
      const active = message === streaming && blockIndex === message.content.length - 1;
      // A thought that streams shows before its first text arrives.
      if (!text.trim() && !(active && block.type === "thinking")) return;
      const step = stepFor(key, true);
      if (text.trim()) step.notes.push(text);
      if (active) step.streaming = true;
    });
    if (!thoughtsOnly && message.errorMessage) stepFor(`${index}-error`, false).errors.push(message.errorMessage);
  });
  return steps;
}

/** The nouns of a work count, in the order of the count, with their plurals. */
const NOUNS = {
  command: "commands",
  thought: "thoughts",
  read: "reads",
  search: "searches",
  edit: "edits",
  tool: "tools",
};
type Noun = keyof typeof NOUNS;

/**
 * The verb and the noun of a tool in a summary. A tool with `arguments` names its targets: the values of these
 * arguments (a string, or a list of strings), in the form `form`. A tool without them shows the number of its calls.
 */
type Kind = { verb: string; noun: Noun; arguments: string[]; form?: "path" | "search" | "url" };

const SEARCH: Kind = { verb: "Searched", noun: "search", arguments: ["pattern"], form: "search" };
const EDIT: Kind = { verb: "Edited", noun: "edit", arguments: ["path"], form: "path" };
const KINDS: Record<string, Kind> = {
  read: { verb: "Read", noun: "read", arguments: ["path"], form: "path" },
  ls: { verb: "Listed", noun: "read", arguments: ["path"], form: "path" },
  grep: SEARCH,
  find: SEARCH,
  ffgrep: SEARCH,
  fffind: SEARCH,
  web_search: { verb: "Searched the web for", noun: "search", arguments: ["query", "queries"], form: "search" },
  fetch_content: { verb: "Fetched", noun: "read", arguments: ["url", "urls"], form: "url" },
  edit: EDIT,
  write: EDIT,
  // A command is long, so the summary counts the commands.
  bash: { verb: "Ran", noun: "command", arguments: [] },
};
/** The number of targets that a summary names for each verb. The other targets show as a count. */
const NAMED = 2;
/** The longest target in a summary, in characters. */
const TARGET_LIMIT = 40;

/** `number` and the noun, such as `1 command` or `7 commands`. */
function count(number: number, noun: Noun): string {
  return `${number} ${number === 1 ? noun : NOUNS[noun]}`;
}

/** A target as a summary shows it: a path as its file name, a URL without its scheme, and a search in quotes. */
function formatTarget(form: Kind["form"], value: string): string {
  let text = value.trim().split("\n")[0];
  if (form === "path") text = text.replace(/\/+$/, "").split("/").pop() || text;
  if (form === "url") text = text.replace(/^https?:\/\/(www\.)?/, "");
  if (text.length > TARGET_LIMIT) text = `${text.slice(0, TARGET_LIMIT - 1)}…`;
  return form === "search" ? `“${text}”` : text;
}

/** The targets of `call`, as a summary shows them. An unknown tool is its own target. */
function targetsOf(call: ToolCall, kind: Kind | undefined): string[] {
  if (!kind) return [call.name];
  const values = kind.arguments.flatMap((argument) => [call.arguments[argument]].flat());
  return values.flatMap((value) => (typeof value === "string" && value.trim() ? [formatTarget(kind.form, value)] : []));
}

/** A summary of tool calls, such as `Read app.ts, main.ts +2 · Ran 3 commands`. A target that repeats shows once. */
export function describeRun(calls: ToolCall[]): string {
  // The kind, the targets, and the number of calls without a target of each verb, in call order.
  const verbs = new Map<string, { kind?: Kind; targets: Set<string>; unnamed: number }>();
  for (const call of calls) {
    const kind = KINDS[call.name];
    const verb = kind?.verb ?? "Used";
    const targets = targetsOf(call, kind);
    const entry = verbs.get(verb) ?? { kind, targets: new Set<string>(), unnamed: 0 };
    verbs.set(verb, entry);
    for (const target of targets) entry.targets.add(target);
    if (!targets.length) entry.unnamed++;
  }
  return [...verbs]
    .map(([verb, { kind, targets, unnamed }]) => {
      if (kind && !kind.arguments.length) return `${verb} ${count(unnamed, kind.noun)}`;
      const named = [...targets].slice(0, NAMED);
      const more = targets.size - named.length + unnamed;
      if (!named.length) return more > 1 ? `${verb} ×${more}` : verb;
      return `${verb} ${named.join(", ")}${more ? ` +${more}` : ""}`;
    })
    .join(" · ");
}

/**
 * A count of the thoughts and the tool calls in the messages, such as `7 commands, 2 thoughts, 32 reads`. A noun without
 * work does not show.
 */
export function describeWork(messages: AgentMessage[]): string {
  const counts = new Map(Object.keys(NOUNS).map((noun) => [noun as Noun, 0]));
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const block of message.content) {
      const noun =
        block.type === "toolCall"
          ? (KINDS[block.name]?.noun ?? "tool")
          : block.type === "thinking" && block.thinking.trim()
            ? "thought"
            : undefined;
      if (noun) counts.set(noun, counts.get(noun)! + 1);
    }
  }
  return [...counts].flatMap(([noun, number]) => (number ? [count(number, noun)] : [])).join(", ");
}
