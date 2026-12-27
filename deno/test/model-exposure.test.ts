import { Hono } from 'hono';
import { getAllModels, getModelById, mapModelName } from '../src/config/models.ts';
import modelsRouter from '../src/routes/models.ts';

function assertEquals<T>(actual: T, expected: T) {
  if (actual !== expected) {
    throw new Error(`assert failed: expected ${String(expected)}, actual ${String(actual)}`);
  }
}

function assertExists(value: unknown) {
  if (value === undefined || value === null) {
    throw new Error('assert failed: expected value to exist');
  }
}

function assertArray(value: unknown): asserts value is unknown[] {
  if (!Array.isArray(value)) {
    throw new Error('assert failed: expected array');
  }
}

async function withEnv(
  vars: Record<string, string | undefined>,
  fn: () => Promise<void>,
) {
  const previous = new Map<string, string | undefined>();

  for (const [key, value] of Object.entries(vars)) {
    previous.set(key, Deno.env.get(key));
    if (value === undefined) {
      Deno.env.delete(key);
    } else {
      Deno.env.set(key, value);
    }
  }

  try {
    await fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) {
        Deno.env.delete(key);
      } else {
        Deno.env.set(key, value);
      }
    }
  }
}

function idsFromOpenAIModelList(body: { data?: Array<{ id?: string }> }): string[] {
  return (body.data || []).map((model) => model.id || '');
}

function idsFromGeminiModelList(body: { models?: Array<{ name?: string }> }): string[] {
  return (body.models || []).map((model) => (model.name || '').replace(/^models\//, ''));
}

function siderStreamResponse(model: string): Response {
  const messageStart = {
    code: 0,
    msg: 'ok',
    data: {
      type: 'message_start',
      model,
      message_start: {
        cid: 'cid_model_exposure',
        user_message_id: 'user_model_exposure',
        assistant_message_id: 'assistant_model_exposure',
      },
    },
  };
  const text = {
    code: 0,
    msg: 'ok',
    data: { type: 'text', model, text: 'OK' },
  };

  return new Response(
    `data: ${JSON.stringify(messageStart)}\n\ndata: ${JSON.stringify(text)}\n\ndata: [DONE]\n\n`,
    {
      status: 200,
      headers: { 'content-type': 'text/event-stream; charset=utf-8' },
    },
  );
}

Deno.test('model catalog exposes all upstream models for Anthropic/OpenAI discovery', async () => {
  const models = getAllModels();
  const ids = models.map((model) => model.id);

  assertEquals(models.length, 119);
  for (
    const id of [
      'claude-sonnet-4.6',
      'gpt-5.5-think',
      'gpt-6.1-sol',
      'gpt-6.1-terra',
      'gpt-6.2-sol',
      'gpt-6.2-astra',
      'gpt-6.3-astra',
      'gemini-2.5-flash',
      'qwen3-max',
      'qwen3-max-think',
      'deepseek-chat',
      'claude-fable-5',
      'gpt-5.4',
      'gpt-5.3',
      'claude-fable-5-think',
      'claude-fable-5.2',
      'gpt-6-sol-think',
      'claude-fable-5.1',
      'claude-opus-5.5',
      'claude-opus-5.6',
      'claude-sonnet-5.5',
      'claude-sonnet-5.6',
      'claude-haiku-5.5',
      'gemini-4-argon',
      'gemini-4-argon-think',
      'gemini-4-hydrogen',
      'gemini-4-neon',
      'gemini-3.5-flash',
      'gemini-3.8-flash',
      'gemini-3.5-flash-lite-think',
      'deepseek-v4-flash',
      'deepseek-v4-pro-think',
      'deepseek-v3.2-think',
      'grok-4',
      'glm-5',
      'glm-5.3-flash',
      'qwen3.8-max',
      'kimi-k3',
      'llama-3.1-405b',
      'sider',
    ]
  ) {
    assertEquals(ids.includes(id), true);
    assertExists(getModelById(id));
    assertEquals(mapModelName(id), id);
  }

  for (
    const id of [
      'claude-3-7-sonnet',
      'claude-3-sonnet',
      'claude-sonnet',
      'claude-opus-4.5',
      'claude-opus-4.5-think',
      'claude-opus-4.6',
      'claude-opus-4.6-think',
      'gpt-6-astra-think',
      'gemini-3.7-flash',
      'gemini-3.7-flash-think',
      'deepseek-flash',
      'deepseek-v4.1-flash',
      'gpt-5-think',
      'gpt-3.5',
      'gemini-2.0-pro',
      'gemini-1.5-pro',
      'llama-3.3-70b',
      'llama-3',
      'claude-instant',
      'claude2',
      'gemini-pro',
      'deepseek-v4-flash-vision-exp',
    ]
  ) {
    assertEquals(ids.includes(id), false);
    assertEquals(getModelById(id), undefined);
  }

  assertEquals(mapModelName('gpt-5.5-think'), 'gpt-5.5-think');
  assertEquals(mapModelName('gemini-3.5-flash'), 'gemini-3.5-flash');
  assertEquals(mapModelName('claude-opus-4.5'), 'claude-opus-5.5');
  assertEquals(mapModelName('claude-sonnet-future'), 'claude-sonnet-5.5');
  assertEquals(mapModelName('claude-haiku-future'), 'claude-haiku-5.5');

  const app = new Hono();
  app.route('/v1/models', modelsRouter);

  const listResponse = await app.request('/v1/models');
  assertEquals(listResponse.status, 200);
  const list = await listResponse.json() as { data?: Array<{ id?: string }> };
  const listIds = idsFromOpenAIModelList(list);
  assertEquals(listIds.length, 119);
  assertEquals(listIds.includes('gpt-5.5-think'), true);
  assertEquals(listIds.includes('gemini-3.5-flash'), true);

  const detailResponse = await app.request('/v1/models/gpt-5.5-think');
  assertEquals(detailResponse.status, 200);
  const detail = await detailResponse.json() as { id?: string; siderModel?: string };
  assertEquals(detail.id, 'gpt-5.5-think');
  assertEquals(detail.siderModel, 'gpt-5.5-think');

  for (
    const id of [
      'gpt-6.2-sol',
      'gpt-6.2-astra',
      'gpt-6.3-astra',
      'gemini-2.5-flash',
      'qwen3-max',
      'qwen3-max-think',
      'deepseek-chat',
      'claude-fable-5',
      'gpt-5.4',
      'gpt-5.3',
      'claude-fable-5-think',
      'claude-fable-5.2',
      'claude-opus-5.6',
      'claude-sonnet-5.6',
      'gemini-4-hydrogen',
      'gemini-4-neon',
    ]
  ) {
    assertEquals(listIds.includes(id), true);
    const response = await app.request(`/v1/models/${id}`);
    assertEquals(response.status, 200);
    assertEquals((await response.json()).siderModel, id);
    assertEquals(mapModelName(`${id.toUpperCase()}[1M]`), id);
  }

  const removedResponse = await app.request('/v1/models/claude-opus-4.6');
  assertEquals(removedResponse.status, 404);

  const rejectedResponse = await app.request('/v1/models/deepseek-v4.1-flash');
  assertEquals(rejectedResponse.status, 404);
});

Deno.test('Claude Code上下文窗口标签不影响严格模型查找与映射', () => {
  for (const decorated of ['claude-sonnet-5.5[1m]', 'CLAUDE-SONNET-5.5[200K]']) {
    const found = getModelById(decorated);
    assertExists(found);
    assertEquals(found?.siderModel, 'claude-sonnet-5.5');
    assertEquals(mapModelName(decorated), 'claude-sonnet-5.5');
  }
  assertEquals(getModelById('claude-sonnet-5.5[beta]'), undefined);
});

Deno.test('cc-switch普通HTTP及SSE：1M标签和beta头不进入Sider请求', async () => {
  const original = globalThis.fetch;
  let count = 0;
  try {
    await withEnv({
      AUTH_TOKEN: 'window-route-token',
      SIDER_AUTH_TOKEN: 'sider-token',
      SIDER_CONTROLLER: 'false',
      DEFAULT_BACKEND: 'sider',
      PREFER_SIDER_FOR_CHAT: 'true',
      DEEPSEEK_API_KEY: undefined,
      SIDER_STRATEGY: 'conservative',
    }, async () => {
      globalThis.fetch = ((_url, init) => {
        count++;
        const body = JSON.parse(String(init?.body));
        assertEquals(body.model, 'claude-sonnet-5.5');
        assertEquals(new Headers(init?.headers).has('anthropic-beta'), false);
        return Promise.resolve(siderStreamResponse(body.model));
      }) as typeof fetch;
      const routes = await import(`../src/routes/messages-hybrid.ts?window=${crypto.randomUUID()}`);
      const app = new Hono();
      app.route('/v1/messages', routes.hybridMessagesRouter);
      for (const stream of [false, true]) {
        const model = stream ? 'claude-sonnet-5.5[1M]' : 'claude-sonnet-5.5[1m]';
        const response = await app.request('/v1/messages?beta=true', {
          method: 'POST',
          headers: {
            'x-api-key': 'window-route-token',
            'content-type': 'application/json',
            'anthropic-beta': 'context-1m-2025-08-07,prompt-caching-2024-07-31',
          },
          body: JSON.stringify({
            model,
            stream,
            max_tokens: 128,
            messages: [{ role: 'user', content: '只回答OK-' + crypto.randomUUID() }],
          }),
        });
        assertEquals(response.status, 200);
        if (stream) {
          const raw = await response.text();
          const events = raw.split(/\r?\n/).filter((line) => line.startsWith('data: '))
            .map((line) => JSON.parse(line.slice(6)));
          assertEquals(events.find((e) => e.type === 'message_start')?.message.model, model);
          assertEquals(events.at(-1)?.type, 'message_stop');
          assertEquals(events.some((e) => e.type === 'error'), false);
        } else {
          assertEquals((await response.json()).model, model);
        }
      }
      assertEquals(count, 2);
    });
  } finally {
    globalThis.fetch = original;
  }
});

Deno.test('Gemini model discovery exposes every upstream model', async () => {
  await withEnv({
    AUTH_TOKEN: 'test-token-12345',
    SIDER_AUTH_TOKEN: 'sider-token',
    DEEPSEEK_API_KEY: undefined,
  }, async () => {
    const protocolModule = await import(`../src/routes/protocols.ts?test=${crypto.randomUUID()}`);
    const app = new Hono();
    app.route('/', protocolModule.default);

    const listResponse = await app.request('/v1beta/models');
    assertEquals(listResponse.status, 200);
    const list = await listResponse.json() as { models?: Array<{ name?: string }> };
    const ids = idsFromGeminiModelList(list);
    assertEquals(ids.length, 119);
    assertEquals(ids.includes('gpt-5.5-think'), true);
    assertEquals(ids.includes('gemini-3.5-flash'), true);

    for (
      const id of [
        'gpt-6.2-sol',
        'gpt-6.2-astra',
        'gpt-6.3-astra',
        'gemini-2.5-flash',
        'qwen3-max',
        'qwen3-max-think',
        'deepseek-chat',
        'claude-fable-5',
        'gpt-5.4',
        'gpt-5.3',
        'claude-fable-5-think',
        'claude-fable-5.2',
        'claude-opus-5.6',
        'claude-sonnet-5.6',
        'gemini-4-hydrogen',
        'gemini-4-neon',
      ]
    ) {
      assertEquals(ids.includes(id), true);
      const response = await app.request(`/v1beta/models/${id}`);
      assertEquals(response.status, 200);
      assertEquals((await response.json()).name, `models/${id}`);
    }

    const detailResponse = await app.request('/v1beta/models/gpt-5.5-think');
    assertEquals(detailResponse.status, 200);
    const detail = await detailResponse.json() as {
      name?: string;
      supportedGenerationMethods?: unknown;
    };
    assertEquals(detail.name, 'models/gpt-5.5-think');
    assertArray(detail.supportedGenerationMethods);
    assertEquals(detail.supportedGenerationMethods.includes('generateContent'), true);
    assertEquals(detail.supportedGenerationMethods.includes('streamGenerateContent'), true);
  });
});

Deno.test('non-Claude upstream models work through Anthropic, OpenAI, Responses and Gemini', async () => {
  const originalFetch = globalThis.fetch;
  const upstreamModels: string[] = [];

  try {
    await withEnv({
      AUTH_TOKEN: 'test-token-12345',
      SIDER_AUTH_TOKEN: 'sider-token',
      DEFAULT_BACKEND: 'sider',
      PREFER_SIDER_FOR_CHAT: 'true',
      DEEPSEEK_API_KEY: undefined,
    }, async () => {
      globalThis.fetch = ((_input: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(init?.body as string) as { model?: string };
        upstreamModels.push(body.model || '');
        return Promise.resolve(siderStreamResponse(body.model || 'unknown'));
      }) as typeof fetch;

      const messagesModule = await import(
        `../src/routes/messages-hybrid.ts?test=${crypto.randomUUID()}`
      );
      const protocolModule = await import(`../src/routes/protocols.ts?test=${crypto.randomUUID()}`);
      const app = new Hono();
      app.route('/v1/messages', messagesModule.hybridMessagesRouter);
      app.route('/', protocolModule.default);

      const authHeaders = {
        authorization: 'Bearer test-token-12345',
        'content-type': 'application/json',
      };

      const anthropicResponse = await app.request('/v1/messages?beta=true', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          model: 'gpt-5.5-think',
          messages: [{ role: 'user', content: 'hello' }],
          max_tokens: 16,
        }),
      });
      assertEquals(anthropicResponse.status, 200);
      const anthropic = await anthropicResponse.json() as { model?: string };
      assertEquals(anthropic.model, 'gpt-5.5-think');

      const chatResponse = await app.request('/v1/chat/completions', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          model: 'gemini-3.5-flash',
          messages: [{ role: 'user', content: 'hello' }],
          max_tokens: 16,
        }),
      });
      assertEquals(chatResponse.status, 200);
      const chat = await chatResponse.json() as { model?: string; choices?: unknown };
      assertEquals(chat.model, 'gemini-3.5-flash');
      assertExists(chat.choices);

      const responsesResponse = await app.request('/v1/responses', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          model: 'deepseek-v4-pro-think',
          input: 'hello',
          max_output_tokens: 16,
        }),
      });
      assertEquals(responsesResponse.status, 200);
      const responses = await responsesResponse.json() as { model?: string; output?: unknown };
      assertEquals(responses.model, 'deepseek-v4-pro-think');
      assertExists(responses.output);

      const geminiResponse = await app.request('/v1beta/models/grok-4:generateContent', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
          generationConfig: { maxOutputTokens: 16 },
        }),
      });
      assertEquals(geminiResponse.status, 200);
      const gemini = await geminiResponse.json() as { candidates?: unknown };
      assertExists(gemini.candidates);

      assertEquals(upstreamModels.length, 4);
      assertEquals(upstreamModels[0], 'gpt-5.5-think');
      assertEquals(upstreamModels[1], 'gemini-3.5-flash');
      assertEquals(upstreamModels[2], 'deepseek-v4-pro-think');
      assertEquals(upstreamModels[3], 'grok-4');
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test('新模型的JSON和SSE请求保持模型名称并直达Sider', async () => {
  const originalFetch = globalThis.fetch;
  let expectedModel = '';
  let calls = 0;
  try {
    await withEnv({
      AUTH_TOKEN: 'new-model-test-token',
      SIDER_AUTH_TOKEN: 'sider-token',
      SIDER_CONTROLLER: 'false',
      SIDER_STRATEGY: 'conservative',
      DEFAULT_BACKEND: 'sider',
      AUTO_FALLBACK: 'false',
      PREFER_SIDER_FOR_CHAT: 'true',
      DEEPSEEK_API_KEY: undefined,
    }, async () => {
      globalThis.fetch = ((_input, init) => {
        calls++;
        const body = JSON.parse(String(init?.body));
        assertEquals(body.model, expectedModel);
        return Promise.resolve(siderStreamResponse(body.model));
      }) as typeof fetch;
      const routes = await import(`../src/routes/messages-hybrid.ts?new=${crypto.randomUUID()}`);
      const app = new Hono();
      app.route('/v1/messages', routes.hybridMessagesRouter);
      for (
        const id of [
          'gpt-6.2-sol',
          'gpt-6.2-astra',
          'gpt-6.3-astra',
          'gemini-2.5-flash',
          'qwen3-max',
          'qwen3-max-think',
          'deepseek-chat',
          'claude-fable-5',
          'gpt-5.4',
          'gpt-5.3',
          'claude-fable-5-think',
          'claude-fable-5.2',
          'claude-opus-5.6',
          'claude-sonnet-5.6',
          'gemini-4-hydrogen',
          'gemini-4-neon',
        ]
      ) {
        expectedModel = id;
        for (const stream of [false, true]) {
          const model = stream ? `${id}[1m]` : id;
          const response = await app.request('/v1/messages', {
            method: 'POST',
            headers: { 'x-api-key': 'new-model-test-token', 'content-type': 'application/json' },
            body: JSON.stringify({
              model,
              stream,
              max_tokens: 32,
              messages: [{ role: 'user', content: crypto.randomUUID() }],
            }),
          });
          assertEquals(response.status, 200);
          if (stream) {
            const events = (await response.text()).split(/\r?\n/)
              .filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6)));
            assertEquals(events.find((e) => e.type === 'message_start')?.message.model, model);
            assertEquals(events.some((e) => e.type === 'error'), false);
            assertEquals(events.find((e) => e.type === 'content_block_delta')?.delta.text, 'OK');
            assertEquals(events.at(-1)?.type, 'message_stop');
          } else {
            const body = await response.json();
            assertEquals(body.model, model);
            assertEquals(body.content[0].text, 'OK');
          }
        }
      }
      assertEquals(calls, 32);
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test('明确拒绝的模型不出现在目录中且双协议详情返回404', async () => {
  await withEnv({
    AUTH_TOKEN: 'catalog-cleanup-token',
    SIDER_AUTH_TOKEN: 'sider-token',
    DEEPSEEK_API_KEY: undefined,
  }, async () => {
    const protocols = await import(`../src/routes/protocols.ts?cleanup=${crypto.randomUUID()}`);
    const app = new Hono();
    app.route('/v1/models', modelsRouter);
    app.route('/', protocols.default);
    const openAIIds = idsFromOpenAIModelList(await (await app.request('/v1/models')).json());
    const geminiIds = idsFromGeminiModelList(await (await app.request('/v1beta/models')).json());
    for (
      const id of [
        'gpt-5-think',
        'gpt-3.5',
        'gemini-2.0-pro',
        'gemini-1.5-pro',
        'llama-3.3-70b',
        'llama-3',
        'claude-opus-4.5',
        'claude-opus-4.5-think',
        'claude-instant',
        'claude2',
        'claude-3-sonnet',
        'gemini-pro',
        'deepseek-v4-flash-vision-exp',
      ]
    ) {
      assertEquals(openAIIds.includes(id), false);
      assertEquals(geminiIds.includes(id), false);
      assertEquals((await app.request(`/v1/models/${id}`)).status, 404);
      assertEquals((await app.request(`/v1beta/models/${id}`)).status, 404);
    }
  });
});
