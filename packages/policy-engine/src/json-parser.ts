import { MAX_JSON_STRUCTURE_DEPTH, MAX_POLICY_DOCUMENT_BYTES } from './limits.js';

export class PolicyJsonError extends Error {
  constructor(readonly code: 'duplicate_key' | 'invalid_json' | 'oversized_json') {
    super(code);
    this.name = 'PolicyJsonError';
  }
}

function skipWhitespace(text: string, start: number): number {
  let index = start;
  while (index < text.length && /\s/u.test(text[index] ?? '')) index += 1;
  return index;
}

function scanString(text: string, start: number): number {
  let index = start + 1;
  while (index < text.length) {
    const character = text[index];
    if (character === '"') return index + 1;
    if (character === '\\') {
      index += 1;
      if (text[index] === 'u') {
        if (!/^[0-9a-fA-F]{4}$/u.test(text.slice(index + 1, index + 5))) {
          throw new PolicyJsonError('invalid_json');
        }
        index += 5;
        continue;
      }
      if (!/^["\\/bfnrt]$/u.test(text[index] ?? '')) throw new PolicyJsonError('invalid_json');
    } else if ((character?.codePointAt(0) ?? 0) < 32) {
      throw new PolicyJsonError('invalid_json');
    }
    index += 1;
  }
  throw new PolicyJsonError('invalid_json');
}

function scanValue(text: string, start: number, depth: number): number {
  if (depth > MAX_JSON_STRUCTURE_DEPTH) throw new PolicyJsonError('invalid_json');
  const index = skipWhitespace(text, start);
  const character = text[index];
  if (character === '"') return scanString(text, index);
  if (character === '{') return scanObject(text, index, depth);
  if (character === '[') return scanArray(text, index, depth);
  const primitive = text
    .slice(index)
    .match(/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/u);
  if (primitive === null) throw new PolicyJsonError('invalid_json');
  return index + primitive[0].length;
}

function scanArray(text: string, start: number, depth: number): number {
  let index = skipWhitespace(text, start + 1);
  if (text[index] === ']') return index + 1;
  while (index < text.length) {
    index = skipWhitespace(text, scanValue(text, index, depth + 1));
    if (text[index] === ']') return index + 1;
    if (text[index] !== ',') throw new PolicyJsonError('invalid_json');
    index = skipWhitespace(text, index + 1);
  }
  throw new PolicyJsonError('invalid_json');
}

function scanObject(text: string, start: number, depth: number): number {
  const keys = new Set<string>();
  let index = skipWhitespace(text, start + 1);
  if (text[index] === '}') return index + 1;
  while (index < text.length) {
    if (text[index] !== '"') throw new PolicyJsonError('invalid_json');
    const keyEnd = scanString(text, index);
    let key: string;
    try {
      key = JSON.parse(text.slice(index, keyEnd)) as string;
    } catch {
      throw new PolicyJsonError('invalid_json');
    }
    if (keys.has(key)) throw new PolicyJsonError('duplicate_key');
    keys.add(key);
    index = skipWhitespace(text, keyEnd);
    if (text[index] !== ':') throw new PolicyJsonError('invalid_json');
    index = skipWhitespace(text, scanValue(text, index + 1, depth + 1));
    if (text[index] === '}') return index + 1;
    if (text[index] !== ',') throw new PolicyJsonError('invalid_json');
    index = skipWhitespace(text, index + 1);
  }
  throw new PolicyJsonError('invalid_json');
}

export function parseBoundedPolicyJson(
  text: string,
  maximumBytes: number = MAX_POLICY_DOCUMENT_BYTES,
): unknown {
  if (Buffer.byteLength(text, 'utf8') > maximumBytes) {
    throw new PolicyJsonError('oversized_json');
  }
  const end = skipWhitespace(text, scanValue(text, 0, 0));
  if (end !== text.length) throw new PolicyJsonError('invalid_json');
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new PolicyJsonError('invalid_json');
  }
}
