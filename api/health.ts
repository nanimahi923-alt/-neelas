import type { IncomingMessage, ServerResponse } from 'node:http';
import { sendJson } from './_jarvisShared.ts';

export default function handler(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }
  sendJson(res, 200, {
    ok: true,
    geminiConfigured: Boolean((process.env.GEMINI_API_KEY || '').trim()),
  });
}
