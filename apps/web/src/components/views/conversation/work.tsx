// What the model did between its answers: a run of tool calls and thinking, as
// one quiet row until it is opened.
import { Box, ButtonBase } from '@mui/material';
import type { EntryDetail } from '@agenthouse/protocol';
import { t } from '../../../strings';
import { FONT_MONO } from '../../../theme/theme';
import { v } from '../../../theme/tokens';
import { compactCount, summarize, type WorkEntry } from '../../../workspace/conversation';
import { ChevronIcon } from '../../parts/icons';
import { Partial, Pending, Pre, preSx, rowSx, STATE_COLOR, StateDot } from './parts';
import { useDetail, useOpen, type ConversationSource } from './source';

function Diff({ patch }: { patch: NonNullable<EntryDetail['patch']> }) {
  return (
    <Box component="pre" sx={preSx}>
      {patch.map((hunk, i) => (
        <Box key={i} component="span" sx={{ display: 'block' }}>
          <Box component="span" sx={{ display: 'block', color: v.on2 }}>{`@@ -${hunk.oldStart} +${hunk.newStart} @@`}</Box>
          {hunk.lines.map((line, j) => (
            <Box key={j} component="span" sx={{ display: 'block', color: line.startsWith('+') ? v.done : line.startsWith('-') ? v.error : 'inherit' }}>
              {line || ' '}
            </Box>
          ))}
        </Box>
      ))}
    </Box>
  );
}

function field(input: unknown, key: string): string | null {
  const value = input && typeof input === 'object' ? (input as Record<string, unknown>)[key] : undefined;
  return typeof value === 'string' ? value : null;
}

/** A tool call opened: what went in (as the tool reads it) and what came back. */
function ToolDetail({ name, detail }: { name: string; detail: EntryDetail }) {
  const command = field(detail.input, 'command');
  const written = field(detail.input, 'content');
  let input: React.ReactNode = null;
  // A command, by the names the CLIs have for running one (Codex: `shell`).
  if ((name === 'Bash' || name === 'PowerShell' || name === 'shell') && command !== null) input = <Pre>{`$ ${command}`}</Pre>;
  else if (detail.patch) input = <Diff patch={detail.patch} />;
  else if (name === 'Write' && written !== null) input = <Pre>{written}</Pre>;
  else if (name !== 'Read' && detail.input && Object.keys(detail.input as object).length) input = <Pre>{JSON.stringify(detail.input, null, 2)}</Pre>;
  const showOutput = detail.text && !(detail.patch && name !== 'Bash' && name !== 'shell');
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: '6px', p: '2px 0 6px 18px' }}>
      {input}
      {showOutput && <Pre>{detail.text}</Pre>}
      {detail.truncated && <Partial />}
    </Box>
  );
}

/** One tool call or one thought in an opened work row. */
function WorkItem({ entry, source }: { entry: WorkEntry; source: ConversationSource }) {
  const [open, setOpen] = useOpen(source, entry.id);
  const { detail, ...pending } = useDetail(source, entry, open);
  const label = entry.kind === 'tool' ? entry.name : t.thinking;
  const summary = entry.kind === 'tool' ? entry.summary : entry.chars ? t.chars(compactCount(entry.chars)) : '';
  return (
    <Box>
      <ButtonBase
        disableRipple
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        sx={{ width: '100%', justifyContent: 'flex-start', gap: '8px', minHeight: 26, px: '4px', borderRadius: '6px', textAlign: 'left', ...rowSx }}
      >
        {entry.kind === 'tool' ? <StateDot state={entry.state} /> : <Box component="span" sx={{ flex: 'none', width: 7 }} />}
        <Box component="span" sx={{ flex: 'none', fontFamily: FONT_MONO, fontSize: 12, fontWeight: 500, color: entry.kind === 'tool' ? v.on : v.on2 }}>
          {label}
        </Box>
        <Box component="span" sx={{ minWidth: 0, flex: 1, fontFamily: FONT_MONO, fontSize: 12, color: v.on2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {summary}
        </Box>
        {entry.kind === 'tool' && entry.state !== 'done' && entry.state !== 'running' && (
          <Box component="span" sx={{ flex: 'none', fontSize: 12, color: STATE_COLOR[entry.state] }}>
            {t.toolState[entry.state]}
          </Box>
        )}
      </ButtonBase>
      {open &&
        (detail ? (
          entry.kind === 'tool' ? (
            <ToolDetail name={entry.name} detail={detail} />
          ) : (
            <Box sx={{ p: '2px 0 6px 18px' }}>
              <Box component="pre" sx={{ ...preSx, color: v.on2, bgcolor: 'transparent', p: 0, fontFamily: 'inherit', fontSize: 12 }}>
                {detail.text}
              </Box>
            </Box>
          )
        ) : (
          <Box sx={{ pl: '18px' }}>
            <Pending {...pending} />
          </Box>
        ))}
    </Box>
  );
}

/** A run of tool calls and thinking: one quiet row until opened. */
export function WorkRow({ entries, source }: { entries: WorkEntry[]; source: ConversationSource }) {
  const [open, setOpen] = useOpen(source, `work:${entries[0]?.id}`);
  const summary = summarize(entries);
  const lastTool = [...entries].reverse().find((e): e is Extract<WorkEntry, { kind: 'tool' }> => e.kind === 'tool');
  const counts = [summary.tools ? t.tools(summary.tools) : '', summary.thinking ? t.thoughts(summary.thinking) : ''].filter(Boolean).join(' · ');
  return (
    <Box>
      <ButtonBase
        disableRipple
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        sx={{ width: '100%', justifyContent: 'flex-start', gap: '8px', minHeight: 28, px: '4px', borderRadius: '8px', textAlign: 'left', color: v.on2, ...rowSx }}
      >
        <ChevronIcon open={open} size={14} />
        <Box component="span" sx={{ flex: 'none', fontSize: 12, fontWeight: 500 }}>
          {counts}
        </Box>
        {summary.failed > 0 && (
          <Box component="span" sx={{ flex: 'none', fontSize: 12, color: v.error }}>
            {t.failedCount(summary.failed)}
          </Box>
        )}
        {!open && lastTool && (
          <Box component="span" sx={{ minWidth: 0, flex: 1, display: 'flex', alignItems: 'center', gap: '6px', fontFamily: FONT_MONO, fontSize: 12, overflow: 'hidden' }}>
            {summary.running > 0 && <StateDot state="running" />}
            <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{`${lastTool.name} ${lastTool.summary}`}</Box>
          </Box>
        )}
      </ButtonBase>
      {open && (
        <Box sx={{ pl: '14px' }}>
          {entries.map((entry) => (
            <WorkItem key={entry.id} entry={entry} source={source} />
          ))}
        </Box>
      )}
    </Box>
  );
}
