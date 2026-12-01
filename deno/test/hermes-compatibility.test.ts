import type { Hono } from 'hono';
import type { SiderRequest } from '../src/types/index.ts';
import { openAIChatToAnthropic } from '../src/utils/protocol-adapters.ts';

function equal(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`期望${JSON.stringify(expected)}，实际${JSON.stringify(actual)}`);
  }
}
function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}
const model = 'gpt-6.1-terra';
const tool = {
  type: 'function',
  function: {
    name: 'terminal', description: '执行合成测试命令',
    parameters: {
      type: 'object', properties: { command: { type: 'string' } },
      required: ['command'], additionalProperties: false,
    },
  },
};
const messages = () => [{ role: 'user' as const, content: '合成任务' + crypto.randomUUID() }];

Deno.test('Hermes：工具结果保持结构化配对及原文', () => {
  const request = openAIChatToAnthropic({
    model, messages: [
      { role: 'user', content: '测试' },
      { role: 'assistant', tool_calls: [
        { id: 'call-a', function: { name: 'terminal', arguments: '{"command":"a"}' } },
        { id: 'call-b', function: { name: 'terminal', arguments: '{"command":"b"}' } },
      ] },
      { role: 'tool', tool_call_id: 'call-a', content: ' 甲\n' },
      { role: 'tool', tool_call_id: 'call-b', content: '乙' },
    ],
  });
  equal(request.messages.slice(2).flatMap<unknown>(message => message.content), [
    { type: 'tool_result', tool_use_id: 'call-a', content: ' 甲\n' },
    { type: 'tool_result', tool_use_id: 'call-b', content: '乙' },
  ]);
});

Deno.test('Hermes：保留完整schema和禁止工具语义', () => {
  const schema = {
    ...tool.function.parameters,
    properties: { command: { $ref: '#/$defs/command' } },
    $defs: { command: { type: 'string', minLength: 1 } },
    allOf: [{ required: ['command'] }],
  };
  const request = openAIChatToAnthropic({
    model, messages: messages(), tool_choice: 'none',
    tools: [{ ...tool, function: { ...tool.function, parameters: schema } }],
  });
  equal(request.tools?.[0]?.input_schema, schema);
  equal(request.tool_choice, { type: 'none' });
});

Deno.test('Hermes：无效工具JSON及缺失结果ID明确拒绝', () => {
  for (const message of [
    { role: 'assistant' as const, tool_calls: [
      { id: 'bad', function: { name: 'terminal', arguments: '{bad' } },
    ] },
    { role: 'tool' as const, content: '缺少调用ID' },
  ]) {
    let rejected = false;
    try { openAIChatToAnthropic({ model, messages: [...messages(), message] as never }); }
    catch { rejected = true; }
    check(rejected, '无效工具历史不应被静默修补');
  }
});

function upstream(body: SiderRequest, text: string, parent: string) {
  return new Response([
    { code: 0, data: { type: 'message_start', model: body.model,
      message_start: { cid: body.cid || 'hermes-cid', user_message_id: 'u',
        assistant_message_id: parent } } },
    { code: 0, data: { type: 'text', model: body.model, text } },
  ].map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });
}
async function fixture(
  mock: (body: SiderRequest, index: number) => Response,
  run: (router: Hono, client: string) => Promise<void>,
) {
  const env: Record<string, string> = {
    SIDER_AUTH_TOKEN: 'hermes-fixture-' + crypto.randomUUID(),
    SIDER_CONTROLLER: 'true', SIDER_CONTROLLER_STREAMING: 'true',
    SIDER_CONTROLLER_STORAGE: 'memory', SIDER_CONTROLLER_MAX_INPUT_CHARS: '6000',
    SIDER_CONTROLLER_PACE_MIN_MS: '0', SIDER_CONTROLLER_PACE_MS: '0',
    SIDER_TOTAL_TIMEOUT_MS: '20000', DENO_DEPLOYMENT_ID: '', STATS_KV: '',
    AUTH_TOKEN: 'hermes-client-' + crypto.randomUUID(), DEEPSEEK_API_KEY: '',
  };
  for (let i = 1; i <= 8; i++) env['SIDER_AUTH_TOKEN_' + i] = '';
  const previous = new Map(Object.keys(env).map(key => [key, Deno.env.get(key)]));
  for (const [key, value] of Object.entries(env)) Deno.env.set(key, value);
  const originalFetch = globalThis.fetch;
  const logs = { log: console.log, info: console.info, warn: console.warn, error: console.error };
  for (const key of Object.keys(logs) as (keyof typeof logs)[]) console[key] = () => {};
  let calls = 0;
  globalThis.fetch = ((_url, init) => {
    check(String(_url).startsWith('https://sider.ai/'), '测试不能访问其他后端');
    const body = JSON.parse(String(init?.body)) as SiderRequest;
    equal(body.model, model);
    return Promise.resolve(mock(body, ++calls));
  }) as typeof fetch;
  try {
    const { default: router } = await import('../src/routes/protocols.ts');
    await run(router, env.AUTH_TOKEN!);
  } finally {
    globalThis.fetch = originalFetch;
    Object.assign(console, logs);
    for (const [key, value] of previous) {
      if (value === undefined) Deno.env.delete(key); else Deno.env.set(key, value);
    }
  }
}
function send(router: Hono, client: string, body: unknown) {
  return router.request('/v1/chat/completions', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': client },
    body: JSON.stringify(body),
  });
}
function events(raw: string): Record<string, any>[] {
  return raw.split(/\r?\n/).filter(line => line.startsWith('data:') && !line.includes('[DONE]'))
    .map(line => JSON.parse(line.slice(5)));
}

Deno.test('Hermes：流式工具参数与usage可完整还原', async () => {
  const command = '显示中文😀与引号"';
  await fixture((body, index) => upstream(body,
    '[tool_use:terminal] id=remote input=' + JSON.stringify({ command }), 'p' + index),
  async (router, client) => {
    const response = await send(router, client, {
      model, messages: messages(), tools: [tool], stream: true,
      stream_options: { include_usage: true },
    });
    equal(response.status, 200);
    const chunks = events(await response.text());
    const calls = chunks.flatMap(chunk => chunk.choices?.[0]?.delta?.tool_calls ?? []);
    check(calls.length >= 2, '缺少工具开始或参数分片');
    equal(calls[0].function.name, 'terminal');
    check(calls[0].id, '缺少工具ID');
    equal(JSON.parse(calls.map(call => call.function?.arguments ?? '').join('')), { command });
    equal(chunks.find(chunk => chunk.choices?.[0]?.finish_reason)?.choices[0].finish_reason,
      'tool_calls');
    check(chunks.some(chunk => chunk.choices?.length === 0 && chunk.usage?.total_tokens > 0),
      '缺少末尾usage');
    equal(response.headers.get('x-backend-used'), 'sider');
  });
});

Deno.test('Hermes：JSON三轮工具循环保持同一cid、parent和工具ID', async () => {
  const history: Record<string, unknown>[] = messages();
  await fixture((body, index) => {
    if (index > 1) {
      equal(body.cid, 'hermes-cid');
      equal(body.parent_message_id, 'p' + (index - 1));
      check(body.multi_content[0]!.text.includes('tool_use_id=remote-' + (index - 1)),
        '工具结果没有映射回上游调用ID');
    }
    return upstream(body, index < 3
      ? '[tool_use:terminal] id=remote-' + index + ' input={"command":"step-' + index + '"}'
      : '合成任务完成', 'p' + index);
  }, async (router, client) => {
    for (let index = 1; index <= 3; index++) {
      const response = await send(router, client, { model, messages: history, tools: [tool] });
      equal(response.status, 200);
      const json = await response.json();
      const message = json.choices[0].message;
      if (index < 3) {
        equal(json.choices[0].finish_reason, 'tool_calls');
        history.push(message, { role: 'tool', tool_call_id: message.tool_calls[0].id,
          content: '步骤结果' + index });
      } else equal(message.content, '合成任务完成');
    }
  });
});

Deno.test('Hermes：tool_choice none在主控中不注入工具契约', async () => {
  await fixture((body, index) => {
    check(body.multi_content[0]!.text.includes('本轮没有可调用的工具'), '禁止工具语义丢失');
    return upstream(body, '普通回答', 'p' + index);
  }, async (router, client) => {
    const response = await send(router, client, {
      model, messages: messages(), tools: [tool], tool_choice: 'none',
    });
    equal(response.status, 200);
    equal((await response.json()).choices[0].finish_reason, 'stop');
  });
});

Deno.test('Hermes：部署JSON有足够时间时连续登记并在一次请求完成', async () => {
  let uploads = 0;
  await fixture((body, index) => {
    const match = body.multi_content[0]!.text.match(/^以下是当前任务上下文片段(\d+)\/(\d+)/);
    if (match) uploads++;
    return upstream(body, match ? '已记住' + match[1] + '/' + match[2] : '长上下文完成',
      'p' + index);
  }, async (router, client) => {
    Deno.env.set('DENO_DEPLOYMENT_ID', 'hermes-budget-fixture');
    const response = await send(router, client, {
      model, messages: [{ role: 'system', content: '完整合成历史。'.repeat(4000) }, ...messages()],
    });
    equal(response.status, 200);
    equal((await response.json()).choices[0].message.content, '长上下文完成');
    check(uploads >= 5, '未覆盖多片登记');
  });
});

Deno.test('Hermes：计数包含system与工具schema', async () => {
  await fixture(() => { throw new Error('计数不能调用上游'); }, async (_router, client) => {
    const { hybridMessagesRouter } = await import('../src/routes/messages-hybrid.ts');
    const body = { model, messages: messages() };
    const count = async (request: unknown) => {
      const response = await hybridMessagesRouter.request('/count_tokens', {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': client },
        body: JSON.stringify(request),
      });
      equal(response.status, 200);
      return (await response.json()).input_tokens;
    };
    const base = await count(body);
    const full = await count({ ...body, system: '重要系统约束。'.repeat(200), tools: [
      { name: 'terminal', input_schema: tool.function.parameters },
    ] });
    check(full > base + 100, 'system或工具未参与输入计数');
  });
});

Deno.test('Hermes：过期主凭证不遮蔽同账号有效凭证并保留主账号身份', async () => {
  await fixture(() => { throw new Error('账号选择不能调用上游'); }, async () => {
    const jwt = (expires: number) => 'e30.' +
      btoa(JSON.stringify({ user_id: 'hermes-fixture-user', exp: expires }))
        .replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '') + '.fixture';
    const expired = jwt(Math.floor(Date.now() / 1000) - 60);
    const valid = jwt(Math.floor(Date.now() / 1000) + 3600);
    Deno.env.set('SIDER_AUTH_TOKEN', expired);
    Deno.env.set('SIDER_AUTH_TOKEN_1', valid);
    const { getSiderAccounts, siderAccountId } = await import('../src/utils/sider-accounts.ts');
    const accounts = await getSiderAccounts();
    equal(accounts.length, 1);
    equal(accounts[0]?.token, valid);
    equal(accounts[0]?.primary, true);
    equal(accounts[0]?.id, await siderAccountId(expired));
  });
});

Deno.test('Hermes：多片登记后的执行请求保留首部规范且不拆开emoji', async () => {
  const marker = crypto.randomUUID();
  const system = marker + 'x'.repeat(499 - marker.length) + '😀\n' + '完整中文规范。'.repeat(5000);
  const bigTool = { ...tool, function: { ...tool.function,
    description: '工具说明。'.repeat(1500) } };
  let uploads = 0;
  await fixture((body, index) => {
    const text = body.multi_content[0]!.text;
    const match = text.match(/^以下是当前任务上下文片段(\d+)\/(\d+)/);
    if (match) uploads++;
    else {
      check(uploads > 6, '未覆盖超过六片的登记');
      check(text.includes(marker), '执行请求丢失首部规范提示');
      for (const character of text) {
        const point = character.codePointAt(0)!;
        check(point < 0xD800 || point > 0xDFFF, '首部提示拆开emoji');
      }
    }
    return upstream(body, match ? '已记住' + match[1] + '/' + match[2]
      : '[tool_use:terminal] id=remote input={"command":"read"}', 'p' + index);
  }, async (router, client) => {
    const response = await send(router, client, {
      model, messages: [{ role: 'system', content: system }, ...messages()], tools: [bigTool],
    });
    equal(response.status, 200);
    equal((await response.json()).choices[0].message.tool_calls[0].function.name, 'terminal');
  });
});

Deno.test('Hermes：大型工具契约复用时中等工具结果无需再次分片', async () => {
  const bigTool = { ...tool, function: { ...tool.function,
    description: '工具说明。'.repeat(1500) } };
  let uploads = 0, executions = 0;
  await fixture((body, index) => {
    const match = body.multi_content[0]!.text.match(/^以下是当前任务上下文片段(\d+)\/(\d+)/);
    if (match) {
      uploads++;
      return upstream(body, '已记住' + match[1] + '/' + match[2], 'p' + index);
    }
    executions++;
    return upstream(body, executions === 1
      ? '[tool_use:terminal] id=remote input={"command":"read"}' : '继续任务完成', 'p' + index);
  }, async (router, client) => {
    const history: Record<string, unknown>[] = messages();
    const first = await send(router, client, { model, messages: history, tools: [bigTool] });
    equal(first.status, 200);
    const message = (await first.json()).choices[0].message;
    const registered = uploads;
    check(registered >= 2, '未覆盖大型工具契约');
    history.push(message, { role: 'tool', tool_call_id: message.tool_calls[0].id,
      content: '正常输出。'.repeat(300) });
    const next = await send(router, client, { model, messages: history, tools: [bigTool] });
    equal(next.status, 200);
    equal((await next.json()).choices[0].message.content, '继续任务完成');
    equal(uploads, registered);
  });
});

Deno.test('Hermes：代码中的特殊token文本不会导致输入计数失败', async () => {
  const { estimateTokens, estimateRequestTokens } = await import('../src/utils/token-estimate.ts');
  const text = '<|endoftext|><|fim_prefix|>'.repeat(300);
  check(estimateTokens(text) > 0, '特殊标记未作为普通文本计数');
  check(estimateRequestTokens({ messages: [{ role: 'user', content: text }], system: text }) > 0,
    '完整输入计数失败');
});

Deno.test('Hermes：UTF8字节限额分片保留中文和完整emoji', async () => {
  const system = Array.from({ length: 900 }, (_, index) => '记录' + index + '：中文😀;').join('\n');
  const parts: string[] = [];
  await fixture((body, index) => {
    const text = body.multi_content[0]!.text;
    check(new TextEncoder().encode(text).length <= 18000, '实际投递超过UTF8安全预算');
    for (const character of text) {
      const point = character.codePointAt(0)!;
      check(point < 0xD800 || point > 0xDFFF, '分片产生孤立代理项');
    }
    const match = text.match(/^以下是当前任务上下文片段(\d+)\/(\d+)[^\n]*\n([\s\S]*?)\n\[片段结束 [a-f0-9]+ \d+\/\d+\]\n[^\n]*$/);
    if (match) parts.push(match[3]!);
    return upstream(body, match ? '已记住' + match[1] + '/' + match[2] : '字节验证完成',
      'p' + index);
  }, async (router, client) => {
    Deno.env.set('SIDER_CONTROLLER_MAX_INPUT_CHARS', '16000');
    const response = await send(router, client, {
      model, messages: [{ role: 'system', content: system }, ...messages()],
    });
    equal(response.status, 200);
    check(parts.length >= 2 && parts.join('').includes(system), '中文原文没有完整登记');
  });
});

Deno.test('Hermes：片长变化续传从完整原文重分片而不跳过内容', async () => {
  const system = Array.from({ length: 1400 }, (_, index) => 'record-' + index + '-value;').join('\n');
  const body = { model, messages: [{ role: 'system', content: system }, ...messages()] };
  let phase = 0, elapsed = 0;
  const originalNow = Date.now;
  const resumed: string[] = [];
  await fixture((request, index) => {
    const match = request.multi_content[0]!.text.match(
      /^以下是当前任务上下文片段(\d+)\/(\d+)[^\n]*\n([\s\S]*?)\n\[片段结束 [a-f0-9]+ \d+\/\d+\]\n[^\n]*$/,
    );
    if (match && phase === 0 && match[1] === '2') elapsed = 18000;
    if (match && phase === 1) resumed.push(match[3]!);
    return upstream(request, match ? '已记住' + match[1] + '/' + match[2] : '重分片完成',
      'p' + index);
  }, async (router, client) => {
    const { getControllerStore } = await import('../src/utils/controller-storage.ts');
    const { getSiderAccounts } = await import('../src/utils/sider-accounts.ts');
    const store = await getControllerStore();
    const account = (await getSiderAccounts())[0]!;
    const resetPace = () => store.write('pace:' + account.id + ':' + model,
      { nextAt: 0, gapMs: 0 }, 60000);
    try {
      Deno.env.set('DENO_DEPLOYMENT_ID', 'rechunk-fixture');
      Date.now = () => originalNow() + elapsed;
      equal((await send(router, client, body)).status, 429);
      Date.now = originalNow;
      await resetPace();
      phase = 1;
      Deno.env.set('SIDER_CONTROLLER_MAX_INPUT_CHARS', '16000');
      equal((await send(router, client, body)).status, 200);
      check(resumed.join('').includes(system), '片号沿用旧计划导致原文被跳过');
    } finally {
      Date.now = originalNow;
      await resetPace();
    }
  });
});

Deno.test('Hermes：夹在正文中的工具意图必须纠正后才能下发', async () => {
  let calls = 0;
  await fixture((body, index) => {
    calls++;
    const line = '[tool_use:terminal] id=remote input={"command":"read"}';
    return upstream(body, index === 1 ? '准备执行。' + line + '请返回结果。' : line, 'p' + index);
  }, async (router, client) => {
    const response = await send(router, client, { model, messages: messages(), tools: [tool] });
    equal(response.status, 200);
    const assistant = (await response.json()).choices[0].message;
    check(assistant.tool_calls?.[0]?.function.name === 'terminal', '工具意图被当成普通回答');
    equal(JSON.parse(assistant.tool_calls[0].function.arguments), { command: 'read' });
    equal(calls, 2);
  });
});

Deno.test('协议回归：Gemini发现与详情暴露相同模型目录', async () => {
  await fixture(() => { throw new Error('模型发现不能访问上游'); }, async (router) => {
    const list = await router.request('/v1beta/models');
    equal(list.status, 200);
    const models = (await list.json()).models;
    const found = models.find((entry: { name: string }) => entry.name === 'models/' + model);
    check(found, '缺少Terra模型发现条目');
    const detail = await router.request('/v1beta/models/' + model);
    equal(detail.status, 200);
    equal((await detail.json()).name, found.name);
    equal((await router.request('/v1beta/models/no-such-model')).status, 404);
  });
});

Deno.test('协议回归：畸形Messages JSON返回400而非500', async () => {
  await fixture(() => { throw new Error('无效JSON不能访问上游'); }, async (_router, client) => {
    const { hybridMessagesRouter } = await import('../src/routes/messages-hybrid.ts');
    const response = await hybridMessagesRouter.request('/', { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': client }, body: '{bad' });
    equal(response.status, 400);
    equal((await response.json()).error.type, 'invalid_request_error');
  });
});
