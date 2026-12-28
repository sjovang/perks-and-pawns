import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function runResolver(firstPage: unknown, secondPage?: unknown, overrides: Record<string, string> = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'managed-cert-test-'));
  directories.push(directory);
  const output = join(directory, 'github-env');
  writeFileSync(output, '');
  writeFileSync(join(directory, 'az'), `#!/usr/bin/env bash
if [ "$1" = cloud ]; then
  echo 'https://management.azure.com/'
elif [ "$1" = rest ]; then
  case "$*" in
    *page=2*) printf '%s' "$SECOND_PAGE" ;;
    *) printf '%s' "$FIRST_PAGE" ;;
  esac
else
  exit 1
fi
`, { mode: 0o755 });
  const result = spawnSync('bash', [resolve('scripts/resolve-managed-certificate.sh')], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${directory}:${process.env.PATH}`,
      CUSTOM_DOMAIN: 'chess.liasis.dev',
      CUSTOM_DOMAIN_CERTIFICATE_ID: '',
      APP_NAME: 'perks-and-pawns',
      RESOURCE_GROUP: 'production',
      GITHUB_ENV: output,
      FIRST_PAGE: JSON.stringify(firstPage),
      SECOND_PAGE: JSON.stringify(secondPage ?? { value: [] }),
      ...overrides,
    },
  });
  return { ...result, output: readFileSync(output, 'utf8') };
}

describe('managed certificate resolution', () => {
  it('finds a CN-prefixed subject on a later page, ignoring case', () => {
    const result = runResolver(
      { value: [], nextLink: 'https://management.azure.com/next?page=2' },
      { value: [{ id: '/certificates/match', properties: { subjectName: 'CN=CHESS.LIASIS.DEV' } }] },
    );
    expect(result.status).toBe(0);
    expect(result.output).toBe('CUSTOM_DOMAIN_CERTIFICATE_ID=/certificates/match\n');
  });

  it('fails if there is no matching certificate or multiple matches', () => {
    const missing = runResolver({ value: [{ id: '/other', properties: { subjectName: 'other.example.com' } }] });
    expect(missing.status).not.toBe(0);
    expect(missing.stdout).toContain('No managed certificate');
    const ambiguous = runResolver({ value: [
      { id: '/first', properties: { subjectName: 'chess.liasis.dev' } },
      { id: '/second', properties: { subjectName: 'CN=chess.liasis.dev' } },
    ] });
    expect(ambiguous.status).not.toBe(0);
    expect(ambiguous.stdout).toContain('Multiple managed certificates');
  });

  it('rejects invalid responses and pagination outside Azure Resource Manager', () => {
    expect(runResolver({}).status).not.toBe(0);
    const result = runResolver({ value: [], nextLink: 'https://example.com/next' });
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain('Unexpected managed certificate pagination URL');
  });

  it('preserves an explicitly configured certificate ID', () => {
    const result = runResolver({}, undefined, { CUSTOM_DOMAIN_CERTIFICATE_ID: '/custom/certificate' });
    expect(result.status).toBe(0);
    expect(result.output).toBe('');
  });
});
