import type { StaffSession, TabKey, WorkspaceData } from '../types/inventory';
import {
  computeAllStockSummaries,
  computeAllVendorOutstandings,
  normKey,
  todayStr,
  vendorInvoiceGroups,
} from '../utils/fifo';
import { computeNonMovingItems, getWorkspaceNonMovingThreshold } from '../utils/nonMovingAlerts';

export type JarvisEngineMode = 'CLOUD' | 'LOCAL_OPENJARVIS';
export type JarvisVoiceName = 'Puck' | 'Kore';

export interface JarvisChatTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface JarvisRecipeDraft {
  name: string;
  recipeType: 'MENU' | 'SUB';
  sellingPrice: number;
  lines: { item: string; qty: number; uom: string }[];
}

export interface JarvisResponse {
  reply: string;
  transcript?: string;
  suggestedTab?: TabKey;
  actionLabel?: string;
  stockQuery?: string;
  recipeDraft?: JarvisRecipeDraft;
  audioBase64?: string;
  audioMimeType?: string;
}

export interface JarvisWorkspaceContext {
  restaurantName: string;
  mode: string;
  today: string;
  activeTab: TabKey;
  operatorName: string;
  operatorRole: string;
  counts: {
    items: number;
    suppliers: number;
    departments: number;
    recipes: number;
    openRequisitions: number;
    openPOs: number;
  };
  todaySummary?: {
    purchaseTotal: number;
    cashPurchases: number;
    creditPurchases: number;
    grnCount: number;
    issueTotal: number;
    issueCount: number;
    posSalesTotal: number;
    posBillCount: number;
    wastageTotal: number;
    expenseTotal: number;
  };
  monthSummary?: {
    month: string;
    purchaseTotal: number;
    cashPurchases: number;
    creditPurchases: number;
    issueTotal: number;
    posSalesTotal: number;
    expenseTotal: number;
  };
  totalStockValuation: number;
  topVendorOutstandings?: { vendor: string; balance: number }[];
  totalVendorOutstanding?: number;
  lowStockItems: { item: string; closing: number; minStock: number; uom: string }[];
  expiringSoonItems: { item: string; expiryDate: string; qty: number; uom: string }[];
  nonMovingSummary: {
    thresholdDays: number;
    count: number;
    totalValue: number;
    topItems: { item: string; closing: number; uom: string; value: number; daysIdle: number }[];
  };
  pendingRequisitions: {
    reqNo: string;
    department: string;
    status: string;
    workflowStage: string;
    itemCount: number;
  }[];
  savedRecipeNames: string[];
  sampleItemNames: string[];
  stockCatalog: string[];
}

function addDaysStr(baseYmd: string, days: number): string {
  const parts = baseYmd.split('-').map(Number);
  if (parts.length !== 3) return baseYmd;
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + days));
  return d.toISOString().slice(0, 10);
}

export function buildJarvisWorkspaceContext(
  data: WorkspaceData,
  staffSession: StaffSession,
  activeTab: TabKey,
  allowedTabs: Set<TabKey>
): JarvisWorkspaceContext {
  const today = todayStr();
  const month = today.slice(0, 7);
  const weekAhead = addDaysStr(today, 7);
  const canSeeFinancials =
    staffSession.role === 'ADMIN' ||
    allowedTabs.has('dashboard') ||
    allowedTabs.has('financials') ||
    allowedTabs.has('reports') ||
    allowedTabs.has('vendor_payments') ||
    allowedTabs.has('purchase_entry');

  const stockMap = computeAllStockSummaries(data, today);

  let totalStockValuation = 0;
  const lowStockItems: JarvisWorkspaceContext['lowStockItems'] = [];
  const expiringSoonItems: JarvisWorkspaceContext['expiringSoonItems'] = [];
  const stockCatalog: string[] = [];

  for (const it of data.items) {
    const sum = stockMap.get(normKey(it.name));
    if (!sum) continue;
    totalStockValuation += Number(sum.value || 0);
    const minStock = Number(it.minStock || 0);
    const uom = it.uom || it.unit || '';
    const qtyStr = Number(sum.closing.toFixed(2));
    const valStr = Number(Number(sum.value || 0).toFixed(0));
    const expPart = sum.earliestExpiry && sum.earliestExpiry <= addDaysStr(today, 30) ? `|EXP:${sum.earliestExpiry}` : '';
    const minPart = minStock > 0 ? `|MIN:${minStock}` : '';
    stockCatalog.push(`${it.name}|${qtyStr}${uom ? ` ${uom}` : ''}|VAL:${valStr}${minPart}${expPart}`);

    if (minStock > 0 && sum.closing <= minStock) {
      lowStockItems.push({
        item: it.name,
        closing: Number(sum.closing.toFixed(3)),
        minStock,
        uom,
      });
    }
    if (sum.closing > 1e-6 && sum.earliestExpiry && sum.earliestExpiry <= weekAhead) {
      expiringSoonItems.push({
        item: it.name,
        expiryDate: sum.earliestExpiry,
        qty: Number(sum.closing.toFixed(3)),
        uom,
      });
    }
  }

  lowStockItems.sort((a, b) => a.closing - b.closing);
  expiringSoonItems.sort((a, b) => (a.expiryDate < b.expiryDate ? -1 : 1));

  const threshold = getWorkspaceNonMovingThreshold(data);
  const nonMoving = computeNonMovingItems(data, threshold);
  const nonMovingTotalValue = nonMoving.reduce((acc, x) => acc + Number(x.stockValue || 0), 0);

  const pendingRequisitions = data.stockRequisitions
    .filter((r) => r.status === 'PENDING' || r.status === 'PARTIAL' || r.status === 'APPROVED')
    .slice(0, 12)
    .map((r) => ({
      reqNo: r.reqNo,
      department: r.department,
      status: r.status,
      workflowStage: r.workflowStage || r.status,
      itemCount: (r.lines || []).length,
    }));

  const openPOs = data.purchaseOrders.filter(
    (po) => po.status !== 'RECEIVED' && po.status !== 'CANCELLED'
  ).length;

  const ctx: JarvisWorkspaceContext = {
    restaurantName: data.workspace.restaurantName,
    mode: data.workspace.mode,
    today,
    activeTab,
    operatorName: staffSession.displayName || staffSession.username,
    operatorRole: staffSession.role,
    counts: {
      items: data.items.length,
      suppliers: data.suppliers.length,
      departments: data.departments.length,
      recipes: data.recipes.length,
      openRequisitions: data.stockRequisitions.filter(
        (r) => r.status !== 'ISSUED' && r.status !== 'REJECTED'
      ).length,
      openPOs,
    },
    totalStockValuation: Number(totalStockValuation.toFixed(2)),
    lowStockItems: lowStockItems.slice(0, 20),
    expiringSoonItems: expiringSoonItems.slice(0, 15),
    nonMovingSummary: {
      thresholdDays: threshold,
      count: nonMoving.length,
      totalValue: Number(nonMovingTotalValue.toFixed(2)),
      topItems: nonMoving.slice(0, 12).map((n) => ({
        item: n.item.name,
        closing: Number(n.closingQty.toFixed(3)),
        uom: n.uom,
        value: Number(n.stockValue.toFixed(2)),
        daysIdle: n.daysIdle,
      })),
    },
    pendingRequisitions,
    savedRecipeNames: data.recipes.slice(0, 40).map((r) => r.name),
    sampleItemNames: data.items.slice(0, 60).map((i) => i.name),
    stockCatalog,
  };

  if (canSeeFinancials) {
    const groups = vendorInvoiceGroups(data);
    let tPu = 0;
    let tCash = 0;
    let tCredit = 0;
    let tGrnCount = 0;
    let mPu = 0;
    let mCash = 0;
    let mCredit = 0;

    for (const g of groups) {
      if (g.dt === today) {
        tPu += g.total;
        tGrnCount++;
        if (g.purchaseType === 'CASH') tCash += g.total;
        else tCredit += g.total;
      }
      if (g.dt.startsWith(month)) {
        mPu += g.total;
        if (g.purchaseType === 'CASH') mCash += g.total;
        else mCredit += g.total;
      }
    }

    let tIss = 0;
    let tIssCount = 0;
    let mIss = 0;
    for (const iss of data.issues) {
      if (iss.dt === today) {
        tIss += Number(iss.issueCost || 0);
        tIssCount++;
      }
      if (iss.dt.startsWith(month)) {
        mIss += Number(iss.issueCost || 0);
      }
    }

    let tSales = 0;
    let tBills = 0;
    let mSales = 0;
    for (const b of data.posBills) {
      if (b.status === 'CANCELLED') continue;
      if (b.dt === today) {
        tSales += Number(b.grandTotal || 0);
        tBills++;
      }
      if (b.dt.startsWith(month)) {
        mSales += Number(b.grandTotal || 0);
      }
    }

    let tWastage = 0;
    for (const w of data.wastage) {
      if (w.dt === today) tWastage += Number(w.amount || 0);
    }

    let tExp = 0;
    let mExp = 0;
    for (const e of data.expenses) {
      if (e.dt === today) tExp += Number(e.amount || 0);
      if (e.dt.startsWith(month)) mExp += Number(e.amount || 0);
    }

    const outMap = computeAllVendorOutstandings(data, today);
    const outList: { vendor: string; balance: number }[] = [];
    let totalVendorOutstanding = 0;
    for (const s of data.suppliers) {
      const bal = Number((outMap.get(normKey(s.name)) || 0).toFixed(2));
      totalVendorOutstanding += bal;
      if (Math.abs(bal) > 0.01) {
        outList.push({ vendor: s.name, balance: bal });
      }
    }
    outList.sort((a, b) => b.balance - a.balance);

    ctx.todaySummary = {
      purchaseTotal: Number(tPu.toFixed(2)),
      cashPurchases: Number(tCash.toFixed(2)),
      creditPurchases: Number(tCredit.toFixed(2)),
      grnCount: tGrnCount,
      issueTotal: Number(tIss.toFixed(2)),
      issueCount: tIssCount,
      posSalesTotal: Number(tSales.toFixed(2)),
      posBillCount: tBills,
      wastageTotal: Number(tWastage.toFixed(2)),
      expenseTotal: Number(tExp.toFixed(2)),
    };
    ctx.monthSummary = {
      month,
      purchaseTotal: Number(mPu.toFixed(2)),
      cashPurchases: Number(mCash.toFixed(2)),
      creditPurchases: Number(mCredit.toFixed(2)),
      issueTotal: Number(mIss.toFixed(2)),
      posSalesTotal: Number(mSales.toFixed(2)),
      expenseTotal: Number(mExp.toFixed(2)),
    };
    ctx.topVendorOutstandings = outList.slice(0, 12);
    ctx.totalVendorOutstanding = Number(totalVendorOutstanding.toFixed(2));
  }

  return ctx;
}

export async function checkJarvisBackendHealth(): Promise<{ ok: boolean; reason?: string }> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { ok: false, reason: 'Offline' };
  }
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch('/api/health', {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      signal: controller.signal,
    });
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (res.status === 405 || res.status === 404 || contentType.includes('text/html')) {
      return {
        ok: false,
        reason:
          'Ee link (Vercel / static app) lo kotha Jarvis API functions inka deploy avvaledu (405). Latest code ni Vercel ki redeploy chesi, Settings > Environment Variables lo GEMINI_API_KEY add cheyandi.',
      };
    }
    if (!res.ok) {
      return { ok: false, reason: `Jarvis server unavailable (${res.status}).` };
    }
    const json = (await res.json().catch(() => ({}))) as { ok?: boolean; geminiConfigured?: boolean };
    if (json.ok && json.geminiConfigured === false) {
      return {
        ok: false,
        reason:
          'Jarvis server active undi, kaani GEMINI_API_KEY set avaledu. Vercel Settings > Environment Variables lo GEMINI_API_KEY add chesi redeploy cheyandi.',
      };
    }
    return { ok: true };
  } catch {
    return { ok: true };
  } finally {
    window.clearTimeout(timer);
  }
}

async function postJsonWithRetry<T>(url: string, body: unknown): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('Internet offline. Please connect to WiFi or mobile data to use Jarvis AI.');
  }

  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 22000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        cache: 'no-store',
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (res.status === 405) {
        throw new Error(
          'Jarvis server error (405): Vercel (neelas.vercel.app) lo kotha Jarvis API functions deploy ayyi levu. Latest code ni Vercel ki push/redeploy chesi, Environment Variables lo GEMINI_API_KEY add cheyandi.'
        );
      }
      if (contentType.includes('text/html')) {
        throw new Error(
          'Jarvis backend reachable kaadu (session expire ayindi leda static link). Page okasari full refresh chesi malli login ayyi try cheyandi.'
        );
      }
      const data = (await res.json().catch(() => ({}))) as T & { error?: string };
      if (!res.ok) {
        if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt === 0) {
          await new Promise((r) => setTimeout(r, 500));
          continue;
        }
        throw new Error(data.error || `Jarvis server error (${res.status})`);
      }
      return data;
    } catch (err) {
      lastErr = err;
      const isAbort = err instanceof Error && err.name === 'AbortError';
      const isNetworkErr =
        isAbort ||
        err instanceof TypeError ||
        (err instanceof Error && /failed to fetch|networkerror|load failed/i.test(err.message));
      if (isNetworkErr && attempt === 0) {
        await new Promise((r) => setTimeout(r, 550));
        continue;
      }
      if (isNetworkErr) {
        throw new Error(
          isAbort
            ? 'Server response took too long on mobile network. Please tap Ask again.'
            : 'Network connection interrupted. Please check internet and tap Ask again.'
        );
      }
      throw err;
    } finally {
      window.clearTimeout(timer);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Jarvis request failed.');
}

export async function sendJarvisCloudMessage(
  message: string,
  history: JarvisChatTurn[],
  workspaceContext: JarvisWorkspaceContext,
  speak = false,
  voice: JarvisVoiceName = 'Puck'
): Promise<JarvisResponse> {
  const data = await postJsonWithRetry<Partial<JarvisResponse>>('/api/jarvis/chat', {
    message,
    history,
    workspaceContext,
    speak,
    voice,
  });
  if (!data.reply) {
    throw new Error('Empty response from Jarvis AI.');
  }
  return {
    reply: data.reply,
    suggestedTab: data.suggestedTab,
    actionLabel: data.actionLabel,
    stockQuery: data.stockQuery,
    recipeDraft: data.recipeDraft,
    audioBase64: data.audioBase64,
    audioMimeType: data.audioMimeType,
  };
}

export async function sendJarvisCloudVoice(
  audioBase64: string,
  mimeType: string,
  history: JarvisChatTurn[],
  workspaceContext: JarvisWorkspaceContext,
  speak = true,
  voice: JarvisVoiceName = 'Puck'
): Promise<JarvisResponse> {
  const data = await postJsonWithRetry<Partial<JarvisResponse>>('/api/jarvis/voice', {
    audioBase64,
    mimeType,
    history,
    workspaceContext,
    speak,
    voice,
  });
  if (!data.reply) {
    throw new Error('Empty response from Jarvis AI.');
  }
  return {
    transcript: data.transcript,
    reply: data.reply,
    suggestedTab: data.suggestedTab,
    actionLabel: data.actionLabel,
    stockQuery: data.stockQuery,
    recipeDraft: data.recipeDraft,
    audioBase64: data.audioBase64,
    audioMimeType: data.audioMimeType,
  };
}

export async function synthesizeJarvisTts(
  text: string,
  voice: JarvisVoiceName = 'Puck'
): Promise<{ audioBase64: string; audioMimeType: string }> {
  const data = await postJsonWithRetry<{
    audioBase64?: string;
    audioMimeType?: string;
  }>('/api/jarvis/tts', { text, voice });
  if (!data.audioBase64) {
    throw new Error('Could not generate voice audio.');
  }
  return {
    audioBase64: data.audioBase64,
    audioMimeType: data.audioMimeType || 'audio/wav',
  };
}

function normalizeLocalChatUrl(rawBase: string): string {
  const trimmed = rawBase.trim().replace(/\/+$/, '');
  if (!trimmed) return 'http://localhost:8000/v1/chat/completions';
  if (trimmed.endsWith('/chat/completions')) return trimmed;
  if (trimmed.endsWith('/v1')) return `${trimmed}/chat/completions`;
  return `${trimmed}/v1/chat/completions`;
}

function normalizeLocalModelsUrl(rawBase: string): string {
  const trimmed = rawBase.trim().replace(/\/+$/, '');
  if (!trimmed) return 'http://localhost:8000/v1/models';
  if (trimmed.endsWith('/v1/chat/completions')) {
    return trimmed.replace(/\/chat\/completions$/, '/models');
  }
  if (trimmed.endsWith('/v1')) return `${trimmed}/models`;
  return `${trimmed}/v1/models`;
}

export async function testLocalOpenJarvisConnection(
  baseUrl: string
): Promise<{ ok: boolean; models: string[]; message: string }> {
  const url = normalizeLocalModelsUrl(baseUrl);
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch(url, { method: 'GET', signal: controller.signal });
    if (!res.ok) {
      return {
        ok: false,
        models: [],
        message: `Local OpenJarvis responded with HTTP ${res.status}.`,
      };
    }
    const json = (await res.json().catch(() => ({}))) as { data?: { id?: string }[] };
    const models = Array.isArray(json.data)
      ? json.data.map((m) => String(m?.id || '').trim()).filter(Boolean)
      : [];
    return {
      ok: true,
      models,
      message:
        models.length > 0
          ? `Connected to Local OpenJarvis (${models.length} model(s): ${models.slice(0, 3).join(', ')})`
          : 'Connected to Local OpenJarvis endpoint.',
    };
  } catch (err) {
    return {
      ok: false,
      models: [],
      message:
        err instanceof Error && err.name === 'AbortError'
          ? 'Connection timed out. Make sure OpenJarvis / Ollama is running on this PC.'
          : 'Could not reach local OpenJarvis endpoint. Run OpenJarvis locally (with CORS enabled) or use Built-in Jarvis (Cloud).',
    };
  } finally {
    window.clearTimeout(timer);
  }
}

export async function sendJarvisLocalOpenJarvisMessage(
  baseUrl: string,
  modelName: string,
  message: string,
  history: JarvisChatTurn[],
  workspaceContext: JarvisWorkspaceContext
): Promise<JarvisResponse> {
  const url = normalizeLocalChatUrl(baseUrl);
  const systemPrompt = [
    "You are Neela's Jarvis running via Local OpenJarvis inside an Inventory & Restaurant ERP.",
    'Match the user language (Romanized Telugu, Telugu, English, Hindi). Use ONLY the JSON workspace snapshot provided for numbers; never invent numbers.',
    `LIVE WORKSPACE SNAPSHOT:\n${JSON.stringify(workspaceContext).slice(0, 18000)}`,
  ].join('\n\n');

  const messages = [
    { role: 'system', content: systemPrompt },
    ...history.slice(-8).map((h) => ({
      role: h.role === 'assistant' ? 'assistant' : 'user',
      content: h.text,
    })),
    { role: 'user', content: message },
  ];

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: modelName.trim() || 'qwen2.5:7b',
      messages,
      temperature: 0.2,
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(
      `Local OpenJarvis error (${res.status}): ${errText.slice(0, 180) || 'Check local server logs.'}`
    );
  }

  const json = (await res.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  const reply = json.choices?.[0]?.message?.content?.trim();
  if (!reply) {
    throw new Error('Local OpenJarvis returned an empty reply.');
  }
  return { reply };
}
