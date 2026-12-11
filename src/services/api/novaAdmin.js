import { apiPost } from './client';

/** Superadmin → Nova — 021Fixes / 07. */
export const getNovaAdmin = () => apiPost('/api/nova/admin', { action: 'view' });
export const setNovaEnabled = (enabled) => apiPost('/api/nova/admin', { action: 'setEnabled', enabled });
