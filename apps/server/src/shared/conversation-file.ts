import path from 'node:path';

/**
 * Whether a path names another machine or a device (\\host\share, //host/share, \\?\…): Windows
 * sends the user's credentials to a host it is asked for a file of. A path that comes from where
 * others can write is not asked of the file system when it is one.
 */
export const namesHost = (file: string): boolean => /^(\\\\|\/\/)/.test(file);

/**
 * Whether a path is a conversation file of a CLI: a .jsonl file under the folder that CLI keeps its
 * conversations in. Such a path is opened later, and comes from where others can write (a hook
 * payload, sessions.json): a UNC path (\\host\share) would make Windows send the user's credentials
 * to that host, so such paths and device paths are refused, and so is a relative one or one that
 * leads back out of the folder. Each CLI says which folder is its own (`isClaudeTranscript`,
 * `isCodexRollout`): the rule is one, so that it cannot be put right for one of them alone.
 */
export function isConversationFile(file: string, folder: string): boolean {
  if (namesHost(file) || !path.isAbsolute(file) || !file.toLowerCase().endsWith('.jsonl')) return false;
  const inside = path.resolve(folder) + path.sep;
  const resolved = path.resolve(file);
  return process.platform === 'win32' ? resolved.toLowerCase().startsWith(inside.toLowerCase()) : resolved.startsWith(inside);
}
