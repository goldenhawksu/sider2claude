import { encode } from 'gpt-tokenizer';
import type { AnthropicRequest } from '../types/anthropic.ts';

/** 通用分词器估算；不代表 Sider 的实际窗口或账单用量。 */
export function estimateTokens(text: string): number {
  // 限制单次分词规模，避免大段重复内容使 BPE 计算耗时失控。
  let tokens = 0;
  for (let offset = 0; offset < text.length; offset += 2048) {
    tokens += encode(text.slice(offset, offset + 2048), { disallowedSpecial: new Set() }).length;
  }
  return tokens;
}

/** 完整逻辑输入包含系统提示和工具定义，不累计内部登记轮次。 */
export function estimateRequestTokens(
  request: Pick<AnthropicRequest, 'messages' | 'system' | 'tools' | 'tool_choice'>,
): number {
  return estimateTokens(JSON.stringify({
    system: request.system,
    messages: request.messages,
    tools: request.tools,
    tool_choice: request.tool_choice,
  }));
}
