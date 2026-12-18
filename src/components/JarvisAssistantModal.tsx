import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Bot,
  ChefHat,
  CheckCircle2,
  Cpu,
  Globe,
  Mic,
  MicOff,
  Send,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { StaffSession, TabKey, WorkspaceData } from '../types/inventory';
import { clampStr, saveSubdoc } from '../services/firestoreService';
import { nextLegacyId, normKey, sanitizeDocId } from '../utils/fifo';
import {
  buildJarvisWorkspaceContext,
  sendJarvisCloudMessage,
  sendJarvisLocalOpenJarvisMessage,
  testLocalOpenJarvisConnection,
  type JarvisChatTurn,
  type JarvisEngineMode,
  type JarvisRecipeDraft,
} from '../services/jarvisService';
import { btnPrimaryCls, btnSecondaryCls, inputCls } from './UiPrimitives';

interface JarvisMessage extends JarvisChatTurn {
  id: string;
  suggestedTab?: TabKey;
  actionLabel?: string;
  recipeDraft?: JarvisRecipeDraft;
  savedRecipe?: boolean;
  error?: boolean;
}

interface JarvisProps {
  open: boolean;
  onClose: () => void;
  data: WorkspaceData;
  staffSession: StaffSession;
  activeTab: TabKey;
  allowedTabs: Set<TabKey>;
  onNavigate: (tab: TabKey) => void;
  requireAdminApproval: (action: string, detail: string) => Promise<boolean>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
  onReload: (silent?: boolean) => Promise<void>;
}

const STORAGE_ENGINE_KEY = 'sp_jarvis_engine';
const STORAGE_LOCAL_URL_KEY = 'sp_jarvis_local_url';
const STORAGE_LOCAL_MODEL_KEY = 'sp_jarvis_local_model';

interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export const JarvisAssistantModal: React.FC<JarvisProps> = ({
  open,
  onClose,
  data,
  staffSession,
  activeTab,
  allowedTabs,
  onNavigate,
  requireAdminApproval,
  notify,
  onReload,
}) => {
  const [engineMode, setEngineMode] = useState<JarvisEngineMode>(() => {
    try {
      return localStorage.getItem(STORAGE_ENGINE_KEY) === 'LOCAL_OPENJARVIS'
        ? 'LOCAL_OPENJARVIS'
        : 'CLOUD';
    } catch {
      return 'CLOUD';
    }
  });
  const [localUrl, setLocalUrl] = useState<string>(() => {
    try {
      return localStorage.getItem(STORAGE_LOCAL_URL_KEY) || 'http://localhost:8000';
    } catch {
      return 'http://localhost:8000';
    }
  });
  const [localModel, setLocalModel] = useState<string>(() => {
    try {
      return localStorage.getItem(STORAGE_LOCAL_MODEL_KEY) || 'qwen2.5:7b';
    } catch {
      return 'qwen2.5:7b';
    }
  });
  const [localStatus, setLocalStatus] = useState<{ ok?: boolean; text: string } | null>(null);
  const [testingLocal, setTestingLocal] = useState(false);

  const [messages, setMessages] = useState<JarvisMessage[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [savingRecipeMsgId, setSavingRecipeMsgId] = useState<string | null>(null);

  const [listening, setListening] = useState(false);
  const [voiceLang, setVoiceLang] = useState<'en-IN' | 'te-IN'>('en-IN');
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_ENGINE_KEY, engineMode);
    } catch {
      // ignore
    }
  }, [engineMode]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_LOCAL_URL_KEY, localUrl);
    } catch {
      // ignore
    }
  }, [localUrl]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_LOCAL_MODEL_KEY, localModel);
    } catch {
      // ignore
    }
  }, [localModel]);

  useEffect(() => {
    if (!open) {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // ignore
        }
      }
      setListening(false);
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        setSpeakingId(null);
      }
    }
  }, [open]);

  useEffect(() => {
    if (open) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [open, messages.length, sending]);

  const workspaceContext = useMemo(() => {
    if (!open) return null;
    return buildJarvisWorkspaceContext(data, staffSession, activeTab, allowedTabs);
  }, [open, data, staffSession, activeTab, allowedTabs]);

  if (!open || !workspaceContext) return null;

  const canSeeFinancials = Boolean(workspaceContext.todaySummary);

  const quickPrompts: { title: string; subtitle: string; prompt: string }[] = [
    {
      title: 'Morning Store Briefing',
      subtitle: 'Low stock, expiring lots, requisitions & today summary',
      prompt:
        'Give me today Morning Store Briefing with low stock items, expiring stock, pending requisitions, and today/month numbers in clear bullet points.',
    },
    ...(canSeeFinancials
      ? [
          {
            title: 'Vendor Payment Priority',
            subtitle: 'Top vendor balances & cash vs credit GRN split',
            prompt:
              'Which vendors have the highest outstanding balance right now? Summarize top pending vendor payments and cash vs credit purchases.',
          },
        ]
      : []),
    {
      title: 'Dead Stock & Reorder',
      subtitle: 'Non-moving locked stock value + items to order',
      prompt:
        'Check non-moving dead stock value and tell me which critical items are below minimum stock so we should reorder.',
    },
    {
      title: 'Telugu / Recipe Helper',
      subtitle: 'Ask in Telugu or create any dish recipe for Recipe Master',
      prompt:
        'Chicken 65 Starter recipe 1 portion standard restaurant quantities tho ivvu (Recipe Master lo save chesela).',
    },
  ];

  const handleSend = async (customText?: string) => {
    const query = (customText ?? input).trim();
    if (!query || sending) return;
    if (!customText) setInput('');

    const userMsg: JarvisMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      text: query,
    };
    const nextHistory: JarvisChatTurn[] = [
      ...messages.filter((m) => !m.error).slice(-8).map((m) => ({ role: m.role, text: m.text })),
    ];

    setMessages((prev) => [...prev, userMsg]);
    setSending(true);

    try {
      const res =
        engineMode === 'LOCAL_OPENJARVIS'
          ? await sendJarvisLocalOpenJarvisMessage(
              localUrl,
              localModel,
              query,
              nextHistory,
              workspaceContext
            )
          : await sendJarvisCloudMessage(query, nextHistory, workspaceContext);

      setMessages((prev) => [
        ...prev,
        {
          id: `a_${Date.now()}`,
          role: 'assistant',
          text: res.reply,
          suggestedTab: res.suggestedTab,
          actionLabel: res.actionLabel,
          recipeDraft: res.recipeDraft,
        },
      ]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Jarvis could not complete the request.';
      setMessages((prev) => [
        ...prev,
        {
          id: `e_${Date.now()}`,
          role: 'assistant',
          text: msg,
          error: true,
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  const handleTestLocal = async () => {
    setTestingLocal(true);
    setLocalStatus(null);
    try {
      const res = await testLocalOpenJarvisConnection(localUrl);
      setLocalStatus({ ok: res.ok, text: res.message });
      if (res.ok && res.models.length > 0 && !res.models.includes(localModel)) {
        setLocalModel(res.models[0]);
      }
    } finally {
      setTestingLocal(false);
    }
  };

  const handleSaveRecipeFromJarvis = async (msgId: string, draft: JarvisRecipeDraft) => {
    if (!allowedTabs.has('masters_recipes')) {
      notify('error', 'You do not have permission to save recipes.');
      return;
    }
    const existing = data.recipes.find((r) => normKey(r.name) === normKey(draft.name));
    if (existing) {
      const ok = await requireAdminApproval('Edit Recipe', draft.name);
      if (!ok) return;
    }
    setSavingRecipeMsgId(msgId);
    try {
      const docId = existing ? existing.id : sanitizeDocId(`rec_${normKey(draft.name)}`);
      const payload: Record<string, unknown> = {
        name: clampStr(draft.name, 160),
        department: '',
        sellingPrice: Number(draft.sellingPrice || 0),
        recipeType: draft.recipeType,
        yieldQty: 1,
        yieldUom: 'NOS',
        lines: draft.lines.slice(0, 100).map((l) => ({
          item: l.item,
          qty: Number(l.qty || 0),
          uom: l.uom || 'G',
          lineType: 'ITEM',
        })),
      };
      if (!existing) payload.legacyId = nextLegacyId(data.recipes);
      await saveSubdoc(data.workspace.workspaceId, 'recipes', docId, payload, Boolean(existing));
      setMessages((prev) =>
        prev.map((m) => (m.id === msgId ? { ...m, savedRecipe: true } : m))
      );
      notify('success', `Saved "${draft.name}" to Recipe Master.`);
      await onReload(true);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save recipe.');
    } finally {
      setSavingRecipeMsgId(null);
    }
  };

  const toggleVoiceMic = () => {
    if (listening && recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
      setListening(false);
      return;
    }

    const w = window as unknown as {
      SpeechRecognition?: new () => BrowserSpeechRecognition;
      webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
    };
    const SpeechRec = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SpeechRec) {
      notify('info', 'Voice microphone is not supported in this browser. Please type your message.');
      return;
    }

    try {
      const rec = new SpeechRec();
      rec.lang = voiceLang;
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      rec.onresult = (ev) => {
        const transcript = ev.results?.[0]?.[0]?.transcript?.trim() || '';
        if (transcript) {
          setInput((prev) => (prev ? `${prev} ${transcript}` : transcript));
        }
      };
      rec.onerror = () => {
        setListening(false);
      };
      rec.onend = () => {
        setListening(false);
      };
      recognitionRef.current = rec;
      setListening(true);
      rec.start();
    } catch {
      setListening(false);
    }
  };

  const toggleSpeak = (msgId: string, text: string) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    if (speakingId === msgId) {
      window.speechSynthesis.cancel();
      setSpeakingId(null);
      return;
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = voiceLang;
    utter.onend = () => setSpeakingId(null);
    utter.onerror = () => setSpeakingId(null);
    setSpeakingId(msgId);
    window.speechSynthesis.speak(utter);
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/55 flex items-center justify-center p-2 sm:p-4 no-print">
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-3xl h-[88vh] max-h-[820px] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 bg-gradient-to-r from-teal-50 via-white to-amber-50 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-teal-700 text-white flex items-center justify-center shrink-0">
              <Bot className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-sm sm:text-base font-bold text-slate-900 truncate">
                  Neela&apos;s Jarvis AI
                </h2>
                <span className="px-2 py-0.5 text-[10px] font-semibold rounded bg-teal-100 text-teal-800 border border-teal-200">
                  {engineMode === 'LOCAL_OPENJARVIS' ? 'Local OpenJarvis' : 'Built-in Cloud'}
                </span>
              </div>
              <p className="text-xs text-slate-500 truncate">
                Live inventory intelligence, briefings, vendor audit &amp; Telugu/English voice assistant
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setEngineMode('CLOUD')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                  engineMode === 'CLOUD'
                    ? 'bg-white text-teal-800 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Globe className="w-3.5 h-3.5" />
                Built-in AI
              </button>
              <button
                type="button"
                onClick={() => setEngineMode('LOCAL_OPENJARVIS')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                  engineMode === 'LOCAL_OPENJARVIS'
                    ? 'bg-white text-amber-800 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Cpu className="w-3.5 h-3.5" />
                Local OpenJarvis
              </button>
            </div>

            {messages.length > 0 ? (
              <button
                type="button"
                onClick={() => setMessages([])}
                title="Clear conversation"
                className="p-1.5 text-slate-500 hover:text-red-700 hover:bg-red-50 rounded-md cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Jarvis AI"
              className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-md cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Local OpenJarvis Connection Settings Bar */}
        {engineMode === 'LOCAL_OPENJARVIS' ? (
          <div className="px-4 sm:px-5 py-2.5 bg-amber-50/70 border-b border-amber-200 space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <div className="flex-1 min-w-[200px]">
                <label className="block text-[10px] font-semibold text-amber-900 mb-0.5">
                  Local OpenJarvis / Ollama URL
                </label>
                <input
                  type="text"
                  value={localUrl}
                  onChange={(e) => setLocalUrl(e.target.value)}
                  placeholder="http://localhost:8000"
                  className={`${inputCls} h-8 text-xs bg-white`}
                />
              </div>
              <div className="w-36">
                <label className="block text-[10px] font-semibold text-amber-900 mb-0.5">
                  Local Model
                </label>
                <input
                  type="text"
                  value={localModel}
                  onChange={(e) => setLocalModel(e.target.value)}
                  placeholder="qwen2.5:7b"
                  className={`${inputCls} h-8 text-xs bg-white`}
                />
              </div>
              <div className="pt-4">
                <button
                  type="button"
                  onClick={handleTestLocal}
                  disabled={testingLocal}
                  className={`${btnSecondaryCls} h-8 text-xs bg-white`}
                >
                  {testingLocal ? 'Checking...' : 'Test Local Connection'}
                </button>
              </div>
            </div>
            {localStatus ? (
              <div
                className={`text-[11px] font-medium flex items-center gap-1.5 ${
                  localStatus.ok ? 'text-emerald-800' : 'text-red-700'
                }`}
              >
                {localStatus.ok ? (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{localStatus.text}</span>
              </div>
            ) : (
              <div className="text-[11px] text-amber-900/90">
                Connects directly from your browser to a local{' '}
                <span className="font-semibold">open-jarvis/OpenJarvis</span> or Ollama server running on this PC (no cloud setup needed for local mode).
              </div>
            )}
          </div>
        ) : null}

        {/* Live Context Strip */}
        <div className="px-4 sm:px-5 py-2 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-600">
          <span>
            Items: <strong className="text-slate-900 num">{workspaceContext.counts.items}</strong>
          </span>
          <span>
            Low Stock:{' '}
            <strong
              className={`num ${
                workspaceContext.lowStockItems.length > 0 ? 'text-amber-700' : 'text-emerald-700'
              }`}
            >
              {workspaceContext.lowStockItems.length}
            </strong>
          </span>
          <span>
            Open Reqs:{' '}
            <strong className="text-slate-900 num">
              {workspaceContext.counts.openRequisitions}
            </strong>
          </span>
          <span>
            Non-Moving:{' '}
            <strong className="text-slate-900 num">
              {workspaceContext.nonMovingSummary.count}
            </strong>
          </span>
          <span>
            Expiring (7d):{' '}
            <strong
              className={`num ${
                workspaceContext.expiringSoonItems.length > 0 ? 'text-red-700' : 'text-slate-900'
              }`}
            >
              {workspaceContext.expiringSoonItems.length}
            </strong>
          </span>
        </div>

        {/* Chat Area */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-4">
          {messages.length === 0 ? (
            <div className="space-y-4">
              <div className="bg-teal-50/70 border border-teal-200 rounded-lg p-3.5 text-xs text-slate-700">
                <div className="font-semibold text-teal-900 flex items-center gap-1.5 mb-1">
                  <Sparkles className="w-3.5 h-3.5 text-teal-700" />
                  Namaskaram {workspaceContext.operatorName}! What would you like to check?
                </div>
                Ask in <strong>Romanized Telugu</strong> (e.g.{' '}
                <em>&quot;ivvala cash &amp; credit purchase entha?&quot;</em>,{' '}
                <em>&quot;low stock items cheppu&quot;</em>) or <strong>English</strong>. Pick a quick briefing below or type your question.
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {quickPrompts.map((qp) => (
                  <button
                    key={qp.title}
                    type="button"
                    onClick={() => void handleSend(qp.prompt)}
                    className="text-left p-3 rounded-lg border border-slate-200 bg-white hover:border-teal-400 hover:bg-teal-50/40 transition-colors cursor-pointer"
                  >
                    <div className="text-xs font-semibold text-slate-900">{qp.title}</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">{qp.subtitle}</div>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((m) => (
              <div
                key={m.id}
                className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[88%] rounded-xl px-3.5 py-2.5 text-xs sm:text-sm leading-relaxed ${
                    m.role === 'user'
                      ? 'bg-teal-700 text-white'
                      : m.error
                      ? 'bg-red-50 border border-red-200 text-red-900'
                      : 'bg-slate-100 border border-slate-200 text-slate-800'
                  }`}
                >
                  <div className="whitespace-pre-wrap break-words">{m.text}</div>

                  {m.role === 'assistant' && !m.error ? (
                    <div className="mt-2 pt-2 border-t border-slate-200/80 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => toggleSpeak(m.id, m.text)}
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        {speakingId === m.id ? (
                          <>
                            <VolumeX className="w-3 h-3 text-red-600" />
                            Stop Voice
                          </>
                        ) : (
                          <>
                            <Volume2 className="w-3 h-3 text-teal-700" />
                            Listen
                          </>
                        )}
                      </button>

                      {m.suggestedTab && allowedTabs.has(m.suggestedTab) ? (
                        <button
                          type="button"
                          onClick={() => {
                            onNavigate(m.suggestedTab!);
                            onClose();
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded bg-teal-700 text-white hover:bg-teal-800 cursor-pointer"
                        >
                          {m.actionLabel || `Open ${m.suggestedTab.replace(/_/g, ' ')}`}
                          <ArrowUpRight className="w-3 h-3" />
                        </button>
                      ) : null}

                      {m.recipeDraft && allowedTabs.has('masters_recipes') ? (
                        <button
                          type="button"
                          disabled={savingRecipeMsgId === m.id || m.savedRecipe}
                          onClick={() => void handleSaveRecipeFromJarvis(m.id, m.recipeDraft!)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded cursor-pointer ${
                            m.savedRecipe
                              ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                              : 'bg-amber-600 text-white hover:bg-amber-700'
                          }`}
                        >
                          <ChefHat className="w-3 h-3" />
                          {m.savedRecipe
                            ? `Saved "${m.recipeDraft.name}"`
                            : savingRecipeMsgId === m.id
                            ? 'Saving Recipe...'
                            : `Save "${m.recipeDraft.name}" to Recipe Master`}
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
            ))
          )}

          {sending ? (
            <div className="flex justify-start">
              <div className="bg-slate-100 border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs text-slate-600 flex items-center gap-2">
                <span className="inline-block w-2 h-2 rounded-full bg-teal-600 animate-pulse" />
                Jarvis is analyzing live workspace data...
              </div>
            </div>
          ) : null}
          <div ref={bottomRef} />
        </div>

        {/* Input Footer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSend();
          }}
          className="px-4 sm:px-5 py-3 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center gap-2"
        >
          <button
            type="button"
            onClick={() => setVoiceLang((v) => (v === 'en-IN' ? 'te-IN' : 'en-IN'))}
            title="Switch voice recognition & speech language (English / Telugu)"
            className="px-2 py-2 text-[11px] font-semibold rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 cursor-pointer shrink-0"
          >
            {voiceLang === 'te-IN' ? 'TE' : 'EN'}
          </button>
          <button
            type="button"
            onClick={toggleVoiceMic}
            title={listening ? 'Stop voice input' : 'Speak your question'}
            className={`p-2 rounded-md border cursor-pointer shrink-0 ${
              listening
                ? 'bg-red-600 border-red-700 text-white'
                : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-100'
            }`}
          >
            {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
          </button>
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask Jarvis in Telugu or English (e.g. low stock items, vendor balance, today sales)..."
            className={`${inputCls} flex-1 min-w-[180px] bg-white`}
            maxLength={4000}
          />
          <button
            type="submit"
            disabled={sending || !input.trim()}
            className={btnPrimaryCls}
          >
            <Send className="w-4 h-4" />
            Ask
          </button>
        </form>
      </div>
    </div>
  );
};
