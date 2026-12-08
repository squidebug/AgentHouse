import type { SessionVendor } from '@agenthouse/protocol';
import { claudeConfigDir } from '../claude/settings';
import { isClaudeTranscript } from '../claude/status';
import { answerText, ConversationBuilder } from '../claude/transcript';
import { codexHome, isCodexRollout } from '../codex/rollout';
import { codexAnswerText, CodexConversationBuilder } from '../codex/transcript';
import type { ConversationLog } from '../shared/conversation-log';

// The transcripts AgentHouse reads are the CLIs' own files, each in its CLI's
// folder and its CLI's format. A path comes from the session host or from a file
// (sessions.json, delegations.json) and is opened later: only one that lies where
// the session's CLI keeps its conversations is, and it is read as that CLI's.

export type TranscriptKind = 'claude' | 'codex';

/** Whose transcripts a session's are: Codex's, else Claude's (the test double writes them as Claude does). */
export const transcriptKindOf = (vendor: SessionVendor): TranscriptKind => (vendor === 'codex' ? 'codex' : 'claude');

/** Whether a file is a transcript of that CLI's, where it keeps them. Any other file is never opened. */
export function isTranscript(kind: TranscriptKind, file: string): boolean {
  return kind === 'codex' ? isCodexRollout(file, codexHome()) : isClaudeTranscript(file, claudeConfigDir());
}

/** Whose transcript a file is, by where it lies; null for a file that is neither's. */
export const transcriptKindAt = (file: string): TranscriptKind | null => (isTranscript('claude', file) ? 'claude' : isTranscript('codex', file) ? 'codex' : null);

/** An empty conversation for the records of such a transcript. */
export const conversationFor = (kind: TranscriptKind): ConversationLog => (kind === 'codex' ? new CodexConversationBuilder() : new ConversationBuilder());

// What the line of an answer has in it, whatever else it says.
const MAY_ANSWER: Record<TranscriptKind, (line: string) => boolean> = {
  claude: (line) => line.includes('"assistant"') && line.includes('"text"'),
  codex: (line) => line.includes('"AgentMessage"') || line.includes('"agent_message"'),
};

/**
 * What a line of a transcript says as an answer; null for every other line. A
 * line is parsed only when it has the marks of an answer's line, so a long
 * transcript is not parsed whole for the few lines that count.
 */
export function answerIn(kind: TranscriptKind, line: string): string | null {
  if (!MAY_ANSWER[kind](line)) return null;
  try {
    const record: unknown = JSON.parse(line);
    return kind === 'codex' ? codexAnswerText(record) : answerText(record);
  } catch {
    return null; // a line still being written
  }
}
