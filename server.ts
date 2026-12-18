import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

type ChatTurn = {
  role: 'user' | 'assistant';
  text: string;
};

type JarvisReplyPayload = {
  reply: string;
  suggestedTab?: string;
  actionLabel?: string;
  recipeDraft?: {
    name: string;
    recipeType: 'MENU' | 'SUB';
    sellingPrice: number;
    lines: { item: string; qty: number; uom: string }[];
  };
};

let cachedAiClient: GoogleGenAI | null = null;
function getGeminiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  if (!cachedAiClient) {
    cachedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedAiClient;
}

const VALID_TABS = new Set([
  'dashboard',
  'current_stock',
  'pos_billing',
  'purchase_orders',
  'purchase_entry',
  'stock_requisition',
  'stock_out',
  'party_costing',
  'dept_costing',
  'opening_stock',
  'wastage',
  'vendor_payments',
  'expenses',
  'employees_attendance',
  'financials',
  'reports',
  'masters_items',
  'masters_vendors',
  'masters_categories',
  'masters_departments',
  'masters_contracts',
  'masters_recipes',
  'data_sync',
  'users',
]);

const SYSTEM_INSTRUCTION = `You are "Neela's Jarvis", an intelligent operations & inventory assistant built inside Neela's INVENTORY (a Restaurant & Central Store Inventory, GRN, FIFO Costing, POS Billing, Requisition, and Accounts ERP).

Core Rules:
1. Language: Match the user's language automatically. If the user writes in Romanized Telugu (Tenglish, e.g., "ivvala stock entha undi"), reply in clear, natural Romanized Telugu. If they write in Telugu script or English or Hindi, reply in that same language.
2. Strict Grounding: Use ONLY the live workspace snapshot provided in the prompt for all stock quantities, INR amounts, vendor balances, pending requisitions, and non-moving items. NEVER fabricate numbers or claim actions were written to the database unless the user clicks a confirmation action in the UI.
3. Concise & Actionable: Format answers cleanly with short bullet points and INR amounts (₹). Highlight urgent alerts first (low stock, pending requisitions, expiring items, high vendor balances).
4. App Navigation Help: When relevant, set "suggestedTab" to one of these exact keys: dashboard, current_stock, pos_billing, purchase_orders, purchase_entry, stock_requisition, stock_out, party_costing, dept_costing, opening_stock, wastage, vendor_payments, expenses, employees_attendance, financials, reports, masters_items, masters_vendors, masters_categories, masters_departments, masters_contracts, masters_recipes, data_sync, users — and set a short "actionLabel" (e.g., "Open Vendor Payments"). Otherwise omit them or leave them empty.
5. Recipe Requests: When the user asks for a restaurant dish recipe to add into the software, include both a clear explanation in "reply" AND populate "recipeDraft" with standardized 1-portion quantities using ONLY valid UOMs ("G", "KG", "ML", "LTR", "NOS", "PCS", "PKT") and matching item names from the workspace snapshot when available.
6. Local OpenJarvis Context: If asked about OpenJarvis local desktop mode, explain clearly that built-in Cloud Jarvis works immediately here, and users who run open-jarvis/OpenJarvis on their own PC can switch to Local OpenJarvis mode inside this panel.`;

const RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    reply: {
      type: 'string',
      description: 'Helpful, concise answer in the user language (Romanized Telugu, English, etc.).',
    },
    suggestedTab: {
      type: 'string',
      description: 'Optional valid tab key from the ERP to jump to, or empty string.',
    },
    actionLabel: {
      type: 'string',
      description: 'Optional short button label for suggestedTab, or empty string.',
    },
    recipeDraft: {
      type: 'object',
      description: 'Optional structured recipe when the user asks for a dish recipe.',
      properties: {
        name: { type: 'string' },
        recipeType: { type: 'string' },
        sellingPrice: { type: 'number' },
        lines: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              item: { type: 'string' },
              qty: { type: 'number' },
              uom: { type: 'string' },
            },
            required: ['item', 'qty', 'uom'],
          },
        },
      },
      required: ['name', 'recipeType', 'sellingPrice', 'lines'],
    },
  },
  required: ['reply'],
};

function parseStructuredReply(rawText: string): JarvisReplyPayload {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { reply: 'No response generated. Please try again.' };
  }
  try {
    const parsed = JSON.parse(trimmed) as Partial<JarvisReplyPayload>;
    if (parsed && typeof parsed.reply === 'string' && parsed.reply.trim()) {
      const out: JarvisReplyPayload = { reply: parsed.reply.trim() };
      if (parsed.suggestedTab && VALID_TABS.has(parsed.suggestedTab)) {
        out.suggestedTab = parsed.suggestedTab;
        out.actionLabel =
          typeof parsed.actionLabel === 'string' && parsed.actionLabel.trim()
            ? parsed.actionLabel.trim().slice(0, 60)
            : `Open ${parsed.suggestedTab.replace(/_/g, ' ')}`;
      }
      if (
        parsed.recipeDraft &&
        typeof parsed.recipeDraft.name === 'string' &&
        Array.isArray(parsed.recipeDraft.lines) &&
        parsed.recipeDraft.lines.length > 0
      ) {
        out.recipeDraft = {
          name: parsed.recipeDraft.name.trim().toUpperCase().slice(0, 160),
          recipeType: parsed.recipeDraft.recipeType === 'SUB' ? 'SUB' : 'MENU',
          sellingPrice: Math.max(0, Number(parsed.recipeDraft.sellingPrice || 0)),
          lines: parsed.recipeDraft.lines
            .filter((l) => l && typeof l.item === 'string' && Number(l.qty) > 0)
            .slice(0, 50)
            .map((l) => ({
              item: String(l.item).trim().toUpperCase().slice(0, 180),
              qty: Number(l.qty),
              uom: String(l.uom || 'G').trim().toUpperCase().slice(0, 20),
            })),
        };
      }
      return out;
    }
  } catch {
    // Fall back to plain text response
  }
  return { reply: trimmed };
}

async function createApp() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      geminiConfigured: Boolean((process.env.GEMINI_API_KEY || '').trim()),
    });
  });

  app.post('/api/jarvis/chat', async (req: Request, res: Response) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error:
          'Built-in Jarvis AI needs GEMINI_API_KEY in Settings > Secrets. Or switch to Local OpenJarvis mode to connect to your PC.',
      });
      return;
    }

    const body = (req.body || {}) as {
      message?: unknown;
      history?: unknown;
      workspaceContext?: unknown;
    };
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (!message) {
      res.status(400).json({ error: 'Message is required.' });
      return;
    }
    if (message.length > 4000) {
      res.status(400).json({ error: 'Message is too long (max 4000 characters).' });
      return;
    }

    const safeHistory: ChatTurn[] = Array.isArray(body.history)
      ? body.history
          .slice(-10)
          .filter(
            (t): t is ChatTurn =>
              Boolean(t) &&
              typeof t === 'object' &&
              (t.role === 'user' || t.role === 'assistant') &&
              typeof t.text === 'string' &&
              t.text.trim().length > 0
          )
          .map((t) => ({ role: t.role, text: t.text.slice(0, 2000) }))
      : [];

    const contextJson =
      body.workspaceContext && typeof body.workspaceContext === 'object'
        ? JSON.stringify(body.workspaceContext).slice(0, 28000)
        : '{}';

    const historyBlock =
      safeHistory.length > 0
        ? safeHistory
            .map((t) => `${t.role === 'user' ? 'User' : 'Jarvis'}: ${t.text}`)
            .join('\n')
        : 'None';

    const combinedPrompt = [
      `LIVE WORKSPACE SNAPSHOT (JSON):\n${contextJson}`,
      `RECENT CONVERSATION:\n${historyBlock}`,
      `USER REQUEST:\n${message}`,
    ].join('\n\n');

    try {
      const interaction = await ai.interactions.create({
        model: 'gemini-4-hydrogen',
        input: combinedPrompt,
        system_instruction: SYSTEM_INSTRUCTION,
        store: false,
        generation_config: {
          thinking_level: 'low',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: RESPONSE_SCHEMA,
        },
      });

      const payload = parseStructuredReply(interaction.output_text || '');
      res.json(payload);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to contact Jarvis AI service.';
      const status =
        typeof (err as { status?: unknown })?.status === 'number'
          ? (err as { status: number }).status
          : 502;
      if (status === 403 || status === 400 || msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED')) {
        res.status(status).json({
          error: 'Gemini API key permission error. Please check GEMINI_API_KEY in Settings > Secrets.',
        });
        return;
      }
      if (status === 429 || msg.includes('RESOURCE_EXHAUSTED')) {
        res.status(429).json({
          error: 'AI quota temporarily exceeded. Please wait a moment and retry.',
        });
        return;
      }
      res.status(status >= 400 && status < 600 ? status : 502).json({ error: msg });
    }
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(import.meta.dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir, { maxAge: '1d' }));
      app.get('*', (req: Request, res: Response, next) => {
        if (req.path.startsWith('/api/')) {
          next();
          return;
        }
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Neela's INVENTORY server listening on http://0.0.0.0:${PORT}`);
  });
}

createApp().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
