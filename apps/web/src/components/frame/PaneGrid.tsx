// The workspace's stacks where the user put them: side by side or one above
// the other, each with its share of the room, and between two of them a divider
// that moves that share. What a stack is, is PaneStack's; where each lies is
// worked out in workspace/arrange.ts.
import { Box, Button, Typography } from '@mui/material';
import { memo, useMemo, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import type { ThemeMode } from '@agenthouse/protocol';
import { t } from '../../strings';
import { motion, v } from '../../theme/tokens';
import { arrange, dragged, GAP_PX, MIN_HEIGHT_PX, MIN_WIDTH_PX, shared, type Box as Place, type DividerAt, type Span } from '../../workspace/arrange';
import { sameList } from '../../workspace/store';
import { dispatch, dnd } from '../../workspace/stores';
import { useIsOver, useLive, useWorkspace } from '../../workspace/use';
import { PlusIcon } from '../parts/icons';
import { PaneStack, type Tab } from './PaneStack';

interface Props {
  mode: ThemeMode;
  windowsBuild: number | null;
  onNew: () => void;
}

// App bar, paddings and the composer take roughly this much of the viewport.
const CHROME_PX = 196;
// A step of the keyboard on a divider, and the least it leaves a part, as shares of their split.
const STEP = 0.02;
const LEAST = 0.1;
// A main area too narrow for two stacks side by side has them all one above the other, each as wide as it is.
const NARROW = '@container ah-panes (max-width: 851px)';

const length = ({ share, px }: Span) => {
  const fixed = `${Math.round(px * 100) / 100}px`;
  return share ? `calc(${Math.round(share * 1e6) / 1e4}% + ${fixed})` : fixed;
};
/**
 * A box of the workspace, handed to the style sheet as values: a divider that is dragged changes
 * them many times a second, and no rule is made for each.
 */
const placedAt = (box: Place) => ({ '--ah-box-left': length(box.left), '--ah-box-top': length(box.top), '--ah-box-width': length(box.width), '--ah-box-height': length(box.height) }) as CSSProperties;
const PLACED = { position: 'absolute', left: 'var(--ah-box-left)', top: 'var(--ah-box-top)', width: 'var(--ah-box-width)', height: 'var(--ah-box-height)' } as const;

/**
 * The room between two parts of a split. Dragged, it gives one of them what it takes from the other;
 * a double click shares their room evenly, and the arrow keys move it by a step. The terminals in
 * them tell their PTYs once the dragging stops.
 */
function Divider({ at }: { at: DividerAt }) {
  const [held, setHeld] = useState(false);
  const { split, index } = at;
  const row = split.dir === 'row';
  const first = split.sizes[index] ?? 0;
  const both = first + (split.sizes[index + 1] ?? 0);
  const resize = (sizes: number[] | null) => {
    if (sizes) dispatch({ type: 'resize', splitId: split.id, sizes });
  };
  const drag = (event: PointerEvent<HTMLDivElement>) => {
    // Its place is told in shares of the workspace, which is what it lies in.
    const whole = event.currentTarget.parentElement!.getBoundingClientRect();
    resize(row ? dragged(at, event.clientX - whole.left, whole.width, GAP_PX, MIN_WIDTH_PX) : dragged(at, event.clientY - whole.top, whole.height, GAP_PX, MIN_HEIGHT_PX));
  };
  const onKey = (event: KeyboardEvent) => {
    const steps: Record<string, number> = row ? { ArrowLeft: -STEP, ArrowRight: STEP } : { ArrowUp: -STEP, ArrowDown: STEP };
    const step = steps[event.key];
    if (step === undefined) return;
    event.preventDefault();
    resize(shared(split.sizes, index, first + step, LEAST));
  };
  return (
    <Box
      role="separator"
      aria-label={t.resizePanes}
      aria-orientation={row ? 'vertical' : 'horizontal'}
      aria-valuenow={both > 0 ? Math.round((first / both) * 100) : 50}
      aria-valuemin={0}
      aria-valuemax={100}
      tabIndex={0}
      style={placedAt(at.box)}
      // Nothing under the pointer is selected while it is dragged.
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        setHeld(true);
      }}
      onPointerMove={(event) => held && drag(event)}
      onPointerUp={() => setHeld(false)}
      onLostPointerCapture={() => setHeld(false)}
      onDoubleClick={() => resize(shared(split.sizes, index, both / 2))}
      onKeyDown={onKey}
      sx={{
        ...PLACED,
        cursor: row ? 'col-resize' : 'row-resize',
        touchAction: 'none',
        userSelect: 'none',
        outline: 'none',
        // A line in the room between the two, while it is under the pointer, held, or has the keyboard.
        '&::after': {
          content: '""',
          position: 'absolute',
          ...(row ? { left: 4, width: 4, top: 16, bottom: 16 } : { top: 4, height: 4, left: 16, right: 16 }),
          borderRadius: '2px',
          bgcolor: held ? v.primary : v.outline,
          opacity: held ? 1 : 0,
          transition: `opacity ${motion.fast}`,
        },
        '&:hover::after': { opacity: 1 },
        '&:focus-visible::after': { opacity: 1, bgcolor: v.primary },
        [NARROW]: { display: 'none' },
      }}
    />
  );
}

// Several stacks in an area too narrow for them lie one above the other in the order they are
// read, each half as high as the room there is.
const NARROWED = { [NARROW]: { position: 'static', width: 'auto', height: `max(320px, calc((100vh - ${CHROME_PX + GAP_PX}px) / 2))` } } as const;

/**
 * A stack where the layout puts it. It is moved and sized here, without the stack itself being
 * drawn again: what a stack shows does not depend on where it lies.
 */
const StackPlace = memo(function StackPlace({ id, box, narrow, mode, windowsBuild }: { id: string; box: Place; narrow: boolean; mode: ThemeMode; windowsBuild: number | null }) {
  // Its panes in the order of the tabs, and the session of each: the same objects while they say the same.
  const panes = useWorkspace((state) => {
    const stack = state.stacks.find((one) => one.id === id);
    return (stack?.panes ?? []).flatMap((paneId) => state.panes.find((pane) => pane.id === paneId) ?? []);
  }, sameList);
  const sessions = useLive((all) => panes.map((pane) => all.byId.get(pane.sessionId)), sameList);
  const tabs = useMemo(
    () =>
      panes.flatMap((pane, i): Tab[] => {
        const session = sessions[i];
        return session ? [{ pane, session }] : [];
      }),
    [panes, sessions],
  );
  // Its sessions are not listed yet (the first list is on its way): its room is kept.
  if (!tabs.length) return null;
  return (
    // One element for a stack as long as there is that stack: however the splits around it change,
    // it is moved and sized, and its terminal stays up.
    <Box style={placedAt(box)} sx={{ ...PLACED, display: 'flex', ...(narrow ? NARROWED : {}) }}>
      <PaneStack stackId={id} tabs={tabs} theme={mode} windowsBuild={windowsBuild} />
    </Box>
  );
});

export const PaneGrid = memo(function PaneGrid({ mode, windowsBuild, onNew }: Props) {
  const layout = useWorkspace((state) => state.layout);
  const draggingSession = useWorkspace((state) => state.drag?.kind === 'session' || state.drag?.kind === 'agent');
  const slot = { type: 'slot' as const };
  const slotOver = useIsOver(slot);
  const made = useMemo(() => (layout ? arrange(layout, GAP_PX) : null), [layout]);
  const height = `max(320px, calc(100vh - ${CHROME_PX}px))`;

  if (!made) {
    return (
      <Box
        onDragOver={dnd.over(slot)}
        onDrop={dnd.drop(slot)}
        sx={{
          height,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: '16px',
          border: '1.5px dashed',
          borderColor: slotOver ? v.primary : v.outline,
          bgcolor: slotOver ? v.dropBg : 'transparent',
        }}
      >
        {draggingSession ? (
          <Typography sx={{ fontSize: 14, fontWeight: 600, color: v.primary }}>{t.dropHere}</Typography>
        ) : (
          <Button onClick={onNew} startIcon={<PlusIcon size={18} />} sx={{ color: v.on2 }}>
            {t.newSession}
          </Button>
        )}
      </Box>
    );
  }

  const { stacks, dividers } = made;
  // One stack keeps the whole room at any width.
  const several = stacks.length > 1;
  return (
    // The stacks follow the width of this area, not of the window: the tree beside it takes its own.
    <Box sx={{ containerType: 'inline-size', containerName: 'ah-panes', minWidth: 0 }}>
      <Box sx={{ position: 'relative', height, ...(several ? { [NARROW]: { height: 'auto', display: 'flex', flexDirection: 'column', gap: `${GAP_PX}px` } } : {}) }}>
        {stacks.map(({ id, box }) => (
          <StackPlace key={id} id={id} box={box} narrow={several} mode={mode} windowsBuild={windowsBuild} />
        ))}
        {dividers.map((at) => (
          <Divider key={`${at.split.id}/${at.index}`} at={at} />
        ))}
      </Box>
    </Box>
  );
});
