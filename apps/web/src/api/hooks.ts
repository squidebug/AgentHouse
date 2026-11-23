import { useCallback, useEffect, useState } from 'react';
import type { EnvReport } from '@agenthouse/protocol';
import { api } from './client';

export function useEnv(): { env: EnvReport | null; refresh: () => Promise<void>; loading: boolean } {
  const [env, setEnv] = useState<EnvReport | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (refresh: boolean) => {
    setLoading(true);
    try {
      setEnv(await api.env(refresh));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(false).catch(() => {});
  }, [load]);

  return { env, loading, refresh: () => load(true) };
}
