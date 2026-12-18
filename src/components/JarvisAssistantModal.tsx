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
  Send,
  Sparkles,
  Square,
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
  sendJarvisCloudVoice,
  sendJarvisLocalOpenJarvisMessage,
  synthesizeJarvisTts,
  testLocalOpenJarvisConnection,
  type JarvisChatTurn,
  type JarvisEngineMode,
  type JarvisRecipeDraft,
  type JarvisVoiceName,
} from '../services/jarvisService';
import { btnPrimaryCls, btnSecondaryCls, inputCls } from './UiPrimitives';

interface JarvisMessage extends JarvisChatTurn {
  id: string;
  suggestedTab?: TabKey;
  actionLabel?: string;
  recipeDraft?: JarvisRecipeDraft;
  savedRecipe?: boolean;
  audioBase64?: string;
  audioMimeType?: string;
  fromVoice?: boolean;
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
const STORAGE_AUTOSPEAK_KEY = 'sp_jarvis_autospeak';
const STORAGE_VOICE_KEY = 'sp_jarvis_voice';

// Tiny 1-sample silent WAV to unlock iOS Safari & Android Chrome audio playback inside user gesture
const SILENT_WAV_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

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

function pickRecorderMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const c of candidates) {
    if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(c)) {
      return c;
    }
  }
  return '';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = typeof reader.result === 'string' ? reader.result : '';
      const idx = res.indexOf(',');
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(new Error('Failed to read recorded audio.'));
    reader.readAsDataURL(blob);
  });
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
  const [autoSpeak, setAutoSpeak] = useState<boolean>(() => {
    try {
      return localStorage.getItem(STORAGE_AUTOSPEAK_KEY) !== 'false';
    } catch {
      return true;
    }
  });
  const [voiceName, setVoiceName] = useState<JarvisVoiceName>(() => {
    try {
      return localStorage.getItem(STORAGE_VOICE_KEY) === 'Kore' ? 'Kore' : 'Puck';
    } catch {
      return 'Puck';
    }
  });

  const [localStatus, setLocalStatus] = useState<{ ok?: boolean; text: string } | null>(null);
  const [testingLocal, setTestingLocal] = useState(false);

  const [messages, setMessages] = useState<JarvisMessage[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [processingVoice, setProcessingVoice] = useState(false);
  const [savingRecipeMsgId, setSavingRecipeMsgId] = useState<string | null>(null);

  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [loadingAudioId, setLoadingAudioId] = useState<string | null>(null);

  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const discardRecordingRef = useRef(false);
  const recordTimerRef = useRef<number | null>(null);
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
    try {
      localStorage.setItem(STORAGE_AUTOSPEAK_KEY, autoSpeak ? 'true' : 'false');
    } catch {
      // ignore
    }
  }, [autoSpeak]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_VOICE_KEY, voiceName);
    } catch {
      // ignore
    }
  }, [voiceName]);

  const stopAllAudio = () => {
    if (audioElRef.current) {
      try {
        audioElRef.current.pause();
        audioElRef.current.currentTime = 0;
      } catch {
        // ignore
      }
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setSpeakingId(null);
  };

  const cleanupRecorder = () => {
    if (recordTimerRef.current) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
    mediaRecorderRef.current = null;
    audioChunksRef.current = [];
    setRecording(false);
    setRecordSeconds(0);
  };

  useEffect(() => {
    if (!open) {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        discardRecordingRef.current = true;
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      cleanupRecorder();
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // ignore
        }
      }
      stopAllAudio();
    }
  }, [open]);

  useEffect(() => {
    if (open) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [open, messages.length, sending, processingVoice]);

  const workspaceContext = useMemo(() => {
    if (!open) return null;
    return buildJarvisWorkspaceContext(data, staffSession, activeTab, allowedTabs);
  }, [open, data, staffSession, activeTab, allowedTabs]);

  if (!open || !workspaceContext) return null;

  const canSeeFinancials = Boolean(workspaceContext.todaySummary);

  const unlockMobileAudio = () => {
    const el = audioElRef.current;
    if (!el) return;
    try {
      el.src = SILENT_WAV_URI;
      const p = el.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch {
      // ignore
    }
  };

  const playBase64Wav = async (msgId: string, base64: string, mimeType = 'audio/wav', fallbackText?: string) => {
    stopAllAudio();
    const el = audioElRef.current;
    if (!el) return;
    try {
      el.src = `data:${mimeType};base64,${base64}`;
      el.onended = () => setSpeakingId(null);
      el.onerror = () => setSpeakingId(null);
      setSpeakingId(msgId);
      await el.play();
    } catch {
      setSpeakingId(null);
      if (fallbackText) {
        speakViaBrowserSynthesis(msgId, fallbackText);
      }
    }
  };

  const speakViaBrowserSynthesis = (msgId: string, text: string) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const clean = text.replace(/[*_`#>]/g, ' ').replace(/₹/g, 'rupees ').trim();
    const utter = new SpeechSynthesisUtterance(clean);
    utter.lang = 'en-IN';
    utter.onend = () => setSpeakingId(null);
    utter.onerror = () => setSpeakingId(null);
    setSpeakingId(msgId);
    window.speechSynthesis.speak(utter);
  };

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
    if (!query || sending || processingVoice) return;
    if (!customText) setInput('');
    if (autoSpeak) unlockMobileAudio();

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
          : await sendJarvisCloudMessage(query, nextHistory, workspaceContext, autoSpeak, voiceName);

      const assistantId = `a_${Date.now()}`;
      setMessages((prev) => [
        ...prev,
        {
          id: assistantId,
          role: 'assistant',
          text: res.reply,
          suggestedTab: res.suggestedTab,
          actionLabel: res.actionLabel,
          recipeDraft: res.recipeDraft,
          audioBase64: res.audioBase64,
          audioMimeType: res.audioMimeType,
        },
      ]);

      if (autoSpeak) {
        if (res.audioBase64) {
          void playBase64Wav(assistantId, res.audioBase64, res.audioMimeType || 'audio/wav', res.reply);
        } else {
          speakViaBrowserSynthesis(assistantId, res.reply);
        }
      }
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

  const handleVoiceAudioBlob = async (blob: Blob, mimeType: string) => {
    setProcessingVoice(true);
    try {
      const audioBase64 = await blobToBase64(blob);
      const nextHistory: JarvisChatTurn[] = [
        ...messages.filter((m) => !m.error).slice(-8).map((m) => ({ role: m.role, text: m.text })),
      ];

      const res = await sendJarvisCloudVoice(
        audioBase64,
        mimeType,
        nextHistory,
        workspaceContext,
        autoSpeak,
        voiceName
      );

      const userId = `u_${Date.now()}`;
      const assistantId = `a_${Date.now() + 1}`;
      setMessages((prev) => [
        ...prev,
        {
          id: userId,
          role: 'user',
          text: res.transcript || '(Spoken question)',
          fromVoice: true,
        },
        {
          id: assistantId,
          role: 'assistant',
          text: res.reply,
          suggestedTab: res.suggestedTab,
          actionLabel: res.actionLabel,
          recipeDraft: res.recipeDraft,
          audioBase64: res.audioBase64,
          audioMimeType: res.audioMimeType,
        },
      ]);

      if (autoSpeak) {
        if (res.audioBase64) {
          void playBase64Wav(assistantId, res.audioBase64, res.audioMimeType || 'audio/wav', res.reply);
        } else {
          speakViaBrowserSynthesis(assistantId, res.reply);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not process voice message.';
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
      setProcessingVoice(false);
    }
  };

  const startLocalSpeechRecognition = () => {
    const w = window as unknown as {
      SpeechRecognition?: new () => BrowserSpeechRecognition;
      webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
    };
    const SpeechRec = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SpeechRec) {
      notify('info', 'Voice recognition is not supported here. Switch to Built-in AI or type.');
      return;
    }
    try {
      const rec = new SpeechRec();
      rec.lang = 'en-IN';
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      rec.onresult = (ev) => {
        const transcript = ev.results?.[0]?.[0]?.transcript?.trim() || '';
        if (transcript) {
          void handleSend(transcript);
        }
      };
      rec.onerror = () => setRecording(false);
      rec.onend = () => setRecording(false);
      recognitionRef.current = rec;
      setRecording(true);
      rec.start();
    } catch {
      setRecording(false);
    }
  };

  const handleToggleTalk = async () => {
    if (sending || processingVoice) return;

    // Stop active recording & send!
    if (recording) {
      if (engineMode === 'LOCAL_OPENJARVIS') {
        try {
          recognitionRef.current?.stop();
        } catch {
          // ignore
        }
        setRecording(false);
        return;
      }

      if (autoSpeak) unlockMobileAudio();
      discardRecordingRef.current = false;
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          cleanupRecorder();
        }
      } else {
        cleanupRecorder();
      }
      return;
    }

    stopAllAudio();
    if (autoSpeak) unlockMobileAudio();

    if (engineMode === 'LOCAL_OPENJARVIS') {
      startLocalSpeechRecognition();
      return;
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function' ||
      typeof MediaRecorder === 'undefined'
    ) {
      startLocalSpeechRecognition();
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      const mimeType = pickRecorderMimeType();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      const actualMime = recorder.mimeType || mimeType || 'audio/webm';
      audioChunksRef.current = [];
      discardRecordingRef.current = false;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        const chunks = [...audioChunksRef.current];
        const discarded = discardRecordingRef.current;
        cleanupRecorder();
        if (discarded || chunks.length === 0) return;
        const blob = new Blob(chunks, { type: actualMime });
        if (blob.size < 400) {
          notify('info', 'Recording was too short. Please tap Speak and talk for at least 1 second.');
          return;
        }
        void handleVoiceAudioBlob(blob, actualMime);
      };

      mediaRecorderRef.current = recorder;
      recorder.start(250);
      setRecording(true);
      setRecordSeconds(0);
      recordTimerRef.current = window.setInterval(() => {
        setRecordSeconds((s) => {
          if (s + 1 >= 55) {
            if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
              mediaRecorderRef.current.stop();
            }
            return 55;
          }
          return s + 1;
        });
      }, 1000);
    } catch {
      notify(
        'error',
        'Microphone permission denied or unavailable. Allow microphone access in browser settings to speak to Jarvis.'
      );
      cleanupRecorder();
    }
  };

  const handleCancelRecording = () => {
    if (engineMode === 'LOCAL_OPENJARVIS') {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
      setRecording(false);
      return;
    }
    discardRecordingRef.current = true;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        cleanupRecorder();
      }
    } else {
      cleanupRecorder();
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

  const toggleSpeakMessage = async (msg: JarvisMessage) => {
    if (speakingId === msg.id) {
      stopAllAudio();
      return;
    }
    unlockMobileAudio();

    if (msg.audioBase64) {
      void playBase64Wav(msg.id, msg.audioBase64, msg.audioMimeType || 'audio/wav', msg.text);
      return;
    }

    if (engineMode === 'CLOUD') {
      setLoadingAudioId(msg.id);
      try {
        const tts = await synthesizeJarvisTts(msg.text, voiceName);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === msg.id
              ? { ...m, audioBase64: tts.audioBase64, audioMimeType: tts.audioMimeType }
              : m
          )
        );
        void playBase64Wav(msg.id, tts.audioBase64, tts.audioMimeType, msg.text);
        return;
      } catch {
        // Fall back cleanly to device speech synthesis
      } finally {
        setLoadingAudioId(null);
      }
    }

    speakViaBrowserSynthesis(msg.id, msg.text);
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/55 flex items-center justify-center p-2 sm:p-4 no-print">
      <audio ref={audioElRef} playsInline className="hidden" />

      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-3xl h-[90vh] max-h-[840px] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 sm:px-5 py-3 border-b border-slate-200 bg-gradient-to-r from-teal-50 via-white to-amber-50 flex flex-wrap items-center justify-between gap-2.5">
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
                  {engineMode === 'LOCAL_OPENJARVIS' ? 'Local OpenJarvis' : 'Voice + Cloud AI'}
                </span>
              </div>
              <p className="text-[11px] sm:text-xs text-slate-500 truncate">
                Tap mic to speak in Telugu / English — Jarvis listens and talks back aloud
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => {
                if (autoSpeak) stopAllAudio();
                setAutoSpeak((v) => !v);
              }}
              title={autoSpeak ? 'Jarvis speaks replies automatically (click to mute)' : 'Auto-voice reply muted'}
              className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded-md border cursor-pointer ${
                autoSpeak
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                  : 'bg-white border-slate-300 text-slate-500'
              }`}
            >
              {autoSpeak ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">{autoSpeak ? 'Voice On' : 'Voice Off'}</span>
            </button>

            <button
              type="button"
              onClick={() => setVoiceName((v) => (v === 'Puck' ? 'Kore' : 'Puck'))}
              title="Switch Jarvis speaking voice"
              className="px-2 py-1 text-[11px] font-semibold rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              {voiceName === 'Puck' ? 'Jarvis (M)' : 'Jarvis (F)'}
            </button>

            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setEngineMode('CLOUD')}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md font-medium cursor-pointer ${
                  engineMode === 'CLOUD'
                    ? 'bg-white text-teal-800 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Globe className="w-3 h-3" />
                Cloud
              </button>
              <button
                type="button"
                onClick={() => setEngineMode('LOCAL_OPENJARVIS')}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md font-medium cursor-pointer ${
                  engineMode === 'LOCAL_OPENJARVIS'
                    ? 'bg-white text-amber-800 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Cpu className="w-3 h-3" />
                Local
              </button>
            </div>

            {messages.length > 0 ? (
              <button
                type="button"
                onClick={() => {
                  stopAllAudio();
                  setMessages([]);
                }}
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
              <div className="flex-1 min-w-[180px]">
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
              <div className="w-32">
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
                  {testingLocal ? 'Checking...' : 'Test Connection'}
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
            ) : null}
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
          {speakingId ? (
            <button
              type="button"
              onClick={stopAllAudio}
              className="ml-auto inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-100 text-red-800 font-semibold hover:bg-red-200 cursor-pointer"
            >
              <Square className="w-2.5 h-2.5 fill-current" />
              Stop Voice
            </button>
          ) : null}
        </div>

        {/* Chat Area */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-4">
          {messages.length === 0 ? (
            <div className="space-y-4">
              <div className="bg-teal-50/70 border border-teal-200 rounded-lg p-3.5 text-xs text-slate-700">
                <div className="font-semibold text-teal-900 flex items-center gap-1.5 mb-1">
                  <Sparkles className="w-3.5 h-3.5 text-teal-700" />
                  Namaskaram {workspaceContext.operatorName}! Direct ga Mic meeda tap chesi matladandi
                </div>
                Kinda unna <strong>Tap to Speak</strong> button click chesi Telugu / Tenglish / English lo adagandi — nenu vintanu, answer type chestanu, mariyu meeku voice lo tirigi cheptanu!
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
                  {m.fromVoice ? (
                    <div className="text-[10px] opacity-80 mb-0.5 flex items-center gap-1">
                      <Mic className="w-3 h-3" />
                      Spoken by you
                    </div>
                  ) : null}
                  <div className="whitespace-pre-wrap break-words">{m.text}</div>

                  {m.role === 'assistant' && !m.error ? (
                    <div className="mt-2 pt-2 border-t border-slate-200/80 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={loadingAudioId === m.id}
                        onClick={() => void toggleSpeakMessage(m)}
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        {loadingAudioId === m.id ? (
                          <span>Loading voice...</span>
                        ) : speakingId === m.id ? (
                          <>
                            <VolumeX className="w-3 h-3 text-red-600" />
                            Stop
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
                            stopAllAudio();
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

          {sending || processingVoice ? (
            <div className="flex justify-start">
              <div className="bg-slate-100 border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs text-slate-600 flex items-center gap-2">
                <span className="inline-block w-2 h-2 rounded-full bg-teal-600 animate-pulse" />
                {processingVoice
                  ? 'Listening to your voice & preparing spoken reply...'
                  : 'Jarvis is checking live workspace data...'}
              </div>
            </div>
          ) : null}
          <div ref={bottomRef} />
        </div>

        {/* Talk + Type Footer */}
        <div className="px-3 sm:px-5 py-3 border-t border-slate-200 bg-slate-50 space-y-2.5">
          {/* Primary Tap-to-Talk Bar */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={sending || processingVoice}
              onClick={() => void handleToggleTalk()}
              className={`flex-1 flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg text-xs sm:text-sm font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
                recording
                  ? 'bg-red-600 text-white hover:bg-red-700'
                  : 'bg-teal-700 text-white hover:bg-teal-800'
              }`}
            >
              {recording ? (
                <>
                  <span className="w-2.5 h-2.5 rounded-full bg-white animate-ping" />
                  <Square className="w-3.5 h-3.5 fill-current" />
                  <span>
                    Listening ({recordSeconds}s) — Tap Here to Send &amp; Hear Reply
                  </span>
                </>
              ) : (
                <>
                  <Mic className="w-4 h-4" />
                  <span>Tap to Speak to Jarvis (Telugu / English)</span>
                </>
              )}
            </button>

            {recording ? (
              <button
                type="button"
                onClick={handleCancelRecording}
                title="Cancel recording"
                className="px-3 py-2.5 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 text-xs font-medium cursor-pointer"
              >
                Cancel
              </button>
            ) : null}
          </div>

          {/* Optional Text Input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSend();
            }}
            className="flex items-center gap-2"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Or type here (e.g. tomato ketchup stock, vendor balance)..."
              className={`${inputCls} flex-1 min-w-[160px] bg-white`}
              maxLength={4000}
            />
            <button
              type="submit"
              disabled={sending || processingVoice || !input.trim()}
              className={btnPrimaryCls}
            >
              <Send className="w-4 h-4" />
              Ask
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
