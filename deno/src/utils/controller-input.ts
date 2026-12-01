/** 沿用原Deno默认投递强度的字节预算；字符扩容不能放大中文载荷。 */
export const MAX_CONTROLLER_INPUT_BYTES = 18000;
export const CONTROLLER_WRAPPER_BYTES = 1536;

export function controllerInputFits(
  text: string,
  maxChars: number,
  maxBytes = MAX_CONTROLLER_INPUT_BYTES,
): boolean {
  return text.length <= maxChars && new TextEncoder().encode(text).length <= maxBytes;
}

/** 记录UTF16结束偏移，按Unicode码点切分，避免拆开emoji的代理项。 */
export function controllerChunkEnds(
  text: string,
  maxChars: number,
  maxBytes = MAX_CONTROLLER_INPUT_BYTES - CONTROLLER_WRAPPER_BYTES,
): number[] {
  const ends: number[] = [];
  let start = 0, end = 0, bytes = 0;
  for (const character of text) {
    const point = character.codePointAt(0)!;
    const size = point <= 0x7F ? 1 : point <= 0x7FF ? 2 : point <= 0xFFFF ? 3 : 4;
    if (end - start + character.length > maxChars || bytes + size > maxBytes) {
      ends.push(end);
      start = end;
      bytes = 0;
    }
    end += character.length;
    bytes += size;
  }
  if (end > start) ends.push(end);
  return ends;
}
