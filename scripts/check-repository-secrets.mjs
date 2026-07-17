import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import process from 'node:process';

const repositoryFiles = spawnSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], {
  encoding: 'utf8',
});
if (repositoryFiles.status !== 0) {
  process.stderr.write('Unable to inspect repository files for secret material.\n');
  process.exit(1);
}

const forbiddenNames = /(^|\/)\.env(?:\.|$)/u;
const allowedEnvironmentFiles = new Set(['.env.example']);
const scannerSource = 'scripts/check-repository-secrets.mjs';
const secretPatterns = [
  /-----BEGIN (?:EC |OPENSSH |PGP |RSA )?PRIVATE KEY-----/u,
  /\bAKIA[0-9A-Z]{16}\b/u,
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/u,
  /\bgithub_pat_[A-Za-z0-9_]{50,}\b/u,
  /\bsk_live_[A-Za-z0-9]{20,}\b/u,
];

const violations = [];
for (const file of new Set(repositoryFiles.stdout.split('\0').filter(Boolean))) {
  if (forbiddenNames.test(file) && !allowedEnvironmentFiles.has(file)) {
    violations.push(`${file}: tracked environment file`);
    continue;
  }
  if (/\.(?:crt|dump|key|log|pem|pfx|p12|sql\.gz)$/iu.test(file)) {
    violations.push(`${file}: forbidden sensitive artifact type`);
    continue;
  }
  let contents;
  try {
    contents = readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  // The scanner necessarily contains the literal signatures it detects.
  if (file === scannerSource) {
    continue;
  }
  if (secretPatterns.some((pattern) => pattern.test(contents))) {
    violations.push(`${file}: probable credential material`);
  }
}

if (violations.length > 0) {
  process.stderr.write(`Repository secret scan failed:\n${violations.join('\n')}\n`);
  process.exit(1);
}
process.stdout.write('Repository secret baseline passed.\n');
