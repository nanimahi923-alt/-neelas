import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleInvoiceParseBody, readJsonBody, sendJson } from '../_invoiceParser.ts';

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed. Use POST.' });
    return;
  }
  try {
    const body = await readJsonBody(req);
    const result = await handleInvoiceParseBody(body);
    sendJson(res, result.status, result.payload);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Invalid request payload.';
    const isTooLarge = /too large/i.test(msg);
    sendJson(res, isTooLarge ? 413 : 400, { error: msg });
  }
}
