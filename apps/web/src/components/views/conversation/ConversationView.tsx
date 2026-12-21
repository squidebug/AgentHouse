// A session's conversation as a pane shows it: its turns, the newest in view.
// What a turn is made of is next to this file: the entries (entries.tsx), the
// model's work between them (work.tsx), work handed to a delegate
// (DelegationCard.tsx), and whose conversation it is (source.ts).
import { Box, Button, ButtonBase, Typography } from '@mui/material';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import type { ConversationTurn } from '@agenthouse/protocol';
import { useConversation } from '../../../api/conversation';
import { t } from '../../../strings';
import { v } from '../../../theme/tokens';
import { arrange, compactCount, delegationTurns, duration, modelName, type TurnView } from '../../../workspace/conversation';
import { DelegationCard } from './DelegationCard';
import { EntryView } from './entries';
import { Loading, rowSx } from './parts';
import { memoryOf, PAGE, useOpen, type ConversationSource, type DelegateTarget, type DelegationView } from './source';
import { WorkRow } from './work';

// Within this of the bottom, new output keeps the view at the bottom.
const STICK_PX = 80;

/** The model and tokens of a turn; the breakdown behind a click. */
function TurnFooter({ turn, source }: { turn: ConversationTurn; source: ConversationSource }) {
  const [open, setOpen] = useOpen(source, `turn:${turn.index}`);
  const { usage } = turn;
  if (!usage.calls && !turn.model) return null;
  const input = usage.input + usage.cacheRead + usage.cacheWrite;
  const main = [turn.model && modelName(turn.model), turn.effort, `${t.input} ${compactCount(input)}`, `${t.output} ${compactCount(usage.output)}`, turn.durationMs ? duration(turn.durationMs) : null];
  const more = [`${t.uncached} ${compactCount(usage.input)}`, `${t.cacheRead} ${compactCount(usage.cacheRead)}`, `${t.cacheWrite} ${compactCount(usage.cacheWrite)}`, `${t.apiCalls} ${usage.calls}`];
  return (
    <ButtonBase
      disableRipple
      onClick={() => setOpen(!open)}
      aria-expanded={open}
      sx={{ alignSelf: 'flex-start', flexWrap: 'wrap', gap: '2px 0', px: '4px', borderRadius: '6px', fontSize: 12, lineHeight: '18px', color: v.on2, textAlign: 'left', ...rowSx }}
    >
      {[...main, ...(open ? more : [])].filter(Boolean).join(' · ')}
    </ButtonBase>
  );
}

function Turn({ view, source, cards }: { view: TurnView; source: ConversationSource; cards?: React.ReactNode }) {
  return (
    // A turn stands 16px from the line between it and the next: twice the distance between its own parts.
    <Box component="article" aria-label={t.turn(view.turn.index + 1)} sx={{ display: 'flex', flexDirection: 'column', gap: '8px', py: '16px', '& + &': { borderTop: `1px solid ${v.outline}` } }}>
      {view.blocks.map((block) =>
        block.kind === 'work' ? <WorkRow key={block.id} entries={block.entries} source={source} /> : <EntryView key={block.entry.id} entry={block.entry} source={source} />,
      )}
      <TurnFooter turn={view.turn} source={source} />
      {cards}
    </Box>
  );
}

/**
 * A session's conversation, read-only, from its transcript: the newest turns,
 * following as they happen. Drawn again only when the conversation or what it
 * was given changes, not with every status a session reports (its pane is).
 */
export const ConversationView = memo(function ConversationView({
  sessionId,
  agentId = null,
  onOpenAgent,
  delegates,
  onDelegate,
  onDragText,
  delegations,
}: {
  sessionId: string;
  agentId?: string | null;
  onOpenAgent?: (agentId: string) => void;
  delegates?: DelegateTarget[];
  onDelegate?: (childId: string, text: string) => void;
  onDragText?: (entryId: string, text: string) => (event: DragEvent) => void;
  delegations?: DelegationView;
}) {
  const conversation = useConversation(sessionId, agentId);
  const source = useMemo<ConversationSource>(
    () => ({ sessionId, agentId, memory: memoryOf(sessionId, agentId), onOpenAgent, delegates, onDelegate, onDragText }),
    [sessionId, agentId, onOpenAgent, delegates, onDelegate, onDragText],
  );
  const turns = useMemo(() => arrange(conversation.turns, conversation.entries), [conversation]);
  const placed = useMemo(() => delegationTurns(conversation.turns, delegations?.tasks ?? []), [conversation.turns, delegations?.tasks]);
  const cardsAfter = (index: number) =>
    placed.get(index)?.map((task) => <DelegationCard key={task.id} task={task} title={delegations!.titleOf(task.childId)} onDeliver={delegations!.onDeliver} />);
  const { memory } = source;
  const [shown, setShown] = useState(memory.shown);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(memory.fromBottom === null);
  // Put back where the user was reading, once, when the conversation arrives.
  const restored = useRef(false);
  // Showing older turns grows the page above the view: keep what is on screen in place.
  const fromBottom = useRef<number | null>(null);

  useEffect(() => {
    // Another conversation in the same pane: as it was left.
    setShown(memory.shown);
    stick.current = memory.fromBottom === null;
    restored.current = false;
  }, [sessionId, agentId]);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    if (conversation.ready && !restored.current) {
      restored.current = true;
      if (memory.fromBottom !== null) {
        element.scrollTop = element.scrollHeight - memory.fromBottom;
        return;
      }
    }
    if (fromBottom.current !== null) {
      element.scrollTop = element.scrollHeight - fromBottom.current;
      fromBottom.current = null;
    } else if (stick.current) element.scrollTop = element.scrollHeight;
  }, [turns, shown]);

  const hidden = Math.max(0, turns.length - shown);
  return (
    <Box
      ref={scroller}
      onScroll={() => {
        const element = scroller.current;
        if (!element) return;
        stick.current = element.scrollHeight - element.scrollTop - element.clientHeight < STICK_PX;
        // Not before the conversation is back: the empty view's own scroll event would overwrite the place.
        if (restored.current) memory.fromBottom = stick.current ? null : element.scrollHeight - element.scrollTop;
      }}
      sx={{ height: '100%', overflowY: 'auto', pr: '8px', color: v.on }}
    >
      {!conversation.ready && <Loading />}
      {conversation.ready && !turns.length && <Typography sx={{ p: '4px', color: v.on2 }}>{t.noConversation}</Typography>}
      {hidden > 0 && (
        <Button
          size="small"
          onClick={() => {
            const element = scroller.current;
            if (element) fromBottom.current = element.scrollHeight - element.scrollTop;
            memory.shown = shown + PAGE;
            setShown(shown + PAGE);
          }}
          sx={{ mt: '4px', fontSize: 12 }}
        >
          {t.earlierTurns(hidden)}
        </Button>
      )}
      {turns.slice(hidden).map((view) => (
        <Turn key={view.turn.index} view={view} source={source} cards={cardsAfter(view.turn.index)} />
      ))}
      {placed.has(-1) && <Box sx={{ display: 'flex', flexDirection: 'column', gap: '8px', py: '16px' }}>{cardsAfter(-1)}</Box>}
    </Box>
  );
});
