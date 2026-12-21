import { Box } from '@mui/material';
import { memo } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { FONT_MONO } from '../../theme/theme';
import { v } from '../../theme/tokens';
import { proseLines } from '../../workspace/prose';
import { useAsLines } from '../../workspace/use';
import { Boundary } from './Boundary';

// HTML in the text stays text, and link targets are sanitised (react-markdown's
// defaults). Links open outside the app, without a referrer. An agent writes the
// link's words, which may not be where it goes: the address itself shows on hover.
const components: Components = {
  a: ({ href, children }) => (
    <a href={href} title={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ),
};

// A reply as it was written, and with its running prose set as lines, a sentence to each (workspace/prose.ts).
const WRITTEN = [remarkGfm];
const LINES = [remarkGfm, proseLines];

// Replies the parser could not take, the latest of them. The parser fails only once the stack is
// full, which takes seconds: such a reply is not tried again each time its conversation is drawn
// anew (a pane back from its terminal, another pane that shows it).
const untaken = new Set<string>();
const MAX_UNTAKEN = 32;

function remember(text: string): void {
  untaken.delete(text);
  untaken.add(text);
  for (const oldest of untaken) {
    if (untaken.size <= MAX_UNTAKEN) break;
    untaken.delete(oldest);
  }
}

/**
 * An agent's reply. Headings stay at body sizes: the type scale is 12, 13, 14
 * and 18 only. A paragraph of two sentences or more is set as lines, so that a
 * reply of running prose reads as a list does: its first sentence, which stands
 * out, and the others under it, a sentence to a line; its words are as they came.
 * With that turned off (the switch in the top bar) it shows as it was written.
 * Parsed again only when its text changes, not on every session update. A reply
 * the parser cannot take (nested too deep) shows as plain text.
 */
export const MarkdownText = memo(function MarkdownText({ text }: { text: string }) {
  const lines = useAsLines();
  const plain = <Box sx={{ whiteSpace: 'pre-wrap' }}>{text}</Box>;
  return (
    <Box
      sx={{
        fontSize: 13,
        lineHeight: '20px',
        overflowWrap: 'anywhere',
        '& > :first-of-type': { mt: 0 },
        '& > :last-child': { mb: 0 },
        '& p, & ul, & ol, & pre, & table, & blockquote': { my: '6px' },
        // A paragraph set as lines stands a little apart from what is around it, to read as one thing.
        '& .ah-prose': { my: '12px' },
        '& > .ah-prose:not(:first-child)': { mt: '12px' },
        '& .ah-lead': { fontWeight: 600 },
        '& .ah-rest': {
          position: 'relative',
          mt: '2px',
          pl: '16px',
          '&::before': { content: '""', position: 'absolute', left: '5px', top: '8px', width: '4px', height: '4px', borderRadius: '50%', bgcolor: v.on2, opacity: 0.7 },
        },
        '& h1, & h2, & h3, & h4, & h5, & h6': { fontSize: 14, lineHeight: '20px', fontWeight: 600, mt: '12px', mb: '4px' },
        '& ul, & ol': { pl: '22px' },
        '& li + li': { mt: '2px' },
        '& a': { color: v.primary },
        '& code': { fontFamily: FONT_MONO, fontSize: 12, px: '4px', py: '1px', borderRadius: '4px', bgcolor: v.surface2 },
        '& pre': { fontFamily: FONT_MONO, fontSize: 12, lineHeight: '18px', p: '8px 10px', borderRadius: '8px', bgcolor: v.surface2, overflowX: 'auto' },
        '& pre code': { p: 0, bgcolor: 'transparent' },
        '& blockquote': { pl: '10px', ml: 0, borderLeft: `3px solid ${v.outline}`, color: v.on2 },
        '& table': { borderCollapse: 'collapse', display: 'block', overflowX: 'auto', fontSize: 12 },
        '& th, & td': { border: `1px solid ${v.outline}`, px: '8px', py: '3px', textAlign: 'left' },
        '& th': { fontWeight: 600, bgcolor: v.surface2 },
        '& hr': { border: 0, borderTop: `1px solid ${v.outline}`, my: '10px' },
      }}
    >
      {untaken.has(text) ? (
        plain
      ) : (
        <Boundary resetKey={text} fallback={plain} onFail={() => remember(text)}>
          <Markdown remarkPlugins={lines ? LINES : WRITTEN} components={components}>
            {text}
          </Markdown>
        </Boundary>
      )}
    </Box>
  );
});
