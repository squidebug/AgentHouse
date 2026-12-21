// What is changed in a session's folder and not committed, as a pane shows it: a
// row per file, and under a row that is open the places of the file that changed.
// It is only read here: nothing is edited, staged or taken back.
import { Box, ButtonBase, IconButton, Tooltip, Typography } from '@mui/material';
import { memo, useEffect, useMemo, useState } from 'react';
import type { ChangedFile, Changes } from '@agenthouse/protocol';
import { api } from '../../api/client';
import { t } from '../../strings';
import { FONT_MONO } from '../../theme/theme';
import { motion, v } from '../../theme/tokens';
import { openAtFirst, pathParts, totals } from '../../workspace/changes';
import { AgainIcon, ChevronIcon } from '../parts/icons';

const MINUS = String.fromCharCode(0x2212);
const SIGN = { '+': '+', '-': MINUS, ' ': ' ' } as const;
const KIND = { '+': 'ah-ln ah-add', '-': 'ah-ln ah-del', ' ': 'ah-ln' } as const;

/**
 * The changes of a session's folder as the server reads them now: asked for when the view is put
 * up, each time the session comes to another state (a turn that ended has changed files), and when
 * the user asks again. What was read stays up while the next answer is on its way, and when none
 * comes (`failed`). It is one session's: a pane that comes to show another has another view.
 */
function useChanges(sessionId: string, turn: string) {
  const [read, setRead] = useState<{ changes: Changes | null; failed: boolean; reading: boolean }>({ changes: null, failed: false, reading: true });
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    let wanted = true;
    setRead((before) => ({ ...before, reading: true }));
    api.changes(sessionId).then(
      (changes) => wanted && setRead({ changes, failed: false, reading: false }),
      () => wanted && setRead((before) => ({ ...before, failed: true, reading: false })),
    );
    return () => {
      wanted = false;
    };
  }, [sessionId, turn, asked]);
  return { ...read, again: () => setAsked((n) => n + 1) };
}

/** How many lines came and went: the two colors a changed place has. */
function Counts({ added, removed }: { added: number; removed: number }) {
  return (
    <Box component="span" sx={{ flex: 'none', fontFamily: FONT_MONO, fontSize: 12, whiteSpace: 'nowrap' }}>
      <Box component="span" sx={{ color: v.done }}>{`+${added}`}</Box>
      <Box component="span" sx={{ ml: '6px', color: v.error }}>{`${MINUS}${removed}`}</Box>
    </Box>
  );
}

function Mark({ children }: { children: string }) {
  return (
    <Box component="span" sx={{ flex: 'none', height: 20, px: '6px', borderRadius: '6px', bgcolor: v.surface2, fontSize: 12, lineHeight: '20px', color: v.on2, whiteSpace: 'nowrap' }}>
      {children}
    </Box>
  );
}

// A line of a changed place is a plain element with a class: a file has hundreds of them.
const placesSx = {
  m: '4px 0 10px',
  fontFamily: FONT_MONO,
  fontSize: 12,
  lineHeight: '18px',
  fontVariantLigatures: 'none',
  '& .ah-hunk': { pl: '88px', color: v.termDim, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
  '& .ah-ln': { display: 'flex' },
  '& .ah-n': { flex: 'none', width: 36, pr: '8px', textAlign: 'right', color: v.termDim, userSelect: 'none' },
  '& .ah-s': { flex: 'none', width: 12, textAlign: 'center', color: v.termDim, userSelect: 'none' },
  '& .ah-c': { flex: 1, minWidth: 0, pl: '4px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', tabSize: 4 },
  '& .ah-add': { bgcolor: v.doneContainer },
  '& .ah-del': { bgcolor: v.errorContainer },
  '& .ah-add .ah-s': { color: v.done },
  '& .ah-del .ah-s': { color: v.error },
} as const;

/** The places of a file that changed: each line with its number as it was and as it is. */
const Places = memo(function Places({ file }: { file: ChangedFile }) {
  return (
    <Box sx={placesSx}>
      {file.hunks.map((hunk, index) => (
        <div key={index}>
          {(hunk.head || index > 0) && <div className="ah-hunk">{`@@ ${hunk.head}`}</div>}
          {hunk.lines.map((line, at) => (
            <div key={at} className={KIND[line.sign]}>
              <span className="ah-n">{line.was}</span>
              <span className="ah-n">{line.is}</span>
              <span className="ah-s">{SIGN[line.sign]}</span>
              <span className="ah-c">{line.text}</span>
            </div>
          ))}
        </div>
      ))}
    </Box>
  );
});

/** A file as a row: its path, what became of it, how much of it changed. A row with places to show opens and folds. */
const FileRow = memo(function FileRow({ file, open, onToggle }: { file: ChangedFile; open: boolean; onToggle: (path: string) => void }) {
  const [folder, name] = pathParts(file.path);
  const has = file.hunks.length > 0;
  const shown = open && has;
  return (
    <>
      <ButtonBase
        disabled={!has}
        aria-expanded={has ? shown : undefined}
        onClick={() => onToggle(file.path)}
        sx={{
          width: '100%',
          minHeight: 32,
          justifyContent: 'flex-start',
          gap: 1,
          p: '0 8px 0 4px',
          borderRadius: '8px',
          textAlign: 'left',
          bgcolor: shown ? v.surface2 : 'transparent',
          transition: `background-color ${motion.fast}`,
          '&:hover': { bgcolor: shown ? v.surface3 : v.hover },
        }}
      >
        <Box component="span" sx={{ flex: 'none', width: 14, height: 14, display: 'inline-flex', color: v.on2 }}>
          {has && <ChevronIcon open={shown} size={14} />}
        </Box>
        <Box component="span" sx={{ flex: 1, minWidth: 0, fontFamily: FONT_MONO, fontSize: 12, lineHeight: '18px', overflowWrap: 'anywhere' }}>
          {file.from && (
            <Box component="span" sx={{ color: v.termDim }}>
              {`${file.from} ${String.fromCharCode(0x2192)} `}
            </Box>
          )}
          <Box component="span" sx={{ color: v.termDim }}>
            {folder}
          </Box>
          {name}
        </Box>
        {file.state !== 'changed' && <Mark>{t.fileState[file.state]}</Mark>}
        {file.binary && <Mark>{t.binaryFile}</Mark>}
        {file.cut && <Mark>{t.shownInPart}</Mark>}
        {!file.binary && <Counts added={file.added} removed={file.removed} />}
      </ButtonBase>
      {shown && <Places file={file} />}
    </>
  );
});

const Said = ({ children }: { children: string }) => <Typography sx={{ p: 1, color: v.termDim }}>{children}</Typography>;

interface Props {
  sessionId: string;
  /** The state its session is in: the changes are read again when it comes to another. */
  turn: string;
}

export function ChangesView({ sessionId, turn }: Props) {
  const { changes, failed, reading, again } = useChanges(sessionId, turn);
  // What the user opened or folded, by path; a file not in it shows as it does at first.
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  const files = changes?.files;
  const atFirst = useMemo(() => openAtFirst(files ?? []), [files]);
  const toggle = useMemo(() => (path: string) => setChosen((before) => ({ ...before, [path]: !(before[path] ?? atFirst.has(path)) })), [atFirst]);

  const sum = totals(files ?? []);
  // Why there is no file to list, when there is none.
  const nothing = !changes
    ? failed
      ? t.cannotShow
      : t.loading
    : changes.missing
      ? { git: t.noGit, folder: t.noFolder, repository: t.noRepository }[changes.missing]
      : changes.files.length === 0
        ? failed || changes.cut
          ? t.cannotShow
          : t.noChanges
        : null;
  return (
    <Box sx={{ height: '100%', overflowY: 'auto', scrollbarWidth: 'thin', pr: '8px' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minHeight: 36, pl: '4px', fontSize: 12, color: v.on2 }}>
        <Box component="span" sx={{ fontWeight: 500, color: v.on, whiteSpace: 'nowrap' }}>
          {t.uncommitted}
        </Box>
        <Box component="span" sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {changes && !changes.missing && [changes.branch, t.fileCount(changes.files.length)].filter(Boolean).join(' · ')}
        </Box>
        {files && files.length > 0 && <Counts added={sum.added} removed={sum.removed} />}
        {files && files.length > 0 && changes.cut && <Mark>{t.shownInPart}</Mark>}
        {files && files.length > 0 && failed && <Mark>{t.cannotShow}</Mark>}
        <Box component="span" sx={{ flex: 1 }} />
        <Tooltip title={t.readAgain}>
          {/* A span takes the pointer for the tooltip while the button is off. */}
          <span>
            <IconButton aria-label={t.readAgain} disabled={reading} onClick={again} sx={{ width: 28, height: 28, color: v.on2 }}>
              <AgainIcon size={14} />
            </IconButton>
          </span>
        </Tooltip>
      </Box>
      {nothing && <Said>{nothing}</Said>}
      {files?.map((file) => (
        <FileRow key={file.path} file={file} open={chosen[file.path] ?? atFirst.has(file.path)} onToggle={toggle} />
      ))}
    </Box>
  );
}
