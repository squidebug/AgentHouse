import { Box, Typography } from '@mui/material';
import { isAsking, type AgentInfo, type BackgroundTask, type ScheduledPrompt, type SessionInfo, type SessionStatus } from '@agenthouse/protocol';
import { permissionName } from '../../cli-choice';
import { t } from '../../strings';
import { v } from '../../theme/tokens';
import { elapsedMs } from '../../workspace/agents';
import { clock, scheduleText, taskElapsedMs, taskStatusText, taskType } from '../../workspace/background';
import { compactCount, duration, modelName } from '../../workspace/conversation';
import { useNow } from './now';
import { PathText } from './PathText';

export interface Detail {
  k: string;
  v: string;
  /** A path: on a line of its own, cut at its start when it does not fit. */
  path?: boolean;
  /** Long text as it was written (a command line, a prompt): on lines of its own, wrapped. */
  wide?: boolean;
}

/** Collapsed views show only the model; everything else lives behind the expand toggle. */
export function modelLabel(session: SessionInfo): string {
  // The status line names the model as it is called; a transcript (all there is of a session only watched) by its id.
  const model = session.telemetry.model ?? session.model;
  return model ? modelName(model) : (t.vendorName[session.vendor] ?? session.vendor);
}

/**
 * The mark of a session started outside AgentHouse, next to its name: the chip
 * a pane's header has for an ended session (`big`), smaller in a row or a card.
 */
export function ExternalMark({ big = false }: { big?: boolean }) {
  return (
    <Box
      component="span"
      sx={{
        flex: 'none',
        display: 'inline-flex',
        alignItems: 'center',
        height: big ? 26 : 20,
        px: big ? 1.25 : '7px',
        borderRadius: big ? '8px' : '6px',
        bgcolor: big ? v.surface2 : v.surface3,
        color: big ? v.on : v.on2,
        fontSize: 12,
        lineHeight: '16px',
        fontWeight: big ? 400 : 500,
      }}
    >
      {t.external}
    </Box>
  );
}

/** A status in its two parts: what it is, and what about it (the tool that waits or runs, why it stopped). */
export function statusWords(status: SessionStatus): { base: string; detail: string | null } {
  const base = status.error && status.value !== 'exited' ? t.error : (t.status[status.value] ?? status.value);
  const detail = status.reason ? (t.reason[status.reason] ?? status.reason) : status.value === 'working' ? status.tool : null;
  return { base, detail };
}

/** "승인 대기 · Write", "작업 중 · Bash", "대기 · 중단됨". */
export function statusText(status: SessionStatus): string {
  const { base, detail } = statusWords(status);
  return detail ? `${base} · ${detail}` : base;
}

/** What a collapsed row adds after the model: only states worth a glance. */
export function activity(session: SessionInfo): { text: string; color: string } | null {
  const { status } = session;
  if (isAsking(status.value)) return { text: statusText(status), color: v.warn };
  if (status.error && status.value !== 'exited') return { text: statusText(status), color: v.error };
  if (status.value === 'working') return { text: statusText(status), color: v.primary };
  // Nothing reports what it does: said in words, so the quiet icon is not taken for "idle".
  if (status.value === 'unobserved') return { text: statusText(status), color: v.on2 };
  return null;
}

/** The second line of a row or pane header: the model, plus the state when it is worth a glance. */
export function SessionSubtitle({ session }: { session: SessionInfo }) {
  const now = activity(session);
  return (
    <Typography noWrap sx={{ maxWidth: '100%', fontSize: 12, lineHeight: '16px', color: v.on2 }}>
      {modelLabel(session)}
      {now && (
        <Box component="span" sx={{ color: now.color, fontWeight: 500 }}>
          {` · ${now.text}`}
        </Box>
      )}
    </Typography>
  );
}

/** "작업 중 · Read", "승인 대기 · Write", "완료". */
export function agentStatusText(agent: AgentInfo): string {
  const base = t.agentState[agent.asking ? 'asking' : agent.state] ?? agent.state;
  return agent.tool && (agent.asking || agent.state === 'running') ? `${base} · ${agent.tool}` : base;
}

/** A sub-agent's row title: what it was asked to do, else its kind. */
export const agentTitle = (agent: AgentInfo) => agent.description ?? agent.agentType;

/** The second line of a sub-agent's row or pane: its kind and model, plus what it does when worth a glance. */
export function AgentSubtitle({ agent }: { agent: AgentInfo }) {
  const now = agent.asking ? { text: agentStatusText(agent), color: v.warn } : agent.state === 'running' && agent.tool ? { text: agent.tool, color: v.primary } : null;
  return (
    <Typography noWrap sx={{ maxWidth: '100%', fontSize: 12, lineHeight: '16px', color: v.on2 }}>
      {[agent.agentType, agent.model && modelName(agent.model)].filter(Boolean).join(' · ')}
      {now && (
        <Box component="span" sx={{ color: now.color, fontWeight: 500 }}>
          {` · ${now.text}`}
        </Box>
      )}
    </Typography>
  );
}

export function agentDetails(agent: AgentInfo, agents: AgentInfo[], session: SessionInfo, now = Date.now()): Detail[] {
  const parent = agent.parentId ? agents.find((a) => a.id === agent.parentId) : undefined;
  const list: Detail[] = [
    { k: t.statusLabel, v: agentStatusText(agent) },
    { k: t.agentType, v: agent.agentType },
  ];
  if (agent.model) list.push({ k: t.model, v: modelName(agent.model) });
  if (agent.tokens !== null) list.push({ k: t.tokens, v: compactCount(agent.tokens) });
  list.push({ k: t.elapsed, v: duration(elapsedMs(agent, now)) });
  list.push({ k: parent ? t.parentAgent : t.session, v: parent ? agentTitle(parent) : session.title });
  return list;
}

export function taskDetails(task: BackgroundTask, now = Date.now()): Detail[] {
  const list: Detail[] = [
    { k: t.statusLabel, v: taskStatusText(task) },
    { k: t.agentType, v: taskType(task) },
    { k: t.elapsed, v: duration(taskElapsedMs(task, now)) },
  ];
  if (task.lastEvent) list.push({ k: t.lastEvent, v: task.lastEvent, wide: true });
  if (task.command) list.push({ k: t.command, v: task.command, wide: true });
  return list;
}

export function scheduleDetails(job: ScheduledPrompt, now = Date.now()): Detail[] {
  const words = scheduleText(job, now);
  // In words, with the expression itself next to it when the words are not it.
  const list: Detail[] = [{ k: t.schedule, v: words === job.schedule || !job.recurring ? words : `${words} · ${job.schedule}` }];
  if (job.recurring && job.nextAt !== null && job.nextAt > now) list.push({ k: t.nextRun, v: clock(job.nextAt, now) });
  if (job.lastAt !== null) list.push({ k: t.lastRun, v: `${clock(job.lastAt, now)} · ${t.runCount(job.runs)}` });
  list.push({ k: t.prompt, v: job.prompt, wide: true });
  return list;
}

const compact = (n: number) => (n >= 1_000_000 ? `${n / 1_000_000}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(n));

export function sessionDetails(session: SessionInfo): Detail[] {
  const { telemetry } = session;
  const list: Detail[] = [
    { k: t.statusLabel, v: statusText(session.status) },
    { k: t.cli, v: [t.vendorName[session.vendor], session.cli.version].filter(Boolean).join(' ') },
  ];
  const model = telemetry.model ?? session.model;
  if (model) list.push({ k: t.model, v: modelName(model) });
  const effort = telemetry.effort ?? session.effort;
  if (effort) list.push({ k: t.effort, v: effort });
  if (telemetry.contextPct !== null) {
    const size = telemetry.contextWindow ? ` / ${compact(telemetry.contextWindow)}` : '';
    list.push({ k: t.context, v: `${Math.round(telemetry.contextPct)}%${size}` });
  }
  if (session.permissionMode) list.push({ k: t.permissionMode, v: permissionName(session.vendor, session.permissionMode) });
  if (telemetry.costUsd) list.push({ k: t.cost, v: `$${telemetry.costUsd.toFixed(2)}` });
  // A session only watched has no terminal here to have a size.
  if (!session.external) list.push({ k: t.size, v: `${session.cols}×${session.rows}` });
  list.push({ k: t.pid, v: String(session.pid) });
  if (session.exit?.code != null) list.push({ k: t.exitCode, v: String(session.exit.code) });
  // Last, on a line of its own across the columns.
  list.push({ k: t.path, v: session.cwd, path: true });
  return list;
}

// Every label starts its value at the same place: wide enough for 컨텍스트, 권한 모드, API 환산.
const LABEL_PX = 64;

/**
 * What a row or a pane shows when opened: a line per fact, its label in a
 * column of its own so the values line up, in as many columns as fit (one in
 * the tree, several in a pane). What can be done about it (`children`) sits
 * below a line, apart from what is only read.
 *
 * `items` can be a function, asked when this is drawn: a list that folds away
 * costs nothing while it is shut. `page` is for the tree, where it lies on the
 * page between two rows: the page's fill, and clear of the row above (a card
 * has a shadow), with the next row keeping its own distance.
 *
 * `running`: it says how long something has run that still runs. Nothing else
 * draws it again while that thing keeps still, so it asks again every second
 * for as long as it shows (`items` as a function).
 */
export function Details({
  items,
  children,
  inset = 0,
  page = false,
  running = false,
}: {
  items: Detail[] | (() => Detail[]);
  children?: React.ReactNode;
  inset?: number;
  page?: boolean;
  running?: boolean;
}) {
  useNow(running ? 1000 : null);
  const list = typeof items === 'function' ? items() : items;
  return (
    <Box
      sx={{
        m: page ? `6px 4px 4px ${inset}px` : `0 4px 6px ${inset}px`,
        p: '8px 10px',
        borderRadius: '10px',
        bgcolor: page ? v.bg2 : v.surface2,
        // In the tree it is a tray set into the page, with a line around it: the rows around it lie flat or are cards.
        boxShadow: page ? `inset 0 0 0 1px ${v.outline}` : 'none',
        fontSize: 12,
        lineHeight: '18px',
      }}
    >
      <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: '2px 20px' }}>
        {list.map((item) => (
          <Box key={item.k} sx={{ display: 'grid', gridTemplateColumns: `${LABEL_PX}px minmax(0, 1fr)`, columnGap: '8px', gridColumn: item.path || item.wide ? '1 / -1' : 'auto' }}>
            <Box component="dt" sx={{ color: v.on2 }}>
              {item.k}
            </Box>
            {/* Long text keeps its line breaks and scrolls past a few lines, so one command cannot push the tree away. */}
            <Box component="dd" sx={{ m: 0, minWidth: 0, overflowWrap: 'anywhere', ...(item.wide && { whiteSpace: 'pre-wrap', maxHeight: 108, overflowY: 'auto', scrollbarWidth: 'thin' }) }}>
              {item.path ? <PathText path={item.v} /> : item.v}
            </Box>
          </Box>
        ))}
      </Box>
      {children && <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px', mt: '8px', pt: '8px', borderTop: `1px solid ${v.outline}` }}>{children}</Box>}
    </Box>
  );
}
