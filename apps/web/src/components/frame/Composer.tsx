import { Box, IconButton, InputBase, Tooltip, Typography } from '@mui/material';
import { memo, useEffect, useState } from 'react';
import { takesInput, type SessionInfo } from '@agenthouse/protocol';
import { api } from '../../api/client';
import { t } from '../../strings';
import { motion, v } from '../../theme/tokens';
import { composerOpen, enterDoes, nobodyBecause, summarizeSend, type SendResult } from '../../workspace/compose';
import { paneModes, shownMode } from '../../workspace/state';
import { sameList } from '../../workspace/store';
import { dispatch, dnd } from '../../workspace/stores';
import { useCanDrop, useIsOver, useLive, useSession, useWorkspace } from '../../workspace/use';
import { CloseIcon, DelegateIcon, SendIcon } from '../parts/icons';
import { StatusIcon } from '../parts/StatusIcon';

// Folding and opening.
const EASE = motion.base;
// How long "sent" stays under the composer once nothing is left to send.
const NOTICE_MS = 5000;

/**
 * A part that slides open sideways (its width and the space next to it) and
 * fades in, when it changes and when it first appears. Only the composer's own
 * row moves: the panes above never do, so the terminals keep their size.
 */
const reveal = (shown: boolean, space: 'mr' | 'ml') => ({
  display: 'inline-flex',
  flex: '0 1 auto',
  minWidth: 0,
  overflow: 'hidden',
  maxWidth: shown ? 360 : 0,
  opacity: shown ? 1 : 0,
  [space]: shown ? '8px' : 0,
  transition: `max-width ${EASE}, margin ${EASE}, opacity ${EASE}`,
  animation: `ah-reveal ${EASE}`,
});

/**
 * Text for one session or several. Drawn again when what it sends to changes (the sessions dropped
 * on it, the pane that takes the typing and its session): not with every status any session reports.
 */
export const Composer = memo(function Composer() {
  const [draft, setDraft] = useState('');
  // Sessions that have this text already (sent, or left in their input): a resend skips them, the active one too.
  const [got, setGot] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const [sending, setSending] = useState(false);
  const [focused, setFocused] = useState(false);

  // What the last send did: while text is left (held or failed for some) it explains why; otherwise it goes by itself.
  useEffect(() => {
    if (!notice || draft) return;
    const timer = setTimeout(() => setNotice(''), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice, draft]);

  // The sessions dropped on it, as they are now.
  const targets = useWorkspace((state) => state.targets);
  const dropped = useLive((all) => targets.map((id) => all.byId.get(id)), sameList);
  // The pane that takes the typing: its session receives the message when nothing was dropped on the composer.
  const activePane = useWorkspace((state) => state.panes.find((p) => p.id === state.active));
  const activeSession = useSession(activePane?.sessionId);
  const chosen = useWorkspace((state) => (activePane ? state.paneMode[activePane.id] : undefined));
  // The session each delegated session works for: such a recipient can get the text as work from it.
  const delegates = useLive((all) => all.delegates);
  const explicit = dropped.filter((s): s is SessionInfo => Boolean(s) && !got.includes(s!.id));
  const implicit = !targets.length && activeSession && takesInput(activeSession) && !got.includes(activeSession.id) ? activeSession : undefined;
  const recipients = implicit ? [implicit] : explicit;
  const target = { type: 'composer' as const };
  const draggingSession = useWorkspace((state) => state.drag?.kind === 'session');
  const acceptsDrop = useCanDrop(target) && draggingSession;
  const over = useIsOver(target);
  const terminal = !activePane || !activeSession || shownMode(chosen, paneModes(activePane, activeSession)) === 'terminal';
  const open = composerOpen({ focused, draft, recipients: explicit.length, dropping: acceptsDrop, terminal, canSend: Boolean(implicit) });
  // A recipient delegated under another session can take the text as work from that session.
  const canDelegate = recipients.some((s) => delegates[s.id]);
  const showDelegate = open && canDelegate;
  // A draft nobody can get: the pane's session has ended or is only watched, and none was dropped here. Said, with which it is, since Enter does nothing then.
  const nobody = draft.trim() !== '' && recipients.length === 0;
  const why = nobodyBecause(targets.length ? undefined : activeSession);

  /** `asWork`: the delegates among the recipients get it as work from the session each works for; the rest, as a message. */
  const send = async (asWork = false) => {
    const text = draft.trim();
    if (!text || !recipients.length || sending) return;
    setSending(true);
    const results = await Promise.allSettled(
      recipients.map((s): Promise<SendResult> => {
        const parent = asWork ? delegates[s.id] : undefined;
        return parent ? api.delegate(parent, s.id, text) : api.compose(s.id, { text });
      }),
    );
    const { sent, handed, pasted, held, failed, delivered } = summarizeSend(
      recipients.map((s) => s.id),
      results,
    );
    setNotice(
      [sent ? t.sentTo(sent) : '', handed ? t.delegatedTo(handed) : '', pasted ? t.pastedFor(pasted) : '', held ? t.heldFor(held) : '', failed ? t.failedFor(failed) : '']
        .filter(Boolean)
        .join(' · '),
    );
    if (!held && !failed) {
      setDraft('');
      setGot([]);
    } else {
      // The text stays for the rest; those that have it leave the list, so a resend skips them.
      setGot((current) => [...current, ...delivered]);
      for (const id of delivered) dispatch({ type: 'removeTarget', id });
    }
    setSending(false);
  };

  return (
    <Box>
      <Box
        component="section"
        aria-label={t.composer}
        onDragOver={dnd.over(target)}
        onDrop={dnd.drop(target)}
        onFocus={() => setFocused(true)}
        onBlur={(event) => {
          // From the message to the send button, the keyboard is still here.
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
        }}
        sx={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          rowGap: 1,
          p: open ? 1 : 0,
          borderRadius: '16px',
          // Open, it is a card in use, as high as the pane that takes the typing; folded, only its field is left, on the page.
          bgcolor: open ? v.surface : 'transparent',
          boxShadow: `0 0 0 2px ${over ? v.primary : 'transparent'}${open ? `, ${v.shadow2}` : ''}`,
          transition: `padding ${EASE}, background-color ${EASE}, box-shadow ${EASE}`,
        }}
      >
        {recipients.map((session) => (
          <Box key={session.id} component="span" aria-hidden={open ? undefined : true} sx={reveal(open, 'mr')}>
            <Box
              component="span"
              sx={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                minWidth: 0,
                height: 32,
                pl: '10px',
                pr: implicit ? '10px' : '2px',
                borderRadius: '8px',
                bgcolor: implicit ? 'transparent' : v.surface2,
                border: implicit ? `1px dashed ${v.outline}` : 'none',
                fontSize: 12,
                fontWeight: 500,
                whiteSpace: 'nowrap',
              }}
            >
              <StatusIcon status={session.status} size={12} />
              {delegates[session.id] && <DelegateIcon role="img" aria-label={t.delegate} size={13} style={{ flex: 'none', color: v.primary }} />}
              <Box component="span" sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {session.title}
              </Box>
              {!implicit && (
                <IconButton
                  aria-label={t.removeRecipient(session.title)}
                  onClick={() => dispatch({ type: 'removeTarget', id: session.id })}
                  sx={{ width: 28, height: 28, borderRadius: '6px', color: v.on2 }}
                >
                  <CloseIcon size={12} />
                </IconButton>
              )}
            </Box>
          </Box>
        ))}
        <Box component="span" aria-hidden={acceptsDrop ? undefined : true} sx={reveal(acceptsDrop, 'mr')}>
          <Box
            component="span"
            sx={{ display: 'inline-flex', alignItems: 'center', height: 32, px: '10px', borderRadius: '8px', border: `1.5px dashed ${v.primary}`, color: v.primary, fontSize: 12, fontWeight: 500, whiteSpace: 'nowrap' }}
          >
            {t.addRecipient}
          </Box>
        </Box>
        <InputBase
          multiline
          maxRows={8}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            // Edited, it is a new message: everyone gets it again, and what the last send did is history.
            if (got.length) setGot([]);
            if (notice) setNotice('');
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            // A key an IME is still working on comes as 229, also where the event no longer says it is composing.
            const composing = event.nativeEvent.isComposing || event.keyCode === 229;
            const does = enterDoes({ shift: event.shiftKey, chord: event.ctrlKey || event.metaKey, composing });
            // A new line, and an IME's Enter, are the field's own to take.
            if (does !== 'send' && does !== 'work') return;
            event.preventDefault();
            // As work: for the delegates among the recipients.
            send(does === 'work' && canDelegate).catch(() => {});
          }}
          placeholder={t.message}
          inputProps={{ 'aria-label': t.message }}
          sx={{
            flex: '1 1 240px',
            minWidth: 0,
            minHeight: open ? 40 : 32,
            px: '12px',
            py: open ? '6px' : '3px',
            borderRadius: '10px',
            bgcolor: open ? v.surface2 : v.bg2,
            fontSize: 13,
            transition: `min-height ${EASE}, padding ${EASE}, background-color ${EASE}, box-shadow ${motion.fast}`,
            // Where the typing goes: the line a text field has around it while it has the keyboard.
            '&.Mui-focused': { boxShadow: `inset 0 0 0 2px ${v.primary}` },
          }}
        />
        <Box component="span" aria-hidden={showDelegate ? undefined : true} sx={reveal(showDelegate, 'ml')}>
          <Tooltip title={t.delegateShortcut}>
            <Box component="span" sx={{ display: 'inline-flex' }}>
              <IconButton
                aria-label={t.delegateAction}
                tabIndex={showDelegate ? 0 : -1}
                disabled={!draft.trim() || sending}
                onClick={() => send(true).catch(() => {})}
                sx={{ width: 40, height: 40, color: v.primary }}
              >
                <DelegateIcon />
              </IconButton>
            </Box>
          </Tooltip>
        </Box>
        <Box component="span" aria-hidden={open ? undefined : true} sx={reveal(open, 'ml')}>
          <Tooltip title={t.sendShortcut}>
            {/* A disabled button takes no pointer events; the span is what the tooltip hangs on. */}
            <Box component="span" sx={{ display: 'inline-flex' }}>
              <IconButton
                aria-label={t.send}
                tabIndex={open ? 0 : -1}
                disabled={!draft.trim() || !recipients.length || sending}
                onClick={() => send().catch(() => {})}
                // Filled, like the theme's filled buttons: darker and a step up under the pointer.
                sx={{
                  width: 40,
                  height: 40,
                  bgcolor: v.primary,
                  color: v.onPrimary,
                  transition: `background-color ${motion.fast}, box-shadow ${motion.fast}`,
                  '&:hover': { bgcolor: 'primary.dark', boxShadow: v.shadow1 },
                  '&.Mui-disabled': { bgcolor: v.surface2, color: v.on2 },
                }}
              >
                <SendIcon />
              </IconButton>
            </Box>
          </Tooltip>
        </Box>
      </Box>
      {(notice || nobody) && <Typography sx={{ mt: 0.5, px: 1, fontSize: 12, lineHeight: '16px', color: v.on2 }}>{notice || t.noRecipient[why]}</Typography>}
    </Box>
  );
});
