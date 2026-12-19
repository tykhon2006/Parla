/**
 * topics.js — Random non-repeating AI roleplay topic generator,
 * sliding-window conversation builder, and prompt/response normalizers.
 */

export const STORAGE_KEY_TOPICS = 'parla_used_topics_v1';
export const MAX_USED_TOPICS = 80;

export const SEED_CATEGORIES = [
  'everyday errands and local services',
  'travel, hotels, and airport logistics',
  'public transport, tickets, and commuting',
  'shopping, sizing, and returns',
  'health, pharmacy, and clinic visits',
  'hobbies, sports, and weekend plans',
  'workplace, colleagues, and scheduling',
  'cafes, restaurants, and dietary requests',
  'housing, landlords, and neighbors',
  'casual social small talk and meeting someone new',
  'unexpected or slightly funny everyday mishaps',
  'tech troubleshooting and customer support',
  'local cultural events, museums, and concerts',
  'appointments, deliveries, and practical bureaucracy',
];

export const TARGET_LANGUAGES = [
  { code: 'en-US', name: 'English', nativeName: 'English', ruName: 'Английский' },
  { code: 'de-DE', name: 'German', nativeName: 'Deutsch', ruName: 'Немецкий' },
  { code: 'es-ES', name: 'Spanish', nativeName: 'Español', ruName: 'Испанский' },
  { code: 'fr-FR', name: 'French', nativeName: 'Français', ruName: 'Французский' },
  { code: 'it-IT', name: 'Italian', nativeName: 'Italiano', ruName: 'Итальянский' },
  { code: 'pt-BR', name: 'Portuguese', nativeName: 'Português', ruName: 'Португальский' },
  { code: 'pl-PL', name: 'Polish', nativeName: 'Polski', ruName: 'Польский' },
  { code: 'ja-JP', name: 'Japanese', nativeName: '日本語', ruName: 'Японский' },
  { code: 'nl-NL', name: 'Dutch', nativeName: 'Nederlands', ruName: 'Нидерландский' },
  { code: 'ko-KR', name: 'Korean', nativeName: '한국어', ruName: 'Корейский' },
  { code: 'sv-SE', name: 'Swedish', nativeName: 'Svenska', ruName: 'Шведский' },
  { code: 'tr-TR', name: 'Turkish', nativeName: 'Türkçe', ruName: 'Турецкий' },
];

export const NATIVE_LANGUAGES = [
  { code: 'en', name: 'English', ruName: 'Английский' },
  { code: 'ru', name: 'Russian', ruName: 'Русский' },
  { code: 'uk', name: 'Ukrainian', ruName: 'Украинский' },
  { code: 'de', name: 'German', ruName: 'Немецкий' },
  { code: 'es', name: 'Spanish', ruName: 'Испанский' },
  { code: 'fr', name: 'French', ruName: 'Французский' },
  { code: 'pl', name: 'Polish', ruName: 'Польский' },
  { code: 'pt', name: 'Portuguese', ruName: 'Португальский' },
  { code: 'it', name: 'Italian', ruName: 'Итальянский' },
  { code: 'ja', name: 'Japanese', ruName: 'Японский' },
];

export const CEFR_LEVELS = {
  A1: {
    code: 'A1',
    label: 'A1 · Beginner',
    ruLabel: 'A1 · Начальный',
    guidance:
      'Use very short, simple present-tense sentences, basic everyday vocabulary, and clear direct questions.',
    ruGuidance:
      'Очень короткие простые фразы в настоящем времени, базовая повседневная лексика и прямые вопросы.',
  },
  A2: {
    code: 'A2',
    label: 'A2 · Elementary',
    ruLabel: 'A2 · Элементарный',
    guidance:
      'Use straightforward everyday phrases, common past/future forms, and friendly conversational pacing.',
    ruGuidance:
      'Простые повседневные фразы, базовые формы прошедшего и будущего времени и спокойный темп диалога.',
  },
  B1: {
    code: 'B1',
    label: 'B1 · Intermediate',
    ruLabel: 'B1 · Средний',
    guidance:
      'Use natural daily speech with moderate variety, occasional idioms, and practical follow-up questions.',
    ruGuidance:
      'Естественная разговорная речь, умеренное разнообразие выражений, базовые идиомы и уточняющие вопросы.',
  },
  B2: {
    code: 'B2',
    label: 'B2 · Upper-Intermediate',
    ruLabel: 'B2 · Выше среднего',
    guidance:
      'Use fluent, natural phrasing with nuance, polite negotiation, and realistic conversational detail.',
    ruGuidance:
      'Свободная естественная речь с нюансами, вежливые формулировки и реалистичные детали.',
  },
  C1: {
    code: 'C1',
    label: 'C1 · Advanced',
    ruLabel: 'C1 · Продвинутый',
    guidance:
      'Use rich, idiomatic, native-like expression, subtle humor or diplomacy, and open-ended discussion.',
    ruGuidance:
      'Богатая идиоматичная речь на уровне носителя, тонкий юмор или дипломатичность и открытые темы.',
  },
};

function getDefaultStorage() {
  if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
    return globalThis.localStorage;
  }
  return null;
}

/**
 * Loads topic history state from localStorage.
 * @param {Storage | any} [storage]
 * @returns {{ titles: string[], totalCompleted: number, lastCategory: string }}
 */
export function loadTopicHistory(storage = getDefaultStorage()) {
  if (!storage) return { titles: [], totalCompleted: 0, lastCategory: '' };
  try {
    const raw = storage.getItem(STORAGE_KEY_TOPICS);
    if (!raw) return { titles: [], totalCompleted: 0, lastCategory: '' };
    const parsed = JSON.parse(raw);
    const titles = Array.isArray(parsed.titles)
      ? parsed.titles.filter((t) => typeof t === 'string' && t.trim()).slice(-MAX_USED_TOPICS)
      : [];
    const totalCompleted = Number.isFinite(parsed.totalCompleted)
      ? Math.max(parsed.totalCompleted, titles.length)
      : titles.length;
    const lastCategory = typeof parsed.lastCategory === 'string' ? parsed.lastCategory : '';
    return { titles, totalCompleted, lastCategory };
  } catch {
    return { titles: [], totalCompleted: 0, lastCategory: '' };
  }
}

/**
 * Persists a newly generated topicTitle immediately, deduplicating case-insensitively
 * and capping the stored titles array to the last 80 items to keep prompts compact.
 * @param {string} title
 * @param {string} [category]
 * @param {Storage | any} [storage]
 */
export function saveUsedTopic(title, category = '', storage = getDefaultStorage()) {
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle || !storage) return loadTopicHistory(storage);

  const history = loadTopicHistory(storage);
  const lower = cleanTitle.toLowerCase();
  const alreadyExists = history.titles.some((t) => t.toLowerCase() === lower);

  const updatedTitles = alreadyExists
    ? history.titles
    : [...history.titles, cleanTitle].slice(-MAX_USED_TOPICS);

  const updated = {
    titles: updatedTitles,
    totalCompleted: alreadyExists ? history.totalCompleted : history.totalCompleted + 1,
    lastCategory: category || history.lastCategory,
  };

  try {
    storage.setItem(STORAGE_KEY_TOPICS, JSON.stringify(updated));
  } catch {
    // ignore storage limits
  }
  return updated;
}

/**
 * Resets all topic history in localStorage.
 * @param {Storage | any} [storage]
 */
export function resetTopicHistory(storage = getDefaultStorage()) {
  if (!storage) return { titles: [], totalCompleted: 0, lastCategory: '' };
  try {
    storage.removeItem(STORAGE_KEY_TOPICS);
  } catch {
    // ignore
  }
  return { titles: [], totalCompleted: 0, lastCategory: '' };
}

/**
 * Picks a random broad seed category, avoiding the immediately preceding category.
 * @param {string} [lastCategory]
 * @param {() => number} [rng]
 * @returns {string}
 */
export function pickRandomSeedCategory(lastCategory = '', rng = Math.random) {
  const pool =
    lastCategory && SEED_CATEGORIES.length > 1
      ? SEED_CATEGORIES.filter((c) => c !== lastCategory)
      : SEED_CATEGORIES;
  const idx = Math.floor(rng() * pool.length);
  return pool[Math.max(0, Math.min(pool.length - 1, idx))];
}

/**
 * Builds the system and user prompt for generating a fresh, non-repeating roleplay topic.
 */
export function buildTopicPrompt({
  seedCategory,
  targetLanguageName,
  nativeLanguageName,
  cefrLevel,
  usedTopics = [],
}) {
  const levelInfo = CEFR_LEVELS[cefrLevel] || CEFR_LEVELS.A2;
  const recentTopics = usedTopics.slice(-MAX_USED_TOPICS);

  const systemPrompt = [
    'You are a creative foreign-language roleplay designer.',
    'Generate ONE realistic, vivid, everyday spoken roleplay scenario tailored to the learner.',
    `Target practice language: ${targetLanguageName}.`,
    `Learner native language (for titles, role/goal descriptions, and translations): ${nativeLanguageName}.`,
    `CEFR Level: ${levelInfo.code}. ${levelInfo.guidance}`,
    'Return ONLY a single valid JSON object with no markdown fences and no extra text.',
    'Required JSON keys:',
    '- "topicTitle": string (short 3-5 word unique title in ' + nativeLanguageName + ')',
    '- "aiRole": string (who you are playing, concise, in ' + nativeLanguageName + ')',
    '- "userGoal": string (concrete task the learner must accomplish, 1 sentence, in ' + nativeLanguageName + ')',
    '- "openingReply": string (your first short in-character message in ' +
      targetLanguageName +
      ', 1-2 sentences, MUST end with a natural question)',
    '- "openingTranslation": string (accurate natural translation of openingReply in ' + nativeLanguageName + ')',
    '- "openingHints": array of 3 short, natural reply options the learner could say next in ' + targetLanguageName,
  ].join('\n');

  const avoidBlock =
    recentTopics.length > 0
      ? `\nSTRICT RULE: Do NOT repeat, paraphrase, or closely duplicate ANY of these previously used topics:\n${recentTopics
          .map((t, i) => `${i + 1}. ${t}`)
          .join('\n')}`
      : '\nThis is the learner’s first scenario—make it welcoming, grounded, and engaging.';

  const userPrompt = [
    `Seed category: "${seedCategory}".`,
    'Invent a specific, fresh, concrete situation inside this category with a clear conversational hook.',
    avoidBlock,
    'Respond strictly with the JSON object.',
  ].join('\n');

  return { systemPrompt, userPrompt };
}

/**
 * Normalizes the parsed topic JSON with resilient fallbacks if fields are missing or malformed.
 */
export function normalizeTopicResponse(parsedResult, seedCategory) {
  const data = parsedResult?.ok && parsedResult.data ? parsedResult.data : {};
  const fallbackReply =
    typeof parsedResult?.rawText === 'string' && parsedResult.rawText.trim()
      ? parsedResult.rawText.trim().slice(0, 260)
      : 'Hello! How can I help you today?';

  const hints = Array.isArray(data.openingHints)
    ? data.openingHints.map((h) => String(h || '').trim()).filter(Boolean).slice(0, 3)
    : [];

  return {
    topicTitle:
      typeof data.topicTitle === 'string' && data.topicTitle.trim()
        ? data.topicTitle.trim()
        : `Practice: ${seedCategory.split(',')[0]}`,
    aiRole:
      typeof data.aiRole === 'string' && data.aiRole.trim()
        ? data.aiRole.trim()
        : 'Дружелюбный собеседник',
    userGoal:
      typeof data.userGoal === 'string' && data.userGoal.trim()
        ? data.userGoal.trim()
        : 'Поддержите естественный диалог и задайте встречный вопрос.',
    openingReply:
      typeof data.openingReply === 'string' && data.openingReply.trim()
        ? data.openingReply.trim()
        : fallbackReply,
    openingTranslation:
      typeof data.openingTranslation === 'string' && data.openingTranslation.trim()
        ? data.openingTranslation.trim()
        : '',
    openingHints: hints,
    seedCategory,
  };
}

/**
 * Generates a fresh unique roleplay scenario via the ProviderManager and saves its title immediately.
 */
export async function generateRandomTopic({
  providerManager,
  targetLanguageName,
  nativeLanguageName,
  cefrLevel,
  storage = getDefaultStorage(),
  onFailover,
}) {
  const history = loadTopicHistory(storage);
  const seedCategory = pickRandomSeedCategory(history.lastCategory);
  const { systemPrompt, userPrompt } = buildTopicPrompt({
    seedCategory,
    targetLanguageName,
    nativeLanguageName,
    cefrLevel,
    usedTopics: history.titles,
  });

  const result = await providerManager.generateJSON({
    systemPrompt,
    messages: [{ role: 'user', content: userPrompt }],
    onFailover,
  });

  const scenario = normalizeTopicResponse(result, seedCategory);
  const updatedHistory = saveUsedTopic(scenario.topicTitle, seedCategory, storage);

  return {
    scenario,
    history: updatedHistory,
    providerUsed: result.providerUsed,
    modelUsed: result.modelUsed,
    keyUsed: result.keyUsed,
  };
}

/**
 * Slices the full local conversation to the last `windowSize` messages to save API tokens.
 * @param {Array<{ role: 'user' | 'assistant', text: string }>} fullMessages
 * @param {number} [windowSize]
 * @returns {Array<{ role: 'user' | 'assistant', content: string }>}
 */
export function buildSlidingWindowMessages(fullMessages, windowSize = 8) {
  const safeSize = Math.max(2, Math.min(20, Number(windowSize) || 8));
  const sliced = fullMessages.slice(-safeSize);
  return sliced.map((m) => ({
    role: m.role === 'user' ? 'user' : 'assistant',
    content: String(m.text || ''),
  }));
}

/**
 * Builds the system prompt for an in-progress roleplay dialogue turn.
 * Evaluates the user's latest message for grammar/vocabulary/naturalness and generates
 * the in-character reply, translation, and 2-3 hints in one JSON response.
 */
export function buildDialogueSystemPrompt({
  scenario,
  targetLanguageName,
  nativeLanguageName,
  cefrLevel,
}) {
  const levelInfo = CEFR_LEVELS[cefrLevel] || CEFR_LEVELS.A2;

  return [
    `You are roleplaying a spoken conversation in ${targetLanguageName}.`,
    `Scenario: "${scenario.topicTitle}".`,
    `Your role: ${scenario.aiRole}.`,
    `Learner's goal: ${scenario.userGoal}.`,
    `Learner CEFR level: ${levelInfo.code}. ${levelInfo.guidance}`,
    `Learner native language for explanations & translations: ${nativeLanguageName}.`,
    '',
    'For every turn, perform TWO tasks inside ONE strict JSON object:',
    `1. Evaluate ONLY the learner's latest message for grammar, vocabulary, word order, or unnatural phrasing in ${targetLanguageName}. Ignore minor missing punctuation from speech-to-text unless it changes meaning.`,
    `   - If there is a real mistake or a clearly more natural phrasing, set "correction.hasError" to true, provide the natural corrected phrase in ${targetLanguageName}, and write a concise, encouraging 1-2 sentence explanation in ${nativeLanguageName}.`,
    '   - If the message is already natural and correct, set "correction.hasError" to false and leave "corrected" and "explanation" empty strings.',
    `2. Reply naturally in character in ${targetLanguageName} (1-3 concise spoken sentences, keeping the dialogue moving with a question or prompt).`,
    '',
    'Return ONLY valid JSON with NO markdown code fences and NO extra commentary:',
    '{',
    '  "correction": {',
    '    "hasError": boolean,',
    '    "corrected": string,',
    '    "explanation": string',
    '  },',
    '  "reply": string,',
    '  "translation": string,',
    '  "hints": [string, string, string]',
    '}',
    `- "translation" must translate "reply" naturally into ${nativeLanguageName}.`,
    `- "hints" must contain 2-3 natural replies the learner could say next in ${targetLanguageName}.`,
  ].join('\n');
}

/**
 * Safely normalizes an AI dialogue turn response with fallback if JSON was malformed.
 */
export function normalizeTurnResponse(parsedResult) {
  const data = parsedResult?.ok && parsedResult.data ? parsedResult.data : null;

  if (!data) {
    return {
      correction: { hasError: false, corrected: '', explanation: '' },
      reply:
        typeof parsedResult?.rawText === 'string' && parsedResult.rawText.trim()
          ? parsedResult.rawText.trim()
          : 'Could you say that again?',
      translation: '',
      hints: [],
      wasFallback: true,
    };
  }

  const rawCorr = data.correction && typeof data.correction === 'object' ? data.correction : {};
  const correctedText = typeof rawCorr.corrected === 'string' ? rawCorr.corrected.trim() : '';
  const explanationText = typeof rawCorr.explanation === 'string' ? rawCorr.explanation.trim() : '';
  const hasError = Boolean(rawCorr.hasError) && Boolean(correctedText || explanationText);

  const hints = Array.isArray(data.hints)
    ? data.hints.map((h) => String(h || '').trim()).filter(Boolean).slice(0, 3)
    : [];

  return {
    correction: {
      hasError,
      corrected: hasError ? correctedText : '',
      explanation: hasError ? explanationText : '',
    },
    reply:
      typeof data.reply === 'string' && data.reply.trim()
        ? data.reply.trim()
        : 'Sorry, could you repeat that?',
    translation: typeof data.translation === 'string' ? data.translation.trim() : '',
    hints,
    wasFallback: false,
  };
}

/**
 * Builds the end-of-session summary prompt from the dialogue transcript.
 */
export function buildSummaryPrompt({
  scenario,
  messages,
  targetLanguageName,
  nativeLanguageName,
  cefrLevel,
}) {
  const transcript = messages
    .map((m) => `${m.role === 'user' ? 'Learner' : 'AI'}: ${m.text}`)
    .join('\n');

  const systemPrompt = [
    `You are a supportive ${targetLanguageName} speaking coach writing an end-of-session review in ${nativeLanguageName}.`,
    `Learner CEFR target: ${cefrLevel}.`,
    'Return ONLY a single valid JSON object with no markdown fences and no extra prose:',
    '{',
    `  "feedback": "2-3 sentences of honest, encouraging comprehension and fluency feedback in ${nativeLanguageName}",`,
    '  "recurringMistakes": [',
    `    { "pattern": "Short mistake category in ${nativeLanguageName}", "example": "Natural corrected example in ${targetLanguageName}", "tip": "Practical tip in ${nativeLanguageName}" }`,
    '  ],',
    '  "usefulExpressions": [',
    `    { "phrase": "Useful expression from this dialogue in ${targetLanguageName}", "translation": "Natural meaning in ${nativeLanguageName}" }`,
    '  ]',
    '}',
    'Include 2-3 recurringMistakes (or 1 gentle polish suggestion if the learner made almost no mistakes) and 3-5 usefulExpressions from the conversation.',
  ].join('\n');

  const userPrompt = [
    `Scenario: ${scenario.topicTitle}`,
    `AI Role: ${scenario.aiRole}`,
    `Learner Goal: ${scenario.userGoal}`,
    '',
    'Conversation Transcript:',
    transcript,
    '',
    'Generate the JSON summary now.',
  ].join('\n');

  return { systemPrompt, userPrompt };
}

/**
 * Normalizes the parsed summary JSON with resilient fallbacks.
 */
export function normalizeSummaryResponse(parsedResult) {
  const data = parsedResult?.ok && parsedResult.data ? parsedResult.data : null;

  if (!data) {
    return {
      feedback:
        typeof parsedResult?.rawText === 'string' && parsedResult.rawText.trim()
          ? parsedResult.rawText.trim().slice(0, 420)
          : 'Отличная работа! Пересмотрите сообщения выше и попробуйте новую тему.',
      recurringMistakes: [],
      usefulExpressions: [],
    };
  }

  const recurringMistakes = Array.isArray(data.recurringMistakes)
    ? data.recurringMistakes
        .map((m) => ({
          pattern: typeof m?.pattern === 'string' ? m.pattern.trim() : '',
          example: typeof m?.example === 'string' ? m.example.trim() : '',
          tip: typeof m?.tip === 'string' ? m.tip.trim() : '',
        }))
        .filter((m) => m.pattern || m.example || m.tip)
        .slice(0, 4)
    : [];

  const usefulExpressions = Array.isArray(data.usefulExpressions)
    ? data.usefulExpressions
        .map((e) => ({
          phrase: typeof e?.phrase === 'string' ? e.phrase.trim() : '',
          translation: typeof e?.translation === 'string' ? e.translation.trim() : '',
        }))
        .filter((e) => e.phrase)
        .slice(0, 6)
    : [];

  return {
    feedback:
      typeof data.feedback === 'string' && data.feedback.trim()
        ? data.feedback.trim()
        : 'Отличная работа, диалог завершён!',
    recurringMistakes,
    usefulExpressions,
  };
}

const HIGH_QUALITY_VOICE_RE = /\b(natural|neural|multilingual|online|premium|enhanced|siri)\b|^google\b/i;
const NATURAL_NEURAL_RE = /\b(natural|neural|multilingual)\b/i;
const PREMIUM_SIRI_RE = /\b(premium|siri)\b/i;
const ENHANCED_RE = /\benhanced\b/i;
const GOOGLE_VOICE_RE = /^google\b/i;
const ONLINE_RE = /\bonline\b/i;
const ROBOTIC_NOVELTY_RE =
  /\b(espeak|festival|eloquence|compact|novelty|albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley)\b/i;
const LEGACY_DESKTOP_RE =
  /^microsoft\s+(david|zira|mark|hedda|stefan|irina|pavel|hortense|helena|elsa|maria|paulina|haruka|heami|helen|george|hazel|susan|catherine|james|linda|richard)\b/i;

function normalizeLocale(lang) {
  return String(lang || '').trim().toLowerCase().replace(/_/g, '-');
}

/**
 * Returns true when a SpeechSynthesisVoice appears to be a modern neural or cloud voice.
 * @param {{ name?: string, voiceURI?: string, localService?: boolean }} voice
 * @returns {boolean}
 */
export function isHighQualityVoice(voice) {
  if (!voice) return false;
  const label = `${voice.name || ''} ${voice.voiceURI || ''}`;
  return HIGH_QUALITY_VOICE_RE.test(voice.name || '') ||
    HIGH_QUALITY_VOICE_RE.test(label) ||
    voice.localService === false;
}

/**
 * Scores a SpeechSynthesisVoice for a target BCP-47 locale so neural/cloud voices rank first.
 * Returns -Infinity when the voice language does not match.
 * @param {{ name?: string, lang?: string, voiceURI?: string, localService?: boolean }} voice
 * @param {string} bcp47
 * @returns {number}
 */
export function scoreSpeechVoice(voice, bcp47) {
  if (!voice || !voice.lang) return -Infinity;
  const target = normalizeLocale(bcp47);
  const baseLang = target.split('-')[0];
  const vLang = normalizeLocale(voice.lang);

  let score = 0;
  if (vLang === target) {
    score += 40;
  } else if (vLang === baseLang || vLang.startsWith(`${baseLang}-`)) {
    score += 10;
  } else {
    return -Infinity;
  }

  const name = String(voice.name || '');
  const label = `${name} ${voice.voiceURI || ''}`;

  if (NATURAL_NEURAL_RE.test(label)) score += 120;
  if (PREMIUM_SIRI_RE.test(label)) score += 110;
  if (ENHANCED_RE.test(label)) score += 90;
  if (GOOGLE_VOICE_RE.test(name)) score += 80;
  if (ONLINE_RE.test(label)) score += 60;
  if (voice.localService === false) score += 30;

  if (ROBOTIC_NOVELTY_RE.test(label)) score -= 100;
  if (LEGACY_DESKTOP_RE.test(name) && !/\b(natural|neural|online)\b/i.test(label)) {
    score -= 25;
  }

  return score;
}

/**
 * Filters and ranks available browser voices for a target BCP-47 locale.
 * @param {Array<any>} voices
 * @param {string} bcp47
 * @returns {Array<any>}
 */
export function rankVoicesForLanguage(voices, bcp47) {
  if (!Array.isArray(voices) || !voices.length) return [];
  return voices
    .map((voice) => ({ voice, score: scoreSpeechVoice(voice, bcp47) }))
    .filter((entry) => Number.isFinite(entry.score))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return String(a.voice.name || '').localeCompare(String(b.voice.name || ''));
    })
    .map((entry) => entry.voice);
}

/**
 * Selects the preferred voice by ID/name if available, otherwise returns the highest-ranked voice.
 * @param {Array<any>} voices
 * @param {string} bcp47
 * @param {string} [preferredVoiceId]
 * @returns {any | null}
 */
export function selectBestVoice(voices, bcp47, preferredVoiceId = '') {
  const ranked = rankVoicesForLanguage(voices, bcp47);
  if (!ranked.length) return null;

  const pref = String(preferredVoiceId || '').trim();
  if (pref) {
    const matched = ranked.find((v) => (v.voiceURI || v.name) === pref || v.name === pref);
    if (matched) return matched;
  }

  return ranked[0];
}
