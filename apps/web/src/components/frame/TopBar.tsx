import { Badge, Box, Button, ButtonBase, IconButton, Menu, MenuItem, Popover, Tooltip, Typography } from '@mui/material';
import { useState } from 'react';
import type { EnvReport, ThemeMode, Vendor } from '@agenthouse/protocol';
import { chooseLang, lang, LANG_MARKS, LANG_NAMES, LANGS, t } from '../../strings';
import { v } from '../../theme/tokens';
import { SCREENS, type Screen } from '../../workspace/dashboard';
import { requests } from '../../workspace/requests';
import { setAsLines } from '../../workspace/stores';
import { useAsLines, useLive } from '../../workspace/use';
import { CliDialog, CliRows } from '../dialogs/CliChoice';
import { CopyCommand } from '../parts/CopyCommand';
import { EnvSteps } from '../parts/EnvSteps';
import { LinesIcon, MoonIcon, PulseIcon, SunIcon } from '../parts/icons';
import { LimitsChip } from './LimitsChip';
import { Notifications } from './Notifications';
import { switchSide, switchTrack } from '../parts/switch';

interface Props {
  /** What shows under the bar (the workspace, the dashboard, the graph, the plan's usage), and the switch between them. */
  screen: Screen;
  onScreen: (screen: Screen) => void;
  env: EnvReport | null;
  envLoading: boolean;
  refreshEnv: () => void;
  mode: ThemeMode;
  onToggleMode: () => void;
  /** Shows a session that waits for an approval or an answer. */
  onOpenSession: (sessionId: string) => void;
  notifyDone: boolean;
  onNotifyDone: (on: boolean) => void;
}

const LEVEL_COLOR = { error: v.error, warn: v.warn, info: v.on2 } as const;

export function TopBar({ screen, onScreen, env, envLoading, refreshEnv, mode, onToggleMode, onOpenSession, notifyDone, onNotifyDone }: Props) {
  const limits = useLive((all) => all.limits);
  // Sessions waiting for an approval or an answer.
  const waiting = useLive((all) => all.asking);
  // Whether the sessions started outside AgentHouse are watched. The server keeps it and tells every page: the switch moves when that comes back.
  const external = useLive((all) => all.external);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [choosing, setChoosing] = useState<Vendor | null>(null);
  const [speaking, setSpeaking] = useState<HTMLElement | null>(null);
  const lines = useAsLines();
  const messages = env?.messages ?? [];
  const attention = messages.some((m) => m.level !== 'info');

  return (
    // Part of the page, like the tree below it: no face of its own and no line under it. In a window too
    // narrow for all of it on one line it takes a second one.
    <Box component="header" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, minHeight: 56, px: 2 }}>
      <Typography component="h1" variant="h6">
        {t.appName}
      </Typography>
      {/* What the page shows under the bar. On the page, so its track has the page's fill. */}
      <Box component="nav" aria-label={t.screens} sx={{ ...switchTrack, bgcolor: v.bg2, ml: 1 }}>
        {SCREENS.map((one) => (
          <ButtonBase key={one} aria-pressed={screen === one} onClick={() => onScreen(one)} sx={{ ...switchSide(screen === one), height: 32, px: '14px', fontSize: 13, fontWeight: 500 }}>
            {t.screen[one]}
          </ButtonBase>
        ))}
      </Box>
      <Box sx={{ flex: 1 }} />
      <LimitsChip limits={limits} />
      <Notifications waiting={waiting} onOpen={onOpenSession} notifyDone={notifyDone} onNotifyDone={onNotifyDone} external={external} onExternal={requests.watchExternal} />
      <Tooltip title={t.environment}>
        <IconButton aria-label={t.environment} onClick={(event) => setAnchor(event.currentTarget)} sx={{ width: 40, height: 40 }}>
          <Badge variant="dot" color="warning" invisible={!attention}>
            <PulseIcon />
          </Badge>
        </IconButton>
      </Tooltip>
      {/* How a reply's running prose is set: as lines, a sentence to each, or as it was written. On, it has a face. */}
      <Tooltip title={t.sentenceLines}>
        <IconButton
          aria-label={t.sentenceLines}
          aria-pressed={lines}
          onClick={() => setAsLines(!lines)}
          sx={{ width: 40, height: 40, ...(lines ? { color: v.on, bgcolor: v.bg2, '&:hover': { bgcolor: v.bg2 } } : {}) }}
        >
          <LinesIcon />
        </IconButton>
      </Tooltip>
      {/* The language the page speaks, by its mark; another one reads the page again in it. */}
      <Tooltip title={t.language}>
        <IconButton aria-label={t.language} aria-haspopup="menu" onClick={(event) => setSpeaking(event.currentTarget)} sx={{ width: 40, height: 40, fontSize: 12, fontWeight: 600 }}>
          {LANG_MARKS[lang]}
        </IconButton>
      </Tooltip>
      <Menu open={Boolean(speaking)} anchorEl={speaking} onClose={() => setSpeaking(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}>
        {LANGS.map((one) => (
          <MenuItem
            key={one}
            role="menuitemradio"
            aria-checked={one === lang}
            selected={one === lang}
            lang={one}
            onClick={() => {
              setSpeaking(null);
              chooseLang(one);
            }}
          >
            {LANG_NAMES[one]}
          </MenuItem>
        ))}
      </Menu>
      <Tooltip title={mode === 'dark' ? t.lightMode : t.darkMode}>
        <IconButton aria-label={mode === 'dark' ? t.lightMode : t.darkMode} onClick={onToggleMode} sx={{ width: 40, height: 40 }}>
          {mode === 'dark' ? <SunIcon /> : <MoonIcon />}
        </IconButton>
      </Tooltip>

      <Popover
        open={Boolean(anchor)}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        // Wide enough for an installer's line under a step to take two lines, not three.
        slotProps={{ paper: { sx: { width: 480, maxWidth: 'calc(100vw - 32px)', p: 2, display: 'flex', flexDirection: 'column', gap: 1.5 } } }}
      >
        <Typography sx={{ fontSize: 14, fontWeight: 600 }}>{t.environment}</Typography>
        {messages.length === 0 && <Typography sx={{ color: v.on2 }}>{t.noIssues}</Typography>}
        {messages.map((message) => (
          <Box key={message.id} sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
            <Box sx={{ display: 'flex', gap: 1, alignItems: 'baseline' }}>
              <Box component="span" aria-hidden sx={{ flex: 'none', width: 8, height: 8, borderRadius: '50%', bgcolor: LEVEL_COLOR[message.level], transform: 'translateY(-1px)' }} />
              <Typography>{message.text}</Typography>
            </Box>
            {/* What to do about it, under its words and from where they begin; a message with one command and no steps has that. */}
            {message.steps?.length ? (
              <Box sx={{ pl: 2 }}>
                <EnvSteps steps={message.steps} />
              </Box>
            ) : (
              message.command && <CopyCommand command={message.command} />
            )}
          </Box>
        ))}
        {env && (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            <Typography sx={{ fontSize: 12, color: v.on2 }}>
              Node {env.node.version}
              {env.node.electron ? ` · Electron ${env.node.electron}` : ''}
            </Typography>
            <CliRows env={env} onChange={setChoosing} />
          </Box>
        )}
        <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Button onClick={refreshEnv} disabled={envLoading} size="small">
            {t.recheck}
          </Button>
        </Box>
      </Popover>
      <CliDialog
        status={env && choosing ? env.clis[choosing] : null}
        onClose={() => setChoosing(null)}
        onSaved={() => {
          setChoosing(null);
          refreshEnv();
        }}
      />
    </Box>
  );
}
