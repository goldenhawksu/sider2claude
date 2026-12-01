// deno-lint-ignore-file no-explicit-any -- 验证真实OpenAI协议的多种响应结构。
import {
  assertEquals,
  assertStatus,
  assertTrue,
  brief,
  type Suite,
  type TestContext,
  UpstreamLimited,
} from '../harness.ts';
import { openAIChatToAnthropic } from '../../../src/utils/protocol-adapters.ts';
import { estimateRequestTokens } from '../../../src/utils/token-estimate.ts';

const nonce = () => 'HERMES_' + crypto.randomUUID().replaceAll('-', '');
const tool = {
  type: 'function',
  function: {
    name: 'lookup_value',
    description: '查询指定键对应的测试值',
    parameters: {
      type: 'object',
      properties: { key: { type: 'string' } },
      required: ['key'],
      additionalProperties: false,
    },
  },
};

/** 只发一次HTTP请求，避免通用runner的登记续传掩盖Hermes重试预算问题。 */
async function once(
  ctx: TestContext,
  body: unknown,
  base = ctx.config.baseUrl,
  path = '/v1/chat/completions',
) {
  const response = await fetch(base + path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'authorization': 'Bearer ' + ctx.config.authToken,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(ctx.config.timeoutMs),
  });
  const raw = await response.text();
  let json: any;
  try {
    json = JSON.parse(raw);
  } catch { /* SSE单独解析。 */ }
  const code = json?.error?.details?.code ?? json?.error?.code;
  if (code === 'sider_1135' || code === 'sider_1101') {
    throw new UpstreamLimited(brief(json.error.message));
  }
  if (response.ok && path === '/v1/chat/completions') {
    assertEquals(response.headers.get('x-backend-used'), 'sider', '真实后端');
  }
  return { status: response.status, response, raw, json };
}
function message(result: Awaited<ReturnType<typeof once>>, model: string) {
  assertStatus({ status: result.status, text: result.raw }, 200);
  assertEquals(result.json?.model, model, '返回请求模型');
  assertTrue(!!result.json?.choices?.[0]?.message, 'OpenAI message存在');
  return result.json.choices[0].message;
}
function chunks(raw: string) {
  const events = raw.split(/\r?\n/).filter((line) =>
    line.startsWith('data:') && line.slice(5).trim() !== '[DONE]'
  ).map((line) => JSON.parse(line.slice(5)));
  const error = events.find((event) => event.error)?.error;
  if (error?.type === 'rate_limit_error') throw new UpstreamLimited(brief(error.message));
  assertTrue(!error, '流内没有错误：' + JSON.stringify(error));
  assertTrue(raw.includes('data: [DONE]'), 'OpenAI流完整结束');
  return events;
}
export const suite: Suite = {
  id: '18',
  title: 'Hermes OpenAI工具循环、流式与登记预算',
  cases: [
    {
      name: 'Hermes JSON工具结果结构化续接并保持任务ID',
      async run(ctx) {
        const key = nonce(), value = nonce();
        const messages: any[] = [{
          role: 'user',
          content: '调用lookup_value查询键' + key + '，然后只回复工具结果。',
        }];
        const first = await once(ctx, {
          model: ctx.config.liveModel,
          messages,
          tools: [tool],
          tool_choice: { type: 'function', function: { name: 'lookup_value' } },
        });
        const assistant = message(first, ctx.config.liveModel);
        const call = assistant.tool_calls?.[0];
        assertEquals(call?.function.name, 'lookup_value');
        assertEquals(JSON.parse(call.function.arguments).key, key);
        messages.push(assistant, { role: 'tool', tool_call_id: call.id, content: value });
        const target = Deno.env.get('E2E_CONTROLLER_SECOND_URL') || ctx.config.baseUrl;
        const next = await once(ctx, {
          model: ctx.config.liveModel,
          messages,
          tools: [tool],
          tool_choice: 'none',
        }, target);
        assertEquals(message(next, ctx.config.liveModel).content.trim(), value);
        assertEquals(
          next.response.headers.get('x-conversation-id'),
          first.response.headers.get('x-conversation-id'),
          '续轮复用原任务',
        );
        return target === ctx.config.baseUrl
          ? '单实例工具结果续接通过'
          : '工具结果跨独立进程恢复通过';
      },
    },
    {
      name: 'Hermes SSE工具参数、Unicode及include_usage完整',
      async run(ctx) {
        const key = '北京😀"校验-' + nonce();
        const result = await once(ctx, {
          model: ctx.config.liveModel,
          stream: true,
          stream_options: { include_usage: true },
          tools: [tool],
          tool_choice: { type: 'function', function: { name: 'lookup_value' } },
          messages: [{
            role: 'user',
            content: '调用lookup_value，key必须等于此JSON字符串解码后的值：' + JSON.stringify(key),
          }],
        });
        assertStatus({ status: result.status, text: result.raw }, 200);
        const events = chunks(result.raw);
        const parts = events.flatMap((event) => event.choices?.[0]?.delta?.tool_calls ?? []);
        assertTrue(parts.length >= 2, '存在工具开始和参数分片');
        assertEquals(parts[0].function.name, 'lookup_value');
        assertTrue(!!parts[0].id, '工具ID存在');
        assertEquals(
          JSON.parse(parts.map((part) => part.function?.arguments ?? '').join('')).key,
          key,
          'Unicode及引号参数完整',
        );
        assertTrue(
          events.some((event) => event.choices?.[0]?.finish_reason === 'tool_calls'),
          '工具结束原因',
        );
        assertTrue(
          events.some((event) =>
            event.choices?.length === 0 &&
            event.usage?.total_tokens > 0
          ),
          'usage独立末尾事件',
        );
        return 'SSE参数、工具ID、tool_calls结束原因和usage通过';
      },
    },
    {
      name: 'Hermes禁止工具时只返回普通文本',
      async run(ctx) {
        const marker = nonce();
        const result = await once(ctx, {
          model: ctx.config.liveModel,
          tools: [tool],
          tool_choice: 'none',
          messages: [{ role: 'user', content: '只原样回复：' + marker }],
        });
        const assistant = message(result, ctx.config.liveModel);
        assertEquals(assistant.content.trim(), marker);
        assertTrue(!assistant.tool_calls?.length, '禁止工具没有被丢失');
        assertEquals(result.json.choices[0].finish_reason, 'stop');
        return 'tool_choice none完整生效';
      },
    },
    {
      name: 'Hermes完整schema的引用与约束能驱动正确参数',
      async run(ctx) {
        const key = nonce();
        const schema = {
          type: 'object',
          properties: { key: { $ref: '#/$defs/key' } },
          $defs: { key: { type: 'string', enum: [key] } },
          required: ['key'],
          additionalProperties: false,
          allOf: [{ required: ['key'] }],
        };
        const result = await once(ctx, {
          model: ctx.config.liveModel,
          tools: [{ ...tool, function: { ...tool.function, parameters: schema } }],
          tool_choice: { type: 'function', function: { name: 'lookup_value' } },
          messages: [{ role: 'user', content: '调用lookup_value，按schema唯一允许值填写key。' }],
        });
        const call = message(result, ctx.config.liveModel).tool_calls?.[0];
        assertEquals(JSON.stringify(JSON.parse(call.function.arguments)), JSON.stringify({ key }));
        return '$defs、allOf、enum与additionalProperties保留且校验通过';
      },
    },
    {
      name: 'Hermes非法工具历史明确返回400',
      async run(ctx) {
        for (
          const messages of [
            [{ role: 'user', content: nonce() }, {
              role: 'assistant',
              tool_calls: [{
                id: 'bad',
                type: 'function',
                function: { name: 'lookup_value', arguments: '{bad' },
              }],
            }, { role: 'tool', tool_call_id: 'bad', content: 'result' }],
            [{ role: 'user', content: nonce() }, { role: 'tool', content: '缺少调用ID' }],
          ]
        ) {
          const result = await once(ctx, { model: ctx.config.liveModel, messages });
          assertEquals(result.status, 400);
          assertTrue(!!result.json?.error?.message, '错误原因明确');
        }
        return '畸形JSON和缺失调用ID未被空对象修补';
      },
    },
    {
      name: 'Hermes计数包含system、schema及特殊标记文本',
      async run(ctx) {
        const base = {
          model: ctx.config.liveModel,
          messages: [{ role: 'user', content: nonce() }],
        };
        const first = await once(ctx, base, ctx.config.baseUrl, '/v1/messages/count_tokens');
        const next = await once(
          ctx,
          {
            ...base,
            system: '<|endoftext|>系统规则。'.repeat(200),
            tools: [{ name: 'lookup_value', input_schema: tool.function.parameters }],
          },
          ctx.config.baseUrl,
          '/v1/messages/count_tokens',
        );
        assertEquals(first.status, 200);
        assertEquals(next.status, 200);
        assertTrue(
          next.json.input_tokens > first.json.input_tokens + 100,
          '系统和工具输入纳入预算',
        );
        return '完整计数通过，特殊标记没有导致500';
      },
    },
    {
      name: 'Hermes长system单次JSON完成且短增量保留首中尾事实',
      async run(ctx) {
        const values = [nonce(), nonce(), nonce()];
        const pad = 'Background reference only. Preserve all original records.\n'.repeat(450);
        const system = 'FACT_A=' + values[0] + '\n' + pad + 'FACT_B=' + values[1] +
          '\n' + pad + 'FACT_C=' + values[2];
        const messages: any[] = [{ role: 'system', content: system }, {
          role: 'user',
          content: '只输出FACT_A、FACT_B、FACT_C对应值的JSON数组，不要Markdown。',
        }];
        const body = { model: ctx.config.liveModel, messages };
        const tokens = estimateRequestTokens(openAIChatToAnthropic(body));
        assertTrue(tokens < 24000, '用例处于声明的工作预算内');
        const first = await once(ctx, body);
        const assistant = message(first, ctx.config.liveModel);
        assertEquals(JSON.stringify(JSON.parse(assistant.content)), JSON.stringify(values));
        messages.push(assistant, {
          role: 'user',
          content: '再输出上述三个FACT对应值的JSON数组，不要Markdown。',
        });
        const next = await once(ctx, { ...body, messages });
        assertEquals(
          JSON.stringify(JSON.parse(message(next, ctx.config.liveModel).content)),
          JSON.stringify(values),
        );
        assertEquals(
          first.response.headers.get('x-conversation-id'),
          next.response.headers.get('x-conversation-id'),
        );
        return system.length + '字符、估算' + tokens + 'token；首次HTTP200，无客户端登记重试';
      },
    },
    {
      name: 'Hermes工具响应重放保持调用ID且不重新生成',
      async run(ctx) {
        const body = {
          model: ctx.config.liveModel,
          tools: [tool],
          tool_choice: 'required',
          messages: [{ role: 'user', content: '调用lookup_value，key=' + nonce() }],
        };
        const first = await once(ctx, body);
        const replay = await once(ctx, body);
        const a = message(first, ctx.config.liveModel), b = message(replay, ctx.config.liveModel);
        assertTrue(!!a.tool_calls?.[0]?.id, '首次返回工具');
        assertEquals(b.tool_calls[0].id, a.tool_calls[0].id);
        assertEquals(replay.json.id, first.json.id, '重放响应ID');
        return '未消费的工具意图直接重放，调用ID稳定';
      },
    },
  ],
};
