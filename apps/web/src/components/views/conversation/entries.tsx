// What a turn is made of besides the model's work: the prompt, the answers,
// the notices, a slash command, a sub-agent the model started and its report.
import { Box, Button, ButtonBase, IconButton, Menu, MenuItem, Tooltip, Typography } from '@mui/material';
import { useState } from 'react';
import type { ConversationEntry } from '@agenthouse/protocol';
import { t } from '../../../strings';
import { FONT_MONO } from '../../../theme/theme';
import { v } from '../../../theme/tokens';
import { compactCount, duration } from '../../../workspace/conversation';
import { BranchIcon, ChatIcon, ChevronIcon, ClockIcon, DelegateIcon } from '../../parts/icons';
import { MarkdownText } from '../../parts/Markdown';
import { hoverSx, Partial, Pending, Pre, rowSx, STATE_COLOR, StateDot } from './parts';
import { useDetail, useOpen, type ConversationSource } from './source';

/**
 * An answer of the model. With sessions delegated under this one it has a
 * handle: dragged to one of them, or clicked for a menu, it hands the answer
 * over. Only the handle drags, so the text can still be selected and copied.
 */
function AnswerText({ entry, source }: { entry: Extract<ConversationEntry, { kind: 'text' }>; source: ConversationSource }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const delegates = source.delegates ?? [];
  if (!delegates.length || !source.onDelegate) {
    return (
      <Box>
        <MarkdownText text={entry.text} />
        {entry.truncated && <Partial />}
      </Box>
    );
  }
  return (
    <Box
      className="ah-answer"
      sx={{ position: 'relative', m: '-4px -6px', p: '4px 34px 4px 6px', borderRadius: '8px', ...hoverSx, '&:hover .ah-hand': { opacity: 1 } }}
    >
      <MarkdownText text={entry.text} />
      {entry.truncated && <Partial />}
      <Tooltip title={t.delegateAction}>
        <IconButton
          className="ah-hand"
          aria-label={t.delegateAction}
          aria-haspopup="menu"
          draggable={Boolean(source.onDragText)}
          onDragStart={source.onDragText?.(entry.id, entry.text)}
          onClick={(event) => setAnchor(event.currentTarget)}
          sx={{ position: 'absolute', top: 2, right: 2, width: 28, height: 28, color: v.primary, cursor: 'grab', opacity: anchor ? 1 : 0, '&:focus-visible': { opacity: 1 } }}
        >
          <DelegateIcon size={15} />
        </IconButton>
      </Tooltip>
      <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)} slotProps={{ list: { 'aria-label': t.delegateTo } }}>
        {delegates.map((child) => (
          <MenuItem
            key={child.id}
            onClick={() => {
              setAnchor(null);
              source.onDelegate?.(child.id, entry.text);
            }}
            sx={{ fontSize: 13 }}
          >
            {child.title}
          </MenuItem>
        ))}
      </Menu>
    </Box>
  );
}

function Prompt({ entry, source }: { entry: Extract<ConversationEntry, { kind: 'prompt' }>; source: ConversationSource }) {
  const [full, setFull] = useOpen(source, `full:${entry.id}`);
  const { detail, ...pending } = useDetail(source, entry, full);
  // Not typed by the user: another agent's message, or a prompt the CLI gave the session on a schedule.
  const sender = entry.from ?? (entry.scheduled ? t.scheduledPrompt : null);
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'flex-start' }}>
      {sender && (
        <Typography sx={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: 12, color: v.on2 }}>
          {entry.from ? <BranchIcon size={13} /> : <ClockIcon size={13} />}
          {sender}
        </Typography>
      )}
      <Box
        sx={{
          maxWidth: '100%',
          p: '8px 12px',
          borderRadius: '12px',
          bgcolor: sender ? 'transparent' : v.surface3,
          border: sender ? `1px solid ${v.outline}` : 'none',
          fontSize: 13,
          lineHeight: '20px',
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
        }}
      >
        {detail?.text ?? entry.text}
        {entry.images > 0 && (
          <Box component="span" sx={{ display: 'block', mt: '4px', fontSize: 12, color: v.on2 }}>
            {t.images(entry.images)}
          </Box>
        )}
      </Box>
      {entry.truncated &&
        !detail &&
        (full ? (
          <Pending {...pending} />
        ) : (
          <Button size="small" onClick={() => setFull(true)} sx={{ minHeight: 24, px: 1, fontSize: 12 }}>
            {t.showAll}
          </Button>
        ))}
    </Box>
  );
}

function Notice({ entry, source }: { entry: Extract<ConversationEntry, { kind: 'notice' }>; source: ConversationSource }) {
  const [open, setOpen] = useOpen(source, entry.id);
  const { detail, ...pending } = useDetail(source, entry, open);
  const error = entry.notice === 'api_error';
  const label = error && entry.text ? `${t.notice.api_error} · ${entry.text}` : t.notice[entry.notice];
  const line = <Box component="span" sx={{ flex: 1, height: '1px', bgcolor: v.outline }} />;
  return (
    <Box>
      <ButtonBase
        disableRipple
        disabled={entry.notice !== 'compacted'}
        onClick={() => setOpen(!open)}
        aria-expanded={entry.notice === 'compacted' ? open : undefined}
        sx={{ width: '100%', gap: '10px', py: '2px', fontSize: 12, color: error ? v.error : v.on2 }}
      >
        {line}
        <Box component="span" sx={{ maxWidth: '80%', overflowWrap: 'anywhere' }}>
          {label}
        </Box>
        {line}
      </ButtonBase>
      {open && (detail ? <Pre>{detail.text}</Pre> : <Pending {...pending} />)}
    </Box>
  );
}

function Command({ entry }: { entry: Extract<ConversationEntry, { kind: 'command' }> }) {
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'flex-start' }}>
      <Box component="span" sx={{ px: '8px', py: '2px', borderRadius: '6px', bgcolor: v.surface2, fontFamily: FONT_MONO, fontSize: 12 }}>
        {[entry.name, entry.args].filter(Boolean).join(' ')}
      </Box>
      {entry.output && <Box sx={{ fontSize: 12, color: v.on2, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{entry.output}</Box>}
    </Box>
  );
}

/** A sub-agent the model started: opened, what it reported; its own conversation is a click away. */
function Agent({ entry, source }: { entry: Extract<ConversationEntry, { kind: 'agent' }>; source: ConversationSource }) {
  const [open, setOpen] = useOpen(source, entry.id);
  const { detail, ...pending } = useDetail(source, entry, open);
  const { onOpenAgent } = source;
  return (
    <Box sx={{ position: 'relative', border: `1px solid ${v.outline}`, borderRadius: '12px', overflow: 'hidden' }}>
      {entry.agentId && onOpenAgent && (
        <Tooltip title={t.openConversation}>
          <IconButton
            aria-label={`${entry.description} ${t.openConversation}`}
            onClick={() => onOpenAgent(entry.agentId!)}
            sx={{ position: 'absolute', top: 2, right: 34, width: 32, height: 32, color: v.on2 }}
          >
            <ChatIcon size={15} />
          </IconButton>
        </Tooltip>
      )}
      <ButtonBase
        disableRipple
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        sx={{ width: '100%', justifyContent: 'flex-start', gap: '8px', p: '8px 12px', pr: entry.agentId && onOpenAgent ? '72px' : '36px', textAlign: 'left', ...rowSx }}
      >
        <StateDot state={entry.state} />
        <BranchIcon size={15} style={{ flex: 'none', color: v.on2 }} />
        <Box component="span" sx={{ flex: 'none', fontSize: 12, fontWeight: 600 }}>
          {entry.agentType ?? t.subagent}
        </Box>
        <Box component="span" sx={{ minWidth: 0, flex: 1, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {entry.description}
        </Box>
        {entry.state !== 'done' && (
          <Box component="span" sx={{ flex: 'none', fontSize: 12, color: STATE_COLOR[entry.state] }}>
            {t.toolState[entry.state]}
          </Box>
        )}
        <Box component="span" sx={{ position: 'absolute', right: 12, top: 10, display: 'inline-flex', color: v.on2 }}>
          <ChevronIcon open={open} size={14} />
        </Box>
      </ButtonBase>
      {open && <Box sx={{ p: '0 12px 10px 12px' }}>{detail ? detail.text ? <MarkdownText text={detail.text} /> : null : <Pending {...pending} />}</Box>}
    </Box>
  );
}

/** A background agent reported back; its report opens below. */
function Task({ entry, source }: { entry: Extract<ConversationEntry, { kind: 'task' }>; source: ConversationSource }) {
  const [open, setOpen] = useOpen(source, entry.id);
  const { detail, ...pending } = useDetail(source, entry, open);
  const facts = [entry.tokens ? `${t.tokens} ${compactCount(entry.tokens)}` : null, entry.durationMs ? duration(entry.durationMs) : null].filter(Boolean).join(' · ');
  return (
    <Box>
      <ButtonBase
        disableRipple
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        sx={{ width: '100%', justifyContent: 'flex-start', gap: '8px', minHeight: 28, px: '4px', borderRadius: '8px', textAlign: 'left', color: v.on2, ...rowSx }}
      >
        <StateDot state={entry.state} />
        <BranchIcon size={14} style={{ flex: 'none' }} />
        <Box component="span" sx={{ flex: 'none', fontSize: 12, fontWeight: 600, color: entry.state === 'done' ? v.on : STATE_COLOR[entry.state] }}>
          {t.report[entry.state] ?? t.report.done}
        </Box>
        <Box component="span" sx={{ minWidth: 0, flex: 1, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {[entry.description, facts].filter(Boolean).join(' · ')}
        </Box>
        <ChevronIcon open={open} size={14} />
      </ButtonBase>
      {open && <Box sx={{ p: '2px 4px 6px 26px' }}>{detail ? detail.text ? <MarkdownText text={detail.text} /> : null : <Pending {...pending} />}</Box>}
    </Box>
  );
}

/** An entry of a turn that is not the model's work: whichever of the above it is. */
export function EntryView({ entry, source }: { entry: ConversationEntry; source: ConversationSource }) {
  switch (entry.kind) {
    case 'prompt':
      return <Prompt entry={entry} source={source} />;
    case 'text':
      return <AnswerText entry={entry} source={source} />;
    case 'notice':
      return <Notice entry={entry} source={source} />;
    case 'command':
      return <Command entry={entry} />;
    case 'agent':
      return <Agent entry={entry} source={source} />;
    case 'task':
      return <Task entry={entry} source={source} />;
    default:
      return null;
  }
}
