/**
 * app.js — Main UI controller for Parla (Zero-Build Language Roleplay PWA)
 * Coordinates Home, Dialogue Chat, Voice STT/TTS, Settings, Summary Modal,
 * PWA install prompts, theme switching, and offline notifications.
 */

import {
  AllKeysExhaustedError,
  DEFAULT_MODELS,
  NoKeysConfiguredError,
  PROVIDER_META,
  ProviderManager,
  maskApiKey,
} from './providers.js';
import {
  CEFR_LEVELS,
  NATIVE_LANGUAGES,
  TARGET_LANGUAGES,
  buildDialogueSystemPrompt,
  buildSlidingWindowMessages,
  buildSummaryPrompt,
  generateRandomTopic,
  isHighQualityVoice,
  loadTopicHistory,
  normalizeSummaryResponse,
  normalizeTurnResponse,
  rankVoicesForLanguage,
  resetTopicHistory,
  selectBestVoice,
} from './topics.js';

const STORAGE_KEY_SETTINGS = 'parla_settings_v1';
const STORAGE_KEY_SESSION = 'parla_active_session_v1';

const DEFAULT_SETTINGS = {
  targetLangCode: 'en-US',
  nativeLangCode: 'ru',
  cefrLevel: 'B1',
  ttsRate: 1,
  autoSpeak: true,
  windowSize: 8,
  theme: 'system', // 'system' | 'light' | 'dark'
  voiceByLang: {},
};

function pluralizeRu(count, one, few, many) {
  const mod100 = Math.abs(count) % 100;
  const mod10 = mod100 % 10;
  if (mod100 > 10 && mod100 < 20) return many;
  if (mod10 > 1 && mod10 < 5) return few;
  if (mod10 === 1) return one;
  return many;
}

// ============================================================================
// Application State
// ============================================================================

const providerManager = new ProviderManager();

let settings = loadSettings();
let currentView = 'home'; // 'home' | 'chat' | 'settings'
let previousView = 'home';

/** @type {{ scenario: any, messages: Array<any>, hints: string[], providerLabel: string } | null} */
let activeSession = loadActiveSession();
let isBusy = false;
let scenarioExpanded = true;
let hintsVisible = false;
let lastFailedUserMessage = null;

// Speech Recognition & Synthesis state
let recognition = null;
let isRecording = false;
let sttSupported = false;
let speechVoices = [];
let deferredInstallPrompt = null;
let isIOSDevice = false;
let isStandaloneMode = false;

// ============================================================================
// DOM References
// ============================================================================

const el = {
  offlineBanner: document.getElementById('offline-banner'),
  metaThemeColor: document.getElementById('meta-theme-color'),
  toastContainer: document.getElementById('toast-container'),

  // Views
  viewHome: document.getElementById('view-home'),
  viewChat: document.getElementById('view-chat'),
  viewSettings: document.getElementById('view-settings'),

  // Home
  btnPwaInstall: document.getElementById('btn-pwa-install'),
  btnThemeToggleHome: document.getElementById('btn-theme-toggle-home'),
  btnOpenSettingsHome: document.getElementById('btn-open-settings-home'),
  homeSummaryLine: document.getElementById('home-summary-line'),
  btnStartRandom: document.getElementById('btn-start-random'),
  btnStartRandomLabel: document.getElementById('btn-start-random-label'),
  btnResumeDialogue: document.getElementById('btn-resume-dialogue'),
  homeSetupNotice: document.getElementById('home-setup-notice'),
  btnSetupKeys: document.getElementById('btn-setup-keys'),
  homeExhaustedBanner: document.getElementById('home-exhausted-banner'),
  homeExhaustedText: document.getElementById('home-exhausted-text'),
  btnHomeRetry: document.getElementById('btn-home-retry'),
  btnHomeManageKeys: document.getElementById('btn-home-manage-keys'),
  btnEditProfile: document.getElementById('btn-edit-profile'),
  profileTargetLang: document.getElementById('profile-target-lang'),
  profileCefr: document.getElementById('profile-cefr'),
  profileNativeLang: document.getElementById('profile-native-lang'),
  profileVoice: document.getElementById('profile-voice'),
  profileProviders: document.getElementById('profile-providers'),
  profileTopicsCount: document.getElementById('profile-topics-count'),

  // Chat
  btnChatBack: document.getElementById('btn-chat-back'),
  btnToggleScenario: document.getElementById('btn-toggle-scenario'),
  chatHeaderTitle: document.getElementById('chat-header-title'),
  chatProviderBadge: document.getElementById('chat-provider-badge'),
  btnAutospeakToggle: document.getElementById('btn-autospeak-toggle'),
  btnEndDialogue: document.getElementById('btn-end-dialogue'),
  btnOpenSettingsChat: document.getElementById('btn-open-settings-chat'),
  scenarioBanner: document.getElementById('scenario-banner'),
  scenarioAiRole: document.getElementById('scenario-ai-role'),
  scenarioUserGoal: document.getElementById('scenario-user-goal'),
  btnDifferentTopic: document.getElementById('btn-different-topic'),
  chatMessages: document.getElementById('chat-messages'),
  chatExhaustedBanner: document.getElementById('chat-exhausted-banner'),
  chatExhaustedText: document.getElementById('chat-exhausted-text'),
  btnChatRetry: document.getElementById('btn-chat-retry'),
  btnChatManageKeys: document.getElementById('btn-chat-manage-keys'),
  hintsDrawer: document.getElementById('hints-drawer'),
  hintsList: document.getElementById('hints-list'),
  btnCloseHints: document.getElementById('btn-close-hints'),
  btnSuggestReply: document.getElementById('btn-suggest-reply'),
  sttFallbackHint: document.getElementById('stt-fallback-hint'),
  sttRecordingStatus: document.getElementById('stt-recording-status'),
  btnMic: document.getElementById('btn-mic'),
  chatInput: document.getElementById('chat-input'),
  btnSend: document.getElementById('btn-send'),

  // Settings
  btnSettingsBack: document.getElementById('btn-settings-back'),
  btnThemeToggleSettings: document.getElementById('btn-theme-toggle-settings'),
  selectTargetLang: document.getElementById('select-target-lang'),
  targetLangBcpHint: document.getElementById('target-lang-bcp-hint'),
  selectNativeLang: document.getElementById('select-native-lang'),
  cefrSegmented: document.getElementById('cefr-segmented'),
  cefrDescription: document.getElementById('cefr-description'),
  selectVoice: document.getElementById('select-voice'),
  voiceSelectHint: document.getElementById('voice-select-hint'),
  speedSegmented: document.getElementById('speed-segmented'),
  btnTestVoice: document.getElementById('btn-test-voice'),
  toggleAutospeak: document.getElementById('toggle-autospeak'),
  rangeWindowSize: document.getElementById('range-window-size'),
  windowSizeValue: document.getElementById('window-size-value'),
  themeSegmented: document.getElementById('theme-segmented'),
  providerSegmented: document.getElementById('provider-segmented'),
  inputModelGemini: document.getElementById('input-model-gemini'),
  inputModelGroq: document.getElementById('input-model-groq'),
  btnResetModelGemini: document.getElementById('btn-reset-model-gemini'),
  btnResetModelGroq: document.getElementById('btn-reset-model-groq'),
  toggleAutofailover: document.getElementById('toggle-autofailover'),
  formAddKey: document.getElementById('form-add-key'),
  addKeyProvider: document.getElementById('add-key-provider'),
  addKeyLabel: document.getElementById('add-key-label'),
  addKeySecret: document.getElementById('add-key-secret'),
  btnToggleSecret: document.getElementById('btn-toggle-secret'),
  addKeyError: document.getElementById('add-key-error'),
  btnClearCooldowns: document.getElementById('btn-clear-cooldowns'),
  keyPoolList: document.getElementById('key-pool-list'),
  settingsTopicsCount: document.getElementById('settings-topics-count'),
  btnResetHistory: document.getElementById('btn-reset-history'),
  resetHistoryConfirm: document.getElementById('reset-history-confirm'),
  btnConfirmResetHistory: document.getElementById('btn-confirm-reset-history'),
  btnCancelResetHistory: document.getElementById('btn-cancel-reset-history'),

  // Modals
  modalSummary: document.getElementById('modal-summary'),
  summaryTopicKicker: document.getElementById('summary-topic-kicker'),
  summaryBody: document.getElementById('summary-body'),
  btnCloseSummary: document.getElementById('btn-close-summary'),
  btnSummaryHome: document.getElementById('btn-summary-home'),
  btnSummaryNew: document.getElementById('btn-summary-new'),

  modalIosInstall: document.getElementById('modal-ios-install'),
  btnCloseIosInstall: document.getElementById('btn-close-ios-install'),
  btnDoneIosInstall: document.getElementById('btn-done-ios-install'),
};

// ============================================================================
// Persistence Helpers
// ============================================================================

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_SETTINGS);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw);
    return {
      targetLangCode: TARGET_LANGUAGES.some((l) => l.code === parsed.targetLangCode)
        ? parsed.targetLangCode
        : DEFAULT_SETTINGS.targetLangCode,
      nativeLangCode: NATIVE_LANGUAGES.some((l) => l.code === parsed.nativeLangCode)
        ? parsed.nativeLangCode
        : DEFAULT_SETTINGS.nativeLangCode,
      cefrLevel: CEFR_LEVELS[parsed.cefrLevel] ? parsed.cefrLevel : DEFAULT_SETTINGS.cefrLevel,
      ttsRate: [0.75, 1, 1.15].includes(Number(parsed.ttsRate))
        ? Number(parsed.ttsRate)
        : DEFAULT_SETTINGS.ttsRate,
      autoSpeak: parsed.autoSpeak !== false,
      windowSize:
        Number.isFinite(Number(parsed.windowSize)) &&
        Number(parsed.windowSize) >= 4 &&
        Number(parsed.windowSize) <= 16
          ? Math.round(Number(parsed.windowSize))
          : DEFAULT_SETTINGS.windowSize,
      theme: ['system', 'light', 'dark'].includes(parsed.theme)
        ? parsed.theme
        : DEFAULT_SETTINGS.theme,
      voiceByLang:
        parsed.voiceByLang && typeof parsed.voiceByLang === 'object' && !Array.isArray(parsed.voiceByLang)
          ? Object.fromEntries(
              Object.entries(parsed.voiceByLang).filter(
                ([lang, id]) => typeof lang === 'string' && typeof id === 'string' && id.trim()
              )
            )
          : {},
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings() {
  try {
    localStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify(settings));
  } catch {
    // ignore
  }
}

function loadActiveSession() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_SESSION);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.scenario || !Array.isArray(parsed.messages)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveActiveSession() {
  try {
    if (!activeSession) {
      localStorage.removeItem(STORAGE_KEY_SESSION);
    } else {
      localStorage.setItem(STORAGE_KEY_SESSION, JSON.stringify(activeSession));
    }
  } catch {
    // ignore
  }
}

function getTargetLanguage() {
  return TARGET_LANGUAGES.find((l) => l.code === settings.targetLangCode) || TARGET_LANGUAGES[0];
}

function getNativeLanguage() {
  return NATIVE_LANGUAGES.find((l) => l.code === settings.nativeLangCode) || NATIVE_LANGUAGES[0];
}

// ============================================================================
// Theme Management
// ============================================================================

function getEffectiveTheme() {
  if (settings.theme === 'dark') return 'dark';
  if (settings.theme === 'light') return 'light';
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';
}

function applyTheme() {
  document.documentElement.classList.add('theme-switching');
  document.documentElement.setAttribute('data-theme', settings.theme);
  const effective = getEffectiveTheme();

  if (el.metaThemeColor) {
    el.metaThemeColor.setAttribute('content', effective === 'dark' ? '#0C1117' : '#F6F8FA');
  }

  requestAnimationFrame(() => {
    document.documentElement.classList.remove('theme-switching');
  });

  const sunSvg =
    '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line></svg>';
  const moonSvg =
    '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>';

  const icon = effective === 'dark' ? sunSvg : moonSvg;
  const label = effective === 'dark' ? 'Переключить на светлую тему' : 'Переключить на тёмную тему';

  for (const btn of [el.btnThemeToggleHome, el.btnThemeToggleSettings]) {
    if (btn) {
      btn.innerHTML = icon;
      btn.setAttribute('aria-label', label);
      btn.setAttribute('title', label);
    }
  }

  updateSegmentedButtons(el.themeSegmented, 'data-theme-choice', settings.theme);
}

function toggleLightDarkQuick() {
  const effective = getEffectiveTheme();
  settings.theme = effective === 'dark' ? 'light' : 'dark';
  saveSettings();
  applyTheme();
}

// ============================================================================
// Toast Notifications
// ============================================================================

function showToast(message, variant = 'default', durationMs = 4200) {
  const toast = document.createElement('div');
  toast.className = `toast${variant === 'warn' ? ' toast--warn' : variant === 'error' ? ' toast--error' : ''}`;
  toast.textContent = message;
  el.toastContainer.appendChild(toast);

  window.setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transition = 'opacity 180ms ease';
    window.setTimeout(() => toast.remove(), 200);
  }, durationMs);
}

// ============================================================================
// Text-to-Speech (TTS) & Speech-to-Text (STT)
// ============================================================================

function initVoices() {
  if (!('speechSynthesis' in window)) return;
  const load = () => {
    speechVoices = window.speechSynthesis.getVoices() || [];
    if (currentView === 'settings') {
      populateVoiceSelect();
    }
  };
  load();
  if (typeof window.speechSynthesis.addEventListener === 'function') {
    window.speechSynthesis.addEventListener('voiceschanged', load);
  } else {
    window.speechSynthesis.onvoiceschanged = load;
  }
}

function formatVoiceLabel(voice) {
  const tag = isHighQualityVoice(voice) ? ' · живой' : '';
  return `${voice.name} (${voice.lang})${tag}`;
}

function populateVoiceSelect() {
  if (!el.selectVoice) return;
  if (!speechVoices.length) {
    speechVoices = window.speechSynthesis?.getVoices?.() || [];
  }

  const langCode = settings.targetLangCode;
  const ranked = rankVoicesForLanguage(speechVoices, langCode);

  el.selectVoice.textContent = '';
  const autoOpt = document.createElement('option');
  autoOpt.value = '';
  autoOpt.textContent = ranked.length
    ? `Автовыбор — ${formatVoiceLabel(ranked[0])}`
    : 'Автовыбор (голос браузера по умолчанию)';
  el.selectVoice.appendChild(autoOpt);

  for (const voice of ranked) {
    const opt = document.createElement('option');
    opt.value = voice.voiceURI || voice.name;
    opt.textContent = formatVoiceLabel(voice);
    el.selectVoice.appendChild(opt);
  }

  const savedId = settings.voiceByLang?.[langCode] || '';
  const hasSaved = savedId && Array.from(el.selectVoice.options).some((o) => o.value === savedId);
  el.selectVoice.value = hasSaved ? savedId : '';

  if (el.voiceSelectHint) {
    if (ranked.length === 0) {
      el.voiceSelectHint.textContent =
        'Браузер ещё загружает голоса или для этого языка не установлены системные голоса.';
    } else if (ranked.some(isHighQualityVoice)) {
      el.voiceSelectHint.textContent =
        `Доступно голосов: ${ranked.length}. Приоритет отдан нейронным и облачным голосам.`;
    } else {
      el.voiceSelectHint.textContent =
        `Доступно голосов: ${ranked.length} (базовые). Для более естественной речи откройте сайт в Microsoft Edge (нейроголоса Natural) или установите улучшенные голоса в системе.`;
    }
  }
}

function findBestVoice(bcp47) {
  if (!speechVoices.length) {
    speechVoices = window.speechSynthesis?.getVoices?.() || [];
  }
  const preferredId = settings.voiceByLang?.[bcp47] || '';
  return selectBestVoice(speechVoices, bcp47, preferredId);
}

function speakText(text, rateOverride = null) {
  if (!('speechSynthesis' in window) || !text) return;
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    const target = getTargetLanguage();
    const matchedVoice = findBestVoice(target.code);
    if (matchedVoice) {
      utterance.voice = matchedVoice;
      utterance.lang = matchedVoice.lang || target.code;
    } else {
      utterance.lang = target.code;
    }
    utterance.rate = rateOverride !== null ? rateOverride : settings.ttsRate;
    window.speechSynthesis.speak(utterance);
  } catch {
    // ignore speechSynthesis restrictions when not triggered by gesture
  }
}

function stopSpeaking() {
  if ('speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }
}

function initSpeechRecognitionSupport() {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  const ua = navigator.userAgent.toLowerCase();
  isIOSDevice = /iphone|ipad|ipod/.test(ua);
  isStandaloneMode =
    window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true;

  // iOS Safari in standalone PWA mode does not reliably support Web Speech Recognition
  const isUnsupportedIosPwa = isIOSDevice && isStandaloneMode;
  sttSupported = Boolean(SpeechRec) && !isUnsupportedIosPwa;

  if (!sttSupported) {
    el.btnMic.hidden = true;
    el.sttFallbackHint.hidden = false;
  } else {
    el.btnMic.hidden = false;
    el.sttFallbackHint.hidden = true;
  }
}

function stopRecording() {
  if (recognition && isRecording) {
    try {
      recognition.stop();
    } catch {
      // ignore
    }
  }
  isRecording = false;
  el.btnMic.classList.remove('is-recording');
  el.btnMic.setAttribute('aria-pressed', 'false');
  el.btnMic.setAttribute('aria-label', 'Начать запись голоса');
  el.sttRecordingStatus.hidden = true;
}

function toggleRecording() {
  if (!sttSupported) return;

  if (isRecording) {
    stopRecording();
    return;
  }

  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) return;

  stopSpeaking();

  const existingText = el.chatInput.value.trim();
  let finalTranscript = '';

  recognition = new SpeechRec();
  recognition.lang = getTargetLanguage().code;
  recognition.interimResults = true;
  recognition.continuous = false;
  recognition.maxAlternatives = 1;

  recognition.onstart = () => {
    isRecording = true;
    el.btnMic.classList.add('is-recording');
    el.btnMic.setAttribute('aria-pressed', 'true');
    el.btnMic.setAttribute('aria-label', 'Остановить запись голоса');
    el.sttRecordingStatus.hidden = false;
  };

  recognition.onresult = (event) => {
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const piece = event.results[i][0]?.transcript || '';
      if (event.results[i].isFinal) {
        finalTranscript += `${piece} `;
      } else {
        interim += piece;
      }
    }
    const combined = [existingText, finalTranscript.trim(), interim.trim()]
      .filter(Boolean)
      .join(' ');
    el.chatInput.value = combined;
    autoResizeTextarea();
    updateComposerButtons();
  };

  recognition.onerror = (event) => {
    if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
      showToast('Доступ к микрофону заблокирован. Разрешите доступ или используйте диктовку на клавиатуре.', 'warn');
    } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
      showToast(`Ошибка распознавания речи (${event.error}). Можно ввести текст вручную или через клавиатуру.`, 'warn');
    }
    stopRecording();
  };

  recognition.onend = () => {
    stopRecording();
    el.chatInput.focus();
  };

  try {
    recognition.start();
  } catch {
    stopRecording();
    showToast('Не удалось запустить запись с микрофона. Попробуйте ещё раз или введите текст.', 'warn');
  }
}

// ============================================================================
// View Routing & Rendering
// ============================================================================

function switchView(nextView) {
  if (nextView !== currentView) {
    if (nextView === 'settings') {
      previousView = currentView;
    }
    currentView = nextView;
  }

  stopRecording();
  if (nextView !== 'chat') {
    stopSpeaking();
  }

  el.viewHome.hidden = currentView !== 'home';
  el.viewChat.hidden = currentView !== 'chat';
  el.viewSettings.hidden = currentView !== 'settings';

  if (currentView === 'home') {
    renderHome();
  } else if (currentView === 'chat') {
    renderChat();
  } else if (currentView === 'settings') {
    renderSettings();
  }
}

function updateSegmentedButtons(container, attrName, activeValue) {
  if (!container) return;
  const buttons = container.querySelectorAll('.segmented__btn');
  for (const btn of buttons) {
    const isMatch = btn.getAttribute(attrName) === String(activeValue);
    btn.setAttribute('aria-checked', isMatch ? 'true' : 'false');
  }
}

// ============================================================================
// Render: Home View
// ============================================================================

function renderHome() {
  const target = getTargetLanguage();
  const native = getNativeLanguage();
  const cefr = CEFR_LEVELS[settings.cefrLevel] || CEFR_LEVELS.B1;
  const providerState = providerManager.getState();
  const topicHistory = loadTopicHistory();

  el.homeSummaryLine.textContent = `${target.ruName} · ${cefr.code} · Объяснения: ${native.ruName}`;
  el.profileTargetLang.textContent = `${target.ruName} (${target.code})`;
  el.profileCefr.textContent = cefr.ruLabel;
  el.profileNativeLang.textContent = native.ruName;
  const rateText = settings.ttsRate === 1 ? '1.0x' : `${settings.ttsRate}x`;
  el.profileVoice.textContent = `${settings.autoSpeak ? 'Автоозвучка вкл.' : 'Автоозвучка выкл.'} · ${rateText}`;
  el.profileTopicsCount.textContent = String(topicHistory.totalCompleted);

  const keyCount = providerState.keys.length;
  if (keyCount === 0) {
    el.profileProviders.textContent = 'Ключи ещё не добавлены';
    el.homeSetupNotice.hidden = false;
  } else {
    const primaryName = PROVIDER_META[providerState.primaryProvider].name;
    const failoverNote = providerState.autoFailover ? 'Автопереключение вкл.' : 'Автопереключение выкл.';
    const keyWord = pluralizeRu(keyCount, 'ключ', 'ключа', 'ключей');
    el.profileProviders.textContent = `${primaryName} основной · ${keyCount} ${keyWord} · ${failoverNote}`;
    el.homeSetupNotice.hidden = true;
  }

  el.btnResumeDialogue.hidden = !activeSession;
  el.btnStartRandom.disabled = isBusy;
  el.btnStartRandomLabel.textContent = isBusy ? 'Создаём сценарий…' : 'Начать случайный диалог';
}

// ============================================================================
// Render: Chat View
// ============================================================================

function renderAutospeakHeaderButton() {
  const onSvg =
    '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path></svg>';
  const offSvg =
    '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><line x1="23" y1="9" x2="17" y2="15"></line><line x1="17" y1="9" x2="23" y2="15"></line></svg>';

  el.btnAutospeakToggle.innerHTML = settings.autoSpeak ? onSvg : offSvg;
  el.btnAutospeakToggle.setAttribute('aria-pressed', settings.autoSpeak ? 'true' : 'false');
  el.btnAutospeakToggle.setAttribute(
    'aria-label',
    settings.autoSpeak ? 'Выключить автоозвучку' : 'Включить автоозвучку'
  );
  el.btnAutospeakToggle.setAttribute(
    'title',
    settings.autoSpeak ? 'Автоозвучка: вкл.' : 'Автоозвучка: выкл.'
  );
}

function renderChat() {
  if (!activeSession) {
    switchView('home');
    return;
  }

  const { scenario, messages, hints, providerLabel } = activeSession;
  el.chatHeaderTitle.textContent = scenario.topicTitle || 'Ролевой диалог';
  el.chatProviderBadge.textContent = providerLabel || formatPreferredProviderBadge();
  el.scenarioAiRole.textContent = scenario.aiRole;
  el.scenarioUserGoal.textContent = scenario.userGoal;

  el.scenarioBanner.hidden = !scenarioExpanded;
  el.btnToggleScenario.setAttribute('aria-expanded', scenarioExpanded ? 'true' : 'false');
  renderAutospeakHeaderButton();

  // Render message list safely using DOM APIs (no untrusted innerHTML)
  el.chatMessages.textContent = '';
  for (const msg of messages) {
    el.chatMessages.appendChild(createMessageElement(msg));
  }

  if (isBusy) {
    const typingGroup = document.createElement('div');
    typingGroup.className = 'msg-group msg-group--ai';
    const indicator = document.createElement('div');
    indicator.className = 'typing-indicator';
    indicator.setAttribute('aria-label', 'ИИ печатает ответ');
    const dots = document.createElement('span');
    dots.className = 'typing-dots';
    dots.innerHTML = '<span></span><span></span><span></span>';
    const txt = document.createElement('span');
    txt.textContent = 'Печатает…';
    indicator.append(dots, txt);
    typingGroup.appendChild(indicator);
    el.chatMessages.appendChild(typingGroup);
  }

  renderHintsDrawer(hints);
  updateComposerButtons();

  // Scroll to newest message smoothly
  requestAnimationFrame(() => {
    el.chatMessages.scrollTop = el.chatMessages.scrollHeight;
  });
}

function createMessageElement(msg) {
  const group = document.createElement('div');
  group.className = `msg-group ${msg.role === 'user' ? 'msg-group--user' : 'msg-group--ai'}`;

  const bubble = document.createElement('div');
  bubble.className = `bubble ${msg.role === 'user' ? 'bubble--user' : 'bubble--ai'}`;

  const textP = document.createElement('p');
  textP.className = 'bubble__text';
  textP.textContent = msg.text;
  bubble.appendChild(textP);

  if (msg.role === 'assistant') {
    let translationDiv = null;
    if (msg.translation) {
      translationDiv = document.createElement('div');
      translationDiv.className = 'bubble__translation';
      translationDiv.textContent = msg.translation;
      translationDiv.hidden = !msg.showTranslation;
      bubble.appendChild(translationDiv);
    }

    const actions = document.createElement('div');
    actions.className = 'bubble__actions';

    const replayBtn = document.createElement('button');
    replayBtn.type = 'button';
    replayBtn.className = 'bubble-action-btn';
    replayBtn.textContent = 'Повторить';
    replayBtn.setAttribute('aria-label', 'Повторить озвучку сообщения');
    replayBtn.addEventListener('click', () => speakText(msg.text, settings.ttsRate));
    actions.appendChild(replayBtn);

    const slowBtn = document.createElement('button');
    slowBtn.type = 'button';
    slowBtn.className = 'bubble-action-btn';
    slowBtn.textContent = 'Медленно 0.75x';
    slowBtn.setAttribute('aria-label', 'Прослушать медленно на скорости 0.75x');
    slowBtn.addEventListener('click', () => speakText(msg.text, 0.75));
    actions.appendChild(slowBtn);

    if (msg.translation && translationDiv) {
      const transBtn = document.createElement('button');
      transBtn.type = 'button';
      transBtn.className = 'bubble-action-btn';
      transBtn.textContent = msg.showTranslation ? 'Скрыть перевод' : 'Показать перевод';
      transBtn.setAttribute('aria-expanded', msg.showTranslation ? 'true' : 'false');
      transBtn.addEventListener('click', () => {
        msg.showTranslation = !msg.showTranslation;
        translationDiv.hidden = !msg.showTranslation;
        transBtn.textContent = msg.showTranslation ? 'Скрыть перевод' : 'Показать перевод';
        transBtn.setAttribute('aria-expanded', msg.showTranslation ? 'true' : 'false');
        saveActiveSession();
      });
      actions.appendChild(transBtn);
    }

    bubble.appendChild(actions);
  }

  group.appendChild(bubble);

  // Inline Error Correction directly under the user's message
  if (msg.role === 'user' && msg.correction && msg.correction.hasError) {
    const corr = document.createElement('div');
    corr.className = 'correction-card';
    corr.setAttribute('role', 'note');

    const header = document.createElement('div');
    header.className = 'correction-card__header';

    const label = document.createElement('span');
    label.className = 'correction-card__label';
    label.textContent = 'Более естественный вариант';
    header.appendChild(label);

    if (msg.correction.corrected) {
      const listenCorrBtn = document.createElement('button');
      listenCorrBtn.type = 'button';
      listenCorrBtn.className = 'text-link';
      listenCorrBtn.textContent = 'Слушать';
      listenCorrBtn.setAttribute('aria-label', 'Прослушать исправленную фразу');
      listenCorrBtn.addEventListener('click', () =>
        speakText(msg.correction.corrected, settings.ttsRate)
      );
      header.appendChild(listenCorrBtn);
    }

    corr.appendChild(header);

    if (msg.correction.corrected) {
      const phrase = document.createElement('p');
      phrase.className = 'correction-card__phrase';
      phrase.textContent = msg.correction.corrected;
      corr.appendChild(phrase);
    }

    if (msg.correction.explanation) {
      const explanation = document.createElement('p');
      explanation.className = 'correction-card__explanation';
      explanation.textContent = msg.correction.explanation;
      corr.appendChild(explanation);
    }

    group.appendChild(corr);
  }

  return group;
}

function renderHintsDrawer(hints = []) {
  const hasHints = Array.isArray(hints) && hints.length > 0;
  el.btnSuggestReply.disabled = !hasHints || isBusy;

  if (!hasHints || !hintsVisible) {
    el.hintsDrawer.hidden = true;
    el.btnSuggestReply.setAttribute('aria-expanded', 'false');
    return;
  }

  el.hintsDrawer.hidden = false;
  el.btnSuggestReply.setAttribute('aria-expanded', 'true');
  el.hintsList.textContent = '';

  for (const hint of hints) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'hint-option-btn';
    btn.textContent = hint;
    btn.addEventListener('click', () => {
      el.chatInput.value = hint;
      hintsVisible = false;
      renderHintsDrawer(hints);
      autoResizeTextarea();
      updateComposerButtons();
      el.chatInput.focus();
    });
    el.hintsList.appendChild(btn);
  }
}

function autoResizeTextarea() {
  el.chatInput.style.height = 'auto';
  el.chatInput.style.height = `${Math.min(el.chatInput.scrollHeight, 120)}px`;
}

function updateComposerButtons() {
  const hasText = Boolean(el.chatInput.value.trim());
  el.btnSend.disabled = !hasText || isBusy;
  el.btnDifferentTopic.disabled = isBusy;
  el.btnEndDialogue.disabled = isBusy;
}

function formatPreferredProviderBadge() {
  const key = providerManager.getPreferredActiveKey();
  const state = providerManager.getState();
  const provider = key ? key.provider : state.primaryProvider;
  const model = state.models[provider] || DEFAULT_MODELS[provider];
  return `${PROVIDER_META[provider].name} · ${model}`;
}

function formatCooldownRemaining(cooldownUntil, scope) {
  const remainingSec = Math.max(1, Math.ceil((cooldownUntil - Date.now()) / 1000));
  if (scope === 'daily') {
    const hrs = Math.floor(remainingSec / 3600);
    const mins = Math.ceil((remainingSec % 3600) / 60);
    return hrs > 0
      ? `Дневной лимит · сброс через ~${hrs} ч ${mins} мин`
      : `Дневной лимит · сброс через ~${mins} мин`;
  }
  return `Пауза · ${remainingSec} сек`;
}

// ============================================================================
// Render: Settings View
// ============================================================================

function populateLanguageSelects() {
  el.selectTargetLang.textContent = '';
  for (const lang of TARGET_LANGUAGES) {
    const opt = document.createElement('option');
    opt.value = lang.code;
    opt.textContent = `${lang.ruName} (${lang.nativeName})`;
    el.selectTargetLang.appendChild(opt);
  }

  el.selectNativeLang.textContent = '';
  for (const lang of NATIVE_LANGUAGES) {
    const opt = document.createElement('option');
    opt.value = lang.code;
    opt.textContent = lang.ruName;
    el.selectNativeLang.appendChild(opt);
  }
}

function renderSettings() {
  const target = getTargetLanguage();
  el.selectTargetLang.value = settings.targetLangCode;
  el.targetLangBcpHint.textContent = `Локаль речи: ${target.code}`;
  el.selectNativeLang.value = settings.nativeLangCode;

  updateSegmentedButtons(el.cefrSegmented, 'data-cefr', settings.cefrLevel);
  el.cefrDescription.textContent = CEFR_LEVELS[settings.cefrLevel]?.ruGuidance || '';

  populateVoiceSelect();
  updateSegmentedButtons(el.speedSegmented, 'data-speed', settings.ttsRate);
  el.toggleAutospeak.checked = settings.autoSpeak;

  el.rangeWindowSize.value = String(settings.windowSize);
  el.windowSizeValue.textContent = `${settings.windowSize} ${pluralizeRu(settings.windowSize, 'сообщение', 'сообщения', 'сообщений')}`;

  updateSegmentedButtons(el.themeSegmented, 'data-theme-choice', settings.theme);

  const pState = providerManager.getState();
  updateSegmentedButtons(el.providerSegmented, 'data-provider', pState.primaryProvider);
  el.inputModelGemini.value = pState.models.gemini;
  el.inputModelGroq.value = pState.models.groq;
  el.toggleAutofailover.checked = pState.autoFailover;

  renderKeyPool(pState);

  const history = loadTopicHistory();
  el.settingsTopicsCount.textContent = String(history.totalCompleted);
  el.resetHistoryConfirm.hidden = true;
  el.btnResetHistory.hidden = false;
}

function renderKeyPool(pState) {
  el.keyPoolList.textContent = '';
  const now = Date.now();
  const hasCooling = pState.keys.some((k) => k.cooldownUntil && k.cooldownUntil > now);
  el.btnClearCooldowns.hidden = !hasCooling;

  if (pState.keys.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'key-empty';
    empty.textContent = 'API-ключи ещё не добавлены. Добавьте ключ Gemini или Groq выше, чтобы начать практику.';
    el.keyPoolList.appendChild(empty);
    return;
  }

  pState.keys.forEach((key, idx) => {
    const row = document.createElement('div');
    row.className = 'key-row';

    const main = document.createElement('div');
    main.className = 'key-row__main';

    const titleLine = document.createElement('div');
    titleLine.className = 'key-row__title-line';

    const prio = document.createElement('span');
    prio.className = 'key-row__priority mono-num';
    prio.textContent = `#${idx + 1}`;

    const label = document.createElement('span');
    label.className = 'key-row__label';
    label.textContent = key.label;

    titleLine.append(prio, label);

    const meta = document.createElement('div');
    meta.className = 'key-row__meta';
    meta.textContent = `${PROVIDER_META[key.provider].name} · ${maskApiKey(key.apiKey)} · ${
      key.dailyCount
    } запр. сегодня`;

    main.append(titleLine, meta);

    if (key.cooldownUntil && key.cooldownUntil > now) {
      const cd = document.createElement('div');
      cd.className = 'key-row__cooldown';
      cd.textContent = formatCooldownRemaining(key.cooldownUntil, key.cooldownScope);
      main.appendChild(cd);
    }

    const actions = document.createElement('div');
    actions.className = 'key-row__actions';

    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'icon-btn';
    upBtn.disabled = idx === 0;
    upBtn.setAttribute('aria-label', `Поднять приоритет: ${key.label}`);
    upBtn.title = 'Выше по приоритету';
    upBtn.innerHTML =
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="18 15 12 9 6 15"></polyline></svg>';
    upBtn.addEventListener('click', () => {
      providerManager.moveKey(key.id, 'up');
      renderSettings();
    });

    const downBtn = document.createElement('button');
    downBtn.type = 'button';
    downBtn.className = 'icon-btn';
    downBtn.disabled = idx === pState.keys.length - 1;
    downBtn.setAttribute('aria-label', `Понизить приоритет: ${key.label}`);
    downBtn.title = 'Ниже по приоритету';
    downBtn.innerHTML =
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>';
    downBtn.addEventListener('click', () => {
      providerManager.moveKey(key.id, 'down');
      renderSettings();
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'icon-btn';
    delBtn.setAttribute('aria-label', `Удалить ${key.label}`);
    delBtn.title = 'Удалить ключ';
    delBtn.innerHTML =
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path></svg>';
    delBtn.addEventListener('click', () => {
      providerManager.removeKey(key.id);
      renderSettings();
      showToast(`Удалён ключ: ${key.label}`);
    });

    actions.append(upBtn, downBtn, delBtn);
    row.append(main, actions);
    el.keyPoolList.appendChild(row);
  });
}

// ============================================================================
// Core Dialogue Flows
// ============================================================================

function handleFailoverToast(info) {
  let msg = info.message;
  if (info.fromKey && info.toKey) {
    const fromName = PROVIDER_META[info.fromKey.provider]?.name || info.fromKey.provider;
    const toName = PROVIDER_META[info.toKey.provider]?.name || info.toKey.provider;
    if (info.reason === 'server_error') {
      msg = `${fromName} временно недоступен — переключено на ${toName}`;
    } else if (info.fromKey.provider !== info.toKey.provider) {
      msg = `Лимит ${fromName} исчерпан — автоматически переключено на ${toName}`;
    } else {
      msg = `Лимит ${info.fromKey.label} исчерпан — переключено на ${info.toKey.label}`;
    }
  }
  showToast(msg, 'warn', 4800);
  if (activeSession && info.toKey) {
    const pState = providerManager.getState();
    const toProvider = info.toKey.provider;
    activeSession.providerLabel = `${PROVIDER_META[toProvider].name} · ${pState.models[toProvider]}`;
    el.chatProviderBadge.textContent = activeSession.providerLabel;
  }
}

function formatExhaustedMessage(err, isChatContext) {
  const basePrefix = isChatContext ? 'Ваше неотправленное сообщение осталось в поле ввода ниже. ' : '';
  let waitHint =
    'Минутные лимиты обычно сбрасываются примерно через 1 минуту, а дневные — раз в сутки.';
  if (err?.nextAvailableAt && err.nextAvailableAt > Date.now()) {
    const secs = Math.ceil((err.nextAvailableAt - Date.now()) / 1000);
    if (secs <= 120) {
      waitHint = `Следующий ключ станет доступен примерно через ${secs} сек. Минутные лимиты обычно сбрасываются через ~1 минуту, дневные — раз в сутки.`;
    }
  }
  return `${basePrefix}${waitHint}`;
}

async function startRandomDialogue() {
  if (isBusy) return;

  if (!providerManager.hasAnyKeys()) {
    showToast('Добавьте API-ключ Gemini или Groq в настройках, чтобы начать.', 'warn');
    switchView('settings');
    el.addKeySecret.focus();
    return;
  }

  isBusy = true;
  el.homeExhaustedBanner.hidden = true;
  el.chatExhaustedBanner.hidden = true;
  closeSummaryModal();
  renderHome();
  if (currentView === 'chat') {
    updateComposerButtons();
  }

  try {
    const target = getTargetLanguage();
    const native = getNativeLanguage();

    const { scenario, providerUsed, modelUsed } = await generateRandomTopic({
      providerManager,
      targetLanguageName: target.name,
      nativeLanguageName: native.name,
      cefrLevel: settings.cefrLevel,
      onFailover: handleFailoverToast,
    });

    activeSession = {
      scenario,
      messages: [
        {
          id: `m_${Date.now()}`,
          role: 'assistant',
          text: scenario.openingReply,
          translation: scenario.openingTranslation,
          showTranslation: false,
        },
      ],
      hints: scenario.openingHints || [],
      providerLabel: `${PROVIDER_META[providerUsed].name} · ${modelUsed}`,
    };

    scenarioExpanded = true;
    hintsVisible = false;
    lastFailedUserMessage = null;
    saveActiveSession();

    isBusy = false;
    switchView('chat');

    if (settings.autoSpeak && scenario.openingReply) {
      speakText(scenario.openingReply, settings.ttsRate);
    }
  } catch (err) {
    isBusy = false;
    if (err instanceof NoKeysConfiguredError) {
      showToast('API-ключи ещё не настроены. Добавьте ключ Google AI Studio или Groq в настройках.', 'warn');
      switchView('settings');
    } else if (err instanceof AllKeysExhaustedError) {
      if (currentView === 'chat') {
        el.chatExhaustedText.textContent = formatExhaustedMessage(err, false);
        el.chatExhaustedBanner.hidden = false;
      } else {
        el.homeExhaustedText.textContent = formatExhaustedMessage(err, false);
        el.homeExhaustedBanner.hidden = false;
      }
      renderHome();
      if (currentView === 'chat') updateComposerButtons();
    } else {
      showToast(err?.message || 'Не удалось создать тему. Проверьте API-ключ или подключение к интернету.', 'error');
      renderHome();
      if (currentView === 'chat') updateComposerButtons();
    }
  }
}

async function sendUserMessage(overrideText = null) {
  if (isBusy || !activeSession) return;

  stopRecording();
  const rawText = overrideText !== null ? overrideText : el.chatInput.value;
  const userText = rawText.trim();
  if (!userText) return;

  el.chatExhaustedBanner.hidden = true;
  hintsVisible = false;

  // Prepare the candidate sliding window including this unsent message WITHOUT removing it
  // from the input yet if all keys turn out to be exhausted.
  const pendingUserMsg = {
    id: `m_${Date.now()}_u`,
    role: 'user',
    text: userText,
    correction: null,
  };

  const target = getTargetLanguage();
  const native = getNativeLanguage();
  const systemPrompt = buildDialogueSystemPrompt({
    scenario: activeSession.scenario,
    targetLanguageName: target.name,
    nativeLanguageName: native.name,
    cefrLevel: settings.cefrLevel,
  });

  const conversationPreview = [...activeSession.messages, pendingUserMsg];
  const windowMessages = buildSlidingWindowMessages(conversationPreview, settings.windowSize);

  // Optimistically show the user's bubble while keeping a recovery copy if all keys fail
  activeSession.messages.push(pendingUserMsg);
  el.chatInput.value = '';
  autoResizeTextarea();
  isBusy = true;
  renderChat();

  try {
    const result = await providerManager.generateJSON({
      systemPrompt,
      messages: windowMessages,
      onFailover: handleFailoverToast,
    });

    const normalized = normalizeTurnResponse(result);
    pendingUserMsg.correction = normalized.correction;

    const aiMsg = {
      id: `m_${Date.now()}_a`,
      role: 'assistant',
      text: normalized.reply,
      translation: normalized.translation,
      showTranslation: false,
    };

    activeSession.messages.push(aiMsg);
    activeSession.hints = normalized.hints;
    activeSession.providerLabel = `${PROVIDER_META[result.providerUsed].name} · ${result.modelUsed}`;
    lastFailedUserMessage = null;
    saveActiveSession();

    isBusy = false;
    renderChat();

    if (settings.autoSpeak && aiMsg.text) {
      speakText(aiMsg.text, settings.ttsRate);
    }
  } catch (err) {
    // Roll back the optimistic user bubble and restore the unsent message into the input field
    activeSession.messages = activeSession.messages.filter((m) => m.id !== pendingUserMsg.id);
    el.chatInput.value = userText;
    autoResizeTextarea();
    isBusy = false;
    renderChat();

    if (err instanceof AllKeysExhaustedError) {
      lastFailedUserMessage = userText;
      el.chatExhaustedText.textContent = formatExhaustedMessage(err, true);
      el.chatExhaustedBanner.hidden = false;
    } else if (err instanceof NoKeysConfiguredError) {
      showToast('API-ключи ещё не настроены. Добавьте ключ Google AI Studio или Groq в настройках.', 'warn');
      switchView('settings');
    } else {
      showToast(err?.message || 'Не удалось получить ответ ИИ. Ваше сообщение осталось в поле ввода.', 'error');
    }
  }
}

// ============================================================================
// End-of-Session Summary Modal
// ============================================================================

function closeSummaryModal() {
  el.modalSummary.hidden = true;
}

async function openEndDialogueSummary() {
  if (!activeSession || isBusy) return;

  stopSpeaking();
  stopRecording();

  const userTurns = activeSession.messages.filter((m) => m.role === 'user');
  if (userTurns.length === 0) {
    // No learner messages yet — return cleanly to Home without wasting an API request
    activeSession = null;
    saveActiveSession();
    switchView('home');
    return;
  }

  el.summaryTopicKicker.textContent = activeSession.scenario.topicTitle || 'Разбор сессии';
  el.summaryBody.textContent = '';

  const loadingBox = document.createElement('div');
  loadingBox.className = 'summary-loading';
  loadingBox.innerHTML = '<span class="typing-dots"><span></span><span></span><span></span></span>';
  const loadTxt = document.createElement('span');
  loadTxt.textContent = 'Анализируем ваш диалог…';
  loadingBox.appendChild(loadTxt);
  el.summaryBody.appendChild(loadingBox);
  el.modalSummary.hidden = false;

  try {
    const target = getTargetLanguage();
    const native = getNativeLanguage();
    const { systemPrompt, userPrompt } = buildSummaryPrompt({
      scenario: activeSession.scenario,
      messages: activeSession.messages,
      targetLanguageName: target.name,
      nativeLanguageName: native.name,
      cefrLevel: settings.cefrLevel,
    });

    const result = await providerManager.generateJSON({
      systemPrompt,
      messages: [{ role: 'user', content: userPrompt }],
      onFailover: handleFailoverToast,
    });

    const summary = normalizeSummaryResponse(result);
    renderSummaryContent(summary);
  } catch (err) {
    el.summaryBody.textContent = '';
    const errP = document.createElement('p');
    errP.className = 'summary-feedback';
    errP.textContent =
      err instanceof AllKeysExhaustedError
        ? 'Не удалось сформировать итоги, так как лимит всех API-ключей временно исчерпан. Подождите ~1 минуту или добавьте другой ключ в настройках.'
        : err?.message || 'Не удалось сформировать итоги прямо сейчас.';
    el.summaryBody.appendChild(errP);
  }
}

function renderSummaryContent(summary) {
  el.summaryBody.textContent = '';

  // 1. Overall comprehension & fluency feedback
  const fbBlock = document.createElement('div');
  const fbTitle = document.createElement('h3');
  fbTitle.className = 'summary-block__title';
  fbTitle.textContent = 'Беглость и понимание';
  const fbText = document.createElement('p');
  fbText.className = 'summary-feedback';
  fbText.textContent = summary.feedback;
  fbBlock.append(fbTitle, fbText);
  el.summaryBody.appendChild(fbBlock);

  // 2. Recurring Mistakes
  if (summary.recurringMistakes.length > 0) {
    const mBlock = document.createElement('div');
    const mTitle = document.createElement('h3');
    mTitle.className = 'summary-block__title';
    mTitle.textContent = 'На что обратить внимание';
    const mList = document.createElement('ul');
    mList.className = 'summary-list';

    for (const item of summary.recurringMistakes) {
      const li = document.createElement('li');
      li.className = 'summary-item';

      if (item.pattern) {
        const p = document.createElement('p');
        p.className = 'summary-item__primary';
        p.textContent = item.pattern;
        li.appendChild(p);
      }
      if (item.example) {
        const ex = document.createElement('p');
        ex.className = 'summary-item__example';
        ex.textContent = item.example;
        li.appendChild(ex);
      }
      if (item.tip) {
        const tip = document.createElement('p');
        tip.className = 'summary-item__secondary';
        tip.textContent = item.tip;
        li.appendChild(tip);
      }
      mList.appendChild(li);
    }

    mBlock.append(mTitle, mList);
    el.summaryBody.appendChild(mBlock);
  }

  // 3. Useful Expressions
  if (summary.usefulExpressions.length > 0) {
    const eBlock = document.createElement('div');
    const eTitle = document.createElement('h3');
    eTitle.className = 'summary-block__title';
    eTitle.textContent = 'Полезные выражения';
    const eList = document.createElement('ul');
    eList.className = 'summary-list';

    for (const expr of summary.usefulExpressions) {
      const li = document.createElement('li');
      li.className = 'summary-item';

      const head = document.createElement('div');
      head.className = 'summary-item__head';

      const phrase = document.createElement('p');
      phrase.className = 'summary-item__primary';
      phrase.textContent = expr.phrase;

      const speakBtn = document.createElement('button');
      speakBtn.type = 'button';
      speakBtn.className = 'text-link';
      speakBtn.textContent = 'Слушать';
      speakBtn.setAttribute('aria-label', `Прослушать: ${expr.phrase}`);
      speakBtn.addEventListener('click', () => speakText(expr.phrase, settings.ttsRate));

      head.append(phrase, speakBtn);
      li.appendChild(head);

      if (expr.translation) {
        const tr = document.createElement('p');
        tr.className = 'summary-item__secondary';
        tr.textContent = expr.translation;
        li.appendChild(tr);
      }

      eList.appendChild(li);
    }

    eBlock.append(eTitle, eList);
    el.summaryBody.appendChild(eBlock);
  }
}

// ============================================================================
// PWA Install & Service Worker & Connectivity
// ============================================================================

function initPwaSupport() {
  // Register Service Worker with relative path for GitHub Pages
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {
        // Silently ignore in unsupported preview contexts
      });
    });
  }

  // Install prompt flow
  if (!isStandaloneMode && isIOSDevice) {
    el.btnPwaInstall.textContent = 'Установить';
    el.btnPwaInstall.hidden = false;
  }

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstallPrompt = event;
    if (!isStandaloneMode) {
      el.btnPwaInstall.textContent = 'Установить';
      el.btnPwaInstall.hidden = false;
    }
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    isStandaloneMode = true;
    el.btnPwaInstall.hidden = true;
    showToast('Parla установлено на ваше устройство');
  });

  el.btnPwaInstall.addEventListener('click', async () => {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice;
      if (choice.outcome === 'accepted') {
        deferredInstallPrompt = null;
        el.btnPwaInstall.hidden = true;
      }
    } else if (isIOSDevice) {
      el.modalIosInstall.hidden = false;
    }
  });

  // Connectivity indicator
  const syncOnline = () => {
    el.offlineBanner.hidden = navigator.onLine !== false;
  };
  syncOnline();
  window.addEventListener('online', syncOnline);
  window.addEventListener('offline', syncOnline);
}

// ============================================================================
// Event Bindings
// ============================================================================

function bindEvents() {
  // Theme quick toggles
  el.btnThemeToggleHome.addEventListener('click', toggleLightDarkQuick);
  el.btnThemeToggleSettings.addEventListener('click', toggleLightDarkQuick);

  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener?.('change', () => {
      if (settings.theme === 'system') applyTheme();
    });
  }

  // Home navigation & actions
  el.btnOpenSettingsHome.addEventListener('click', () => switchView('settings'));
  el.btnSetupKeys.addEventListener('click', () => switchView('settings'));
  el.btnEditProfile.addEventListener('click', () => switchView('settings'));
  el.btnHomeManageKeys.addEventListener('click', () => switchView('settings'));
  el.btnStartRandom.addEventListener('click', startRandomDialogue);
  el.btnHomeRetry.addEventListener('click', startRandomDialogue);
  el.btnResumeDialogue.addEventListener('click', () => {
    if (activeSession) switchView('chat');
  });

  // Chat header & scenario banner
  el.btnChatBack.addEventListener('click', () => switchView('home'));
  el.btnOpenSettingsChat.addEventListener('click', () => switchView('settings'));
  el.btnChatManageKeys.addEventListener('click', () => switchView('settings'));

  el.btnToggleScenario.addEventListener('click', () => {
    scenarioExpanded = !scenarioExpanded;
    el.scenarioBanner.hidden = !scenarioExpanded;
    el.btnToggleScenario.setAttribute('aria-expanded', scenarioExpanded ? 'true' : 'false');
  });

  el.btnAutospeakToggle.addEventListener('click', () => {
    settings.autoSpeak = !settings.autoSpeak;
    saveSettings();
    renderAutospeakHeaderButton();
    if (!settings.autoSpeak) stopSpeaking();
  });

  el.btnDifferentTopic.addEventListener('click', startRandomDialogue);
  el.btnEndDialogue.addEventListener('click', openEndDialogueSummary);

  el.btnChatRetry.addEventListener('click', () => {
    sendUserMessage(lastFailedUserMessage !== null ? lastFailedUserMessage : el.chatInput.value);
  });

  // Hints & Composer
  el.btnSuggestReply.addEventListener('click', () => {
    hintsVisible = !hintsVisible;
    renderHintsDrawer(activeSession?.hints || []);
    if (hintsVisible) {
      requestAnimationFrame(() => {
        el.chatMessages.scrollTop = el.chatMessages.scrollHeight;
      });
    }
  });

  el.btnCloseHints.addEventListener('click', () => {
    hintsVisible = false;
    renderHintsDrawer(activeSession?.hints || []);
  });

  el.btnMic.addEventListener('click', toggleRecording);

  el.chatInput.addEventListener('input', () => {
    autoResizeTextarea();
    updateComposerButtons();
  });

  el.chatInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (!el.btnSend.disabled) {
        sendUserMessage();
      }
    }
  });

  el.btnSend.addEventListener('click', () => sendUserMessage());

  // Settings navigation & controls
  el.btnSettingsBack.addEventListener('click', () => {
    const dest = previousView === 'chat' && activeSession ? 'chat' : 'home';
    switchView(dest);
  });

  el.selectTargetLang.addEventListener('change', () => {
    settings.targetLangCode = el.selectTargetLang.value;
    saveSettings();
    el.targetLangBcpHint.textContent = `Локаль речи: ${settings.targetLangCode}`;
    populateVoiceSelect();
  });

  el.selectVoice.addEventListener('change', () => {
    const selected = el.selectVoice.value;
    if (!settings.voiceByLang || typeof settings.voiceByLang !== 'object') {
      settings.voiceByLang = {};
    }
    if (selected) {
      settings.voiceByLang[settings.targetLangCode] = selected;
    } else {
      delete settings.voiceByLang[settings.targetLangCode];
    }
    saveSettings();
  });

  el.selectNativeLang.addEventListener('change', () => {
    settings.nativeLangCode = el.selectNativeLang.value;
    saveSettings();
  });

  el.cefrSegmented.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-cefr]');
    if (!btn) return;
    settings.cefrLevel = btn.getAttribute('data-cefr');
    saveSettings();
    updateSegmentedButtons(el.cefrSegmented, 'data-cefr', settings.cefrLevel);
    el.cefrDescription.textContent = CEFR_LEVELS[settings.cefrLevel]?.ruGuidance || '';
  });

  el.speedSegmented.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-speed]');
    if (!btn) return;
    settings.ttsRate = Number(btn.getAttribute('data-speed'));
    saveSettings();
    populateVoiceSelect();
  updateSegmentedButtons(el.speedSegmented, 'data-speed', settings.ttsRate);
  });

  el.btnTestVoice.addEventListener('click', () => {
    const sampleByLang = {
      'en-US': 'Hello! Ready for a quick speaking practice?',
      'de-DE': 'Hallo! Bist du bereit für ein kurzes Gespräch?',
      'es-ES': '¡Hola! ¿Listo para practicar una conversación?',
      'fr-FR': 'Bonjour ! Prêt pour une petite conversation ?',
      'it-IT': 'Ciao! Pronto per una breve conversazione?',
      'pt-BR': 'Olá! Pronto para praticar uma conversa?',
      'pl-PL': 'Cześć! Gotowy na krótką rozmowę?',
      'ja-JP': 'こんにちは！会話の練習を始めましょう。',
      'nl-NL': 'Hallo! Klaar voor een kort gesprek?',
      'ko-KR': '안녕하세요! 회화 연습을 시작할까요?',
      'sv-SE': 'Hej! Redo för ett kort samtal?',
      'tr-TR': 'Merhaba! Kısa bir konuşma pratiğine hazır mısın?',
    };
    speakText(sampleByLang[settings.targetLangCode] || sampleByLang['en-US'], settings.ttsRate);
  });

  el.toggleAutospeak.addEventListener('change', () => {
    settings.autoSpeak = el.toggleAutospeak.checked;
    saveSettings();
  });

  el.rangeWindowSize.addEventListener('input', () => {
    settings.windowSize = Number(el.rangeWindowSize.value);
    el.windowSizeValue.textContent = `${settings.windowSize} ${pluralizeRu(settings.windowSize, 'сообщение', 'сообщения', 'сообщений')}`;
    saveSettings();
  });

  el.themeSegmented.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-theme-choice]');
    if (!btn) return;
    settings.theme = btn.getAttribute('data-theme-choice');
    saveSettings();
    applyTheme();
  });

  // Providers & Keys
  el.providerSegmented.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-provider]');
    if (!btn) return;
    providerManager.setPrimaryProvider(btn.getAttribute('data-provider'));
    renderSettings();
  });

  el.inputModelGemini.addEventListener('change', () => {
    providerManager.setModel('gemini', el.inputModelGemini.value);
    el.inputModelGemini.value = providerManager.getState().models.gemini;
  });

  el.inputModelGroq.addEventListener('change', () => {
    providerManager.setModel('groq', el.inputModelGroq.value);
    el.inputModelGroq.value = providerManager.getState().models.groq;
  });

  el.btnResetModelGemini.addEventListener('click', () => {
    providerManager.setModel('gemini', DEFAULT_MODELS.gemini);
    el.inputModelGemini.value = DEFAULT_MODELS.gemini;
  });

  el.btnResetModelGroq.addEventListener('click', () => {
    providerManager.setModel('groq', DEFAULT_MODELS.groq);
    el.inputModelGroq.value = DEFAULT_MODELS.groq;
  });

  el.toggleAutofailover.addEventListener('change', () => {
    providerManager.setAutoFailover(el.toggleAutofailover.checked);
  });

  el.addKeyProvider.addEventListener('change', () => {
    const p = el.addKeyProvider.value;
    el.addKeySecret.placeholder = PROVIDER_META[p]?.keyPlaceholder || 'API-ключ';
  });

  el.btnToggleSecret.addEventListener('click', () => {
    const isPassword = el.addKeySecret.type === 'password';
    el.addKeySecret.type = isPassword ? 'text' : 'password';
    el.btnToggleSecret.textContent = isPassword ? 'Скрыть' : 'Показать';
    el.btnToggleSecret.setAttribute('aria-label', isPassword ? 'Скрыть API-ключ' : 'Показать API-ключ');
  });

  el.formAddKey.addEventListener('submit', (event) => {
    event.preventDefault();
    const apiKey = el.addKeySecret.value.trim();
    const provider = el.addKeyProvider.value;
    const label = el.addKeyLabel.value.trim();

    if (!apiKey) {
      el.addKeyError.textContent = 'Вставьте API-ключ перед добавлением.';
      el.addKeyError.hidden = false;
      el.addKeySecret.focus();
      return;
    }

    el.addKeyError.hidden = true;
    const existingCount = providerManager.getState().keys.filter((k) => k.provider === provider).length;
    const finalLabel = label || `Ключ ${PROVIDER_META[provider].name} ${existingCount + 1}`;
    const added = providerManager.addKey({ provider, label: finalLabel, apiKey });
    el.addKeyLabel.value = '';
    el.addKeySecret.value = '';
    el.addKeySecret.type = 'password';
    el.btnToggleSecret.textContent = 'Показать';
    renderSettings();
    showToast(`Добавлен ключ: ${added.label}`);
  });

  el.btnClearCooldowns.addEventListener('click', () => {
    providerManager.clearAllCooldowns();
    renderSettings();
    showToast('Паузы всех ключей сброшены');
  });

  // Topic History Reset (inline confirm, never window.confirm)
  el.btnResetHistory.addEventListener('click', () => {
    el.btnResetHistory.hidden = true;
    el.resetHistoryConfirm.hidden = false;
  });

  el.btnCancelResetHistory.addEventListener('click', () => {
    el.resetHistoryConfirm.hidden = true;
    el.btnResetHistory.hidden = false;
  });

  el.btnConfirmResetHistory.addEventListener('click', () => {
    resetTopicHistory();
    renderSettings();
    showToast('История тем очищена');
  });

  // Summary Modal Actions
  el.btnCloseSummary.addEventListener('click', closeSummaryModal);
  el.modalSummary.addEventListener('click', (event) => {
    if (event.target === el.modalSummary) closeSummaryModal();
  });

  el.btnSummaryHome.addEventListener('click', () => {
    closeSummaryModal();
    activeSession = null;
    saveActiveSession();
    switchView('home');
  });

  el.btnSummaryNew.addEventListener('click', () => {
    closeSummaryModal();
    activeSession = null;
    saveActiveSession();
    startRandomDialogue();
  });

  // iOS Install Modal
  const closeIosModal = () => {
    el.modalIosInstall.hidden = true;
  };
  el.btnCloseIosInstall.addEventListener('click', closeIosModal);
  el.btnDoneIosInstall.addEventListener('click', closeIosModal);
  el.modalIosInstall.addEventListener('click', (event) => {
    if (event.target === el.modalIosInstall) closeIosModal();
  });

  // Escape closes modals
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (!el.modalSummary.hidden) closeSummaryModal();
      if (!el.modalIosInstall.hidden) closeIosModal();
    }
  });
}

// ============================================================================
// Bootstrap
// ============================================================================

function init() {
  populateLanguageSelects();
  initVoices();
  initSpeechRecognitionSupport();
  applyTheme();
  initPwaSupport();
  bindEvents();

  const params = new URLSearchParams(window.location.search);
  const initialView = params.get('view');
  if (initialView === 'settings') {
    switchView('settings');
  } else {
    switchView('home');
  }
}

init();
