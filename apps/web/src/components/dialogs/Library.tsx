import { Box, Button, ButtonBase, Dialog, DialogActions, DialogContent, DialogTitle, Tooltip } from '@mui/material';
import { useId, useState } from 'react';
import type { SessionInfo } from '@agenthouse/protocol';
import { t } from '../../strings';
import { motion, v } from '../../theme/tokens';
import { libraryFolders, startFolder, type LibraryFolder } from '../../workspace/library';
import { NoteIcon, SkillIcon } from '../parts/icons';
import { MemoryList } from './Memory';
import { SkillsList } from './Skills';
import { switchSide, switchTrack } from '../parts/switch';

type Kind = 'skills' | 'memory';
const TITLE: Record<Kind, string> = { skills: t.skills, memory: t.memory };

const ICON = { skills: SkillIcon, memory: NoteIcon } satisfies Record<Kind, unknown>;

// A row of the tree's foot: an icon and a name at the left, where the tree's headings start. It has no
// face of its own, as nothing has that lies on the page and is not a card: a face there weighed as much
// as the card of the session in use. Under the pointer it gets the veil.
const footRow = {
  justifyContent: 'flex-start',
  gap: 1,
  minHeight: 34,
  pl: '6px',
  borderRadius: '8px',
  fontWeight: 500,
  color: v.on2,
  transition: `background-color ${motion.fast}, color ${motion.fast}`,
  '&:hover': { bgcolor: v.hover, color: v.on },
} as const;

/** Which folder's (and which CLI's, where both run in one): shown when there is more than one. The user's own part is the same in each of a CLI. */
function FolderSwitch({ folders, chosen, onChange }: { folders: LibraryFolder[]; chosen: string; onChange: (key: string) => void }) {
  return (
    <Box role="group" aria-label={t.folder} sx={{ ...switchTrack, flexWrap: 'wrap', alignSelf: 'flex-start', maxWidth: '100%' }}>
      {folders.map((folder) => (
        <Tooltip key={folder.key} title={folder.cwd}>
          <ButtonBase aria-pressed={folder.key === chosen} onClick={() => onChange(folder.key)} sx={{ minHeight: 28, px: '12px', fontSize: 12, fontWeight: 500, ...switchSide(folder.key === chosen) }}>
            {folder.label}
          </ButtonBase>
        </Tooltip>
      ))}
    </Box>
  );
}

function LibraryWindow({ kind, folders, start, onClose }: { kind: Kind; folders: LibraryFolder[]; start: Pick<SessionInfo, 'cwd' | 'vendor'> | undefined; onClose: () => void }) {
  const [key, setKey] = useState(() => startFolder(folders, start?.cwd, start?.vendor)?.key);
  // The folder chosen, while it still has a session.
  const folder = folders.find((candidate) => candidate.key === key) ?? folders[0];
  const titleId = useId();
  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth aria-labelledby={titleId}>
      <DialogTitle id={titleId} sx={{ pb: 1, fontSize: 18, fontWeight: 600 }}>
        {TITLE[kind]}
      </DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2, minHeight: 200 }}>
        {folders.length > 1 && folder && <FolderSwitch folders={folders} chosen={folder.key} onChange={setKey} />}
        {folder && (kind === 'skills' ? <SkillsList key={folder.sessionId} sessionId={folder.sessionId} used={folder.used} /> : <MemoryList key={folder.sessionId} sessionId={folder.sessionId} />)}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button color="inherit" onClick={onClose}>
          {t.close}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/**
 * Skills and memory, at the foot of the session tree: they are the user's and
 * a folder's, shared by every session and sub-agent there, so they have a
 * place of their own instead of a line in each session. Each opens a window
 * for the folder of the session the user is at, and that session's CLI.
 */
export function LibraryButtons({ sessions, active }: { sessions: SessionInfo[]; active: Pick<SessionInfo, 'cwd' | 'vendor'> | undefined }) {
  const [shown, setShown] = useState<Kind | null>(null);
  const folders = libraryFolders(sessions);
  return (
    <>
      {/* The foot: two rows under a line, which parts them from the rows of the tree that scroll above. */}
      <Box role="group" aria-label={t.library} sx={{ flex: 'none', display: 'flex', flexDirection: 'column', gap: '2px', pt: '6px', borderTop: `1px solid ${v.outline}`, mt: { xs: '6px', md: 0 } }}>
        {(['skills', 'memory'] as const).map((kind) => {
          const Icon = ICON[kind];
          return (
            <Button key={kind} color="inherit" disabled={!folders.length} onClick={() => setShown(kind)} sx={footRow}>
              <Icon size={16} />
              {TITLE[kind]}
            </Button>
          );
        })}
      </Box>
      {shown && folders.length > 0 && <LibraryWindow kind={shown} folders={folders} start={active} onClose={() => setShown(null)} />}
    </>
  );
}
