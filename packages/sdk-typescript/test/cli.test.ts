import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const credential =
  'bst_agent_v1.11111111-1111-4111-8111-111111111111.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
describe('bastion-agent CLI', () => {
  it('reads credentials from the environment without echoing them on failure', async () => {
    const result = await runCli(['whoami'], {
      BASTION_AGENT_CREDENTIAL: credential,
      BASTION_BASE_URL: 'https://gateway.example.com/invalid-path',
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Invalid Bastion base URL');
    expect(`${result.stdout}${result.stderr}`).not.toContain(credential);
  });

  it('does not accept a credential command-line option', async () => {
    const result = await runCli(['--credential', credential, 'whoami'], {});
    expect(result.code).toBe(1);
    expect(`${result.stdout}${result.stderr}`).not.toContain(credential);
  });
});

async function runCli(
  arguments_: string[],
  environment: Record<string, string>,
): Promise<{ code: number | null; stderr: string; stdout: string }> {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [new URL('../dist/cli.js', import.meta.url).pathname, ...arguments_],
      {
        env: { ...process.env, ...environment },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.on('close', (code) => resolve({ code, stderr, stdout }));
  });
}
