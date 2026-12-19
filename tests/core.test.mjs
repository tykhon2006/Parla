import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AllKeysExhaustedError,
  ProviderManager,
  STORAGE_KEY_PROVIDERS,
  classifyRateLimitError,
  createMemoryStorage,
  parseLLMJson,
  parseRetryAfterMs,
} from '../providers.js';

import {
  MAX_USED_TOPICS,
  buildSlidingWindowMessages,
  loadTopicHistory,
  normalizeTopicResponse,
  normalizeTurnResponse,
  pickRandomSeedCategory,
  rankVoicesForLanguage,
  resetTopicHistory,
  saveUsedTopic,
  selectBestVoice,
} from '../topics.js';

test('parseLLMJson handles clean JSON, fenced JSON, stray prose, and malformed input', () => {
  const clean = parseLLMJson('{"reply":"Hallo!","hints":["Ja","Nein"]}');
  assert.equal(clean.ok, true);
  assert.equal(clean.data.reply, 'Hallo!');

  const fenced = parseLLMJson('Here is the JSON:\n```json\n{"topicTitle":"Bakery order","openingHints":["One croissant"]}\n```\nEnjoy!');
  assert.equal(fenced.ok, true);
  assert.equal(fenced.data.topicTitle, 'Bakery order');

  const proseWrapped = parseLLMJson('Sure! {"reply":"Say {hello} to him","translation":"Скажи привет"} Thanks.');
  assert.equal(proseWrapped.ok, true);
  assert.equal(proseWrapped.data.reply, 'Say {hello} to him');

  const malformed = parseLLMJson('Sorry I cannot output json right now.');
  assert.equal(malformed.ok, false);
  assert.equal(malformed.data, null);
});

test('classifyRateLimitError and parseRetryAfterMs detect minute vs daily limits and headers', () => {
  assert.deepEqual(classifyRateLimitError(429, 'RESOURCE_EXHAUSTED', 'RESOURCE_EXHAUSTED'), {
    isLimit: true,
    scope: 'minute',
  });
  assert.deepEqual(
    classifyRateLimitError(429, 'Rate limit reached for tokens per day (TPD)', 'rate_limit_exceeded'),
    { isLimit: true, scope: 'daily' }
  );
  assert.deepEqual(classifyRateLimitError(401, 'Invalid API key', 'UNAUTHENTICATED'), {
    isLimit: false,
    scope: null,
  });

  const retryFromHeader = parseRetryAfterMs({ 'retry-after': '45' }, '', 'minute', 1_000_000);
  assert.equal(retryFromHeader, 45_000);

  const retryFromBody = parseRetryAfterMs(null, 'Please retry in 32.5s.', 'minute', 1_000_000);
  assert.equal(retryFromBody, 32_500);
});

test('ProviderManager automatically fails over from Gemini 429 to Groq and re-enters after cooldown', async () => {
  const storage = createMemoryStorage();
  let currentTime = new Date(2026, 5, 10, 12, 0, 0).getTime();

  const calls = [];
  const fakeFetch = async (url) => {
    calls.push(url);
    if (url.includes('generativelanguage.googleapis.com')) {
      return {
        ok: false,
        status: 429,
        headers: new Headers({ 'retry-after': '30' }),
        text: async () =>
          JSON.stringify({
            error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded per minute' },
          }),
      };
    }
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      text: async () =>
        JSON.stringify({
          choices: [
            {
              message: {
                content: '{"reply":"Guten Tag!","translation":"Good day!","hints":["Hallo!"]}',
              },
            },
          ],
        }),
    };
  };

  const pm = new ProviderManager({
    storage,
    fetchImpl: fakeFetch,
    nowFn: () => currentTime,
  });

  pm.addKey({ provider: 'gemini', label: 'Gemini Main', apiKey: 'AIza-test-1111' });
  pm.addKey({ provider: 'groq', label: 'Groq Backup', apiKey: 'gsk-test-2222' });

  const failovers = [];
  const res = await pm.generateJSON({
    systemPrompt: 'Respond in JSON',
    messages: [{ role: 'user', content: 'Hi' }],
    onFailover: (info) => failovers.push(info),
  });

  assert.equal(res.ok, true);
  assert.equal(res.providerUsed, 'groq');
  assert.equal(res.data.reply, 'Guten Tag!');
  assert.equal(failovers.length, 1);
  assert.match(failovers[0].message, /Gemini limit reached.*switched to Groq/i);

  // Gemini key is now on cooldown for 30s
  let pool = pm.getCandidatePool();
  assert.equal(pool.available.length, 1);
  assert.equal(pool.available[0].provider, 'groq');
  assert.equal(pool.coolingDown.length, 1);
  assert.equal(pool.coolingDown[0].provider, 'gemini');

  // Advance clock by 35 seconds -> Gemini automatically re-enters rotation as primary
  currentTime += 35_000;
  pool = pm.getCandidatePool();
  assert.equal(pool.available.length, 2);
  assert.equal(pool.available[0].provider, 'gemini');
  assert.equal(pool.coolingDown.length, 0);

  // Verify daily counters incremented and reset on next calendar day
  assert.equal(pm.getState().keys[0].dailyCount, 1);
  assert.equal(pm.getState().keys[1].dailyCount, 1);

  currentTime = new Date(2026, 5, 11, 9, 0, 0).getTime();
  assert.equal(pm.getState().keys[0].dailyCount, 0);
  assert.equal(pm.getState().keys[1].dailyCount, 0);
});

test('ProviderManager throws AllKeysExhaustedError when all keys hit 429', async () => {
  const storage = createMemoryStorage();
  const fakeFetch = async () => ({
    ok: false,
    status: 429,
    headers: new Headers({ 'retry-after': '60' }),
    text: async () => JSON.stringify({ error: { message: 'Too many requests' } }),
  });

  const pm = new ProviderManager({ storage, fetchImpl: fakeFetch });
  pm.addKey({ provider: 'gemini', label: 'G1', apiKey: 'AIza-1' });
  pm.addKey({ provider: 'groq', label: 'Q1', apiKey: 'gsk-1' });

  await assert.rejects(
    () =>
      pm.generateJSON({
        systemPrompt: 'JSON',
        messages: [{ role: 'user', content: 'Hello' }],
      }),
    (err) => {
      assert.ok(err instanceof AllKeysExhaustedError);
      assert.equal(err.hasMinuteLimit, true);
      assert.ok(err.nextAvailableAt > Date.now());
      return true;
    }
  );
});

test('topics.js caps usedTopics at 80, tracks totalCompleted, and slices sliding window', () => {
  const storage = createMemoryStorage();

  for (let i = 1; i <= 95; i += 1) {
    saveUsedTopic(`Scenario #${i}`, 'travel', storage);
  }
  // Case-insensitive duplicate should not increment count
  saveUsedTopic('scenario #95', 'travel', storage);

  const hist = loadTopicHistory(storage);
  assert.equal(hist.titles.length, MAX_USED_TOPICS);
  assert.equal(hist.titles[0], 'Scenario #16');
  assert.equal(hist.titles[hist.titles.length - 1], 'Scenario #95');
  assert.equal(hist.totalCompleted, 95);

  const nextCat = pickRandomSeedCategory('travel, hotels, and airport logistics');
  assert.notEqual(nextCat, 'travel, hotels, and airport logistics');

  resetTopicHistory(storage);
  assert.equal(loadTopicHistory(storage).totalCompleted, 0);

  // Sliding window slicing
  const fullMsgs = Array.from({ length: 14 }, (_, i) => ({
    role: i % 2 === 0 ? 'assistant' : 'user',
    text: `Message ${i + 1}`,
  }));
  const win = buildSlidingWindowMessages(fullMsgs, 6);
  assert.equal(win.length, 6);
  assert.equal(win[0].content, 'Message 9');
  assert.equal(win[5].content, 'Message 14');

  // Graceful fallback on malformed turn / topic
  const fallbackTurn = normalizeTurnResponse({ ok: false, data: null, rawText: 'Plain text reply.' });
  assert.equal(fallbackTurn.reply, 'Plain text reply.');
  assert.equal(fallbackTurn.correction.hasError, false);

  const fallbackTopic = normalizeTopicResponse({ ok: false, data: null, rawText: 'Hallo!' }, 'shopping');
  assert.equal(fallbackTopic.openingReply, 'Hallo!');
});

test('parseLLMJson strips <think> reasoning blocks before parsing JSON', () => {
  const withThink = parseLLMJson(
    '<think>Let me craft a reply with {braces} inside reasoning.</think>\n{"reply":"Bonjour!","translation":"Привет!","hints":["Salut"]}'
  );
  assert.equal(withThink.ok, true);
  assert.equal(withThink.data.reply, 'Bonjour!');
});

test('ProviderManager auto-migrates deprecated stored models while preserving custom ones', () => {
  const storage = createMemoryStorage();
  storage.setItem(
    STORAGE_KEY_PROVIDERS,
    JSON.stringify({
      primaryProvider: 'gemini',
      models: {
        gemini: 'gemini-2.5-flash',
        groq: 'llama-3.3-70b-versatile',
      },
      autoFailover: true,
      keys: [],
    })
  );

  const pm = new ProviderManager({ storage });
  assert.equal(pm.getState().models.gemini, 'gemini-3.5-flash-lite');
  assert.equal(pm.getState().models.groq, 'openai/gpt-oss-120b');

  const persisted = JSON.parse(storage.getItem(STORAGE_KEY_PROVIDERS));
  assert.equal(persisted.models.gemini, 'gemini-3.5-flash-lite');
  assert.equal(persisted.models.groq, 'openai/gpt-oss-120b');

  // Custom non-deprecated models must remain untouched
  storage.setItem(
    STORAGE_KEY_PROVIDERS,
    JSON.stringify({
      primaryProvider: 'groq',
      models: {
        gemini: 'gemini-3.5-pro-custom',
        groq: 'qwen/qwen3.8-27b',
      },
      autoFailover: true,
      keys: [],
    })
  );
  const pmCustom = new ProviderManager({ storage });
  assert.equal(pmCustom.getState().models.gemini, 'gemini-3.5-pro-custom');
  assert.equal(pmCustom.getState().models.groq, 'qwen/qwen3.8-27b');
});

test('Gemini 3.5 strips models/ prefix, omits temperature, and ignores thought parts', async () => {
  const storage = createMemoryStorage();
  let capturedUrl = '';
  let capturedBody = null;

  const fakeFetch = async (url, init) => {
    capturedUrl = url;
    capturedBody = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      text: async () =>
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  { thought: true, text: 'Internal thinking text' },
                  { text: '{"reply":"Hola!","translation":"Привет!","hints":["Buenos días"]}' },
                ],
              },
            },
          ],
        }),
    };
  };

  const pm = new ProviderManager({ storage, fetchImpl: fakeFetch });
  pm.addKey({ provider: 'gemini', label: 'G1', apiKey: 'AIza-test' });
  pm.setModel('gemini', 'models/gemini-3.5-flash-lite');

  const res = await pm.generateJSON({
    systemPrompt: 'Respond in JSON',
    messages: [{ role: 'user', content: 'Hi' }],
  });

  assert.match(capturedUrl, /\/models\/gemini-3\.5-flash-lite:generateContent$/);
  assert.equal('temperature' in capturedBody.generationConfig, false);
  assert.equal(capturedBody.generationConfig.responseMimeType, 'application/json');
  assert.equal(res.ok, true);
  assert.equal(res.data.reply, 'Hola!');
});

test('Groq GPT-OSS sends low reasoning_effort and hidden reasoning_format', async () => {
  const storage = createMemoryStorage();
  let capturedBody = null;

  const fakeFetch = async (_url, init) => {
    capturedBody = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      text: async () =>
        JSON.stringify({
          choices: [
            {
              message: {
                content: '{"reply":"Ciao!","translation":"Привет!","hints":["Come stai?"]}',
              },
            },
          ],
        }),
    };
  };

  const pm = new ProviderManager({ storage, fetchImpl: fakeFetch });
  pm.setPrimaryProvider('groq');
  pm.addKey({ provider: 'groq', label: 'Q1', apiKey: 'gsk-test' });

  const res = await pm.generateJSON({
    systemPrompt: 'Respond in JSON',
    messages: [{ role: 'user', content: 'Hi' }],
  });

  assert.equal(capturedBody.model, 'openai/gpt-oss-120b');
  assert.equal(capturedBody.reasoning_effort, 'low');
  assert.equal(capturedBody.reasoning_format, 'hidden');
  assert.deepEqual(capturedBody.response_format, { type: 'json_object' });
  assert.equal(res.ok, true);
  assert.equal(res.data.reply, 'Ciao!');
});

test('rankVoicesForLanguage and selectBestVoice prioritize neural and cloud voices', () => {
  const voices = [
    { name: 'Microsoft David Desktop', lang: 'en-US', voiceURI: 'david', localService: true },
    { name: 'eSpeak English', lang: 'en-US', voiceURI: 'espeak-en', localService: true },
    { name: 'Daniel (Basic)', lang: 'en-GB', voiceURI: 'daniel-gb', localService: true },
    { name: 'Samantha (Enhanced)', lang: 'en_US', voiceURI: 'samantha-enh', localService: true },
    { name: 'Google US English', lang: 'en-US', voiceURI: 'google-us', localService: false },
    { name: 'Microsoft Aria Online (Natural) - English (United States)', lang: 'en-US', voiceURI: 'aria-natural', localService: false },
    { name: 'Microsoft Katja Online (Natural) - German', lang: 'de-DE', voiceURI: 'katja-natural', localService: false },
  ];

  const ranked = rankVoicesForLanguage(voices, 'en-US');
  assert.equal(ranked.some((v) => v.voiceURI === 'katja-natural'), false);
  assert.equal(ranked[0].voiceURI, 'aria-natural');
  assert.equal(ranked[ranked.length - 1].voiceURI, 'espeak-en');

  // Google US English and Enhanced Apple voice both beat legacy Microsoft David Desktop
  const idxGoogle = ranked.findIndex((v) => v.voiceURI === 'google-us');
  const idxEnhanced = ranked.findIndex((v) => v.voiceURI === 'samantha-enh');
  const idxDavid = ranked.findIndex((v) => v.voiceURI === 'david');
  assert.ok(idxGoogle < idxDavid);
  assert.ok(idxEnhanced < idxDavid);

  // Explicit preferred voice overrides auto-ranking
  assert.equal(selectBestVoice(voices, 'en-US', 'daniel-gb').voiceURI, 'daniel-gb');
  // Unknown preferred voice falls back cleanly to top-ranked voice
  assert.equal(selectBestVoice(voices, 'en-US', 'missing-voice').voiceURI, 'aria-natural');
  assert.equal(selectBestVoice(voices, 'en-US', '').voiceURI, 'aria-natural');

  // Exact locale ranks ahead of other regional variant with equal quality
  const equalQuality = [
    { name: 'Alex', lang: 'en-GB', voiceURI: 'alex-gb', localService: true },
    { name: 'Alex', lang: 'en-US', voiceURI: 'alex-us', localService: true },
  ];
  assert.equal(selectBestVoice(equalQuality, 'en-US').voiceURI, 'alex-us');
});
