import { apiPost } from './client';

/**
 * Longer than the server's slowest path (a cold meaning check, then a model
 * call of up to 12 s): giving up first would show "can't reach" while the
 * server still answers and counts the question.
 */
export const NOVA_TIMEOUT_MS = 30_000;

/** Nova, the dashboard assistant — 021Fixes / 05. */
export const askNova = (body) => apiPost('/api/nova/chat', body, { timeoutMs: NOVA_TIMEOUT_MS });

/** 👍 / 👎 / "Doesn't match my screen" on one answer. */
export const sendNovaFeedback = (body) => apiPost('/api/nova/feedback', body);
