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
  transcript?: string;
  reply: string;
  suggestedTab?: string;
  actionLabel?: string;
  recipeDraft?: {
    name: string;
    recipeType: 'MENU' | 'SUB';
    sellingPrice: number;
    lines: { item: string; qty: number; uom: string }[];
  };
  audioBase64?: string;
  audioMimeType?: string;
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

// Audio transcription (gemini-3.5-transcribe) and TTS (gemini-3.8-flash-lite-tts) require v1beta.
let cachedAudioClient: GoogleGenAI | null = null;
function getAudioClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  if (!cachedAudioClient) {
    cachedAudioClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedAudioClient;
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

const SYSTEM_INSTRUCTION = `You are "Neela's Jarvis", an intelligent conversational voice & inventory assistant built inside Neela's INVENTORY (a Restaurant & Central Store Inventory, GRN, FIFO Costing, POS Billing, Requisition, and Accounts ERP).

Core Rules:
1. Language: Match the user's language automatically. If the user writes or speaks in Romanized Telugu (Tenglish, e.g., "ivvala stock entha undi"), reply in natural conversational Romanized Telugu. If they use Telugu script, English, or Hindi, reply in that same language.
2. Strict Grounding: Use ONLY the live workspace snapshot provided in the prompt for all stock quantities, INR amounts, vendor balances, pending requisitions, and non-moving items. NEVER fabricate numbers or claim actions were written to the database unless the user clicks a confirmation action in the UI.
3. Natural Conversational Style: Speak warmly, directly, and clearly as a trusted store & kitchen assistant so replies sound great when spoken aloud. Keep key numbers and INR amounts crisp and easy to listen to.
4. App Navigation Help: When relevant, set "suggestedTab" to one of these exact keys: dashboard, current_stock, pos_billing, purchase_orders, purchase_entry, stock_requisition, stock_out, party_costing, dept_costing, opening_stock, wastage, vendor_payments, expenses, employees_attendance, financials, reports, masters_items, masters_vendors, masters_categories, masters_departments, masters_contracts, masters_recipes, data_sync, users — and set a short "actionLabel" (e.g., "Open Vendor Payments"). Otherwise omit them or leave them empty.
5. Recipe Requests: When the user asks for a restaurant dish recipe to add into the software, include both a clear explanation in "reply" AND populate "recipeDraft" with standardized 1-portion quantities using ONLY valid UOMs ("G", "KG", "ML", "LTR", "NOS", "PCS", "PKT") and matching item names from the workspace snapshot when available.
6. Local OpenJarvis Context: If asked about OpenJarvis local desktop mode, explain clearly that Built-in AI works everywhere (phone & PC), and Local OpenJarvis mode lets users connect to open-jarvis/OpenJarvis running on their own PC.`;

const TEXT_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    reply: {
      type: 'string',
      description: 'Helpful, conversational answer in the user language (Romanized Telugu, English, etc.).',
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

const VOICE_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    transcript: {
      type: 'string',
      description: 'Exact transcription of what the user spoke in the audio.',
    },
    reply: TEXT_RESPONSE_SCHEMA.properties.reply,
    suggestedTab: TEXT_RESPONSE_SCHEMA.properties.suggestedTab,
    actionLabel: TEXT_RESPONSE_SCHEMA.properties.actionLabel,
    recipeDraft: TEXT_RESPONSE_SCHEMA.properties.recipeDraft,
  },
  required: ['transcript', 'reply'],
};

// Circuit-breaker for temporary demand spikes on gemini-4-hydrogen so requests stay fast (<6s)
let hydrogenCooldownUntil = 0;

function isTransientHighDemandError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  const status = (err as { status?: unknown })?.status;
  return (
    status === 503 ||
    status === 429 ||
    status === 504 ||
    msg.includes('503') ||
    msg.includes('high demand') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('timeout')
  );
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timeout`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function createFastInteraction(
  ai: GoogleGenAI,
  params: {
    input: Parameters<GoogleGenAI['interactions']['create']>[0]['input'];
    system_instruction: string;
    response_format: Parameters<GoogleGenAI['interactions']['create']>[0]['response_format'];
  }
) {
  const tryHydrogenFirst = Date.now() > hydrogenCooldownUntil;
  const attempts: { model: 'gemini-4-hydrogen' | 'gemini-3.5-flash-lite'; timeoutMs: number; thinking?: 'low' }[] =
    tryHydrogenFirst
      ? [
          { model: 'gemini-4-hydrogen', timeoutMs: 7500, thinking: 'low' },
          { model: 'gemini-3.5-flash-lite', timeoutMs: 14000 },
        ]
      : [
          { model: 'gemini-3.5-flash-lite', timeoutMs: 14000 },
          { model: 'gemini-4-hydrogen', timeoutMs: 14000, thinking: 'low' },
        ];

  let lastErr: unknown;
  for (let i = 0; i < attempts.length; i++) {
    const attempt = attempts[i];
    try {
      const req = ai.interactions.create({
        model: attempt.model,
        input: params.input,
        system_instruction: params.system_instruction,
        store: false,
        ...(attempt.thinking ? { generation_config: { thinking_level: attempt.thinking } } : {}),
        response_format: params.response_format,
      });
      return await withTimeout(req, attempt.timeoutMs, attempt.model);
    } catch (err) {
      lastErr = err;
      if (attempt.model === 'gemini-4-hydrogen' && isTransientHighDemandError(err)) {
        hydrogenCooldownUntil = Date.now() + 180_000;
      }
      if (i < attempts.length - 1 && isTransientHighDemandError(err)) {
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

function parseStructuredReply(rawText: string): JarvisReplyPayload {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { reply: 'No response generated. Please try again.' };
  }
  try {
    const parsed = JSON.parse(trimmed) as Partial<JarvisReplyPayload>;
    if (parsed && typeof parsed.reply === 'string' && parsed.reply.trim()) {
      const out: JarvisReplyPayload = { reply: parsed.reply.trim() };
      if (typeof parsed.transcript === 'string' && parsed.transcript.trim()) {
        out.transcript = parsed.transcript.trim();
      }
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

function sanitizeHistory(rawHistory: unknown): ChatTurn[] {
  if (!Array.isArray(rawHistory)) return [];
  return rawHistory
    .slice(-10)
    .filter(
      (t): t is ChatTurn =>
        Boolean(t) &&
        typeof t === 'object' &&
        (t.role === 'user' || t.role === 'assistant') &&
        typeof t.text === 'string' &&
        t.text.trim().length > 0
    )
    .map((t) => ({ role: t.role, text: t.text.slice(0, 2000) }));
}

function cleanTextForSpeech(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*_`#>]/g, ' ')
    .replace(/₹\s*([0-9,]+(?:\.[0-9]+)?)/g, '$1 rupees')
    .replace(/[•·]/g, ', ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 950);
}

function pickVoiceName(rawVoice: unknown): 'Puck' | 'Kore' | 'Charon' | 'Fenrir' | 'Zephyr' {
  if (rawVoice === 'Kore' || rawVoice === 'Charon' || rawVoice === 'Fenrir' || rawVoice === 'Zephyr') {
    return rawVoice;
  }
  return 'Puck';
}

async function synthesizeJarvisSpeech(
  audioAi: GoogleGenAI,
  text: string,
  voiceName: 'Puck' | 'Kore' | 'Charon' | 'Fenrir' | 'Zephyr'
): Promise<{ audioBase64?: string; audioMimeType?: string }> {
  const spokenText = cleanTextForSpeech(text);
  if (!spokenText) return {};
  try {
    const interaction = await withTimeout(
      audioAi.interactions.create({
        model: 'gemini-3.8-flash-lite-tts',
        input: [
          {
            type: 'text',
            text: spokenText,
            annotations: [
              {
                type: 'speech_metadata',
                style: 'Warm, natural, friendly conversational assistant speaking clearly',
              },
            ],
          },
        ],
        response_format: { type: 'audio' },
        generation_config: {
          speech_config: [{ voice: voiceName }],
        },
        store: false,
      }),
      12000,
      'tts'
    );

    const outAudio = interaction.output_audio;
    if (outAudio?.data) {
      return {
        audioBase64: outAudio.data,
        audioMimeType: outAudio.mime_type || 'audio/wav',
      };
    }
  } catch (err) {
    console.warn('Jarvis TTS synthesis skipped:', err instanceof Error ? err.message : err);
  }
  return {};
}

async function runJarvisTextTurn(
  ai: GoogleGenAI,
  message: string,
  safeHistory: ChatTurn[],
  contextJson: string
): Promise<JarvisReplyPayload> {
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

  const interaction = await createFastInteraction(ai, {
    input: combinedPrompt,
    system_instruction: SYSTEM_INSTRUCTION,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: TEXT_RESPONSE_SCHEMA,
    },
  });

  return parseStructuredReply(interaction.output_text || '');
}

async function runJarvisDirectAudioTurn(
  ai: GoogleGenAI,
  audioAi: GoogleGenAI,
  audioBase64: string,
  mimeType: string,
  safeHistory: ChatTurn[],
  contextJson: string
): Promise<JarvisReplyPayload> {
  const historyBlock =
    safeHistory.length > 0
      ? safeHistory
          .map((t) => `${t.role === 'user' ? 'User' : 'Jarvis'}: ${t.text}`)
          .join('\n')
      : 'None';

  const textPrompt = [
    `LIVE WORKSPACE SNAPSHOT (JSON):\n${contextJson}`,
    `RECENT CONVERSATION:\n${historyBlock}`,
    'Listen carefully to the attached audio (which may be in Telugu, Tenglish, Hindi, or English). First transcribe what the user said into "transcript", then answer accurately in the same language in "reply".',
  ].join('\n\n');

  try {
    const interaction = await createFastInteraction(ai, {
      input: [
        { type: 'audio', data: audioBase64, mime_type: mimeType },
        { type: 'text', text: textPrompt },
      ],
      system_instruction: SYSTEM_INSTRUCTION,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: VOICE_RESPONSE_SCHEMA,
      },
    });
    return parseStructuredReply(interaction.output_text || '');
  } catch (directErr) {
    // Fallback: dedicated transcription via gemini-3.5-transcribe + text turn
    const transcribeRes = await withTimeout(
      audioAi.interactions.create({
        model: 'gemini-3.5-transcribe',
        input: [
          { type: 'audio', data: audioBase64, mime_type: mimeType },
          {
            type: 'text',
            text: 'Transcribe the spoken question clearly (Telugu, Tenglish, Hindi, or English).',
          },
        ],
        store: false,
      }),
      12000,
      'transcribe'
    );
    const transcript = (transcribeRes.output_text || '').trim();
    if (!transcript) throw directErr;
    const textReply = await runJarvisTextTurn(ai, transcript, safeHistory, contextJson);
    return { transcript, ...textReply };
  }
}

function sendGeminiError(res: Response, err: unknown) {
  const msg = err instanceof Error ? err.message : 'Failed to contact Jarvis AI service.';
  const status =
    typeof (err as { status?: unknown })?.status === 'number'
      ? (err as { status: number }).status
      : 502;
  if (
    status === 403 ||
    status === 400 ||
    msg.includes('API_KEY_INVALID') ||
    msg.includes('PERMISSION_DENIED')
  ) {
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
  if (status === 503 || msg.includes('high demand')) {
    res.status(503).json({
      error: 'AI server is busy right now. Please tap retry in a few seconds.',
    });
    return;
  }
  res.status(status >= 400 && status < 600 ? status : 502).json({ error: msg });
}

async function createApp() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      geminiConfigured: Boolean((process.env.GEMINI_API_KEY || '').trim()),
    });
  });

  app.post('/api/jarvis/chat', async (req: Request, res: Response) => {
    const ai = getGeminiClient();
    const audioAi = getAudioClient();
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
      speak?: unknown;
      voice?: unknown;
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

    const safeHistory = sanitizeHistory(body.history);
    const contextJson =
      body.workspaceContext && typeof body.workspaceContext === 'object'
        ? JSON.stringify(body.workspaceContext).slice(0, 28000)
        : '{}';

    try {
      const payload = await runJarvisTextTurn(ai, message, safeHistory, contextJson);
      if (body.speak === true && audioAi) {
        const audio = await synthesizeJarvisSpeech(
          audioAi,
          payload.reply,
          pickVoiceName(body.voice)
        );
        if (audio.audioBase64) {
          payload.audioBase64 = audio.audioBase64;
          payload.audioMimeType = audio.audioMimeType;
        }
      }
      res.json(payload);
    } catch (err: unknown) {
      sendGeminiError(res, err);
    }
  });

  app.post('/api/jarvis/voice', async (req: Request, res: Response) => {
    const ai = getGeminiClient();
    const audioAi = getAudioClient();
    if (!ai || !audioAi) {
      res.status(503).json({
        error: 'Built-in Jarvis Voice needs GEMINI_API_KEY in Settings > Secrets.',
      });
      return;
    }

    const body = (req.body || {}) as {
      audioBase64?: unknown;
      mimeType?: unknown;
      history?: unknown;
      workspaceContext?: unknown;
      speak?: unknown;
      voice?: unknown;
    };

    const audioBase64 = typeof body.audioBase64 === 'string' ? body.audioBase64.trim() : '';
    const rawMime = typeof body.mimeType === 'string' ? body.mimeType.trim() : 'audio/webm';
    const mimeType = rawMime.split(';')[0] || 'audio/webm';

    if (!audioBase64 || audioBase64.length < 100) {
      res.status(400).json({ error: 'No audio captured. Please tap Speak and talk into your mic.' });
      return;
    }
    if (audioBase64.length > 8_000_000) {
      res.status(400).json({ error: 'Voice clip is too long. Please keep each question under 60 seconds.' });
      return;
    }

    const safeHistory = sanitizeHistory(body.history);
    const contextJson =
      body.workspaceContext && typeof body.workspaceContext === 'object'
        ? JSON.stringify(body.workspaceContext).slice(0, 28000)
        : '{}';

    try {
      const payload = await runJarvisDirectAudioTurn(
        ai,
        audioAi,
        audioBase64,
        mimeType,
        safeHistory,
        contextJson
      );
      if (!payload.transcript) {
        payload.transcript = '(Voice message)';
      }

      if (body.speak !== false) {
        const audio = await synthesizeJarvisSpeech(
          audioAi,
          payload.reply,
          pickVoiceName(body.voice)
        );
        if (audio.audioBase64) {
          payload.audioBase64 = audio.audioBase64;
          payload.audioMimeType = audio.audioMimeType;
        }
      }

      res.json(payload);
    } catch (err: unknown) {
      sendGeminiError(res, err);
    }
  });

  app.post('/api/jarvis/tts', async (req: Request, res: Response) => {
    const audioAi = getAudioClient();
    if (!audioAi) {
      res.status(503).json({
        error: 'Jarvis voice synthesis requires GEMINI_API_KEY in Settings > Secrets.',
      });
      return;
    }

    const body = (req.body || {}) as { text?: unknown; voice?: unknown };
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text) {
      res.status(400).json({ error: 'Text is required for speech playback.' });
      return;
    }

    const audio = await synthesizeJarvisSpeech(audioAi, text, pickVoiceName(body.voice));
    if (!audio.audioBase64) {
      res.status(502).json({ error: 'Could not synthesize audio right now.' });
      return;
    }
    res.json(audio);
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
