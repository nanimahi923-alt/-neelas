import type { IncomingMessage, ServerResponse } from 'node:http';
import { GoogleGenAI } from '@google/genai';

export type ChatTurn = {
  role: 'user' | 'assistant';
  text: string;
};

export type JarvisReplyPayload = {
  transcript?: string;
  reply: string;
  suggestedTab?: string;
  actionLabel?: string;
  stockQuery?: string;
  recipeDraft?: {
    name: string;
    recipeType: 'MENU' | 'SUB';
    sellingPrice: number;
    lines: { item: string; qty: number; uom: string }[];
  };
  audioBase64?: string;
  audioMimeType?: string;
};

export type JarvisVoiceName = 'Puck' | 'Kore' | 'Charon' | 'Fenrir' | 'Zephyr';

let cachedAiClient: GoogleGenAI | null = null;
export function getGeminiClient(): GoogleGenAI | null {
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
export function getAudioClient(): GoogleGenAI | null {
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

export const VALID_TABS = new Set([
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
5. Stock Item Lookup: The snapshot contains "stockCatalog" with every live item as "NAME|CLOSING_QTY UOM|VAL:VALUE|MIN:MIN|EXP:DATE". Whenever the user asks about or mentions a specific stock item name (e.g., "chicken stock entha", "paneer chupinchu", "oil unda"), look it up in "stockCatalog", report the exact live closing qty, unit, stock value, min stock, and expiry in "reply", AND set "suggestedTab": "current_stock", "actionLabel": "Show <ITEM> in Stock", and "stockQuery": "<short search term like CHICKEN or PANEER>" so the app automatically opens and filters Current Stock to that item.
6. Recipe Requests: When the user asks for a restaurant dish recipe to add into the software, include both a clear explanation in "reply" AND populate "recipeDraft" with standardized 1-portion quantities using ONLY valid UOMs ("G", "KG", "ML", "LTR", "NOS", "PCS", "PKT") and matching item names from the workspace snapshot when available.
7. Local OpenJarvis Context: If asked about OpenJarvis local desktop mode, explain clearly that Built-in AI works everywhere (phone & PC), and Local OpenJarvis mode lets users connect to open-jarvis/OpenJarvis running on their own PC.`;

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
    stockQuery: {
      type: 'string',
      description: 'Optional short item search term to filter Current Stock when user asks about a specific stock item.',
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
    stockQuery: TEXT_RESPONSE_SCHEMA.properties.stockQuery,
    recipeDraft: TEXT_RESPONSE_SCHEMA.properties.recipeDraft,
  },
  required: ['transcript', 'reply'],
};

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
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const req = ai.interactions.create({
        model: 'gemini-3.5-flash-lite',
        input: params.input,
        system_instruction: params.system_instruction,
        store: false,
        response_format: params.response_format,
      });
      return await withTimeout(req, 12000, 'gemini-3.5-flash-lite');
    } catch (err) {
      lastErr = err;
      if (attempt === 0 && isTransientHighDemandError(err)) {
        await new Promise((r) => setTimeout(r, 450));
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
      if (typeof parsed.stockQuery === 'string' && parsed.stockQuery.trim()) {
        out.stockQuery = parsed.stockQuery.trim().slice(0, 80);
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

export function sanitizeHistory(rawHistory: unknown): ChatTurn[] {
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

export function pickVoiceName(rawVoice: unknown): JarvisVoiceName {
  if (rawVoice === 'Kore' || rawVoice === 'Charon' || rawVoice === 'Fenrir' || rawVoice === 'Zephyr') {
    return rawVoice;
  }
  return 'Puck';
}

export async function synthesizeJarvisSpeech(
  audioAi: GoogleGenAI,
  text: string,
  voiceName: JarvisVoiceName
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

export async function runJarvisTextTurn(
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

export async function runJarvisDirectAudioTurn(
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

export function classifyGeminiError(err: unknown): { status: number; error: string } {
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
    return {
      status,
      error: 'Gemini API key permission error. Please check GEMINI_API_KEY in server environment variables.',
    };
  }
  if (status === 429 || msg.includes('RESOURCE_EXHAUSTED')) {
    return {
      status: 429,
      error: 'AI quota temporarily exceeded. Please wait a moment and retry.',
    };
  }
  if (status === 503 || msg.includes('high demand')) {
    return {
      status: 503,
      error: 'AI server is busy right now. Please tap retry in a few seconds.',
    };
  }
  return { status: status >= 400 && status < 600 ? status : 502, error: msg };
}

export function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

export async function readJsonBody(req: IncomingMessage & { body?: unknown }): Promise<Record<string, unknown>> {
  if (req.body && typeof req.body === 'object') {
    return req.body as Record<string, unknown>;
  }
  if (typeof req.body === 'string' && req.body.trim()) {
    try {
      return JSON.parse(req.body) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  const chunks: Buffer[] = [];
  let total = 0;
  const maxBytes = 10 * 1024 * 1024;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw Object.assign(new Error('Request payload too large.'), { status: 413 });
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export async function handleChatBody(body: Record<string, unknown>): Promise<{ status: number; payload: unknown }> {
  const ai = getGeminiClient();
  const audioAi = getAudioClient();
  if (!ai) {
    return {
      status: 503,
      payload: {
        error:
          'Built-in Jarvis AI needs GEMINI_API_KEY configured on the server (Vercel Settings > Environment Variables or AI Studio Secrets).',
      },
    };
  }

  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (!message) {
    return { status: 400, payload: { error: 'Message is required.' } };
  }
  if (message.length > 4000) {
    return { status: 400, payload: { error: 'Message is too long (max 4000 characters).' } };
  }

  const safeHistory = sanitizeHistory(body.history);
  const contextJson =
    body.workspaceContext && typeof body.workspaceContext === 'object'
      ? JSON.stringify(body.workspaceContext).slice(0, 60000)
      : '{}';

  try {
    const payload = await runJarvisTextTurn(ai, message, safeHistory, contextJson);
    if (body.speak === true && audioAi) {
      const audio = await synthesizeJarvisSpeech(audioAi, payload.reply, pickVoiceName(body.voice));
      if (audio.audioBase64) {
        payload.audioBase64 = audio.audioBase64;
        payload.audioMimeType = audio.audioMimeType;
      }
    }
    return { status: 200, payload };
  } catch (err) {
    const classified = classifyGeminiError(err);
    return { status: classified.status, payload: { error: classified.error } };
  }
}

export async function handleVoiceBody(body: Record<string, unknown>): Promise<{ status: number; payload: unknown }> {
  const ai = getGeminiClient();
  const audioAi = getAudioClient();
  if (!ai || !audioAi) {
    return {
      status: 503,
      payload: {
        error:
          'Built-in Jarvis Voice needs GEMINI_API_KEY configured on the server (Vercel Settings > Environment Variables or AI Studio Secrets).',
      },
    };
  }

  const audioBase64 = typeof body.audioBase64 === 'string' ? body.audioBase64.trim() : '';
  const rawMime = typeof body.mimeType === 'string' ? body.mimeType.trim() : 'audio/webm';
  const mimeType = rawMime.split(';')[0] || 'audio/webm';

  if (!audioBase64 || audioBase64.length < 100) {
    return { status: 400, payload: { error: 'No audio captured. Please tap Speak and talk into your mic.' } };
  }
  if (audioBase64.length > 8_000_000) {
    return { status: 400, payload: { error: 'Voice clip is too long. Please keep each question under 60 seconds.' } };
  }

  const safeHistory = sanitizeHistory(body.history);
  const contextJson =
    body.workspaceContext && typeof body.workspaceContext === 'object'
      ? JSON.stringify(body.workspaceContext).slice(0, 60000)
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
      const audio = await synthesizeJarvisSpeech(audioAi, payload.reply, pickVoiceName(body.voice));
      if (audio.audioBase64) {
        payload.audioBase64 = audio.audioBase64;
        payload.audioMimeType = audio.audioMimeType;
      }
    }
    return { status: 200, payload };
  } catch (err) {
    const classified = classifyGeminiError(err);
    return { status: classified.status, payload: { error: classified.error } };
  }
}

export async function handleTtsBody(body: Record<string, unknown>): Promise<{ status: number; payload: unknown }> {
  const audioAi = getAudioClient();
  if (!audioAi) {
    return {
      status: 503,
      payload: {
        error:
          'Jarvis voice synthesis requires GEMINI_API_KEY configured on the server (Vercel Settings > Environment Variables or AI Studio Secrets).',
      },
    };
  }

  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) {
    return { status: 400, payload: { error: 'Text is required for speech playback.' } };
  }

  const audio = await synthesizeJarvisSpeech(audioAi, text, pickVoiceName(body.voice));
  if (!audio.audioBase64) {
    return { status: 502, payload: { error: 'Could not synthesize audio right now.' } };
  }
  return { status: 200, payload: audio };
}
