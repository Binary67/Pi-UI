import type { AgentMessage, AssistantMessage } from "../shared/chat-state.ts";

/**
 * The steps of a collapsed turn. `first` and `last` are indexes in the messages of the turn: the steps are the messages
 * from `first` up to, but not including, `last`. `duration` is absent while the turn runs.
 */
type Work = {
  first: number;
  last: number;
  /** The number of failed tool calls. */
  errors: number;
  duration?: number;
  /** True when the answer has thinking. It shows in the group, and only its text shows below. */
  thinking: boolean;
  /**
   * True when a later turn of the same exchange exists, or when the run continued after a steering message. All messages
   * after the first message collapse.
   */
  earlier: boolean;
};

/** One turn: its messages, the index of its first message in the item list, and `work` when its steps collapse. */
export type Turn = { start: number; messages: AgentMessage[]; work?: Work };

/** A user message or a task update for the orchestrator starts a turn. */
function startsTurn(message: AgentMessage): boolean {
  return message.role === "user" || (message.role === "custom" && message.customType === "task_update");
}

/** The index of the first message of the last turn. It is 0 when no message starts a turn. */
export function lastTurnStart(items: AgentMessage[]): number {
  return Math.max(0, items.findLastIndex(startsTurn));
}

/** The number of failed tool calls in the messages. */
function countErrors(messages: AgentMessage[]): number {
  return messages.filter((message) => message.role === "toolResult" && message.isError).length;
}

/**
 * A user message or a task update starts a turn. A turn before a task update of the same exchange collapses fully. A
 * turn that ends with tool calls and has a later message collapses fully, because a steering message continued it. The
 * last turn of an exchange collapses all its steps while it runs, and its steps before the answer when the answer has
 * text. A turn that stops with no answer collapses its steps before its last message.
 */
export function groupTurns(items: AgentMessage[], streaming: AssistantMessage | null, running: boolean): Turn[] {
  const turns: Turn[] = [];
  for (let start = 0, end = 0; start < items.length; start = end) {
    end = start + 1;
    while (end < items.length && !startsTurn(items[end])) end++;
    const turn = items.slice(start, end);
    const first = startsTurn(turn[0]) ? 1 : 0;
    const last = turn.findLastIndex((message) => message.role === "assistant");
    if (last < 0) {
      turns.push({ start, messages: turn });
      continue;
    }
    const final = turn[last] as AssistantMessage;
    const duration = final.timestamp + (final.durationMs ?? 0) - turn[0].timestamp;
    if (end < items.length && (items[end].role !== "user" || final.stopReason === "toolUse")) {
      turns.push({
        start,
        messages: turn,
        work: { first, last: turn.length, errors: countErrors(turn.slice(first)), duration, thinking: false, earlier: true },
      });
      continue;
    }
    const answer =
      final.content.some((block) => block.type === "text" && block.text.trim()) &&
      !final.content.some((block) => block.type === "toolCall") &&
      (final === streaming || final.stopReason === "stop");
    const thinking = final.content.some((block) => block.type === "thinking" && block.thinking.trim());
    if (answer) {
      const work =
        last > first || thinking
          ? {
              first,
              last,
              errors: countErrors(turn.slice(first, last)),
              duration: final === streaming ? undefined : duration,
              thinking,
              earlier: false,
            }
          : undefined;
      turns.push({ start, messages: turn, work });
      continue;
    }
    if (running && end === items.length) {
      // A streaming message has no blocks at its start. The turn collapses when it has a step.
      const work = turn.some((message) => message.role === "assistant" && message.content.length > 0)
        ? {
            first,
            last: turn.length,
            errors: countErrors(turn.slice(first)),
            duration: undefined,
            thinking: false,
            earlier: false,
          }
        : undefined;
      turns.push({ start, messages: turn, work });
      continue;
    }
    const work =
      last > first
        ? { first, last, errors: countErrors(turn.slice(first, last)), duration, thinking: false, earlier: false }
        : undefined;
    turns.push({ start, messages: turn, work });
  }
  return turns;
}
