import { CODEX_PERMISSION_MODES, type CodexPermissionMode } from '@agenthouse/protocol';
import { versionAtLeast } from '../shared/version';
import { APPROVALS_REVIEWER_SINCE, APPROVE_FOR_ME_SINCE } from './versions';

// A permission mode a Codex session is launched with: one of the presets of Codex's own
// `/permissions`, made of the options a launch gives it, for that session only. What each preset
// is was read in Codex (0.174.0): Approve for me is its flag `--approve-for-me`, which its own
// tests show to be `approvals_reviewer="auto_review"`, `approval_policy="on-request"` and
// `sandbox_mode="workspace-write"`; Ask for approval is the same with the user to approve; Read
// Only a sandbox that only reads, the user to approve. Codex's settings say nothing of the mode
// the user picks in `/permissions`, and neither does a launch: what is not given stays the user's.

/** The modes a Codex of this version takes. One of unknown version is taken to have them all, as for every flag. */
export function codexPermissionModes(version: string | null): CodexPermissionMode[] {
  return CODEX_PERMISSION_MODES.filter((mode) => mode !== 'approve-for-me' || versionAtLeast(version, APPROVE_FOR_ME_SINCE));
}

/** The options that launch a Codex of this version in the mode. */
export function codexPermissionArgs(mode: CodexPermissionMode, version: string | null): string[] {
  if (mode === 'approve-for-me') return ['--approve-for-me'];
  // The user approves: not a reviewer their settings may name for every session.
  const user = versionAtLeast(version, APPROVALS_REVIEWER_SINCE) ? ['-c', 'approvals_reviewer="user"'] : [];
  return ['-s', mode === 'read-only' ? 'read-only' : 'workspace-write', '-a', 'on-request', ...user];
}
