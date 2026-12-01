/**
 * 用相同合成资料比较不同版本的真实主控链路；凭证只从现有配置读取。
 * 用法：deno run --unstable-kv --allow-env --allow-read --allow-net=sider.ai --allow-write=.runtime
 *   deno/tools/compare-context-uploads.ts [相对本文件的utils目录] [标签] [模型] [用例列表]
 */
import type { AnthropicRequest } from '../src/types/anthropic.ts';
import { getSiderAccounts } from '../src/utils/sider-accounts.ts';

const root = new URL(Deno.args[0] || '../src/utils/', import.meta.url);
const label = Deno.args[1] || 'head';
const model = Deno.args[2] || 'gpt-6.1-terra';
if (!/^[\w.-]+$/.test(label) || !/^[\w.-]+$/.test(model)) throw new Error('标签或模型无效');
const selected = (Deno.args[3] || 'default,wide,schema,resume,unicode,ascii').split(',');
const account = (await getSiderAccounts())[0];
if (!account) throw new Error('没有有效的Sider凭证');
const settings: Record<string, string> = {
  S2C_DISABLE_DOTENV: 'true',
  SIDER_AUTH_TOKEN: account.token,
  SIDER_API_URL: 'https://sider.ai/api/chat/v1/completions',
  SIDER_CONTROLLER_STORAGE: 'memory',
  STATS_KV: 'memory',
  SIDER_CONTROLLER: 'true',
  DENO_DEPLOYMENT_ID: 'context-comparison',
  SIDER_TOTAL_TIMEOUT_MS: '70000',
  SIDER_CONTROLLER_PACE_MIN_MS: '250',
  SIDER_CONTROLLER_PACE_MS: '12000',
  LOG_LEVEL: 'silent',
};
for (let i = 1; i <= 8; i++) settings['SIDER_AUTH_TOKEN_' + i] = ' ';
for (const [key, value] of Object.entries(settings)) Deno.env.set(key, value);
const controller = await import(new URL('sider-controller.ts', root).href);
const { closeStatsKv } = await import(new URL('usage-stats-kv.ts', root).href);
const expected = Object.fromEntries(
  'ABCDEF'.split('').map((key, i) => [key, 'fact_' + (7919 * (i + 17)).toString(16) + '_合成😀']),
);
const filler = (length: number) => {
  let text = '';
  for (let i = 0; text.length < length; i++) {
    text += '资料行' + i + '：这是普通的中文背景记录😀，校验码' +
      ((i + 19) * 104729).toString(16) + '，没有待执行操作。\n';
  }
  return text.slice(0, length).replace(/[\uD800-\uDBFF]$/, '。');
};
const context = (size: number) =>
  Object.entries(expected).map(([key, value]) => '事实' + key + '=' + value + '\n' + filler(size))
    .join('\n');
const instruction = '读取资料中事实A到F。只返回一个JSON对象，键依次为A,B,C,D,E,F，' +
  '值必须逐字来自资料；找不到时填null。不要复述背景。';
interface Call {
  chunk: number;
  count: number;
  chars: number;
  bytes: number;
  ms: number;
  codes: number[];
  modelMatches: boolean;
  parentMatches: boolean;
  ack: string;
  malformedUnicode: boolean;
  injected: boolean;
  unconfirmedReply?: string;
}
const nativeFetch = globalThis.fetch;
const output = console.log.bind(console);
for (const key of ['log', 'info', 'warn', 'error', 'debug'] as const) console[key] = () => {};
const report: Record<string, unknown>[] = [];

try {
  for (const name of selected) {
    if (!['default', 'wide', 'schema', 'resume', 'unicode', 'ascii'].includes(name)) {
      throw new Error('未知用例');
    }
    const maxChars = ['default', 'resume', 'unicode'].includes(name) ? 6000 : 16000;
    Deno.env.set('SIDER_CONTROLLER_MAX_INPUT_CHARS', String(maxChars));
    const request: AnthropicRequest = {
      model,
      system: context(name === 'wide' ? 2300 : name === 'schema' ? 500 : 4000),
      messages: [{ role: 'user', content: instruction }],
    };
    // 旧Deno在5488个UTF16单元处分片，此处故意让emoji跨越该边界。
    if (name === 'unicode') request.system = 'x'.repeat(5487) + '😀\n' + context(1200);
    if (name === 'ascii') {
      request.system = Object.entries(expected).map(([key, value]) =>
        '事实' + key + '=' + value + '\n' +
        Array.from({ length: 250 }, (_, i) => 'record-' + i + '-abcdef0123456789;').join('')
      ).join('\n');
    }
    if (name === 'schema') {
      request.tools = [{
        name: 'CollectFacts',
        description: '收集合成事实。\n' + filler(10000),
        input_schema: {
          type: 'object',
          properties: Object.fromEntries(
            Object.keys(expected).map((key) => [key, { type: 'string' }]),
          ),
          required: Object.keys(expected),
        },
      }];
      request.tool_choice = { type: 'tool', name: 'CollectFacts' };
      request.messages[0].content = '根据资料调用CollectFacts，填写事实A到F。';
    }
    const calls: Call[] = [];
    const parts: string[] = [], directPrompts: string[] = [];
    let lastParent = '', lastCid = '', injected = false;
    globalThis.fetch = (async (url, init) => {
      if (new URL(String(url)).hostname !== 'sider.ai') throw new Error('禁止访问其他上游');
      const body = JSON.parse(String(init?.body));
      const prompt: string = body.multi_content[0].text;
      const match = prompt.match(
        /^以下是当前任务上下文片段(\d+)\/(\d+)[^\n]*\n([\s\S]*?)(?:\n\[片段结束 [a-f0-9]+ \d+\/\d+\]\n[^\n]*)?$/,
      );
      const started = Date.now();
      const response = await nativeFetch(url, init);
      const raw = await response.text();
      const events = raw.split(/\r?\n/).filter((line) => line.startsWith('data:'))
        .map((line) => {
          try {
            return JSON.parse(line.slice(5));
          } catch {
            return {};
          }
        });
      const text = events.filter((event) => event.data?.type === 'text')
        .map((event) => event.data.text || '').join('');
      const start = events.find((event) => event.data?.message_start)?.data;
      const codes = events.map((event) => event.code).filter((code) => code && code !== 0);
      const ack = match
        ? (controller.contextUploadAccepted(text) ? 'accepted' : 'unconfirmed')
        : '';
      const fault = name === 'resume' && match?.[1] === '3' && !injected;
      const call: Call = {
        chunk: Number(match?.[1] || 0),
        count: Number(match?.[2] || 0),
        chars: prompt.length,
        bytes: new TextEncoder().encode(prompt).length,
        ms: Date.now() - started,
        codes,
        ack: fault ? 'injected_missing_ack' : ack,
        modelMatches: start?.model === model,
        parentMatches: (body.parent_message_id || '') === lastParent &&
          (!lastCid || body.cid === lastCid),
        malformedUnicode: /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
          .test(prompt),
        injected: fault,
        ...(match && ack !== 'accepted' ? { unconfirmedReply: text.slice(0, 1000) } : {}),
      };
      calls.push(call);
      if (fault) {
        injected = true;
        // 真实请求已生成分支，但代理收到合成非ACK；重试必须回到先前确认的真实父节点。
        const changed = events.map((event) =>
          event.data?.type === 'text'
            ? { ...event, data: { ...event.data, text: '合成响应：本片未确认。' } }
            : event
        );
        return new Response(
          changed.map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join(''),
          { status: response.status, headers: response.headers },
        );
      }
      if (!codes.length && (!match || ack === 'accepted')) {
        lastCid = start?.message_start?.cid || '';
        lastParent = start?.message_start?.assistant_message_id || '';
        if (match) parts.push(match[3]);
        else directPrompts.push(prompt);
      }
      output(JSON.stringify({ label, model, name, ...call }));
      return new Response(raw, { status: response.status, headers: response.headers });
    }) as typeof fetch;
    const started = Date.now(), owner = crypto.randomUUID();
    const errors: { code: string; status: number; detail: string }[] = [];
    let actual: unknown, answer = '', attempts = 0;
    while (attempts < 16) {
      attempts++;
      try {
        const response = await controller.runSiderController(request, owner);
        const tool = response.content.find((block: { type: string }) => block.type === 'tool_use');
        answer = response.content.filter((block: { type: string }) => block.type === 'text')
          .map((block: { text: string }) => block.text).join('');
        if (tool) actual = tool.input;
        else {
          try {
            actual = JSON.parse(answer.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, ''));
          } catch {
            actual = null;
          }
        }
        break;
      } catch (error) {
        const failure = error as { code?: string; statusCode?: number; siderCode?: number };
        const code = failure.code || (failure.siderCode ? 'sider_' + failure.siderCode : 'error');
        errors.push({
          code,
          status: failure.statusCode || 0,
          detail: String(error instanceof Error ? error.message : error)
            .replace(/https?:\/\/\S+/g, '[上游地址]').slice(0, 200),
        });
        if (
          code !== 'context_checkpoint' && !(name === 'resume' && injected &&
            code === 'context_unconfirmed' && errors.filter((error) =>
                error.code === code
              ).length === 1)
        ) break;
      }
    }
    const facts = Object.entries(expected).filter(([key, value]) =>
      actual && (actual as Record<string, unknown>)[key] === value
    ).length;
    const sourceDelivered = parts.join('').includes(String(request.system)) ||
      directPrompts.some((prompt) =>
        prompt.includes(String(request.system))
      );
    const confirmed = calls.filter((call) => call.chunk && call.ack === 'accepted');
    const noConfirmedReplay = confirmed.every((call, i) => call.chunk === i + 1);
    const result = {
      label,
      model,
      name,
      maxChars,
      elapsedMs: Date.now() - started,
      attempts,
      errors,
      facts,
      passed: facts === 6 && sourceDelivered && noConfirmedReplay &&
        (name !== 'resume' || injected) && calls.every((call) =>
          !call.codes.length && call.modelMatches && call.parentMatches && !call.malformedUnicode
        ),
      sourceChars: request.system?.length,
      calls,
      sourceDelivered,
      noConfirmedReplay,
      answer,
    };
    report.push(result);
    await Deno.writeTextFile(
      '.runtime/context-compare-' + label + '-' + model + '.json',
      JSON.stringify({ generatedAt: new Date().toISOString(), results: report }, null, 2),
    );
    output(JSON.stringify({ ...result, calls: calls.length, answer: undefined }));
  }
} finally {
  globalThis.fetch = nativeFetch;
  await closeStatsKv();
}
Deno.exit(report.every((result) => result.passed) ? 0 : 1);
