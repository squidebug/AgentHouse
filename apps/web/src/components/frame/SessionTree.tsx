import { Box, Button, ButtonBase, Collapse, IconButton, Menu, MenuItem, Tooltip, Typography } from '@mui/material';
import { memo, useMemo, useState } from 'react';
import { isAgentBusy, isTaskRunning, type AgentInfo, type LinkKind, type SessionInfo } from '@agenthouse/protocol';
import { t } from '../../strings';
import { motion, v } from '../../theme/tokens';
import { agentRows, SHOWN_FINISHED } from '../../workspace/agents';
import { scheduleText, scheduleTitle, SHOWN_ENDED, taskNote, taskRows, taskTitle, taskType } from '../../workspace/background';
import { requests } from '../../workspace/requests';
import { canResume } from '../../workspace/sessions';
import { sameList } from '../../workspace/store';
import { dispatch, dnd } from '../../workspace/stores';
import { foldEnded, sameNode, sessionTree, topSessions, type FolderGroup, type SessionNode } from '../../workspace/tree';
import { useCanDrop, useIsOver, useLive, useRowOpen, useSession, useWorkspace } from '../../workspace/use';
import { AgentSubtitle, agentDetails, agentTitle, Details, ExternalMark, scheduleDetails, SessionSubtitle, sessionDetails, taskDetails, type Detail } from '../parts/Details';
import { ChevronIcon, ClockIcon, DelegateIcon, Grip, LinkIcon, PlusIcon } from '../parts/icons';
import { keySx } from '../parts/key';
import { LibraryButtons } from '../dialogs/Library';
import { agentMood, faceOfAgent, sessionFace, sessionMood } from '../../workspace/characters';
import { Character } from '../parts/Character';
import { AgentStatusIcon, StatusIcon, TaskStatusIcon } from '../parts/StatusIcon';

// Each level of nesting moves a row this far in.
const INDENT = 18;

const smallButton = { minHeight: 28, px: 1.5, fontSize: 12 } as const;

/**
 * What can be done about a session, in its opened details: keys that stand out of the tray they lie
 * in, with a face and a shadow of their own, and a step up under the pointer.
 */
const actionButton = { ...smallButton, fontWeight: 500, ...keySx } as const;

/**
 * A row. The row of what a pane shows is a card on the page; the others lie flat on it. Under the
 * pointer every row takes the same veil, laid between its face and what is on it, so it reads the
 * same on a card as on the page.
 */
const rowSx = (card: boolean) =>
  ({
    position: 'relative',
    isolation: 'isolate',
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    // Apart from the row above: two cards never touch, and a card's shadow has somewhere to fall.
    mt: '4px',
    borderRadius: '10px',
    bgcolor: card ? v.surface : 'transparent',
    boxShadow: card ? v.shadow1 : 'none',
    transition: `background-color ${motion.fast}, box-shadow ${motion.base}`,
    cursor: 'grab',
    '&::before': { content: '""', position: 'absolute', inset: 0, zIndex: -1, borderRadius: 'inherit', bgcolor: v.hover, opacity: 0, transition: `opacity ${motion.fast}` },
    '&:hover::before': { opacity: 1 },
  }) as const;

// A quiet line of the tree that folds rows away or brings them back.
const foldSx = { borderRadius: '6px', fontSize: 12, color: v.on2, transition: `background-color ${motion.fast}`, '&:hover': { bgcolor: v.hover } } as const;

/** The corner line in front of a nested row. */
function Connector() {
  return (
    <Box
      component="span"
      aria-hidden
      sx={{ flex: 'none', width: 8, height: 16, mt: '-10px', borderLeft: `1.5px solid ${v.outline}`, borderBottom: `1.5px solid ${v.outline}`, borderBottomLeftRadius: '5px' }}
    />
  );
}

interface AgentRowProps {
  session: SessionInfo;
  agent: AgentInfo;
  depth: number;
  /** A pane shows it. */
  shown: boolean;
  /** The pane that takes the typing does. */
  current: boolean;
}

/** A sub-agent under its session (or under the agent that started it): opens its session's flow, with it pointed out. */
const AgentRow = memo(function AgentRow({ session, agent, depth, shown, current }: AgentRowProps) {
  const key = `${session.id}/${agent.id}`;
  const open = useRowOpen(key);
  const dragged = useWorkspace((state) => state.drag?.kind === 'agent' && state.drag.id === agent.id);
  const title = agentTitle(agent);
  return (
    <Box>
      <Box
        className="ah-row"
        draggable
        onDragStart={dnd.start({ kind: 'agent', id: agent.id, sessionId: session.id })}
        sx={{ ...rowSx(shown), minHeight: 40, p: `2px 4px 2px ${4 + depth * INDENT}px`, opacity: dragged ? 0.45 : 1 }}
      >
        <Grip className="ah-grip" />
        <Connector />
        <AgentStatusIcon agent={agent} />
        <Character face={faceOfAgent(session, agent.id)} mood={agentMood(agent)} size={16} />
        <ButtonBase
          onClick={() => dispatch({ type: 'open', sessionId: session.id, mode: 'flow', focusAgent: agent.id })}
          aria-label={t.open(title)}
          sx={{ flex: 1, minWidth: 0, flexDirection: 'column', alignItems: 'flex-start', textAlign: 'left', py: '2px', borderRadius: '6px' }}
        >
          <Typography noWrap sx={{ maxWidth: '100%', fontWeight: current ? 600 : 500, color: isAgentBusy(agent) ? v.on : v.on2 }}>
            {title}
          </Typography>
          <AgentSubtitle agent={agent} />
        </ButtonBase>
        <IconButton aria-label={`${title} ${t.details}`} aria-expanded={open} onClick={() => dispatch({ type: 'toggleRow', id: key })} sx={{ width: 36, height: 36, color: v.on2 }}>
          <ChevronIcon open={open} size={16} />
        </IconButton>
      </Box>
      <Collapse in={open} unmountOnExit>
        <Details page items={() => agentDetails(agent, session.agents, session)} inset={22 + depth * INDENT} running={agent.endedAt === null} />
      </Collapse>
    </Box>
  );
});

/** A session's sub-agents as nested rows below it; finished ones fold away when there are many. */
function AgentRows({ session, base }: { session: SessionInfo; base: number }) {
  const allKey = `${session.id}#agents`;
  const all = useRowOpen(allKey);
  const { rows, folded } = agentRows(session.agents, all);
  const finished = session.agents.filter((a) => !isAgentBusy(a)).length;
  // Those of them a pane shows, and the one the pane that takes the typing shows.
  const shown = useWorkspace((state) => state.panes.filter((p) => p.sessionId === session.id && p.agentId).map((p) => p.agentId), sameList);
  const current = useWorkspace((state) => state.panes.find((p) => p.id === state.active && p.sessionId === session.id)?.agentId);
  return (
    <Box role="group" aria-label={`${session.title} ${t.subagent}`}>
      {rows.map(({ agent, depth }) => (
        <AgentRow key={agent.id} session={session} agent={agent} depth={base + depth} shown={shown.includes(agent.id)} current={agent.id === current} />
      ))}
      {(folded > 0 || (all && finished > SHOWN_FINISHED)) && (
        <ButtonBase
          onClick={() => dispatch({ type: 'toggleRow', id: allKey })}
          aria-expanded={all}
          sx={{ ...foldSx, minHeight: 28, mt: '2px', ml: `${30 + (base + 1) * INDENT}px`, px: '6px' }}
        >
          {folded > 0 ? t.finishedAgents(folded) : t.foldAgents}
        </ButtonBase>
      )}
    </Box>
  );
}

interface WorkRowProps {
  /** Its key among the opened rows. */
  id: string;
  depth: number;
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  /** Over: its title steps back, like an ended session's. */
  quiet: boolean;
  details: () => Detail[];
  /** Its details say how long it has run, and it still runs. */
  running?: boolean;
}

/**
 * Something a session left running or set for later, under it like a sub-agent. There is nothing of
 * its own to show in a pane, so the row neither drags nor opens one: it opens its details.
 */
function WorkRow({ id, depth, icon, title, subtitle, quiet, details, running = false }: WorkRowProps) {
  const open = useRowOpen(id);
  return (
    <Box>
      <Box className="ah-row" sx={{ ...rowSx(false), cursor: 'default', minHeight: 40, p: `2px 4px 2px ${4 + depth * INDENT}px` }}>
        {/* Where a row that drags has its grip. */}
        <Box component="span" aria-hidden sx={{ flex: 'none', width: 8 }} />
        <Connector />
        {icon}
        <ButtonBase
          onClick={() => dispatch({ type: 'toggleRow', id })}
          aria-label={`${title} ${t.details}`}
          aria-expanded={open}
          sx={{ flex: 1, minWidth: 0, justifyContent: 'flex-start', gap: 1, textAlign: 'left', py: '2px', borderRadius: '6px' }}
        >
          <Box sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
            <Typography noWrap sx={{ maxWidth: '100%', fontWeight: 500, color: quiet ? v.on2 : v.on }}>
              {title}
            </Typography>
            <Typography noWrap sx={{ maxWidth: '100%', fontSize: 12, lineHeight: '16px', color: v.on2 }}>
              {subtitle}
            </Typography>
          </Box>
          <Box component="span" sx={{ flex: 'none', width: 36, height: 36, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: v.on2 }}>
            <ChevronIcon open={open} size={16} />
          </Box>
        </ButtonBase>
      </Box>
      <Collapse in={open} unmountOnExit>
        <Details page items={details} inset={22 + depth * INDENT} running={running} />
      </Collapse>
    </Box>
  );
}

/** A session's background tasks (ended ones fold away when there are many) and the prompts scheduled for it. */
function WorkRows({ session, depth }: { session: SessionInfo; depth: number }) {
  const allKey = `${session.id}#tasks`;
  const all = useRowOpen(allKey);
  const { rows, folded } = taskRows(session.tasks, all);
  const ended = session.tasks.filter((task) => !isTaskRunning(task)).length;
  const now = Date.now();
  return (
    <Box role="group" aria-label={`${session.title} ${t.backgroundWork}`}>
      {rows.map((task) => (
        <WorkRow
          key={task.id}
          id={`${session.id}/task/${task.id}`}
          icon={<TaskStatusIcon task={task} />}
          title={taskTitle(task)}
          subtitle={[taskType(task), taskNote(task)].filter(Boolean).join(' · ')}
          quiet={!isTaskRunning(task)}
          details={() => taskDetails(task)}
          running={task.endedAt === null}
          depth={depth}
        />
      ))}
      {(folded > 0 || (all && ended > SHOWN_ENDED)) && (
        <ButtonBase onClick={() => dispatch({ type: 'toggleRow', id: allKey })} aria-expanded={all} sx={{ ...foldSx, minHeight: 28, mt: '2px', ml: `${30 + depth * INDENT}px`, px: '6px' }}>
          {folded > 0 ? t.finishedAgents(folded) : t.foldAgents}
        </ButtonBase>
      )}
      {session.schedules.map((job) => (
        <WorkRow
          key={job.id}
          id={`${session.id}/schedule/${job.id}`}
          icon={<ClockIcon role="img" aria-label={t.scheduled} size={14} style={{ flex: 'none', color: v.on2 }} />}
          title={scheduleTitle(job)}
          subtitle={[scheduleText(job, now), job.runs ? t.runCount(job.runs) : null].filter(Boolean).join(' · ')}
          quiet={false}
          details={() => scheduleDetails(job)}
          depth={depth}
        />
      ))}
    </Box>
  );
}

/**
 * "하위 세션으로 전환" without dragging: the session at the top to go under, then how, as after a drop: grouped
 * with it, or delegated to. One menu after the other, each with the keyboard on its first line.
 * Nothing while there is no other session at the top to go under.
 */
function NestMenu({ session }: { session: SessionInfo }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [parent, setParent] = useState<SessionInfo | null>(null);
  const sessions = useLive((all) => all.sessions);
  const links = useLive((all) => all.links);
  const candidates = topSessions(sessions, links).filter((s) => s.id !== session.id);
  if (!candidates.length) return null;
  const close = () => {
    setAnchor(null);
    setParent(null);
  };
  const place = (kind: LinkKind) => {
    if (parent) requests.link(session.id, parent.id, kind);
    close();
  };
  return (
    <>
      <Button size="small" color="inherit" aria-haspopup="menu" onClick={(event) => setAnchor(event.currentTarget)} sx={actionButton}>
        {t.nest}
      </Button>
      <Menu anchorEl={anchor} open={Boolean(anchor) && !parent} onClose={close} slotProps={{ list: { 'aria-label': t.nestUnder } }}>
        {candidates.map((candidate) => (
          <MenuItem key={candidate.id} onClick={() => setParent(candidate)} sx={{ fontSize: 13 }}>
            {candidate.title}
          </MenuItem>
        ))}
      </Menu>
      <Menu anchorEl={anchor} open={Boolean(anchor) && Boolean(parent)} onClose={close} slotProps={{ list: { 'aria-label': `${session.title} → ${parent?.title ?? ''}` } }}>
        <MenuItem onClick={() => place('group')} sx={{ gap: 1, fontSize: 13 }}>
          <LinkIcon size={14} style={{ flex: 'none', color: v.on2 }} />
          {t.groupAction}
        </MenuItem>
        <MenuItem onClick={() => place('delegate')} sx={{ gap: 1, fontSize: 13 }}>
          <DelegateIcon size={14} style={{ flex: 'none', color: v.primary }} />
          {t.delegateAction}
        </MenuItem>
      </Menu>
    </>
  );
}

interface BranchProps {
  node: SessionNode;
  depth: number;
  onEnd: (id: string) => void;
  onResume: (id: string) => void;
}

/**
 * A session row, what is under it (its sub-agents, the sessions placed under it), and the choice
 * when one is dropped on it. Drawn again when its session changes, or one under it, or what the
 * workspace says of it (opened, shown in a pane, dragged, something held over it): not with the
 * status every other session reports.
 */
const SessionBranch = memo(
  function SessionBranch({ node, depth, onEnd, onResume }: BranchProps) {
    const { session, link } = node;
    const open = useRowOpen(session.id);
    const dragged = useWorkspace((state) => state.drag?.kind === 'session' && state.drag.id === session.id);
    const nest = { type: 'nest' as const, id: session.id };
    const over = useIsOver(nest);
    const parentTitle = useLive((all) => (link ? all.byId.get(link.parentId)?.title : undefined));
    const pending = useWorkspace((state) => (state.pending?.parentId === session.id ? state.pending : null));
    const placing = useSession(pending?.childId);
    const delegated = link?.kind === 'delegate';
    // A pane shows this session; the pane that takes the typing does.
    const shown = useWorkspace((state) => state.panes.some((p) => p.sessionId === session.id && !p.agentId));
    const current = useWorkspace((state) => state.panes.some((p) => p.id === state.active && p.sessionId === session.id && !p.agentId));
    // Asked for only while the row is open.
    const details = () => {
      const list = sessionDetails(session);
      if (parentTitle !== undefined) list.splice(1, 0, { k: delegated ? t.delegate : t.group, v: parentTitle });
      return list;
    };
    return (
      <Box>
        <Box
          className="ah-row"
          draggable
          onDragStart={dnd.start({ kind: 'session', id: session.id })}
          onDragOver={dnd.over(nest)}
          onDrop={dnd.drop(nest)}
          sx={{
            ...rowSx(shown),
            minHeight: 44,
            p: `2px 4px 2px ${4 + depth * INDENT}px`,
            ...(over && { bgcolor: v.dropBg, boxShadow: `inset 0 0 0 2px ${v.primary}` }),
            opacity: dragged ? 0.45 : 1,
          }}
        >
          <Grip className="ah-grip" />
          {depth > 0 && <Connector />}
          <StatusIcon status={session.status} />
          <Character face={sessionFace(session)} mood={sessionMood(session.status)} size={20} />
          <ButtonBase
            onClick={() => dispatch({ type: 'open', sessionId: session.id })}
            aria-label={t.open(session.title)}
            sx={{ flex: 1, minWidth: 0, flexDirection: 'column', alignItems: 'flex-start', textAlign: 'left', py: '3px', borderRadius: '6px' }}
          >
            <Typography noWrap sx={{ maxWidth: '100%', fontWeight: current ? 600 : 500, color: session.state === 'exited' ? v.on2 : v.on }}>
              {session.title}
            </Typography>
            <SessionSubtitle session={session} />
          </ButtonBase>
          {session.external && <ExternalMark />}
          {link &&
            (delegated ? (
              <DelegateIcon role="img" aria-label={t.delegate} size={14} style={{ flex: 'none', color: v.primary }} />
            ) : (
              <LinkIcon role="img" aria-label={t.group} size={14} style={{ flex: 'none', color: v.on2 }} />
            ))}
          <IconButton aria-label={`${session.title} ${t.details}`} aria-expanded={open} onClick={() => dispatch({ type: 'toggleRow', id: session.id })} sx={{ width: 36, height: 36, color: v.on2 }}>
            <ChevronIcon open={open} size={16} />
          </IconButton>
        </Box>
        <Collapse in={open} unmountOnExit>
          <Details page items={details} inset={22 + depth * INDENT}>
            {/* A session only watched is read and nothing more: its details have no keys. */}
            {session.external ? undefined : (
              <>
                {canResume(session) && (
                  <Button size="small" color="inherit" onClick={() => onResume(session.id)} sx={actionButton}>
                    {t.resumeSession}
                  </Button>
                )}
                {link ? (
                  <Button size="small" color="inherit" onClick={() => requests.link(session.id, null)} sx={actionButton}>
                    {t.toTop}
                  </Button>
                ) : (
                  !node.children.length && <NestMenu session={session} />
                )}
                {/* What ends or removes the session stands apart, at the other end of the line: of a line of its own when the others fill one. */}
                {session.state === 'running' ? (
                  <Button size="small" color="inherit" onClick={() => onEnd(session.id)} sx={{ ...actionButton, ml: 'auto', color: v.error }}>
                    {t.endSession}
                  </Button>
                ) : (
                  <Button size="small" color="inherit" onClick={() => requests.remove(session.id)} sx={{ ...actionButton, ml: 'auto' }}>
                    {t.removeSession}
                  </Button>
                )}
              </>
            )}
          </Details>
        </Collapse>
        {pending && placing && (
          <Box role="group" aria-label={`${placing.title} → ${session.title}`} sx={{ display: 'flex', alignItems: 'center', gap: '6px', m: `4px 4px 2px ${22 + depth * INDENT}px` }}>
            <Button
              size="small"
              onClick={() => {
                requests.link(pending.childId, session.id, 'group');
                dispatch({ type: 'settleLink' });
              }}
              // Filled, on the page: a step up under the pointer, like the filled button next to it.
              sx={{ ...smallButton, minHeight: 32, px: 1.75, bgcolor: v.bg2, color: v.on, fontWeight: 500, transition: `box-shadow ${motion.fast}`, '&:hover': { bgcolor: v.bg2, boxShadow: v.shadow1 } }}
            >
              {t.groupAction}
            </Button>
            <Button
              size="small"
              variant="contained"
              onClick={() => {
                requests.link(pending.childId, session.id, 'delegate');
                dispatch({ type: 'settleLink' });
              }}
              sx={{ ...smallButton, minHeight: 32, px: 1.75, bgcolor: v.primary, color: v.onPrimary, fontWeight: 500 }}
            >
              {t.delegateAction}
            </Button>
            <Button size="small" color="inherit" onClick={() => dispatch({ type: 'settleLink' })} sx={{ ...smallButton, minHeight: 32, color: v.on2 }}>
              {t.cancel}
            </Button>
          </Box>
        )}
        {session.agents.length > 0 && <AgentRows session={session} base={depth} />}
        {(session.tasks.length > 0 || session.schedules.length > 0) && <WorkRows session={session} depth={depth + 1} />}
        {node.children.map((child) => (
          <SessionBranch key={child.session.id} node={child} depth={depth + 1} onEnd={onEnd} onResume={onResume} />
        ))}
      </Box>
    );
  },
  (before, now) => before.depth === now.depth && before.onEnd === now.onEnd && before.onResume === now.onResume && sameNode(before.node, now.node),
);

interface Props {
  onNew: () => void;
  onEnd: (id: string) => void;
  /** Starts an ended session again where its conversation stopped. */
  onResume: (id: string) => void;
  /** Takes these ended sessions off the list at once (after asking). */
  onRemoveEnded: (sessions: SessionInfo[]) => void;
}

// The row that puts the ended sessions away, in `rowOpen`, and what it lists under itself.
const ENDED_KEY = '#ended';
const ENDED_LIST = 'ah-ended-sessions';

/** Every session by folder, with what runs under each. Its rows read what they draw; it is drawn again when the list of sessions changes. */
export const SessionTree = memo(function SessionTree({ onNew, onEnd, onResume, onRemoveEnded }: Props) {
  const sessions = useLive((all) => all.sessions);
  const links = useLive((all) => all.links);
  const groups = useMemo(() => sessionTree(sessions, links), [sessions, links]);
  // The sessions a pane shows.
  const shown = useWorkspace((state) => state.panes.filter((p) => !p.agentId).map((p) => p.sessionId), sameList);
  const root = { type: 'root' as const };
  const toTop = useCanDrop(root);
  const overRoot = useIsOver(root);
  // The ended sessions that are put away in one row at the foot, which lists them under itself once it is opened.
  const endedOpen = useRowOpen(ENDED_KEY);
  const ended = foldEnded(groups, shown, endedOpen);
  // The folder of the session the user is at.
  const activeId = useWorkspace((state) => state.panes.find((pane) => pane.id === state.active)?.sessionId);
  const activeCwd = useLive((all) => (activeId ? all.byId.get(activeId)?.cwd : undefined));
  const activeVendor = useLive((all) => (activeId ? all.byId.get(activeId)?.vendor : undefined));
  const folder = (group: FolderGroup) => (
    <Box key={group.cwd} role="group" aria-label={group.label}>
      {/* The rows keep their own distance from the folder's name; a folder stands further from the one before. */}
      <Tooltip title={group.cwd} placement="right">
        <Typography sx={{ p: '14px 6px 2px', fontSize: 12, lineHeight: '16px', fontWeight: 500, color: v.on2 }}>{group.label}</Typography>
      </Tooltip>
      {group.nodes.map((node) => (
        <SessionBranch key={node.session.id} node={node} depth={0} onEnd={onEnd} onResume={onResume} />
      ))}
    </Box>
  );

  return (
    <Box
      component="aside"
      aria-label={t.sessions}
      sx={{
        minWidth: 0,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        // The padding is room for the shadows of the rows that are cards, which what scrolls would cut
        // off. The margin takes the room back and the basis grows by as much (272 + 2 × 6), so the tree
        // is where it was and as wide, and so are the panes next to it.
        flex: { xs: '1 1 272px', md: '1 1 284px' },
        p: { md: '0 6px 6px' },
        m: { md: '0 -6px -6px' },
      }}
    >
      {/* The rows scroll; what is at the foot of the tree stays where it is. The scrolling part reaches into the room for the shadows. */}
      <Box sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: '2px', overflowY: { md: 'auto' }, scrollbarWidth: 'thin', mx: { md: '-6px' }, px: { md: '6px' }, pb: { md: '6px' } }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, p: '2px 4px 6px 6px' }}>
          <Typography component="h2" sx={{ fontSize: 14, fontWeight: 600 }}>
            {t.sessions}
          </Typography>
          <Typography sx={{ color: v.on2 }}>{sessions.length}</Typography>
          <Box sx={{ flex: 1 }} />
          <Tooltip title={t.newSession}>
            <IconButton aria-label={t.newSession} onClick={onNew} size="small" sx={{ width: 36, height: 36 }}>
              <PlusIcon />
            </IconButton>
          </Tooltip>
        </Box>

        {ended.folders.map(folder)}

        {ended.count > 0 && (
          <Box sx={{ flex: 'none', display: 'flex', alignItems: 'center', gap: 1, mt: '6px', pl: '2px' }}>
            <ButtonBase
              onClick={() => dispatch({ type: 'toggleRow', id: ENDED_KEY })}
              aria-expanded={endedOpen}
              aria-controls={endedOpen ? ENDED_LIST : undefined}
              sx={{ ...foldSx, minHeight: 32, gap: '6px', px: '6px' }}
            >
              <ChevronIcon open={endedOpen} size={14} />
              {t.endedSessions(ended.count)}
            </ButtonBase>
            <Box sx={{ flex: 1 }} />
            {/* One a pane shows is in use: it is not taken off the list with the others. */}
            {ended.unused.length > 0 && (
              <Button size="small" color="inherit" onClick={() => onRemoveEnded(ended.unused)} sx={{ ...smallButton, color: v.on2 }}>
                {t.removeAll}
              </Button>
            )}
          </Box>
        )}
        {/* Under the row that was opened, not among the folders above it: what a row opens comes out below it. */}
        {ended.under.length > 0 && (
          <Box id={ENDED_LIST} role="group" aria-label={t.endedSessions(ended.count)} sx={{ flex: 'none' }}>
            {ended.under.map(folder)}
          </Box>
        )}

        {toTop && (
          // While a placed session is dragged: drop it here to bring it back to the top.
          <Box
            onDragOver={dnd.over(root)}
            onDrop={dnd.drop(root)}
            sx={{
              mt: '6px',
              minHeight: 44,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: '10px',
              border: '1.5px dashed',
              borderColor: overRoot ? v.primary : v.outline,
              bgcolor: overRoot ? v.dropBg : 'transparent',
              color: v.on2,
            }}
          >
            {t.toTop}
          </Box>
        )}
      </Box>
      <LibraryButtons sessions={sessions} active={activeCwd !== undefined && activeVendor !== undefined ? { cwd: activeCwd, vendor: activeVendor } : undefined} />
    </Box>
  );
});
