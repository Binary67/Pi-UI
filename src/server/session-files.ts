import { randomUUID } from "node:crypto";
import { open, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AgentMessage } from "../shared/pi-rpc.ts";
import { lastAnswer } from "./tasks.ts";

type SessionHeader = { type: "session"; version: 3; id: string; timestamp: string; cwd: string; parentSession?: string };
type SessionEntry = {
  type: string;
  id: string;
  parentId: string | null;
  timestamp: string;
  message?: AgentMessage;
  name?: string;
  targetId?: string;
  label?: string;
  firstKeptEntryId?: string;
  [key: string]: unknown;
};

async function readSession(file: string): Promise<{ header: SessionHeader; entries: SessionEntry[] }> {
  const records = (await readFile(file, "utf8")).split("\n").flatMap((line) => {
    if (!line.trim()) return [];
    try {
      return [JSON.parse(line)];
    } catch {
      // Like Pi, skip malformed lines, including a record that is still being written.
      return [];
    }
  });
  const [header, ...entries] = records as [SessionHeader, ...SessionEntry[]];
  if (header?.type !== "session") throw new Error(`Invalid session file: ${file}`);
  return { header, entries };
}

function sessionName(entries: SessionEntry[]): string | undefined {
  return entries.findLast((entry) => entry.type === "session_info")?.name?.trim() || undefined;
}

/** Recover a report when Pi saved the conversation but the server had not saved the result yet. */
export async function savedAnswer(file: string, started: number): Promise<string | undefined> {
  const saved = await readSession(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined; // Pi did not save the interrupted session.
    throw error;
  });
  if (!saved) return;
  const { entries } = saved;
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  for (let entry = entries.at(-1); entry; entry = entry.parentId ? byId.get(entry.parentId) : undefined) {
    const message = entry.message;
    if (entry.type !== "message" || !message || (message.role !== "assistant" && message.role !== "user")) continue;
    return message.timestamp >= started ? lastAnswer([message]) : undefined;
  }
}

function messageText(message: AgentMessage): string {
  if (message.role !== "user" && message.role !== "assistant") return "";
  return typeof message.content === "string"
    ? message.content
    : message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join(" ");
}

type SessionListing = { path: string; title: string; modified: number };

// What the listing needs from a session file. `head` has the bytes of the file up to the end of the header line.
type Summary = { head: Buffer; started: number; name?: string; firstMessage: string; modified: number };

/** Add the record in `line` to `summary`. The first record is the header, and `head` has the file up to its end. */
function addLine(summary: Summary | undefined, line: string, head: Buffer): Summary | undefined {
  let record;
  try {
    record = JSON.parse(line);
  } catch {
    // Like readSession, skip malformed lines.
    return summary;
  }
  if (!summary) {
    if (record?.type !== "session") throw new Error("Invalid session file");
    return { head: Buffer.from(head), started: Date.parse(record.timestamp), firstMessage: "", modified: 0 };
  }
  const entry = record as SessionEntry;
  if (entry.type === "session_info") summary.name = entry.name?.trim() || undefined;
  const message = entry.type === "message" ? entry.message : undefined;
  if (message?.role !== "user" && message?.role !== "assistant") return summary;
  summary.modified = Math.max(summary.modified, message.timestamp);
  if (!summary.firstMessage && message.role === "user") summary.firstMessage = messageText(message);
  return summary;
}

// The summary of each file, by path, up to `offset`: the end of the last complete line that was read. Pi appends to
// session files, so a file that only grew is read again from `offset`.
const listings = new Map<string, { mtimeMs: number; size: number; offset: number; summary?: Summary; listing: SessionListing }>();

/** Only inspect files already kept by the UI, without scanning Pi's installation or session directories. */
export async function listSessions(files: string[]): Promise<SessionListing[]> {
  const sessions = await Promise.all(
    files.map(async (path) => {
      try {
        const { mtimeMs, size } = await stat(path);
        const cached = listings.get(path);
        if (cached?.mtimeMs === mtimeMs && cached.size === size) return cached.listing;
        const file = await open(path);
        try {
          // Read from the start when the file shrank, or when it does not start with the cached header.
          let from = cached?.summary && size >= cached.size ? cached.offset : 0;
          if (from) {
            const { head } = cached!.summary!;
            const start = Buffer.alloc(head.length);
            const read = await file.read(start, 0, head.length, 0);
            if (read.bytesRead !== head.length || !start.equals(head)) from = 0;
          }
          const buffer = Buffer.alloc(size - from);
          const data = buffer.subarray(0, (await file.read(buffer, 0, buffer.length, from)).bytesRead);
          let summary = from ? cached!.summary : undefined;
          let end = 0;
          for (let eol; (eol = data.indexOf(10, end)) !== -1; end = eol + 1) {
            summary = addLine(summary, data.toString("utf8", end, eol), data.subarray(0, eol + 1));
          }
          // A last line without LF may still be written: count it in this listing, and read it again next time.
          const tail = data.toString("utf8", end);
          const current = tail ? addLine(summary && { ...summary }, tail, data) : summary;
          if (!current) throw new Error(`Invalid session file: ${path}`);
          const listing = {
            path,
            title: current.name ?? (current.firstMessage || "(no messages)"),
            modified: Math.max(current.modified, current.started),
          };
          listings.set(path, { mtimeMs, size, offset: from + end, summary, listing });
          return listing;
        } finally {
          await file.close();
        }
      } catch {
        // Pi's session list also leaves out missing or unreadable files.
        return null;
      }
    }),
  );
  return sessions.filter((session) => session !== null).sort((a, b) => b.modified - a.modified);
}

/**
 * Change the working folder in the header of the session in `file` to `cwd`. Pi runs a session in its working folder,
 * and cannot open it when the folder is gone. No Pi process may run the session. A file that Pi did not save stays absent.
 */
export async function moveSession(file: string, cwd: string): Promise<void> {
  const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (text === undefined) return;
  const end = text.indexOf("\n");
  const header = JSON.parse(text.slice(0, end)) as SessionHeader;
  // Write a temp file and rename it, so a crash cannot leave a broken session. The name must not end in .jsonl.
  const temp = `${file}.tmp`;
  await writeFile(temp, JSON.stringify({ ...header, cwd }) + text.slice(end));
  await rename(temp, file);
}

/**
 * Create a separate fork before a user message. Never write to the source, which may still be running.
 * `taken` has the titles of the sessions that the sidebar lists in the project. A fork name that is taken gets a number.
 */
export async function forkSession(file: string, timestamp: number, taken: string[]): Promise<string | undefined> {
  const { header, entries } = await readSession(file);
  const target = entries.find(
    (entry) => entry.type === "message" && entry.message?.role === "user" && entry.message.timestamp === timestamp,
  );
  if (!target) throw new Error("The message is not in the session file.");
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const branch: SessionEntry[] = [];
  for (let id = target.parentId; id; ) {
    const entry = byId.get(id);
    if (!entry) throw new Error(`Session entry not found: ${id}`);
    branch.push(entry);
    id = entry.parentId;
  }
  branch.reverse();
  const prompts = branch.filter((entry) => entry.type === "message" && entry.message?.role === "user");
  if (!prompts.length) return undefined;
  const title = sessionName(entries) ?? prompts.map((entry) => messageText(entry.message!)).find(Boolean);
  // A fork of a fork keeps the title of the first one: remove the stacked prefixes and the number of an earlier copy.
  const base = title?.startsWith("Fork: ") ? title.replace(/^(Fork: )+/, "").replace(/ \(\d+\)$/, "") : title;
  const clean = (text: string) => text.replace(/[\r\n]+/g, " ").trim();
  const prefix = clean(base ? `Fork: ${base}` : "Fork");
  let name = prefix;
  for (let number = 2; taken.includes(name); number++) name = clean(`${prefix} (${number})`);

  // Labels are metadata on any branch. Resolve their latest values, then recreate those for retained entries.
  const labels = new Map<string, SessionEntry>();
  for (const entry of entries) {
    if (entry.type !== "label") continue;
    if (entry.label) labels.set(entry.targetId!, entry);
    else labels.delete(entry.targetId!);
  }
  const kept: SessionEntry[] = [];
  const pendingLabels: string[] = [];
  const replacementByLabelId = new Map<string, string>();
  let parentId: string | null = null;
  for (const entry of branch) {
    if (entry.type === "label") {
      pendingLabels.push(entry.id);
      continue;
    }
    for (const id of pendingLabels) replacementByLabelId.set(id, entry.id);
    pendingLabels.length = 0;
    kept.push(
      entry.type === "compaction"
        ? { ...entry, parentId, firstKeptEntryId: replacementByLabelId.get(entry.firstKeptEntryId!) ?? entry.firstKeptEntryId }
        : { ...entry, parentId },
    );
    parentId = entry.id;
  }
  const keptIds = new Set(kept.map((entry) => entry.id));
  for (const [targetId, label] of labels) {
    if (!keptIds.has(targetId)) continue;
    const entry = { ...label, id: randomUUID(), parentId };
    kept.push(entry);
    parentId = entry.id;
  }

  const id = randomUUID();
  const created = new Date().toISOString();
  const forked = join(dirname(file), `${created.replace(/[:.]/g, "-")}_${id}.jsonl`);
  const forkHeader: SessionHeader = { type: "session", version: 3, id, timestamp: created, cwd: header.cwd, parentSession: file };
  kept.push({
    type: "session_info",
    id: randomUUID(),
    parentId,
    timestamp: created,
    name,
  });
  await writeFile(forked, [forkHeader, ...kept].map((entry) => JSON.stringify(entry)).join("\n") + "\n", { flag: "wx" });
  return forked;
}
