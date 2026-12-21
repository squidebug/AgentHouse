import { Box, Button } from '@mui/material';
import type { DelegationInfo } from '@agenthouse/protocol';
import { t } from '../../../strings';
import { v } from '../../../theme/tokens';
import { DelegateIcon, ReturnIcon } from '../../parts/icons';

/** Work handed to a delegate: in progress, then its answer with the button that hands it to this session. */
export function DelegationCard({ task, title, onDeliver }: { task: DelegationInfo; title: string; onDeliver?: ((task: DelegationInfo) => void) | undefined }) {
  if (task.status === 'running') {
    return (
      <Box role="status" sx={{ display: 'flex', alignItems: 'center', gap: '8px', p: '8px 10px', borderRadius: '10px', bgcolor: v.surface2, fontSize: 12, lineHeight: '16px' }}>
        <DelegateIcon size={14} style={{ flex: 'none', color: v.primary }} />
        <Box component="span" sx={{ fontWeight: 500 }}>
          {title}
        </Box>
        <Box component="span" sx={{ color: v.on2 }}>
          {t.delegation.running}
        </Box>
      </Box>
    );
  }
  const canDeliver = Boolean(task.summary) && (task.delivery === 'none' || task.delivery === 'failed') && onDeliver;
  return (
    <Box role="group" aria-label={`${t.delegate} · ${title}`} sx={{ display: 'flex', alignItems: 'center', gap: '10px', p: '10px 12px', borderRadius: '12px', bgcolor: v.primaryContainer, color: v.onPrimaryContainer }}>
      <ReturnIcon size={16} style={{ flex: 'none' }} />
      <Box sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <Box component="span" sx={{ fontWeight: 600 }}>
          {title}
        </Box>
        <Box component="span" sx={{ fontSize: 12, lineHeight: '16px', overflowWrap: 'anywhere' }}>
          {task.status === 'done' && task.summary ? task.summary : [t.delegation[task.status], task.summary].filter(Boolean).join(' · ')}
        </Box>
      </Box>
      {task.delivery === 'failed' && <Box component="span" sx={{ flex: 'none', fontSize: 12 }}>{t.delivery.failed}</Box>}
      {canDeliver ? (
        <Button
          variant="contained"
          onClick={() => onDeliver?.(task)}
          sx={{ flex: 'none', height: 32, px: 1.75, borderRadius: '999px', fontSize: 12, fontWeight: 500, bgcolor: v.primary, color: v.onPrimary }}
        >
          {t.deliver}
        </Button>
      ) : (
        task.delivery !== 'none' && task.delivery !== 'failed' && <Box component="span" sx={{ flex: 'none', fontSize: 12 }}>{t.delivery[task.delivery]}</Box>
      )}
    </Box>
  );
}
