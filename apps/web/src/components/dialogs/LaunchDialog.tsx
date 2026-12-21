import {
  Autocomplete,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import { useEffect, useRef, useState } from 'react';
import { CLAUDE_PERMISSION_MODES, type CliModel, type EnvReport, type SessionInfo, type ThemeMode, type Vendor } from '@agenthouse/protocol';
import { api, RequestError } from '../../api/client';
import { launchChoices, launchedKey, missingLabel, missingSteps, permissionName } from '../../cli-choice';
import { t } from '../../strings';
import { v } from '../../theme/tokens';
import { CopyCommand } from '../parts/CopyCommand';
import { EnvSteps } from '../parts/EnvSteps';

interface Props {
  open: boolean;
  env: EnvReport | null;
  /** Folders to offer: those of the sessions listed, the latest first. */
  folders: string[];
  mode: ThemeMode;
  onClose: () => void;
  onLaunched: (session: SessionInfo) => void;
}

const LAST_CWD_KEY = 'ah-last-cwd';

function readLastCwd(): string | null {
  try {
    return localStorage.getItem(LAST_CWD_KEY);
  } catch {
    return null;
  }
}

function installed(env: EnvReport | null, vendor: Vendor): boolean {
  return Boolean(env && env.clis[vendor].selected !== null);
}

export function LaunchDialog({ open, env, folders, mode, onClose, onLaunched }: Props) {
  const [vendor, setVendor] = useState<Vendor>('claude');
  const [title, setTitle] = useState('');
  const [cwd, setCwd] = useState('');
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [permissionMode, setPermissionMode] = useState('');
  const [error, setError] = useState<{ text: string; command?: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // The CLI the window opens on is settled once for an opening, when the environment check has
  // answered: Claude, or Codex where only that is installed. An answer that comes later (the check
  // asked for again, a file chosen for a CLI) leaves it, and so does one that comes after the user picked.
  const settled = useRef(false);
  useEffect(() => {
    if (!open) {
      settled.current = false;
      return;
    }
    setError(null);
    setCwd((current) => current || readLastCwd() || env?.defaultCwd || '');
    if (settled.current || !env) return;
    settled.current = true;
    const first = installed(env, 'claude') || !installed(env, 'codex') ? 'claude' : 'codex';
    if (first === vendor) return;
    // Another CLI than the one left standing: its model and its effort are not this one's.
    setVendor(first);
    setModel('');
    setEffort('');
  }, [open, env]);

  // What the Codex that would be launched lists for choosing, and the permission modes its version
  // has: asked for each time the window opens (the server asks that Codex once), and kept with the
  // Codex it is of: another one's list is not shown.
  const [listed, setListed] = useState<{ of: string; models: CliModel[]; modes: string[] }>({ of: '', models: [], modes: [] });
  const codex = launchedKey(env, 'codex');
  useEffect(() => {
    if (!open || !codex) return;
    let current = true;
    api
      .cliModels('codex')
      .then((answer) => {
        if (current) setListed({ of: codex, models: answer.models, modes: answer.permissionModes });
      })
      // Not told: the model is typed, as with a Codex that lists nothing, and no mode is offered.
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [open, codex]);

  const { models, efforts } = launchChoices(vendor, vendor === 'codex' && listed.of === codex ? listed.models : [], model);
  // A level picked for another model is not sent with one that does not take it: the CLI's own stands again.
  const chosenEffort = efforts.includes(effort) ? effort : '';
  // Claude's modes are not Codex's: one picked for the other CLI is not sent.
  const modes: readonly string[] = vendor === 'claude' ? CLAUDE_PERMISSION_MODES : listed.of === codex ? listed.modes : [];
  const chosenMode = modes.includes(permissionMode) ? permissionMode : '';
  const missing = env !== null && !installed(env, vendor);
  // What to do so that it can start, as the environment check says it.
  const toDo = missing ? missingSteps(env, vendor) : [];

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const session = await api.launch({
        vendor,
        cwd: cwd.trim(),
        theme: mode,
        ...(title.trim() ? { title: title.trim() } : {}),
        ...(model.trim() ? { model: model.trim() } : {}),
        ...(chosenEffort ? { effort: chosenEffort } : {}),
        ...(chosenMode ? { permissionMode: chosenMode } : {}),
      });
      try {
        localStorage.setItem(LAST_CWD_KEY, session.cwd);
      } catch {
        // per-browser convenience only
      }
      setTitle('');
      onLaunched(session);
      onClose();
    } catch (err) {
      const e = err as RequestError;
      setError({ text: e.message, ...(e.command ? { command: e.command } : {}) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="xs" aria-labelledby="launch-title">
      <DialogTitle id="launch-title" sx={{ fontSize: 18, fontWeight: 600, pb: 1 }}>
        {t.launchTitle}
      </DialogTitle>
      {/* A form, so Enter in a field starts the session; it adds no box of its own to the dialog's layout. */}
      <Box
        component="form"
        onSubmit={(event) => {
          event.preventDefault();
          submit().catch(() => {});
        }}
        sx={{ display: 'contents' }}
      >
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: '8px !important' }}>
        <ToggleButtonGroup
          exclusive
          fullWidth
          value={vendor}
          onChange={(_event, value: Vendor | null) => {
            if (!value) return;
            // Picked: an environment check that answers only now does not pick again.
            settled.current = true;
            setVendor(value);
            setEffort('');
            setModel('');
          }}
          aria-label={t.cli}
          size="small"
        >
          {(['claude', 'codex'] as const).map((id) => {
            const status = env?.clis[id];
            const selected = status && status.selected !== null ? status.installs[status.selected] : undefined;
            return (
              <ToggleButton key={id} value={id} sx={{ flexDirection: 'column', gap: 0.25, py: 1, textTransform: 'none' }}>
                <span style={{ fontWeight: 500 }}>{t.vendorName[id]}</span>
                <span style={{ fontSize: 12, color: v.on2 }}>{status?.chosenError ? t.chosenUnusable : selected ? (selected.version ?? '') : env ? missingLabel(env, id) : ''}</span>
              </ToggleButton>
            );
          })}
        </ToggleButtonGroup>
        {toDo.length > 0 && <EnvSteps steps={toDo} />}

        <TextField label={t.title} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={cwd.split(/[\\/]/).filter(Boolean).pop() ?? ''} size="small" />
        <Autocomplete
          freeSolo
          options={folders}
          inputValue={cwd}
          onInputChange={(_event, value) => setCwd(value)}
          renderInput={(params) => <TextField {...params} label={t.folder} size="small" required />}
          slotProps={{ listbox: { sx: { fontSize: 13, overflowWrap: 'anywhere' } } }}
        />
        <Autocomplete
          freeSolo
          options={models}
          inputValue={model}
          onInputChange={(_event, value) => setModel(value)}
          renderInput={(params) => <TextField {...params} label={t.model} placeholder={t.default} size="small" />}
        />
        <Box sx={{ display: 'flex', gap: 1.5 }}>
          <TextField select label={t.effort} value={chosenEffort} onChange={(e) => setEffort(e.target.value)} size="small" sx={{ flex: 1 }}>
            <MenuItem value="">{t.default}</MenuItem>
            {efforts.map((level) => (
              <MenuItem key={level} value={level}>
                {level}
              </MenuItem>
            ))}
          </TextField>
          {modes.length > 0 && (
            <TextField select label={t.permissionMode} value={chosenMode} onChange={(e) => setPermissionMode(e.target.value)} size="small" sx={{ flex: 1 }}>
              <MenuItem value="">{t.default}</MenuItem>
              {modes.map((m) => (
                <MenuItem key={m} value={m}>
                  {permissionName(vendor, m)}
                </MenuItem>
              ))}
            </TextField>
          )}
        </Box>
        {error && (
          <Box role="alert" sx={{ display: 'flex', flexDirection: 'column', gap: 1, p: 1.5, borderRadius: '10px', bgcolor: v.warnContainer, color: v.onWarnContainer }}>
            <Typography>{error.text}</Typography>
            {error.command && <CopyCommand command={error.command} />}
          </Box>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button type="button" onClick={onClose} color="inherit">
          {t.cancel}
        </Button>
        <Button type="submit" variant="contained" disabled={busy || missing || !cwd.trim()}>
          {t.start}
        </Button>
      </DialogActions>
      </Box>
    </Dialog>
  );
}
