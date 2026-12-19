import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Bot,
  ChefHat,
  CheckCircle2,
  Cpu,
  Globe,
  Maximize2,
  Mic,
  Minimize2,
  Radio,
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
  checkJarvisBackendHealth,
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
  stockQuery?: string;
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
  onNavigate: (tab: TabKey, stockQuery?: string) => void;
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

function isStopVoicePhrase(raw: string): boolean {
  const s = raw.toLowerCase().trim().replace(/[.!?,]/g, ' ');
  return (
    /\b(stop jarvis|jarvis stop|bye jarvis|stop listening|aapey|aapeyi|band chey|bandh chey|close jarvis)\b/.test(
      s
    ) ||
    s === 'stop' ||
    s === 'bye' ||
    s === 'exit'
  );
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function base64ToBlobUrl(base64: string, mimeType = 'audio/wav'): string {
  const buf = base64ToArrayBuffer(base64);
  const blob = new Blob([buf], { type: mimeType });
  return URL.createObjectURL(blob);
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function encodeMonoPcmWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }
  return new Uint8Array(buffer);
}

async function convertBlobToWav16kBase64(
  blob: Blob
): Promise<{ base64: string; mimeType: string } | null> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  const ctx = new AudioCtx();
  try {
    const raw = await blob.arrayBuffer();
    const decoded = await ctx.decodeAudioData(raw.slice(0));
    const targetRate = 16000;
    const targetFrames = Math.max(1, Math.ceil(decoded.duration * targetRate));
    let monoData: Float32Array;
    if (typeof OfflineAudioContext !== 'undefined') {
      const offline = new OfflineAudioContext(1, targetFrames, targetRate);
      const src = offline.createBufferSource();
      src.buffer = decoded;
      src.connect(offline.destination);
      src.start(0);
      const rendered = await offline.startRendering();
      monoData = rendered.getChannelData(0);
    } else {
      const ch0 = decoded.getChannelData(0);
      const ratio = decoded.sampleRate / targetRate;
      monoData = new Float32Array(targetFrames);
      for (let i = 0; i < targetFrames; i++) {
        monoData[i] = ch0[Math.min(ch0.length - 1, Math.floor(i * ratio))];
      }
    }
    const wavBytes = encodeMonoPcmWav(monoData, targetRate);
    return { base64: uint8ToBase64(wavBytes), mimeType: 'audio/wav' };
  } catch {
    return null;
  } finally {
    try {
      await ctx.close();
    } catch {
      // ignore
    }
  }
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
  const [micLevel, setMicLevel] = useState(0);
  const [speechDetected, setSpeechDetected] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [loadingAudioId, setLoadingAudioId] = useState<string | null>(null);
  const [autoplayBlockedMsgId, setAutoplayBlockedMsgId] = useState<string | null>(null);
  const [backendWarning, setBackendWarning] = useState<string | null>(null);
  const [handsFree, setHandsFree] = useState(false);
  const [minimized, setMinimized] = useState(false);

  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const playbackCtxRef = useRef<AudioContext | null>(null);
  const playbackSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const activeBlobUrlRef = useRef<string | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const levelTimerRef = useRef<number | null>(null);
  const speechActiveRef = useRef(false);
  const silenceSinceRef = useRef<number | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const discardRecordingRef = useRef(false);
  const recordTimerRef = useRef<number | null>(null);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const handsFreeRef = useRef(false);
  const openRef = useRef(open);
  const messagesRef = useRef<JarvisMessage[]>(messages);
  const voiceErrorStreakRef = useRef(0);
  const handsFreeRestartTimerRef = useRef<number | null>(null);
  const startRecordingRef = useRef<(() => Promise<void>) | null>(null);
  const skipSilenceResendRef = useRef(false);

  useEffect(() => {
    handsFreeRef.current = handsFree;
  }, [handsFree]);

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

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

  const revokeActiveBlobUrl = () => {
    if (activeBlobUrlRef.current) {
      try {
        URL.revokeObjectURL(activeBlobUrlRef.current);
      } catch {
        // ignore
      }
      activeBlobUrlRef.current = null;
    }
  };

  const stopAllAudio = () => {
    if (playbackSourceRef.current) {
      try {
        playbackSourceRef.current.stop();
        playbackSourceRef.current.disconnect();
      } catch {
        // ignore
      }
      playbackSourceRef.current = null;
    }
    if (audioElRef.current) {
      try {
        audioElRef.current.pause();
        audioElRef.current.currentTime = 0;
      } catch {
        // ignore
      }
    }
    revokeActiveBlobUrl();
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
    if (levelTimerRef.current) {
      window.clearInterval(levelTimerRef.current);
      levelTimerRef.current = null;
    }
    if (audioCtxRef.current) {
      try {
        void audioCtxRef.current.close();
      } catch {
        // ignore
      }
      audioCtxRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
    mediaRecorderRef.current = null;
    audioChunksRef.current = [];
    speechActiveRef.current = false;
    silenceSinceRef.current = null;
    setRecording(false);
    setRecordSeconds(0);
    setMicLevel(0);
    setSpeechDetected(false);
  };

  const clearHandsFreeTimer = () => {
    if (handsFreeRestartTimerRef.current) {
      window.clearTimeout(handsFreeRestartTimerRef.current);
      handsFreeRestartTimerRef.current = null;
    }
  };

  const scheduleNextHandsFreeListen = (delayMs = 450) => {
    clearHandsFreeTimer();
    if (!handsFreeRef.current || !openRef.current) return;
    handsFreeRestartTimerRef.current = window.setTimeout(() => {
      handsFreeRestartTimerRef.current = null;
      if (!handsFreeRef.current || !openRef.current) return;
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') return;
      void startRecordingRef.current?.();
    }, delayMs);
  };

  const stopHandsFree = () => {
    handsFreeRef.current = false;
    setHandsFree(false);
    setMinimized(false);
    clearHandsFreeTimer();
    discardRecordingRef.current = true;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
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
  };

  useEffect(() => {
    if (!open) {
      handsFreeRef.current = false;
      setHandsFree(false);
      setMinimized(false);
      clearHandsFreeTimer();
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
      setAutoplayBlockedMsgId(null);
      setMicError(null);
      setBackendWarning(null);
      return;
    }
    if (engineMode !== 'CLOUD') {
      setBackendWarning(null);
      return;
    }
    let cancelled = false;
    void checkJarvisBackendHealth().then((status) => {
      if (!cancelled) {
        setBackendWarning(status.ok ? null : status.reason || null);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open, engineMode]);

  useEffect(() => {
    return () => {
      clearHandsFreeTimer();
      revokeActiveBlobUrl();
    };
  }, []);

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
    if (el) {
      try {
        el.muted = false;
        el.volume = 1;
        el.src = SILENT_WAV_URI;
        const p = el.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch {
        // ignore
      }
    }
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        if (!playbackCtxRef.current || playbackCtxRef.current.state === 'closed') {
          playbackCtxRef.current = new AudioCtx();
        }
        const ctx = playbackCtxRef.current;
        if (ctx.state === 'suspended') {
          void ctx.resume();
        }
        const buf = ctx.createBuffer(1, 1, 22050);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(ctx.destination);
        src.start(0);
      }
    } catch {
      // ignore
    }
  };

  const playViaAudioContext = async (msgId: string, base64: string): Promise<boolean> => {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return false;
      if (!playbackCtxRef.current || playbackCtxRef.current.state === 'closed') {
        playbackCtxRef.current = new AudioCtx();
      }
      const ctx = playbackCtxRef.current;
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      const arr = base64ToArrayBuffer(base64);
      const decoded = await ctx.decodeAudioData(arr);
      const src = ctx.createBufferSource();
      src.buffer = decoded;
      src.connect(ctx.destination);
      src.onended = () => {
        if (playbackSourceRef.current === src) playbackSourceRef.current = null;
        setSpeakingId(null);
        scheduleNextHandsFreeListen(450);
      };
      playbackSourceRef.current = src;
      setSpeakingId(msgId);
      setAutoplayBlockedMsgId(null);
      src.start(0);
      return true;
    } catch {
      return false;
    }
  };

  const playBase64Wav = async (
    msgId: string,
    base64: string,
    mimeType = 'audio/wav',
    fallbackText?: string
  ) => {
    stopAllAudio();
    setAutoplayBlockedMsgId(null);
    const el = audioElRef.current;
    if (el) {
      try {
        const blobUrl = base64ToBlobUrl(base64, mimeType);
        activeBlobUrlRef.current = blobUrl;
        el.muted = false;
        el.volume = 1;
        el.src = blobUrl;
        el.load();
        el.onended = () => {
          setSpeakingId(null);
          revokeActiveBlobUrl();
          scheduleNextHandsFreeListen(450);
        };
        el.onerror = () => {
          setSpeakingId(null);
          revokeActiveBlobUrl();
          scheduleNextHandsFreeListen(600);
        };
        setSpeakingId(msgId);
        await el.play();
        return;
      } catch {
        setSpeakingId(null);
        revokeActiveBlobUrl();
      }
    }

    const playedCtx = await playViaAudioContext(msgId, base64);
    if (playedCtx) return;

    setAutoplayBlockedMsgId(msgId);
    if (fallbackText) {
      speakViaBrowserSynthesis(msgId, fallbackText);
    } else {
      scheduleNextHandsFreeListen(600);
    }
  };

  const speakViaBrowserSynthesis = (msgId: string, text: string) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      scheduleNextHandsFreeListen(500);
      return;
    }
    window.speechSynthesis.cancel();
    const clean = text.replace(/[*_`#>]/g, ' ').replace(/₹/g, 'rupees ').trim();
    const utter = new SpeechSynthesisUtterance(clean);
    utter.lang = 'en-IN';
    utter.onstart = () => setAutoplayBlockedMsgId(null);
    utter.onend = () => {
      setSpeakingId(null);
      scheduleNextHandsFreeListen(450);
    };
    utter.onerror = () => {
      setSpeakingId(null);
      scheduleNextHandsFreeListen(600);
    };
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
          stockQuery: res.stockQuery,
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
      const wavConverted = await convertBlobToWav16kBase64(blob);
      const audioBase64 = wavConverted ? wavConverted.base64 : await blobToBase64(blob);
      const sendMime = wavConverted ? wavConverted.mimeType : mimeType;
      const nextHistory: JarvisChatTurn[] = [
        ...messagesRef.current
          .filter((m) => !m.error)
          .slice(-8)
          .map((m) => ({ role: m.role, text: m.text })),
      ];

      const res = await sendJarvisCloudVoice(
        audioBase64,
        sendMime,
        nextHistory,
        workspaceContext,
        autoSpeak || handsFreeRef.current,
        voiceName
      );

      voiceErrorStreakRef.current = 0;

      if (res.transcript && isStopVoicePhrase(res.transcript)) {
        const stopId = `a_${Date.now()}`;
        setMessages((prev) => [
          ...prev,
          { id: `u_${Date.now()}`, role: 'user', text: res.transcript!, fromVoice: true },
          { id: stopId, role: 'assistant', text: 'Okay, Hands-Free voice mode stop chesanu!' },
        ]);
        stopHandsFree();
        notify('info', 'Hands-Free Voice Mode stopped.');
        return;
      }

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
          stockQuery: res.stockQuery,
          recipeDraft: res.recipeDraft,
          audioBase64: res.audioBase64,
          audioMimeType: res.audioMimeType,
        },
      ]);

      // In Hands-Free Voice Mode, automatically jump to the requested page (or re-filter Current Stock to the spoken item) and minimize to the floating Voice Pill!
      if (
        handsFreeRef.current &&
        res.suggestedTab &&
        allowedTabs.has(res.suggestedTab) &&
        (res.suggestedTab !== activeTab || Boolean(res.stockQuery))
      ) {
        onNavigate(res.suggestedTab, res.stockQuery);
        setMinimized(true);
      }

      if (autoSpeak || handsFreeRef.current) {
        if (res.audioBase64) {
          void playBase64Wav(assistantId, res.audioBase64, res.audioMimeType || 'audio/wav', res.reply);
        } else {
          speakViaBrowserSynthesis(assistantId, res.reply);
        }
      } else {
        scheduleNextHandsFreeListen(500);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not process voice message.';
      voiceErrorStreakRef.current += 1;
      setMessages((prev) => [
        ...prev,
        {
          id: `e_${Date.now()}`,
          role: 'assistant',
          text: msg,
          error: true,
        },
      ]);
      if (handsFreeRef.current) {
        if (voiceErrorStreakRef.current >= 2) {
          stopHandsFree();
          notify('error', 'Hands-Free paused due to repeated connection errors.');
        } else {
          scheduleNextHandsFreeListen(1500);
        }
      }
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
    setMicError(null);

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
      setMicError(
        'Voice recording requires Microphone permission over HTTPS. Trying browser speech or please type below.'
      );
      startLocalSpeechRecognition();
      return;
    }

    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }
      mediaStreamRef.current = stream;

      const mimeType = pickRecorderMimeType();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      const actualMime = recorder.mimeType || mimeType || 'audio/webm';
      audioChunksRef.current = [];
      discardRecordingRef.current = false;
      speechActiveRef.current = false;
      silenceSinceRef.current = null;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        const chunks = [...audioChunksRef.current];
        const discarded = discardRecordingRef.current;
        const skippedSilentLoop = skipSilenceResendRef.current;
        skipSilenceResendRef.current = false;
        cleanupRecorder();
        if (skippedSilentLoop) {
          scheduleNextHandsFreeListen(250);
          return;
        }
        if (discarded || chunks.length === 0) return;
        const blob = new Blob(chunks, { type: actualMime });
        if (blob.size < 200) {
          if (handsFreeRef.current) {
            scheduleNextHandsFreeListen(350);
          } else {
            setMicError('Recording chala short ga undi. Speak tap chesi 1–2 seconds matladandi.');
          }
          return;
        }
        window.setTimeout(() => {
          void handleVoiceAudioBlob(blob, actualMime);
        }, 120);
      };

      mediaRecorderRef.current = recorder;
      try {
        recorder.start(250);
      } catch {
        recorder.start();
      }
      setRecording(true);
      setRecordSeconds(0);
      setSpeechDetected(false);
      setMicLevel(0);

      // Web Audio live RMS level meter + smart auto-stop after 1.6s of silence once user finishes speaking
      const recordingStartedAt = Date.now();
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          audioCtxRef.current = ctx;
          if (ctx.state === 'suspended') {
            void ctx.resume();
          }
          const src = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 1024;
          src.connect(analyser);
          const buf = new Uint8Array(analyser.fftSize);

          levelTimerRef.current = window.setInterval(() => {
            if (!audioCtxRef.current || !mediaRecorderRef.current) return;
            analyser.getByteTimeDomainData(buf);
            let sumSq = 0;
            for (let i = 0; i < buf.length; i++) {
              const v = (buf[i] - 128) / 128;
              sumSq += v * v;
            }
            const rms = Math.sqrt(sumSq / buf.length);
            const pct = Math.min(100, Math.round(rms * 380));
            setMicLevel(pct);

            const elapsed = Date.now() - recordingStartedAt;
            if (rms > 0.022) {
              if (!speechActiveRef.current) {
                speechActiveRef.current = true;
                setSpeechDetected(true);
              }
              silenceSinceRef.current = null;
            } else if (speechActiveRef.current && elapsed > 1100) {
              if (silenceSinceRef.current === null) {
                silenceSinceRef.current = Date.now();
              } else if (Date.now() - silenceSinceRef.current >= 1600) {
                if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
                  mediaRecorderRef.current.stop();
                }
              }
            }
          }, 90);
        }
      } catch {
        // Fallback smoothly to manual tap-to-stop if AudioContext is restricted
      }

      recordTimerRef.current = window.setInterval(() => {
        setRecordSeconds((s) => {
          if (s + 1 >= 40) {
            if (handsFreeRef.current && !speechActiveRef.current) {
              skipSilenceResendRef.current = true;
            }
            if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
              mediaRecorderRef.current.stop();
            }
            return 40;
          }
          return s + 1;
        });
      }, 1000);
    } catch (err) {
      const errName = err instanceof Error ? err.name : '';
      const msg =
        errName === 'NotAllowedError' || errName === 'PermissionDeniedError'
          ? 'Microphone permission blocked! Phone browser lo site settings / address bar lock icon tap chesi Microphone Allow cheyandi.'
          : 'Phone microphone start avvaledu. Browser permissions check cheyandi leda kinda type cheyandi.';
      handsFreeRef.current = false;
      setHandsFree(false);
      setMinimized(false);
      setMicError(msg);
      notify('error', msg);
      cleanupRecorder();
    }
  };

  startRecordingRef.current = async () => {
    if (recording || sending || processingVoice) return;
    await handleToggleTalk();
  };

  const handleToggleHandsFree = async () => {
    if (handsFree) {
      stopHandsFree();
      return;
    }
    setMicError(null);
    if (!autoSpeak) setAutoSpeak(true);
    voiceErrorStreakRef.current = 0;
    handsFreeRef.current = true;
    setHandsFree(true);
    unlockMobileAudio();
    if (!recording && !sending && !processingVoice) {
      await handleToggleTalk();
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

  const lastAssistantMsg = [...messages].reverse().find((m) => m.role === 'assistant');
  const voicePhaseLabel = processingVoice || sending
    ? 'Thinking...'
    : speakingId
    ? 'Speaking...'
    : recording
    ? speechDetected
      ? 'Listening...'
      : 'Speak now...'
    : handsFree
    ? 'Ready...'
    : 'Paused';

  return (
    <>
      <audio ref={audioElRef} playsInline className="hidden" />
      {minimized ? (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 w-[94vw] max-w-md no-print">
          <div className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-2xl bg-slate-900 text-white shadow-2xl border border-teal-500/60">
            <div
              className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${
                recording
                  ? 'bg-red-600 animate-pulse'
                  : speakingId
                  ? 'bg-emerald-600'
                  : 'bg-teal-600'
              }`}
            >
              {handsFree ? <Radio className="w-4 h-4" /> : <Bot className="w-4 h-4" />}
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold truncate">
                  Jarvis · {voicePhaseLabel}
                </span>
                {recording ? (
                  <div className="w-12 h-1.5 rounded-full bg-white/20 overflow-hidden shrink-0">
                    <div
                      className="h-full bg-red-300 transition-all duration-100"
                      style={{ width: `${Math.max(12, micLevel)}%` }}
                    />
                  </div>
                ) : null}
              </div>
              <p className="text-[11px] text-slate-300 truncate">
                {lastAssistantMsg?.text || 'Say any command (e.g. "Vendor payments open chey")'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setMinimized(false)}
              title="Open Jarvis chat"
              className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white cursor-pointer shrink-0"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={stopHandsFree}
              title="Stop voice mode"
              className="px-2.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-[11px] font-semibold text-white cursor-pointer shrink-0"
            >
              Stop
            </button>
          </div>
        </div>
      ) : (
        <div className="fixed inset-0 z-50 bg-slate-900/55 flex items-center justify-center p-2 sm:p-4 no-print">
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
                    Start Hands-Free once — operate by voice in Telugu / English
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
            {handsFree ? (
              <button
                type="button"
                onClick={() => setMinimized(true)}
                title="Minimize to floating voice bar"
                className="p-1.5 text-teal-700 hover:text-teal-900 hover:bg-teal-50 rounded-md cursor-pointer"
              >
                <Minimize2 className="w-4 h-4" />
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
          {backendWarning && engineMode === 'CLOUD' ? (
            <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs text-amber-900">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
              <div className="flex-1 leading-relaxed">{backendWarning}</div>
            </div>
          ) : null}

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
                        className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded border cursor-pointer ${
                          autoplayBlockedMsgId === m.id
                            ? 'border-amber-400 bg-amber-100 text-amber-900 animate-pulse'
                            : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {loadingAudioId === m.id ? (
                          <span>Loading voice...</span>
                        ) : speakingId === m.id ? (
                          <>
                            <VolumeX className="w-3 h-3 text-red-600" />
                            Stop
                          </>
                        ) : autoplayBlockedMsgId === m.id ? (
                          <>
                            <Volume2 className="w-3 h-3 text-amber-800" />
                            Tap to Hear Voice Reply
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
                            onNavigate(m.suggestedTab!, m.stockQuery);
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
          {micError ? (
            <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[11px] text-red-800">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
              <span className="flex-1">{micError}</span>
              <button
                type="button"
                onClick={() => setMicError(null)}
                className="text-red-600 hover:text-red-800 font-semibold cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          ) : null}

          {recording ? (
            <div className="flex items-center gap-2.5 px-3 py-1.5 rounded-lg bg-red-50 border border-red-200">
              <span className="text-[11px] font-semibold text-red-800 shrink-0">
                {speechDetected ? 'Voice detected — pause 1.5s to auto-send' : 'Speak now...'}
              </span>
              <div className="flex-1 h-2 rounded-full bg-red-100 overflow-hidden">
                <div
                  className="h-full bg-red-600 transition-all duration-100"
                  style={{ width: `${Math.max(6, micLevel)}%` }}
                />
              </div>
              <span className="text-[11px] font-mono text-red-700 num shrink-0">
                {recordSeconds}s
              </span>
            </div>
          ) : null}

          {/* Hands-Free Continuous Voice + Manual Mic Bar */}
          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleToggleHandsFree()}
              className={`flex-1 min-w-[180px] flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
                handsFree
                  ? 'bg-emerald-700 text-white hover:bg-emerald-800'
                  : 'bg-teal-700 text-white hover:bg-teal-800'
              }`}
            >
              {handsFree ? (
                <>
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-200 animate-ping" />
                  <Radio className="w-4 h-4" />
                  <span>Hands-Free ON ({voicePhaseLabel}) — Stop</span>
                </>
              ) : (
                <>
                  <Radio className="w-4 h-4" />
                  <span>Start Hands-Free Voice Mode</span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={sending || processingVoice}
              onClick={() => void handleToggleTalk()}
              className={`flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-lg text-xs font-semibold border transition-colors cursor-pointer disabled:opacity-50 ${
                recording
                  ? 'bg-red-600 border-red-700 text-white hover:bg-red-700'
                  : 'bg-white border-slate-300 text-slate-800 hover:bg-slate-100'
              }`}
            >
              {recording ? (
                <>
                  <Square className="w-3.5 h-3.5 fill-current" />
                  <span>Send ({recordSeconds}s)</span>
                </>
              ) : (
                <>
                  <Mic className="w-4 h-4 text-teal-700" />
                  <span>Speak Once</span>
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
          {handsFree ? (
            <p className="text-[11px] text-emerald-800 text-center font-medium">
              Continuous voice active — Telugu / English lo direct ga matladandi. Page open cheyyalante &quot;Vendor payments open chey&quot; anandi, aapalante &quot;Stop Jarvis&quot; anandi.
            </p>
          ) : null}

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
      )}
    </>
  );
};
