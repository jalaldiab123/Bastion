#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { stdin, stdout } from 'node:process';

import { BastionClient } from './client.js';
import { BastionError, ValidationError } from './errors.js';
import { parseStrictJsonText } from './json.js';

const MAX_INPUT_BYTES = 65_536;

type CliOptions = Readonly<{
  arguments: string[];
  baseUrl: string;
  credential: string;
  maxAttempts: number;
  requestTimeoutMs: number;
  totalTimeoutMs: number;
}>;

async function main(): Promise<void> {
  try {
    const options = await parseOptions(process.argv.slice(2));
    const [command, ...arguments_] = options.arguments;
    if (command === undefined) throw new ValidationError('A command is required');
    const client = new BastionClient({
      baseUrl: options.baseUrl,
      credential: options.credential,
      maxAttempts: options.maxAttempts,
      requestTimeoutMs: options.requestTimeoutMs,
      totalTimeoutMs: options.totalTimeoutMs,
    });
    let result: unknown;
    switch (command) {
      case 'whoami':
        requireArguments(arguments_, 0);
        result = await client.whoami();
        break;
      case 'authorize': {
        const input = await mutationInput(arguments_);
        result = (
          await client.authorize(input.request as never, { idempotencyKey: input.idempotencyKey })
        ).response;
        break;
      }
      case 'approval-status':
        requireArguments(arguments_, 1);
        result = await client.getApprovalStatus(arguments_[0] ?? '');
        break;
      case 'approval-wait': {
        if (arguments_.length !== 3 || arguments_[1] !== '--max-wait-ms')
          throw new ValidationError('Invalid command arguments');
        result = await client.waitForApproval(arguments_[0] ?? '', {
          maxWaitMs: parsePositiveInteger(arguments_[2] ?? ''),
        });
        break;
      }
      case 'execution-start': {
        const input = await mutationInput(arguments_);
        result = (
          await client.startExecution(input.request as never, {
            idempotencyKey: input.idempotencyKey,
          })
        ).response;
        break;
      }
      case 'execution-result': {
        if (arguments_.length < 1) throw new ValidationError('Invalid command arguments');
        const executionId = arguments_[0] ?? '';
        const input = await mutationInput(arguments_.slice(1));
        result = (
          await client.reportExecutionResult(executionId, input.request as never, {
            idempotencyKey: input.idempotencyKey,
          })
        ).response;
        break;
      }
      case 'execution-status':
        requireArguments(arguments_, 1);
        result = await client.getExecutionStatus(arguments_[0] ?? '');
        break;
      default:
        throw new ValidationError('Unknown command');
    }
    stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    const message = error instanceof BastionError ? error.message : 'Bastion CLI failed';
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}

async function parseOptions(arguments_: string[]): Promise<CliOptions> {
  const remaining: string[] = [];
  let baseUrl = process.env['BASTION_BASE_URL'] ?? '';
  let credential = process.env['BASTION_AGENT_CREDENTIAL'] ?? '';
  let credentialStdin = false;
  let maxAttempts = 3;
  let requestTimeoutMs = 10_000;
  let totalTimeoutMs = 30_000;
  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    if (argument === '--base-url') {
      baseUrl = arguments_[index + 1] ?? '';
      index += 1;
    } else if (argument === '--credential-stdin') {
      credentialStdin = true;
    } else if (argument === '--max-attempts') {
      maxAttempts = parsePositiveInteger(arguments_[index + 1] ?? '');
      index += 1;
    } else if (argument === '--request-timeout-ms') {
      requestTimeoutMs = parsePositiveInteger(arguments_[index + 1] ?? '');
      index += 1;
    } else if (argument === '--total-timeout-ms') {
      totalTimeoutMs = parsePositiveInteger(arguments_[index + 1] ?? '');
      index += 1;
    } else remaining.push(argument ?? '');
  }
  if (credentialStdin) credential = (await readStdin(MAX_INPUT_BYTES)).trimEnd();
  if (baseUrl === '' || credential === '')
    throw new ValidationError('Bastion connection configuration is required');
  return {
    arguments: remaining,
    baseUrl,
    credential,
    maxAttempts,
    requestTimeoutMs,
    totalTimeoutMs,
  };
}

async function mutationInput(
  arguments_: string[],
): Promise<{ idempotencyKey: string; request: unknown }> {
  if (arguments_.length !== 2 || arguments_[0] !== '--input')
    throw new ValidationError('Mutation commands require --input FILE');
  const path = arguments_[1] ?? '';
  const data = path === '-' ? await readStdin(MAX_INPUT_BYTES) : await readBoundedFile(path);
  let parsed: unknown;
  try {
    parsed = parseStrictJsonText(data);
  } catch (cause) {
    throw new ValidationError('Input is not valid JSON', { cause });
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    throw new ValidationError('Invalid mutation input');
  const keys = Object.keys(parsed);
  if (keys.length !== 2 || !keys.includes('idempotencyKey') || !keys.includes('request'))
    throw new ValidationError('Invalid mutation input');
  const idempotencyKey = Reflect.get(parsed, 'idempotencyKey');
  if (typeof idempotencyKey !== 'string') throw new ValidationError('Invalid mutation input');
  return { idempotencyKey, request: Reflect.get(parsed, 'request') };
}

async function readBoundedFile(path: string): Promise<string> {
  const data = await readFile(path);
  if (data.byteLength > MAX_INPUT_BYTES) throw new ValidationError('Input exceeds the CLI limit');
  return new TextDecoder('utf-8', { fatal: true }).decode(data);
}

async function readStdin(limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    size += buffer.byteLength;
    if (size > limit) throw new ValidationError('Input exceeds the CLI limit');
    chunks.push(buffer);
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
}

function requireArguments(arguments_: string[], expected: number): void {
  if (arguments_.length !== expected) throw new ValidationError('Invalid command arguments');
}

function parsePositiveInteger(value: string): number {
  if (!/^\d{1,8}$/u.test(value) || Number(value) < 1)
    throw new ValidationError('Invalid wait duration');
  return Number(value);
}

await main();
