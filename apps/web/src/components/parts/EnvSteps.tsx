import { Box, Typography } from '@mui/material';
import type { EnvStep } from '@agenthouse/protocol';
import { v } from '../../theme/tokens';
import { CopyCommand } from './CopyCommand';

/**
 * What the environment check says to do about one thing it found: the steps in their order, each
 * with what it has to copy (a command, the file it names) under its words, and above a thing to copy
 * what tells it from the others where a step has a choice of them. One step alone is a line, not a list.
 */
export function EnvSteps({ steps }: { steps: readonly EnvStep[] }) {
  const numbered = steps.length > 1;
  return (
    <Box component={numbered ? 'ol' : 'div'} sx={{ m: 0, p: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 1 }}>
      {steps.map((step, index) => (
        <Box key={index} component={numbered ? 'li' : 'div'} sx={{ display: 'flex', gap: 0.75 }}>
          {/* The list says the place of each to a screen reader: the figure is for the eye. */}
          {numbered && (
            <Typography component="span" aria-hidden sx={{ flex: 'none', minWidth: 14, fontSize: 13, color: v.on2, fontVariantNumeric: 'tabular-nums' }}>
              {index + 1}.
            </Typography>
          )}
          <Box sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 0.75 }}>
            <Typography sx={{ fontSize: 13 }}>{step.text}</Typography>
            {step.code?.map((one) => (
              <Box key={one.text} sx={{ display: 'flex', flexDirection: 'column', gap: 0.25 }}>
                {one.label && <Typography sx={{ fontSize: 12, color: v.on2 }}>{one.label}</Typography>}
                <CopyCommand command={one.text} />
              </Box>
            ))}
          </Box>
        </Box>
      ))}
    </Box>
  );
}
