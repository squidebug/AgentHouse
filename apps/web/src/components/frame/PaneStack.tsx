// A stack of the workspace as a card: its panes as tabs where its name was, and
// the pane on top drawn under them (its terminal, its conversation, its
// flow or what is changed in its folder). Where what is dragged over it would land is shown on it.
import { Box, ButtonBase, IconButton, Tooltip, Typography } from '@mui/material';
import { memo, useCallback, useMemo, type DragEvent } from 'react';
import { isAgentBusy, type AgentInfo, type SessionInfo, type ThemeMode } from '@agenthouse/protocol';
import { t } from '../../strings';
import { motion, v } from '../../theme/tokens';
import { childAgents } from '../../workspace/agents';
import { halves } from '../../workspace/arrange';
import type { FlowRow } from '../../workspace/flow';
import { requests } from '../../workspace/requests';
import { paneModes, shownMode, type Drag, type DropTarget, type Pane, type PaneMode, type Side } from '../../workspace/state';
import { sameList } from '../../workspace/store';
import { dispatch, dnd, live } from '../../workspace/stores';
import { useDragging, useIsOver, useLive, useWorkspace } from '../../workspace/use';
import { Boundary } from '../parts/Boundary';
import { ChangesView } from '../views/ChangesView';
import { ConversationView } from '../views/conversation/ConversationView';
import type { DelegateTarget, DelegationView } from '../views/conversation/source';
import { AgentSubtitle, agentDetails, agentTitle, Details, ExternalMark, SessionSubtitle, sessionDetails } from '../parts/Details';
import { FlowView } from '../views/FlowView';
import { agentMood, faceOfAgent, sessionFace, sessionMood } from '../../workspace/characters';
import { Character } from '../parts/Character';
import { BackIcon, ChangesIcon, ChatIcon, ChevronIcon, CloseIcon, DelegateIcon, FlowIcon, Grip, TerminalIcon } from '../parts/icons';
import { keySx } from '../parts/key';
import { AgentStatusIcon, StatusIcon } from '../parts/StatusIcon';
import { switchSide, switchTrack } from '../parts/switch';
import { TerminalView } from '../views/TerminalView';

// Chips for this many sub-agents at most; the tree has them all.
const MAX_CHIPS = 6;
// The head of a stack is about this high: over it, what is dragged lands among the tabs.
const HEAD_PX = 54;
// This near a side of a stack, what is dragged lands on that side, as a stack of its own.
const EDGE = 0.22;
// A stack this narrow keeps the room of its head for the name: the grip and the details toggle give way.
const SLIM = '@container ah-stack (max-width: 380px)';

const MODES = [
  { mode: 'terminal', label: t.terminal, Icon: TerminalIcon },
  { mode: 'conversation', label: t.conversation, Icon: ChatIcon },
  { mode: 'flow', label: t.flow, Icon: FlowIcon },
  { mode: 'changes', label: t.changes, Icon: ChangesIcon },
] as const;

/** Terminal, conversation, flow or changes, as a switch in the pane header; only the modes the session has. */
function ModeSwitch({ mode, modes, onChange }: { mode: PaneMode; modes: PaneMode[]; onChange: (mode: PaneMode) => void }) {
  return (
    <Box role="group" sx={{ flex: 'none', ...switchTrack }}>
      {MODES.filter((m) => modes.includes(m.mode)).map(({ mode: value, label, Icon }) => (
        <Tooltip key={value} title={value === 'terminal' || value === 'conversation' ? t.withModeShortcut(label) : label}>
          <IconButton
            aria-label={label}
            aria-pressed={mode === value}
            onClick={() => onChange(value)}
            sx={{ width: 30, height: 28, ...switchSide(mode === value) }}
          >
            <Icon size={16} />
          </IconButton>
        </Tooltip>
      ))}
    </Box>
  );
}

// What a pane has in it besides its view: the sessions delegated to its session, and the sub-agents its
// session or agent started, a row of chips each. They lie in a tray right under the head, as keys that
// stand out of it. The tray has the tone of the tab on top, and that tab reaches down to it: tab and tray
// are one shape, so the chips read as what is in the pane that shows, not as a second row of tabs. A stack
// of one pane has a name for a head and no tab: there the tray lies under the name.
// With one row of chips the tray is as high as a tab, which the shape needs: a tray lower than its tab reads
// as something else hung under it. Its room is taken from the view under it.
const TAB_PX = 40;
const CHIP_PX = 28;
const CHIP_GAP = 6;
const chipSx = { height: CHIP_PX, display: 'inline-flex', alignItems: 'center', gap: '6px', px: '10px', borderRadius: '8px', fontSize: 12, fontWeight: 500, ...keySx } as const;
const chipRowSx = { position: 'relative', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: `${CHIP_GAP}px`, px: '18px' } as const;
// How far the tray lies in from the sides of its stack, as the view under it does, how round it is, what
// it keeps over and under its chips, and how far above the view it ends.
const TRAY_IN = 12;
const TRAY_ROUND = 10;
const TRAY_PAD = (TAB_PX - CHIP_PX) / 2;
const TRAY_GAP = 4;
/** The tray the rows of chips lie in, one under the other as far apart as the chips of a row that wraps: as wide as the view under them. */
const chipTraySx = {
  flex: 'none',
  position: 'relative',
  display: 'flex',
  flexDirection: 'column',
  rowGap: `${CHIP_GAP}px`,
  p: `${TRAY_PAD}px 0 ${TRAY_PAD + TRAY_GAP}px`,
  '&::before': { content: '""', position: 'absolute', inset: `0 ${TRAY_IN}px ${TRAY_GAP}px`, borderRadius: `${TRAY_ROUND}px`, bgcolor: v.surface2 },
} as const;
/** The same under a first tab that is on top: tab and tray have one left side, so the tray has no corner there. */
const chipTrayLedSx = { ...chipTraySx, '&::before': { ...chipTraySx['&::before'], borderTopLeftRadius: 0 } } as const;

// The room a head with tabs keeps over and under them, and at its sides. The first tab begins a little
// further in, where the tray does.
const TABS_FOOT = 7;
const HEAD_SIDE = 8;
/**
 * The list of tabs over a tray. The room under the tabs is the list's own there, so what the tab on top
 * draws in it shows (a list that scrolls cuts off whatever leaves its box), and a margin gives the room
 * back: the head is as high as it was.
 */
const tabsOverTraySx = { pb: `${TABS_FOOT}px`, mb: `-${TABS_FOOT}px` } as const;
/**
 * The tab on top, over a tray: square below, and under it a piece as wide as the tab that fills the room
 * down to the tray, with a corner on each side that rounds the place where the two meet. The three parts
 * lie next to each other and never one over another: in the dark mode the tone is a veil, and two layers
 * of it would show. Under the pointer the tab keeps its tone, which is the tray's.
 */
const tabOverTraySx = {
  borderRadius: '10px 10px 0 0',
  '&:hover': { bgcolor: v.surface2 },
  '&::after': {
    content: '""',
    position: 'absolute',
    top: '100%',
    left: `-${TABS_FOOT}px`,
    right: `-${TABS_FOOT}px`,
    height: `${TABS_FOOT}px`,
    pointerEvents: 'none',
    background: [
      `radial-gradient(circle at 0 0, transparent ${TABS_FOOT - 0.5}px, ${v.surface2} ${TABS_FOOT}px) left top / ${TABS_FOOT}px ${TABS_FOOT}px no-repeat`,
      `radial-gradient(circle at 100% 0, transparent ${TABS_FOOT - 0.5}px, ${v.surface2} ${TABS_FOOT}px) right top / ${TABS_FOOT}px ${TABS_FOOT}px no-repeat`,
      `linear-gradient(${v.surface2}, ${v.surface2}) ${TABS_FOOT}px 0 / calc(100% - ${2 * TABS_FOOT}px) 100% no-repeat`,
    ].join(', '),
  },
} as const;

/** A session delegated under a pane's session: open it, or drop a piece of the conversation on it to hand it over. */
function DelegateChip({ child }: { child: SessionInfo }) {
  const target = { type: 'delegate' as const, id: child.id };
  const over = useIsOver(target);
  return (
    <ButtonBase
      draggable
      onDragStart={dnd.start({ kind: 'session', id: child.id })}
      onDragOver={dnd.over(target)}
      onDrop={dnd.drop(target)}
      onClick={() => dispatch({ type: 'openNew', sessionId: child.id })}
      aria-label={`${child.title} ${t.delegate}`}
      sx={{ ...chipSx, ...(over ? { boxShadow: `0 0 0 2px ${v.primary}`, bgcolor: v.dropBg } : {}) }}
    >
      <StatusIcon status={child.status} size={12} />
      <Character face={sessionFace(child)} mood={sessionMood(child.status)} size={16} />
      <DelegateIcon size={13} style={{ flex: 'none', color: v.primary }} />
      {child.title}
    </ButtonBase>
  );
}

function DelegateChips({ delegates }: { delegates: SessionInfo[] }) {
  if (!delegates.length) return null;
  return (
    <Box role="group" aria-label={t.delegate} sx={chipRowSx}>
      {delegates.map((child) => (
        <DelegateChip key={child.id} child={child} />
      ))}
    </Box>
  );
}

/** The sub-agents a pane's session or agent started, as chips: busy ones first, then the latest finished. */
function AgentChips({ session, parentId }: { session: SessionInfo; parentId: string | null }) {
  const children = childAgents(session.agents, parentId);
  if (!children.length) return null;
  const busy = children.filter(isAgentBusy);
  const finished = children.filter((a) => !busy.includes(a)).reverse();
  const chips = [...busy, ...finished].slice(0, MAX_CHIPS);
  return (
    <Box role="group" aria-label={t.subagent} sx={chipRowSx}>
      {chips.map((agent: AgentInfo) => (
        <Tooltip key={agent.id} title={agentTitle(agent)}>
          <ButtonBase
            draggable
            onDragStart={dnd.start({ kind: 'agent', id: agent.id, sessionId: session.id })}
            onClick={() => dispatch({ type: 'openNew', sessionId: session.id, agentId: agent.id })}
            aria-label={`${agentTitle(agent)} ${t.openConversation}`}
            sx={chipSx}
          >
            <AgentStatusIcon agent={agent} size={12} />
            <Character face={faceOfAgent(session, agent.id)} mood={agentMood(agent)} size={16} />
            {agent.agentType}
          </ButtonBase>
        </Tooltip>
      ))}
      {children.length > chips.length && <Typography sx={{ fontSize: 12, color: v.on2 }}>{t.moreAgents(children.length - chips.length)}</Typography>}
    </Box>
  );
}

/** A pane of a stack, with the session it shows (its own, or the one its sub-agent belongs to). */
export interface Tab {
  pane: Pane;
  session: SessionInfo;
}

const agentOf = ({ pane, session }: Tab) => (pane.agentId ? session.agents.find((agent) => agent.id === pane.agentId) : undefined);
const titleOf = (tab: Tab) => (tab.pane.agentId ? (agentOf(tab) ? agentTitle(agentOf(tab)!) : t.subagent) : tab.session.title);

/** The character of what a pane shows: its sub-agent's, or its session's. */
function Who({ tab, size }: { tab: Tab; size: number }) {
  const agent = agentOf(tab);
  if (tab.pane.agentId) return agent ? <Character face={faceOfAgent(tab.session, agent.id)} mood={agentMood(agent)} size={size} /> : null;
  return <Character face={sessionFace(tab.session)} mood={sessionMood(tab.session.status)} size={size} />;
}

/** What a pane is called, as a row of the tree calls it: its state, its name, and its model under that. */
function Name({ tab, on }: { tab: Tab; on: boolean }) {
  const agent = agentOf(tab);
  return (
    <>
      {agent ? <AgentStatusIcon agent={agent} /> : <StatusIcon status={tab.session.status} />}
      <Who tab={tab} size={20} />
      <Box component="span" sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', textAlign: 'left' }}>
        <Typography noWrap sx={{ maxWidth: '100%', fontWeight: on ? 600 : 500 }}>
          {titleOf(tab)}
        </Typography>
        {tab.pane.agentId ? agent && <AgentSubtitle agent={agent} /> : <SessionSubtitle session={tab.session} />}
      </Box>
    </>
  );
}

/** Where a tab would be added: shown in the row of tabs, or after the name of a stack with one pane, while something is held over it. */
function TabSlot({ height }: { height: number }) {
  return (
    <Box
      aria-hidden
      sx={{
        flex: '0 3 170px',
        minWidth: 64,
        height,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: '10px',
        outline: `2px dashed ${v.primary}`,
        outlineOffset: '-2px',
        bgcolor: v.dropBg,
        color: v.primary,
        fontWeight: 600,
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        pointerEvents: 'none',
      }}
    >
      {t.addTab}
    </Box>
  );
}

/**
 * The panes of a stack as tabs, where the name of a stack with one pane is. The one on top is a
 * chip in the row and has the cross that closes it; any of them is dragged by itself to another place.
 * Over a tray (`overTray`: the pane on top has chips under the head) the tab on top is one shape with it.
 * `lead` says that nothing stands before the tabs (they begin where the tray under the head does), and
 * `tail` that nothing may stand after them.
 */
function Tabs({ tabs, top, landing, dragging, overTray, lead, tail }: { tabs: Tab[]; top: string; landing: boolean; dragging: Drag | null; overTray: boolean; lead: boolean; tail: boolean }) {
  return (
    <Box
      role="tablist"
      aria-label={t.tabs}
      sx={{
        flex: 1,
        minWidth: 0,
        display: 'flex',
        gap: '4px',
        overflowX: 'auto',
        scrollbarWidth: 'none',
        ...(lead ? { ml: `${TRAY_IN - HEAD_SIDE}px` } : {}),
        ...(overTray ? tabsOverTraySx : {}),
        // Where a narrow stack has nothing after its tabs, they end short of the tray's corner: a tab
        // that reached it would meet the tray where it is round.
        ...(overTray && tail ? { [SLIM]: { mr: `${TRAY_IN - HEAD_SIDE + TABS_FOOT + TRAY_ROUND}px` } } : {}),
      }}
    >
      {tabs.map((tab) => {
        const on = tab.pane.id === top;
        const dragged = dragging?.kind === 'pane' && dragging.id === tab.pane.id;
        return (
          <ButtonBase
            key={tab.pane.id}
            component="div"
            role="tab"
            aria-selected={on}
            aria-label={titleOf(tab)}
            // A tab among many has little room for its name.
            title={titleOf(tab)}
            draggable
            onDragStart={dnd.start({ kind: 'pane', id: tab.pane.id })}
            onClick={() => dispatch({ type: 'focus', paneId: tab.pane.id })}
            sx={{
              // The one that shows keeps its words longest: among many, or in a narrow stack, the others
              // give way down to their state alone.
              flex: on ? '0 1 240px' : '0 3 170px',
              minWidth: on ? 96 : 34,
              height: TAB_PX,
              justifyContent: 'flex-start',
              gap: 1,
              p: '0 6px 0 10px',
              cursor: 'grab',
              opacity: dragged ? 0.5 : 1,
              borderRadius: '10px',
              // A fill tells the one that shows, in either mode: on a card, a key the tone of the card would not.
              bgcolor: on ? v.surface2 : 'transparent',
              transition: `background-color ${motion.fast}`,
              '&:hover': { bgcolor: on ? v.surface3 : v.hover },
              ...(on && overTray ? tabOverTraySx : {}),
            }}
          >
            <Name tab={tab} on={on} />
            {on && (
              <IconButton
                aria-label={`${titleOf(tab)} ${t.closeTab}`}
                onClick={(event) => {
                  event.stopPropagation();
                  dispatch({ type: 'closePane', paneId: tab.pane.id });
                }}
                sx={{ flex: 'none', width: 28, height: 28, color: v.on2 }}
              >
                <CloseIcon size={14} />
              </IconButton>
            )}
          </ButtonBase>
        );
      })}
      {landing && <TabSlot height={TAB_PX} />}
    </Box>
  );
}

const HALF = {
  left: { left: 0, top: 0, bottom: 0, width: '50%' },
  right: { right: 0, top: 0, bottom: 0, width: '50%' },
  top: { top: 0, left: 0, right: 0, height: '50%' },
  bottom: { bottom: 0, left: 0, right: 0, height: '50%' },
} satisfies Record<Side, object>;

/** What may be held over a stack: its pane, its tabs, a side of it. */
type Held = Extract<DropTarget, { type: 'pane' | 'tabs' | 'edge' }>;

/** Where what is dragged would land in a stack: the half of it that would be a stack of its own, or all of it. */
function Landing({ over, drag }: { over: Extract<DropTarget, { type: 'edge' | 'pane' }>; drag: Drag | null }) {
  const where = over.type === 'edge' ? HALF[over.side] : { inset: 0 };
  const says = over.type === 'edge' ? t.openSide[over.side] : drag?.kind === 'pane' ? t.addTab : drag?.kind === 'item' ? t.delegate : t.openHere;
  return (
    <Box
      aria-hidden
      sx={{
        position: 'absolute',
        ...where,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: '16px',
        border: `2px dashed ${v.primary}`,
        bgcolor: v.dropBg,
        color: v.primary,
        fontSize: 14,
        fontWeight: 600,
        pointerEvents: 'none',
      }}
    >
      {says}
    </Box>
  );
}

interface Props {
  stackId: string;
  /** Its panes in the order of the tabs, each with its session; never empty. */
  tabs: Tab[];
  theme: ThemeMode;
  windowsBuild: number | null;
}

/**
 * Drawn again when one of its own sessions changes, or what the workspace says of it (the tab on
 * top, the typing, its mode, what is held over it): not with what other sessions report, nor
 * while a divider next to it is dragged.
 */
export const PaneStack = memo(function PaneStack({ stackId, tabs, theme, windowsBuild }: Props) {
  // Only the pane on top is drawn. A terminal under another tab is taken down, and put up again from
  // the screen the session host keeps when its tab is picked: it is never left in a box without a size.
  const top = useWorkspace((state) => state.stacks.find((stack) => stack.id === stackId)?.top);
  const shown = tabs.find((tab) => tab.pane.id === top) ?? tabs[0]!;
  const { pane, session } = shown;
  const single = tabs.length === 1;
  const active = useWorkspace((state) => state.active === pane.id);
  const open = useWorkspace((state) => Boolean(state.paneOpen[pane.id]));
  const dragging = useDragging();
  const dragged = single && dragging?.kind === 'pane' && dragging.id === pane.id;
  // A sub-agent's pane shows its conversation; it has no terminal of its own.
  const agentId = pane.agentId ?? null;
  const agent = agentOf(shown);
  const hasConversation = agentId ? Boolean(agent?.transcriptPath) : session.transcripts.length > 0;
  // An ended session from an earlier host has only its conversation (and flow) left.
  const modes = paneModes(pane, session);
  const mode = shownMode(useWorkspace((state) => state.paneMode[pane.id]), modes);
  const focus = () => dispatch({ type: 'focus', paneId: pane.id });
  // An agent opened from a conversation takes this pane, with the way back.
  const openAgent = useCallback((id: string) => dispatch({ type: 'drill', paneId: pane.id, sessionId: session.id, agentId: id }), [pane.id, session.id]);
  const links = useLive((all) => all.links);
  const delegations = useLive((all) => all.delegations);
  // The sessions placed under this one, as they are now.
  const placed = useLive((all) => all.links.flatMap((link) => (link.parentId === session.id ? [all.byId.get(link.childId)] : [])).filter((child): child is SessionInfo => Boolean(child)), sameList);
  const openRow = useCallback(
    (row: FlowRow) => {
      if (row.kind === 'agent') dispatch({ type: 'drill', paneId: pane.id, sessionId: row.session.id, agentId: row.agent.id });
      else dispatch({ type: 'drill', paneId: pane.id, sessionId: row.session.id, mode: row.session.screen ? 'terminal' : 'conversation' });
    },
    [pane.id],
  );
  const canGoBack = Boolean(pane.history?.length);
  // A session's pane (not a sub-agent's) hands work to the sessions delegated under it.
  const delegates = agentId ? [] : placed.filter((child) => links.some((l) => l.kind === 'delegate' && l.parentId === session.id && l.childId === child.id));
  // What the conversation needs of them is who they are and what they are called. Kept the same while
  // that is the same, so the conversation is not drawn again each time one of them reports a status.
  const delegateKey = delegates.map((child) => `${child.id}\n${child.title}`).join('\n\n');
  const targets = useMemo<DelegateTarget[]>(() => delegates.map(({ id, title }) => ({ id, title })), [delegateKey]);
  const handOver = useCallback((childId: string, text: string) => requests.delegate(session.id, childId, text), [session.id]);
  const dragText = useCallback((entryId: string, text: string) => dnd.start({ kind: 'item', id: entryId, sessionId: session.id, text }), [session.id]);
  const handed = useMemo<DelegationView>(() => {
    // What a session is called when its card is drawn.
    const nameOf = (id: string) => live.get().byId.get(id)?.title ?? id;
    return {
      tasks: agentId ? [] : delegations.filter((d) => d.parentId === session.id),
      titleOf: nameOf,
      onDeliver: (task) => requests.deliver(task, t.delegationResult(nameOf(task.childId))),
    };
  }, [agentId, delegations, session.id]);
  const title = titleOf(shown);
  // The tray under the head is there only while something lies in it.
  const hasChips = delegates.length > 0 || childAgents(session.agents, agentId).length > 0;
  // Over it, the tab on top is one shape with it; a first tab with nothing before it has the tray's left side.
  const overTray = !single && hasChips;
  const led = overTray && !canGoBack && tabs[0]!.pane.id === pane.id;

  /**
   * Where something dragged over the stack would land: among the tabs over its head, on a side
   * near that side (a stack of its own there, while the two halves would be large enough to be
   * stacks), else in the pane on top. A place that does not take what is dragged gives way to the
   * middle, which a piece of a conversation is always for.
   */
  const landing = (event: DragEvent<HTMLElement>): DropTarget => {
    const box = event.currentTarget.getBoundingClientRect();
    const across = (event.clientX - box.left) / box.width;
    const down = (event.clientY - box.top - HEAD_PX) / (box.height - HEAD_PX);
    const middle: DropTarget = { type: 'pane', id: pane.id };
    const side = (to: Side): DropTarget => (halves(to, box.width, box.height) ? { type: 'edge', id: stackId, side: to } : middle);
    const wanted: DropTarget =
      down < 0 ? { type: 'tabs', id: stackId } : across < EDGE ? side('left') : across > 1 - EDGE ? side('right') : down < EDGE ? side('top') : down > 1 - EDGE ? side('bottom') : middle;
    return dnd.canDrop(wanted) ? wanted : middle;
  };
  // What is held over this stack, if anything is: the place stays the same object while it is the same place.
  const mine = useWorkspace((state): Held | null => {
    const over = state.over;
    return over && ((over.type === 'pane' && over.id === pane.id) || ((over.type === 'tabs' || over.type === 'edge') && over.id === stackId)) ? over : null;
  });
  // A sub-agent to point out in the flow: picked in the tree, or the one this pane came back from.
  const focusAgent = useWorkspace((state) => (state.flowFocus?.paneId === pane.id ? state.flowFocus.agentId : null));

  return (
    <Box
      component="section"
      aria-label={title}
      onDragOver={(event) => dnd.over(landing(event))(event)}
      // A session or a sub-agent shows here, or beside it; a pane joins the tabs or goes to a side; and a
      // piece of a parent's conversation dropped on its delegate's pane is work for it.
      onDrop={(event) => dnd.drop(landing(event))(event)}
      sx={{
        position: 'relative',
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        minWidth: 0,
        minHeight: 0,
        // What is in it follows its own width, which the user shares out, not the window's.
        containerType: 'inline-size',
        containerName: 'ah-stack',
        borderRadius: '16px',
        bgcolor: v.surface,
        // A card; the one that takes the typing is a step higher, inside its outline.
        boxShadow: active ? `0 0 0 2px ${v.primary}, ${v.shadow2}` : `0 0 0 2px transparent, ${v.shadow1}`,
        transition: `box-shadow ${motion.base}`,
        opacity: dragged ? 0.5 : 1,
      }}
    >
      <Box
        className="ah-phead"
        // A stack of one pane is dragged by its head; with tabs, each tab is dragged by itself.
        draggable={single}
        onDragStart={single ? dnd.start({ kind: 'pane', id: pane.id }) : undefined}
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: single ? '10px' : '6px',
          p: single ? '10px 8px 8px 10px' : `${TABS_FOOT}px ${HEAD_SIDE}px`,
          cursor: single ? 'grab' : 'default',
          [SLIM]: { gap: '6px', '& .ah-grip': { display: 'none' } },
        }}
      >
        {single && <Grip className="ah-grip" />}
        {canGoBack && (
          <Tooltip title={t.back}>
            <IconButton aria-label={t.back} onClick={() => dispatch({ type: 'back', paneId: pane.id })} sx={{ flex: 'none', width: 32, height: 32, ml: single ? '-6px' : 0, color: v.on2 }}>
              <BackIcon size={16} />
            </IconButton>
          </Tooltip>
        )}
        {single ? (
          <>
            {agent ? <AgentStatusIcon agent={agent} /> : <StatusIcon status={session.status} />}
            <Who tab={shown} size={24} />
            <ButtonBase
              onClick={() => dispatch({ type: 'focus', paneId: pane.id })}
              sx={{ flex: 1, minWidth: 0, flexDirection: 'column', alignItems: 'flex-start', textAlign: 'left', borderRadius: '6px' }}
            >
              <Typography noWrap sx={{ maxWidth: '100%', fontSize: 14, lineHeight: '20px', fontWeight: 600 }}>
                {title}
              </Typography>
              {agentId ? agent && <AgentSubtitle agent={agent} /> : <SessionSubtitle session={session} />}
            </ButtonBase>
            {/* No higher than the buttons of the head, which keeps its height. */}
            {mine?.type === 'tabs' && <TabSlot height={36} />}
          </>
        ) : (
          <Tabs tabs={tabs} top={pane.id} landing={mine?.type === 'tabs'} dragging={dragging} overTray={overTray} lead={!canGoBack} tail={modes.length <= 1} />
        )}
        {!agentId && session.state === 'exited' && (
          <Box component="span" sx={{ flex: 'none', height: 26, px: 1.25, display: 'inline-flex', alignItems: 'center', borderRadius: '8px', bgcolor: v.surface2, fontSize: 12 }}>
            {t.exited}
          </Box>
        )}
        {!agentId && session.external && <ExternalMark big />}
        {modes.length > 1 && <ModeSwitch mode={mode} modes={modes} onChange={(next) => dispatch({ type: 'setMode', paneId: pane.id, mode: next })} />}
        <IconButton
          aria-label={`${title} ${t.details}`}
          aria-expanded={open}
          onClick={() => dispatch({ type: 'togglePane', id: pane.id })}
          // In a narrow stack it stays only while the details are open, to close them: the tree has them too.
          sx={{ flex: 'none', width: 36, height: 36, color: v.on2, ...(open ? {} : { [SLIM]: { display: 'none' } }) }}
        >
          <ChevronIcon open={open} size={16} />
        </IconButton>
        {single && (
          <IconButton aria-label={`${title} ${t.closePane}`} onClick={() => dispatch({ type: 'closePane', paneId: pane.id })} sx={{ width: 36, height: 36, color: v.on2 }}>
            <CloseIcon size={16} />
          </IconButton>
        )}
      </Box>
      {/* Right under the head, before the details: the tab on top reaches down to it. */}
      {hasChips && (
        <Box sx={led ? chipTrayLedSx : chipTraySx}>
          <DelegateChips delegates={delegates} />
          <AgentChips session={session} parentId={agentId} />
        </Box>
      )}
      {open && (
        <Box sx={{ px: '8px' }}>
          <Details items={agent ? () => agentDetails(agent, session.agents, session) : sessionDetails(session)} running={agent?.endedAt === null} />
        </Box>
      )}
      <Box
        role={single ? undefined : 'tabpanel'}
        onPointerDown={mode !== 'terminal' ? focus : undefined}
        sx={{ flex: 1, minHeight: 0, m: '0 12px 12px', p: mode !== 'terminal' ? '4px 4px 4px 14px' : '8px 4px 4px 10px', borderRadius: '10px', bgcolor: v.termBg, boxShadow: v.well, overflow: 'hidden' }}
      >
        <Boundary resetKey={`${pane.id}/${pane.sessionId}/${agentId}/${mode}`} fallback={<Typography sx={{ p: 1, color: v.termDim }}>{t.cannotShow}</Typography>}>
          {mode === 'changes' ? (
            <ChangesView key={session.id} sessionId={session.id} turn={session.status.value} />
          ) : mode === 'flow' ? (
            <FlowView session={session} placed={placed} links={links} focusAgent={focusAgent} onOpen={openRow} />
          ) : mode === 'conversation' && hasConversation ? (
            <ConversationView
              sessionId={session.id}
              agentId={agentId}
              onOpenAgent={openAgent}
              delegates={targets}
              onDelegate={handOver}
              onDragText={dragText}
              delegations={handed}
            />
          ) : agentId ? (
            <Typography sx={{ p: 1, color: v.termDim }}>{t.noConversation}</Typography>
          ) : session.screen ? (
            <TerminalView sessionId={session.id} mode={theme} windowsBuild={windowsBuild} onFocus={focus} autoFocus={active} />
          ) : (
            <Typography sx={{ p: 1, color: v.termDim }}>{t.noScreen}</Typography>
          )}
        </Boundary>
      </Box>
      {mine && mine.type !== 'tabs' && <Landing over={mine} drag={dragging} />}
    </Box>
  );
});
