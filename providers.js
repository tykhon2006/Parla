/**
 * providers.js — Multi-provider LLM client (Google AI Studio Gemini + Groq)
 * with key pool management, local daily request counters, automatic quota/rate-limit
 * failover with cooldowns, and resilient JSON parsing.
 */

export const STORAGE_KEY_PROVIDERS = 'parla_provider_state_v1';

export const PROVIDER_META = {
  gemini: {
    id: 'gemini',
    name: 'Gemini',
    fullName: 'Google AI Studio (Gemini)',
    defaultModel: 'gemini-3.5-flash-lite',
    modelHint: 'напр., gemini-3.5-flash-lite',
    keyPlaceholder: 'AIza...',
  },
  groq: {
    id: 'groq',
    name: 'Groq',
    fullName: 'Groq Cloud',
    defaultModel: 'openai/gpt-oss-120b',
    modelHint: 'напр., openai/gpt-oss-120b, openai/gpt-oss-20b, qwen/qwen3.8-27b',
    keyPlaceholder: 'gsk_...',
  },
};

const DEPRECATED_MODEL_MIGRATIONS = {
  gemini: {
    'gemini-2.5-flash': 'gemini-3.5-flash-lite',
    'gemini-2.0-flash': 'gemini-3.5-flash-lite',
  },
  groq: {
    'llama-3.3-70b-versatile': 'openai/gpt-oss-120b',
    'llama-3.1-8b-instant': 'openai/gpt-oss-20b',
  },
};

export const DEFAULT_MODELS = {
  gemini: PROVIDER_META.gemini.defaultModel,
  groq: PROVIDER_META.groq.defaultModel,
};

const DEFAULT_MINUTE_COOLDOWN_MS = 60_000;
const DEFAULT_DAILY_COOLDOWN_MS = 6 * 60 * 60_000;

/**
 * Returns today's date in local YYYY-MM-DD format for daily counter resets.
 * @param {number} [timestamp]
 * @returns {string}
 */
export function getLocalDateKey(timestamp = Date.now()) {
  const d = new Date(timestamp);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Masks an API key for safe display in the UI.
 * @param {string} apiKey
 * @returns {string}
 */
export function maskApiKey(apiKey) {
  if (!apiKey || typeof apiKey !== 'string') return '••••';
  const trimmed = apiKey.trim();
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}••••`;
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

/**
 * Extracts the first balanced JSON object `{...}` from a string, ignoring braces inside quotes.
 * @param {string} text
 * @returns {string | null}
 */
function extractBalancedJsonObject(text) {
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}') {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && start !== -1) {
          return text.slice(start, i + 1);
        }
      }
    }
  }
  return null;
}

/**
 * Resilient JSON parser that strips markdown code fences and stray surrounding prose,
 * falling back cleanly without throwing if the model returns malformed JSON.
 * @param {string} rawText
 * @returns {{ ok: boolean, data: any, rawText: string, error?: string }}
 */
export function parseLLMJson(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    return { ok: false, data: null, rawText: rawText || '', error: 'Empty model response' };
  }

  let cleaned = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

  // Strip fenced markdown blocks such as ```json ... ``` or ``` ... ```
  const fenceMatch = cleaned.match(/```(?:json|JSON)?\s*([\s\S]*?)```/);
  if (fenceMatch && fenceMatch[1]) {
    cleaned = fenceMatch[1].trim();
  }

  // Attempt 1: direct parse
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object') {
      return { ok: true, data: parsed, rawText };
    }
  } catch {
    // continue to balanced object extraction
  }

  // Attempt 2: extract balanced `{...}` object from stray prose
  const extracted = extractBalancedJsonObject(cleaned) || extractBalancedJsonObject(rawText);
  if (extracted) {
    try {
      const parsed = JSON.parse(extracted);
      if (parsed && typeof parsed === 'object') {
        return { ok: true, data: parsed, rawText };
      }
    } catch {
      // Attempt 3: strip trailing commas before `}` or `]`
      try {
        const repaired = extracted.replace(/,\s*([}\]])/g, '$1');
        const parsed = JSON.parse(repaired);
        if (parsed && typeof parsed === 'object') {
          return { ok: true, data: parsed, rawText };
        }
      } catch (err) {
        return {
          ok: false,
          data: null,
          rawText,
          error: err instanceof Error ? err.message : 'Malformed JSON response',
        };
      }
    }
  }

  return {
    ok: false,
    data: null,
    rawText,
    error: 'Could not locate a valid JSON object in the model response',
  };
}

/**
 * Detects whether an HTTP/API error represents a quota, rate-limit, or token-limit condition.
 * Also distinguishes per-minute limits from daily quota exhaustion.
 * @param {number} status
 * @param {string} [message]
 * @param {string} [code]
 * @returns {{ isLimit: boolean, scope: 'daily' | 'minute' | null }}
 */
export function classifyRateLimitError(status, message = '', code = '') {
  const combined = `${code} ${message}`.toLowerCase();

  const isDaily =
    /\b(per[\s_-]*day|daily|rpd|tpd|requests per day|tokens per day|daily limit|quota exceeded for quota metric.*day)\b/i.test(
      combined
    );

  const isLimit =
    status === 429 ||
    combined.includes('resource_exhausted') ||
    combined.includes('rate_limit_exceeded') ||
    combined.includes('rate limit') ||
    combined.includes('quota') ||
    combined.includes('too many requests') ||
    combined.includes('tokens per minute') ||
    combined.includes('requests per minute') ||
    combined.includes('token limit') ||
    combined.includes('limit reached');

  if (!isLimit) {
    return { isLimit: false, scope: null };
  }

  return {
    isLimit: true,
    scope: isDaily ? 'daily' : 'minute',
  };
}

/**
 * Computes cooldown duration (ms) from Retry-After header or error body hints.
 * @param {Headers | Record<string, string> | null | undefined} headers
 * @param {string} errorMessage
 * @param {'daily' | 'minute'} scope
 * @param {number} [now]
 * @returns {number}
 */
export function parseRetryAfterMs(headers, errorMessage = '', scope = 'minute', now = Date.now()) {
  let headerVal = null;
  if (headers) {
    if (typeof headers.get === 'function') {
      headerVal = headers.get('retry-after') || headers.get('Retry-After');
    } else if (typeof headers === 'object') {
      headerVal = headers['retry-after'] || headers['Retry-After'] || null;
    }
  }

  if (headerVal) {
    const trimmed = String(headerVal).trim();
    const numericSec = Number(trimmed);
    if (!Number.isNaN(numericSec) && numericSec > 0) {
      return Math.ceil(numericSec * 1000);
    }
    const parsedDate = Date.parse(trimmed);
    if (!Number.isNaN(parsedDate) && parsedDate > now) {
      return Math.max(5_000, parsedDate - now);
    }
  }

  // Look for textual hints like "Please retry in 42.5s" or "try again in 1m12s"
  const minSecMatch = errorMessage.match(/(\d+)\s*m\s*(\d+(?:\.\d+)?)\s*s/i);
  if (minSecMatch) {
    const ms = (Number(minSecMatch[1]) * 60 + Number(minSecMatch[2])) * 1000;
    if (ms > 0) return Math.ceil(ms);
  }

  const secMatch = errorMessage.match(/(?:retry|try again|wait)\s+(?:in\s+)?(\d+(?:\.\d+)?)\s*(?:s|sec|seconds)/i);
  if (secMatch) {
    const ms = Number(secMatch[1]) * 1000;
    if (ms > 0) return Math.ceil(ms);
  }

  if (scope === 'daily') {
    // Cooldown until next local midnight (capped to at least 15m, max 24h)
    const nextMidnight = new Date(now);
    nextMidnight.setHours(24, 0, 0, 0);
    const untilMidnight = nextMidnight.getTime() - now;
    return untilMidnight > 60_000 ? untilMidnight : DEFAULT_DAILY_COOLDOWN_MS;
  }

  return DEFAULT_MINUTE_COOLDOWN_MS;
}

export class NoKeysConfiguredError extends Error {
  constructor() {
    super('No API keys are configured yet. Add a Google AI Studio or Groq key in Settings.');
    this.name = 'NoKeysConfiguredError';
  }
}

export class AllKeysExhaustedError extends Error {
  /**
   * @param {{ nextAvailableAt: number | null, hasMinuteLimit: boolean, hasDailyLimit: boolean, attempts: Array<any> }} details
   */
  constructor(details) {
    super(
      'All configured API keys have reached their quota or rate limit. Per-minute limits typically reset in about 1 minute, while daily limits reset once per day.'
    );
    this.name = 'AllKeysExhaustedError';
    this.nextAvailableAt = details.nextAvailableAt;
    this.hasMinuteLimit = details.hasMinuteLimit;
    this.hasDailyLimit = details.hasDailyLimit;
    this.attempts = details.attempts || [];
  }
}

export class ProviderRequestError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number, provider?: string, code?: string, isLimit?: boolean }} [meta]
   */
  constructor(message, meta = {}) {
    super(message);
    this.name = 'ProviderRequestError';
    this.status = meta.status || 0;
    this.provider = meta.provider || '';
    this.code = meta.code || '';
    this.isLimit = Boolean(meta.isLimit);
  }
}

function createId() {
  return `k_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Creates a default in-memory storage fallback when localStorage is unavailable (e.g. Node unit tests).
 */
export function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

export class ProviderManager {
  /**
   * @param {{ storage?: Storage | ReturnType<typeof createMemoryStorage>, fetchImpl?: typeof fetch, nowFn?: () => number }} [options]
   */
  constructor(options = {}) {
    this.storage =
      options.storage ||
      (typeof globalThis !== 'undefined' && globalThis.localStorage
        ? globalThis.localStorage
        : createMemoryStorage());
    this.fetchImpl =
      options.fetchImpl ||
      (typeof globalThis !== 'undefined' && typeof globalThis.fetch === 'function'
        ? globalThis.fetch.bind(globalThis)
        : null);
    this.nowFn = options.nowFn || (() => Date.now());
    this.state = this._loadState();
  }

  _defaultState() {
    return {
      primaryProvider: 'gemini',
      models: {
        gemini: DEFAULT_MODELS.gemini,
        groq: DEFAULT_MODELS.groq,
      },
      autoFailover: true,
      keys: [],
    };
  }

  _loadState() {
    try {
      const raw = this.storage.getItem(STORAGE_KEY_PROVIDERS);
      if (!raw) return this._defaultState();
      const parsed = JSON.parse(raw);
      const base = this._defaultState();
      let geminiModel =
        typeof parsed.models?.gemini === 'string' && parsed.models.gemini.trim()
          ? parsed.models.gemini.trim()
          : base.models.gemini;
      let groqModel =
        typeof parsed.models?.groq === 'string' && parsed.models.groq.trim()
          ? parsed.models.groq.trim()
          : base.models.groq;

      let migrated = false;
      const geminiMigration = DEPRECATED_MODEL_MIGRATIONS.gemini[geminiModel.toLowerCase()];
      if (geminiMigration) {
        geminiModel = geminiMigration;
        migrated = true;
      }
      const groqMigration = DEPRECATED_MODEL_MIGRATIONS.groq[groqModel.toLowerCase()];
      if (groqMigration) {
        groqModel = groqMigration;
        migrated = true;
      }

      const merged = {
        primaryProvider: parsed.primaryProvider === 'groq' ? 'groq' : 'gemini',
        models: {
          gemini: geminiModel,
          groq: groqModel,
        },
        autoFailover: parsed.autoFailover !== false,
        keys: Array.isArray(parsed.keys) ? parsed.keys.map((k) => this._normalizeKey(k)) : [],
      };
      this._refreshStateDatesAndCooldowns(merged);
      if (migrated) {
        try {
          this.storage.setItem(STORAGE_KEY_PROVIDERS, JSON.stringify(merged));
        } catch {
          // ignore quota errors in restricted browsers
        }
      }
      return merged;
    } catch {
      return this._defaultState();
    }
  }

  _normalizeKey(k) {
    const today = getLocalDateKey(this.nowFn());
    return {
      id: typeof k.id === 'string' && k.id ? k.id : createId(),
      provider: k.provider === 'groq' ? 'groq' : 'gemini',
      label: typeof k.label === 'string' ? k.label.trim() : '',
      apiKey: typeof k.apiKey === 'string' ? k.apiKey.trim() : '',
      dailyCount: Number.isFinite(k.dailyCount) && k.dailyCount >= 0 ? k.dailyCount : 0,
      dailyDate: typeof k.dailyDate === 'string' ? k.dailyDate : today,
      cooldownUntil: Number.isFinite(k.cooldownUntil) ? k.cooldownUntil : 0,
      cooldownScope: k.cooldownScope === 'daily' || k.cooldownScope === 'minute' ? k.cooldownScope : null,
      lastError: typeof k.lastError === 'string' ? k.lastError : '',
    };
  }

  _refreshStateDatesAndCooldowns(stateObj = this.state) {
    const now = this.nowFn();
    const today = getLocalDateKey(now);
    let dirty = false;

    for (const key of stateObj.keys) {
      if (key.dailyDate !== today) {
        key.dailyDate = today;
        key.dailyCount = 0;
        if (key.cooldownScope === 'daily') {
          key.cooldownUntil = 0;
          key.cooldownScope = null;
          key.lastError = '';
        }
        dirty = true;
      }

      if (key.cooldownUntil && key.cooldownUntil <= now) {
        key.cooldownUntil = 0;
        key.cooldownScope = null;
        key.lastError = '';
        dirty = true;
      }
    }

    return dirty;
  }

  _saveState() {
    try {
      this.storage.setItem(STORAGE_KEY_PROVIDERS, JSON.stringify(this.state));
    } catch {
      // ignore quota errors in restricted browsers
    }
  }

  getState() {
    if (this._refreshStateDatesAndCooldowns()) {
      this._saveState();
    }
    return {
      primaryProvider: this.state.primaryProvider,
      models: { ...this.state.models },
      autoFailover: this.state.autoFailover,
      keys: this.state.keys.map((k) => ({ ...k })),
    };
  }

  hasAnyKeys() {
    return this.state.keys.length > 0;
  }

  setPrimaryProvider(provider) {
    if (provider !== 'gemini' && provider !== 'groq') return;
    this.state.primaryProvider = provider;
    this._saveState();
  }

  setModel(provider, modelName) {
    if (provider !== 'gemini' && provider !== 'groq') return;
    const trimmed = String(modelName || '').trim();
    this.state.models[provider] = trimmed || DEFAULT_MODELS[provider];
    this._saveState();
  }

  setAutoFailover(enabled) {
    this.state.autoFailover = Boolean(enabled);
    this._saveState();
  }

  addKey({ provider, label = '', apiKey }) {
    const cleanKey = String(apiKey || '').trim();
    if (!cleanKey) {
      throw new Error('API key cannot be empty.');
    }
    const cleanProvider = provider === 'groq' ? 'groq' : 'gemini';
    const existingCount = this.state.keys.filter((k) => k.provider === cleanProvider).length;
    const finalLabel =
      String(label || '').trim() || `${PROVIDER_META[cleanProvider].name} Key ${existingCount + 1}`;

    const entry = this._normalizeKey({
      id: createId(),
      provider: cleanProvider,
      label: finalLabel,
      apiKey: cleanKey,
      dailyCount: 0,
      dailyDate: getLocalDateKey(this.nowFn()),
      cooldownUntil: 0,
      cooldownScope: null,
      lastError: '',
    });

    this.state.keys.push(entry);
    this._saveState();
    return { ...entry };
  }

  removeKey(id) {
    this.state.keys = this.state.keys.filter((k) => k.id !== id);
    this._saveState();
  }

  moveKey(id, direction) {
    const idx = this.state.keys.findIndex((k) => k.id === id);
    if (idx === -1) return;
    const target = direction === 'up' ? idx - 1 : idx + 1;
    if (target < 0 || target >= this.state.keys.length) return;
    const [item] = this.state.keys.splice(idx, 1);
    this.state.keys.splice(target, 0, item);
    this._saveState();
  }

  clearAllCooldowns() {
    for (const key of this.state.keys) {
      key.cooldownUntil = 0;
      key.cooldownScope = null;
      key.lastError = '';
    }
    this._saveState();
  }

  /**
   * Orders keys by:
   * 1. Active (not on cooldown) keys matching primaryProvider in user priority order
   * 2. Active (not on cooldown) keys from the secondary provider in user priority order
   * Keys whose cooldown has expired automatically re-enter rotation.
   * @returns {{ available: Array<any>, coolingDown: Array<any> }}
   */
  getCandidatePool() {
    if (this._refreshStateDatesAndCooldowns()) {
      this._saveState();
    }

    const now = this.nowFn();
    const primary = this.state.primaryProvider;

    const indexed = this.state.keys.map((key, priorityIndex) => ({
      key,
      priorityIndex,
    }));

    const available = [];
    const coolingDown = [];

    for (const item of indexed) {
      if (item.key.cooldownUntil && item.key.cooldownUntil > now) {
        coolingDown.push(item);
      } else {
        available.push(item);
      }
    }

    const sortByPreference = (a, b) => {
      const aPrimary = a.key.provider === primary ? 0 : 1;
      const bPrimary = b.key.provider === primary ? 0 : 1;
      if (aPrimary !== bPrimary) return aPrimary - bPrimary;
      return a.priorityIndex - b.priorityIndex;
    };

    available.sort(sortByPreference);
    coolingDown.sort((a, b) => a.key.cooldownUntil - b.key.cooldownUntil);

    return {
      available: available.map((x) => x.key),
      coolingDown: coolingDown.map((x) => x.key),
    };
  }

  /**
   * Returns the preferred next key for status badges before a request is sent.
   */
  getPreferredActiveKey() {
    const { available, coolingDown } = this.getCandidatePool();
    return available[0] || coolingDown[0] || null;
  }

  _incrementDailyCount(keyId) {
    const today = getLocalDateKey(this.nowFn());
    const entry = this.state.keys.find((k) => k.id === keyId);
    if (!entry) return;
    if (entry.dailyDate !== today) {
      entry.dailyDate = today;
      entry.dailyCount = 0;
    }
    entry.dailyCount += 1;
    this._saveState();
  }

  _markKeyCooldown(keyId, durationMs, scope, reason) {
    const entry = this.state.keys.find((k) => k.id === keyId);
    if (!entry) return;
    entry.cooldownUntil = this.nowFn() + Math.max(5_000, durationMs);
    entry.cooldownScope = scope;
    entry.lastError = reason || 'Rate or quota limit reached';
    this._saveState();
  }

  /**
   * Direct REST call to Google AI Studio Gemini generateContent endpoint.
   */
  async _callGemini({ apiKey, model, systemPrompt, messages, jsonMode = true }) {
    const cleanModel = String(model || '').trim().replace(/^models\//i, '');
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      cleanModel
    )}:generateContent`;

    const contents = messages.map((msg) => ({
      role: msg.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: String(msg.content || '') }],
    }));

    const isGemini35 = /^gemini-3\.5/i.test(cleanModel);
    const generationConfig = {
      ...(isGemini35 ? {} : { temperature: 0.75 }),
      ...(jsonMode ? { responseMimeType: 'application/json' } : {}),
    };

    const payload = {
      systemInstruction: {
        parts: [{ text: systemPrompt }],
      },
      contents,
      ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
    };

    const response = await this.fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(payload),
    });

    const bodyText = await response.text();
    let bodyJson = null;
    try {
      bodyJson = bodyText ? JSON.parse(bodyText) : null;
    } catch {
      bodyJson = null;
    }

    if (!response.ok) {
      const apiErr = bodyJson?.error || {};
      const errMsg = apiErr.message || bodyText || `Gemini HTTP ${response.status}`;
      const errCode = apiErr.status || String(apiErr.code || response.status);
      const { isLimit, scope } = classifyRateLimitError(response.status, errMsg, errCode);
      const err = new ProviderRequestError(errMsg, {
        status: response.status,
        provider: 'gemini',
        code: errCode,
        isLimit,
      });
      err.limitScope = scope;
      err.retryAfterMs = isLimit
        ? parseRetryAfterMs(response.headers, errMsg, scope || 'minute', this.nowFn())
        : 0;
      throw err;
    }

    const parts = bodyJson?.candidates?.[0]?.content?.parts;
    const text = Array.isArray(parts)
      ? parts
          .filter((p) => !p.thought && typeof p.text === 'string')
          .map((p) => p.text)
          .join('')
      : '';

    if (!text.trim()) {
      const blockReason = bodyJson?.promptFeedback?.blockReason || bodyJson?.candidates?.[0]?.finishReason;
      throw new ProviderRequestError(
        blockReason ? `Gemini returned empty text (${blockReason}).` : 'Gemini returned an empty response.',
        { status: 200, provider: 'gemini', isLimit: false }
      );
    }

    return text;
  }

  /**
   * Direct REST call to Groq OpenAI-compatible chat completions endpoint.
   */
  async _callGroq({ apiKey, model, systemPrompt, messages, jsonMode = true }) {
    const endpoint = 'https://api.groq.com/openai/v1/chat/completions';
    const isGptOss = /gpt-oss/i.test(model);

    const buildBody = (useJsonObject, useReasoningParams = isGptOss) => ({
      model,
      temperature: 0.75,
      messages: [
        { role: 'system', content: systemPrompt },
        ...messages.map((m) => ({
          role: m.role === 'assistant' ? 'assistant' : 'user',
          content: String(m.content || ''),
        })),
      ],
      ...(useReasoningParams ? { reasoning_effort: 'low', reasoning_format: 'hidden' } : {}),
      ...(useJsonObject ? { response_format: { type: 'json_object' } } : {}),
    });

    const execute = async (useJsonObject, useReasoningParams) => {
      const response = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(buildBody(useJsonObject, useReasoningParams)),
      });

      const bodyText = await response.text();
      let bodyJson = null;
      try {
        bodyJson = bodyText ? JSON.parse(bodyText) : null;
      } catch {
        bodyJson = null;
      }

      if (!response.ok) {
        const apiErr = bodyJson?.error || {};
        const errMsg = apiErr.message || bodyText || `Groq HTTP ${response.status}`;
        const errCode = apiErr.code || apiErr.type || String(response.status);
        const { isLimit, scope } = classifyRateLimitError(response.status, errMsg, errCode);
        const err = new ProviderRequestError(errMsg, {
          status: response.status,
          provider: 'groq',
          code: errCode,
          isLimit,
        });
        err.limitScope = scope;
        err.retryAfterMs = isLimit
          ? parseRetryAfterMs(response.headers, errMsg, scope || 'minute', this.nowFn())
          : 0;
        throw err;
      }

      const content = bodyJson?.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || !content.trim()) {
        throw new ProviderRequestError('Groq returned an empty response.', {
          status: 200,
          provider: 'groq',
          isLimit: false,
        });
      }
      return content;
    };

    try {
      return await execute(jsonMode, isGptOss);
    } catch (err) {
      // Some Groq models occasionally reject strict json_object validation or reasoning params;
      // fall back once cleanly without the rejected parameter(s) so the user's turn succeeds.
      if (err instanceof ProviderRequestError && err.status === 400) {
        const detail = `${err.code} ${err.message}`;
        const badJson = jsonMode && /json_validate_failed|json/i.test(detail);
        const badReasoning = isGptOss && /reasoning/i.test(detail);
        if (badJson || badReasoning) {
          return await execute(badJson ? false : jsonMode, badReasoning ? false : isGptOss);
        }
      }
      throw err;
    }
  }

  /**
   * Sends a JSON-oriented prompt with automatic failover across keys & providers.
   * @param {{
   *   systemPrompt: string,
   *   messages: Array<{ role: 'user' | 'assistant', content: string }>,
   *   onFailover?: (info: { fromKey: any, toKey: any, reason: string, message: string }) => void
   * }} request
   */
  async generateJSON({ systemPrompt, messages, onFailover }) {
    if (!this.fetchImpl) {
      throw new Error('Fetch API is not available in this environment.');
    }

    if (!this.hasAnyKeys()) {
      throw new NoKeysConfiguredError();
    }

    const { available, coolingDown } = this.getCandidatePool();

    if (available.length === 0) {
      const nearest = coolingDown.length > 0 ? coolingDown[0].cooldownUntil : null;
      throw new AllKeysExhaustedError({
        nextAvailableAt: nearest,
        hasMinuteLimit: coolingDown.some((k) => k.cooldownScope !== 'daily'),
        hasDailyLimit: coolingDown.some((k) => k.cooldownScope === 'daily'),
        attempts: [],
      });
    }

    // If autoFailover is disabled, only attempt the top-priority available key
    const queue = this.state.autoFailover ? [...available] : [available[0]];
    const attempts = [];
    let lastNonLimitError = null;

    for (let i = 0; i < queue.length; i += 1) {
      const keyEntry = queue[i];
      const provider = keyEntry.provider;
      const model = this.state.models[provider] || DEFAULT_MODELS[provider];

      this._incrementDailyCount(keyEntry.id);

      try {
        const rawText =
          provider === 'gemini'
            ? await this._callGemini({
                apiKey: keyEntry.apiKey,
                model,
                systemPrompt,
                messages,
                jsonMode: true,
              })
            : await this._callGroq({
                apiKey: keyEntry.apiKey,
                model,
                systemPrompt,
                messages,
                jsonMode: true,
              });

        const parsed = parseLLMJson(rawText);
        return {
          ok: parsed.ok,
          data: parsed.data,
          rawText,
          parseError: parsed.error || null,
          keyUsed: { ...keyEntry },
          providerUsed: provider,
          modelUsed: model,
        };
      } catch (err) {
        const isLimit = Boolean(err?.isLimit);
        attempts.push({
          keyId: keyEntry.id,
          provider,
          label: keyEntry.label,
          status: err?.status || 0,
          isLimit,
          message: err?.message || 'Request failed',
        });

        if (isLimit) {
          const scope = err.limitScope === 'daily' ? 'daily' : 'minute';
          const retryMs =
            err.retryAfterMs || (scope === 'daily' ? DEFAULT_DAILY_COOLDOWN_MS : DEFAULT_MINUTE_COOLDOWN_MS);

          this._markKeyCooldown(keyEntry.id, retryMs, scope, err.message);

          if (!this.state.autoFailover) {
            throw new AllKeysExhaustedError({
              nextAvailableAt: this.nowFn() + retryMs,
              hasMinuteLimit: scope === 'minute',
              hasDailyLimit: scope === 'daily',
              attempts,
            });
          }

          const nextKey = queue[i + 1];
          if (nextKey) {
            if (typeof onFailover === 'function') {
              const fromName = PROVIDER_META[provider].name;
              const toName = PROVIDER_META[nextKey.provider].name;
              const toastMessage =
                provider !== nextKey.provider
                  ? `${fromName} limit reached — switched to ${toName} automatically`
                  : `${keyEntry.label} limit reached — switched to ${nextKey.label}`;
              onFailover({
                fromKey: { ...keyEntry },
                toKey: { ...nextKey },
                reason: scope,
                message: toastMessage,
              });
            }
            continue;
          }

          // All keys in the pool are now exhausted
          const updatedPool = this.getCandidatePool();
          const allCooling = updatedPool.coolingDown;
          throw new AllKeysExhaustedError({
            nextAvailableAt: allCooling.length > 0 ? allCooling[0].cooldownUntil : this.nowFn() + retryMs,
            hasMinuteLimit: allCooling.some((k) => k.cooldownScope !== 'daily'),
            hasDailyLimit: allCooling.some((k) => k.cooldownScope === 'daily'),
            attempts,
          });
        }

        // Non-quota error (e.g., invalid API key, network error, bad model name).
        // If autoFailover is enabled and there is another key available, also try falling back
        // on 401/403/5xx server errors so transient provider outages don't break the conversation.
        lastNonLimitError = err;
        const status = err?.status || 0;
        const canFallbackOnFailure =
          this.state.autoFailover &&
          i + 1 < queue.length &&
          (status === 500 || status === 502 || status === 503 || status === 504);

        if (canFallbackOnFailure) {
          const nextKey = queue[i + 1];
          if (typeof onFailover === 'function') {
            const fromName = PROVIDER_META[provider].name;
            const toName = PROVIDER_META[nextKey.provider].name;
            onFailover({
              fromKey: { ...keyEntry },
              toKey: { ...nextKey },
              reason: 'server_error',
              message: `${fromName} temporarily unavailable — switched to ${toName}`,
            });
          }
          continue;
        }

        throw err;
      }
    }

    throw lastNonLimitError || new Error('Unable to complete request.');
  }
}
