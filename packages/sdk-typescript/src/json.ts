import { ValidationError } from './errors.js';

const MAX_RESPONSE_BYTES = 1_048_576;

export function encodeCanonicalJson(value: unknown): Uint8Array {
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new ValidationError('Request is not JSON serializable');
  return new TextEncoder().encode(encoded);
}

export async function readBoundedJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (reader === undefined) throw new ValidationError('Response body is missing');
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const item = await reader.read();
    if (item.done) break;
    size += item.value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new ValidationError('Response body exceeds the SDK limit');
    }
    chunks.push(item.value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch (cause) {
    throw new ValidationError('Response is not valid UTF-8', { cause });
  }
  return parseStrictJsonText(text);
}

export function parseStrictJsonText(text: string): unknown {
  assertNoDuplicateObjectKeys(text);
  try {
    return JSON.parse(text) as unknown;
  } catch (cause) {
    throw new ValidationError('Response is not valid JSON', { cause });
  }
}

function assertNoDuplicateObjectKeys(source: string): void {
  let index = 0;
  const whitespace = () => {
    while (/\s/u.test(source[index] ?? '')) index += 1;
  };
  const stringValue = (): string => {
    const start = index;
    index += 1;
    let escaped = false;
    while (index < source.length) {
      const character = source[index];
      index += 1;
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') return JSON.parse(source.slice(start, index)) as string;
    }
    throw new ValidationError('Response is not valid JSON');
  };
  const value = (): void => {
    whitespace();
    const character = source[index];
    if (character === '{') object();
    else if (character === '[') array();
    else if (character === '"') void stringValue();
    else {
      while (index < source.length && !/[\s,}\]]/u.test(source[index] ?? '')) index += 1;
    }
    whitespace();
  };
  const object = (): void => {
    index += 1;
    whitespace();
    const keys = new Set<string>();
    if (source[index] === '}') {
      index += 1;
      return;
    }
    for (;;) {
      if (source[index] !== '"') throw new ValidationError('Response is not valid JSON');
      const key = stringValue();
      if (keys.has(key)) throw new ValidationError('Response contains duplicate object keys');
      keys.add(key);
      whitespace();
      if (source[index] !== ':') throw new ValidationError('Response is not valid JSON');
      index += 1;
      value();
      if (source[index] === '}') {
        index += 1;
        return;
      }
      if (source[index] !== ',') throw new ValidationError('Response is not valid JSON');
      index += 1;
      whitespace();
    }
  };
  const array = (): void => {
    index += 1;
    whitespace();
    if (source[index] === ']') {
      index += 1;
      return;
    }
    for (;;) {
      value();
      if (source[index] === ']') {
        index += 1;
        return;
      }
      if (source[index] !== ',') throw new ValidationError('Response is not valid JSON');
      index += 1;
    }
  };
  value();
  if (index !== source.length) throw new ValidationError('Response is not valid JSON');
}
