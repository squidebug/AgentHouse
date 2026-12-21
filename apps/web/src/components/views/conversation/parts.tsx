// The small pieces every part of a conversation is made of.
import { Box, Button, CircularProgress, Typography } from '@mui/material';
import type { ToolState } from '@agenthouse/protocol';
import { t } from '../../../strings';
import { FONT_MONO } from '../../../theme/theme';
import { motion, v } from '../../../theme/tokens';
import type { Detail } from './source';

export const STATE_COLOR: Record<ToolState, string> = { running: v.primary, done: v.on2, error: v.error, denied: v.error, interrupted: v.warn };

// Under the pointer: the hover veil, fading in, as everywhere else.
export const hoverSx = { transition: `background-color ${motion.fast}`, '&:hover': { bgcolor: v.hover } } as const;
// A row that opens on a click. These have no ripple, which keeps a long conversation quiet: pressed, they take the stronger veil.
export const rowSx = { ...hoverSx, '&:active': { bgcolor: v.press } } as const;

export const preSx = {
  m: 0,
  p: '8px 10px',
  maxHeight: 320,
  overflow: 'auto',
  borderRadius: '8px',
  bgcolor: v.surface2,
  fontFamily: FONT_MONO,
  fontSize: 12,
  lineHeight: '18px',
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
} as const;

export function Loading() {
  return <CircularProgress size={14} sx={{ color: v.on2, m: '4px' }} />;
}

/** In the place of an opened entry's content until it is there: on its way, or that it did not come, with a way to ask again. */
export function Pending({ failed, retry }: Pick<Detail, 'failed' | 'retry'>) {
  if (!failed) return <Loading />;
  return (
    <Box role="status" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
      <Typography sx={{ fontSize: 12, color: v.error }}>{t.failure.load}</Typography>
      <Button size="small" color="inherit" onClick={retry} sx={{ minHeight: 24, px: 1, fontSize: 12 }}>
        {t.loadAgain}
      </Button>
    </Box>
  );
}

export function Pre({ children }: { children: React.ReactNode }) {
  return (
    <Box component="pre" sx={preSx}>
      {children}
    </Box>
  );
}

export function Partial() {
  return <Typography sx={{ fontSize: 12, color: v.on2 }}>{t.partial}</Typography>;
}

export function StateDot({ state }: { state: ToolState }) {
  return (
    <Box
      component="span"
      aria-label={t.toolState[state]}
      className={state === 'running' ? 'ah-working' : undefined}
      sx={{ flex: 'none', width: 7, height: 7, borderRadius: '50%', bgcolor: STATE_COLOR[state], opacity: state === 'done' ? 0.6 : 1 }}
    />
  );
}
