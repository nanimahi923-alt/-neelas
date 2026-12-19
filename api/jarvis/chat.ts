import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleChatBody, readJsonBody, sendJson } from '../_jarvisShared.ts';

export default async function handler(
  req: IncomingMessage & { body?: unknown },
  res: ServerResponse
) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }
  try {
    const body = await readJsonBody(req);
    const result = await handleChatBody(body);
    sendJson(res, result.status, result.payload);
  } catch (err) {
    const status = (err as { status?: number })?.status || 500;
    const message = err instanceof Error ? err.message : 'Server error.';
    sendJson(res, status, { error: message });
  }
}
