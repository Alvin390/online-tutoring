import { apiPost } from './client';

/** Nova, the dashboard assistant — 021Fixes / 05. */
export const askNova = (body) => apiPost('/api/nova/chat', body, { timeoutMs: 20_000 });

/** 👍 / 👎 / "Doesn't match my screen" on one answer. */
export const sendNovaFeedback = (body) => apiPost('/api/nova/feedback', body);
