'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createRequire } = require('node:module');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const aiConfig = require('../config/ai');

const loadWithStubs = (relativePath, stubs) => {
  const filename = path.resolve(__dirname, relativePath);
  const localRequire = createRequire(filename);
  const module = { exports: {} };
  const requireStub = (name) => Object.hasOwn(stubs, name) ? stubs[name] : localRequire(name);
  const load = vm.runInNewContext(
    `(function(require, module, exports) {\n${readFileSync(filename, 'utf8')}\n})`,
    { console, process, setTimeout, clearTimeout },
    { filename }
  );
  load(requireStub, module, module.exports);
  return module.exports;
};

const createGeminiFixture = () => {
  const requests = [];
  const client = {
    models: {
      async *list() {
        yield {
          name: 'models/gemini-3.5-flash-lite',
          supportedActions: ['generateContent'],
        };
      },
      async generateContent({ model, contents }) {
        requests.push({ model, contents });
        return { text: 'Coach response' };
      },
    },
  };

  const service = loadWithStubs('../services/gemini.service.js', {
    '../config/ai': {
      PRIMARY_MODEL: aiConfig.PRIMARY_MODEL,
      FALLBACK_MODELS: aiConfig.FALLBACK_MODELS,
      API_VERSION: aiConfig.API_VERSION,
      getAIClient: () => client,
      // Simulate a stale deployment override. Model discovery must reject it.
      getModelsToTry: () => ['gemini-1.5-flash', aiConfig.PRIMARY_MODEL, ...aiConfig.FALLBACK_MODELS],
    },
  });

  return { service, requests };
};

test('Gemini generation selects an available model instead of a stale configured model', async () => {
  const { service, requests } = createGeminiFixture();

  const result = await service.generateGeminiText({ contents: 'fixture prompt' });

  assert.equal(result.model, 'gemini-3.5-flash-lite');
  assert.equal(requests[0].model, 'gemini-3.5-flash-lite');
  assert.equal(result.text, 'Coach response');
});

test('AI Coach chat uses the LMS actual-hours property in its context', async () => {
  const { service, requests } = createGeminiFixture();

  await service.chatWithGemini(
    [{ subject: 'Mathematics', duration: 60, date: '2026-11-03' }],
    'Fixture Student',
    'What should I study next?',
    [{ _id: 'subject-1', name: 'Mathematics' }],
    [{ _id: 'chapter-1', subjectId: 'subject-1', name: 'Algebra', completed: false, estimatedTime: 2, actualTime: 1 }],
    {},
    []
  );

  const prompt = JSON.stringify(requests[0].contents);
  assert.match(prompt, /Mathematics \(0\/1 chapters, 1h\)/);
  assert.doesNotMatch(prompt, /undefinedh/);
});

test('Gemini generation prefers PRIMARY_MODEL over unrelated listed models when override is unavailable', async () => {
  const requests = [];
  const client = {
    models: {
      async *list() {
        yield { name: 'models/gemini-unrelated', supportedActions: ['generateContent'] };
        yield { name: 'models/gemini-3.5-flash-lite', supportedActions: ['generateContent'] };
      },
      async generateContent({ model }) {
        requests.push(model);
        return { text: 'OK' };
      },
    },
  };

  const service = loadWithStubs('../services/gemini.service.js', {
    '../config/ai': {
      PRIMARY_MODEL: aiConfig.PRIMARY_MODEL,
      FALLBACK_MODELS: aiConfig.FALLBACK_MODELS,
      API_VERSION: aiConfig.API_VERSION,
      getAIClient: () => client,
      getModelsToTry: () => ['gemini-stale-override', aiConfig.PRIMARY_MODEL, ...aiConfig.FALLBACK_MODELS],
    },
  });

  const result = await service.generateGeminiText({ contents: 'test' });
  assert.equal(result.model, 'gemini-3.5-flash-lite');
  assert.deepEqual(requests, ['gemini-3.5-flash-lite']);
});

test('Gemini 429 quota errors skip unavailable models and fail over immediately to next available fallback', async () => {
  const requests = [];
  const client = {
    models: {
      async *list() {
        yield { name: 'models/gemini-3.5-flash-lite', supportedActions: ['generateContent'] };
        yield { name: 'models/gemini-3.8-flash', supportedActions: ['generateContent'] };
      },
      async generateContent({ model }) {
        requests.push(model);
        if (model === 'gemini-3.5-flash-lite') {
          const err = new Error('RESOURCE_EXHAUSTED: 429 quota exceeded');
          err.status = 429;
          throw err;
        }
        return { text: 'Fallback OK' };
      },
    },
  };

  const service = loadWithStubs('../services/gemini.service.js', {
    '../config/ai': {
      PRIMARY_MODEL: aiConfig.PRIMARY_MODEL,
      FALLBACK_MODELS: aiConfig.FALLBACK_MODELS,
      API_VERSION: aiConfig.API_VERSION,
      getAIClient: () => client,
      getModelsToTry: () => ['gemini-stale-override', 'gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.8-flash'],
    },
  });

  const result = await service.generateGeminiText({ contents: 'test' });
  assert.equal(result.model, 'gemini-3.8-flash');
  assert.equal(result.text, 'Fallback OK');
  assert.deepEqual(requests, ['gemini-3.5-flash-lite', 'gemini-3.8-flash']);
});

test('Gemini generation falls back to static candidates when model discovery fails', async () => {
  const requests = [];
  const client = {
    models: {
      list() {
        throw new Error('Metadata discovery failed');
      },
      async generateContent({ model }) {
        requests.push(model);
        return { text: 'Static OK' };
      },
    },
  };

  const service = loadWithStubs('../services/gemini.service.js', {
    '../config/ai': {
      PRIMARY_MODEL: aiConfig.PRIMARY_MODEL,
      FALLBACK_MODELS: aiConfig.FALLBACK_MODELS,
      API_VERSION: aiConfig.API_VERSION,
      getAIClient: () => client,
      getModelsToTry: () => [aiConfig.PRIMARY_MODEL, ...aiConfig.FALLBACK_MODELS],
    },
  });

  const result = await service.generateGeminiText({ contents: 'test' });
  assert.equal(result.model, aiConfig.PRIMARY_MODEL);
  assert.deepEqual(requests, [aiConfig.PRIMARY_MODEL]);
});

test('Gemini normalizes invalid API key errors safely', async () => {
  const client = {
    models: {
      async *list() {
        yield { name: 'models/gemini-3.5-flash-lite', supportedActions: ['generateContent'] };
      },
      async generateContent() {
        throw new Error('API_KEY_INVALID: API key not valid.');
      },
    },
  };

  const service = loadWithStubs('../services/gemini.service.js', {
    '../config/ai': {
      PRIMARY_MODEL: aiConfig.PRIMARY_MODEL,
      FALLBACK_MODELS: aiConfig.FALLBACK_MODELS,
      API_VERSION: aiConfig.API_VERSION,
      getAIClient: () => client,
      getModelsToTry: () => [aiConfig.PRIMARY_MODEL],
    },
  });

  await assert.rejects(
    service.generateGeminiText({ contents: 'test' }),
    /Invalid Gemini API key/
  );
});
