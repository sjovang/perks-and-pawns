import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const subscription = '11111111-1111-1111-1111-111111111111';
const group = 'rg-beta';
const registryId = `/subscriptions/${subscription}/resourceGroups/${group}/providers/Microsoft.ContainerRegistry/registries/acrperksandpawns12345678`;
const registry = { id: registryId, name: 'acrperksandpawns12345678', loginServer: 'acrperksandpawns12345678.azurecr.io' };

function discover(options: {
  exists?: string;
  stacks?: unknown;
  managed?: unknown;
  registries?: unknown;
  fail?: string;
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'deploy-registry-'));
  try {
    const az = join(dir, 'az');
    const output = join(dir, 'output');
    writeFileSync(az, `#!/bin/bash
set -eu
cmd="$1 $2 $3"
if [ "$cmd" = "\${FAIL_COMMAND:-}" ]; then exit 1; fi
case "$cmd" in
  "group exists --name") printf '%s\\n' "$GROUP_EXISTS" ;;
  "stack sub list") printf '%s\\n' "$STACKS" ;;
  "stack sub show") printf '%s\\n' "$MANAGED" ;;
  "acr list --resource-group") printf '%s\\n' "$REGISTRIES" ;;
  *) echo "Unexpected command: $cmd" >&2; exit 1 ;;
esac
`, { mode: 0o755 });
    writeFileSync(output, '');
    const result = spawnSync('bash', ['scripts/deploy-registry.sh'], {
      cwd: resolve('.'),
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        GITHUB_OUTPUT: output,
        RESOURCE_GROUP: group,
        AZURE_SUBSCRIPTION_ID: subscription,
        APP_NAME: 'perks-and-pawns',
        STACK_NAME: 'perks-and-pawns-beta-neu',
        GROUP_EXISTS: options.exists ?? 'true',
        STACKS: JSON.stringify(options.stacks ?? ['perks-and-pawns-beta-neu']),
        MANAGED: JSON.stringify('managed' in options ? options.managed : [{ id: registryId }]),
        REGISTRIES: JSON.stringify(options.registries ?? [registry]),
        FAIL_COMMAND: options.fail ?? '',
      },
    });
    return { status: result.status, stderr: result.stderr, output: readFileSync(output, 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('deployment registry discovery', () => {
  it('reuses the registry managed by the selected stack, including an incomplete first release', () => {
    const result = discover();
    expect(result.status).toBe(0);
    expect(result.output).toBe(`bootstrap=false\nregistry=${registry.name}\nlogin_server=${registry.loginServer}\n`);
  });

  it('bootstraps only when the resource group or target registry is absent', () => {
    for (const options of [
      { exists: 'false' },
      { stacks: [], registries: [] },
      { managed: [], registries: [] },
      { managed: [{ id: registryId }], registries: [] },
    ]) {
      const result = discover(options);
      expect(result.status).toBe(0);
      expect(result.output).toBe('bootstrap=true\n');
    }
  });

  it('fails closed on errors, malformed responses, unmanaged or ambiguous registries', () => {
    const other = { ...registry, id: `${registryId}extra`, name: `${registry.name}extra` };
    for (const options of [
      { fail: 'group exists --name' },
      { fail: 'stack sub list' },
      { fail: 'stack sub show' },
      { fail: 'acr list --resource-group' },
      { exists: 'unexpected' },
      { stacks: {} },
      { managed: null },
      { registries: {} },
      { registries: [{ ...registry, id: `${registryId}/unexpected` }] },
      { registries: [{ ...registry, name: 'wrong-name' }] },
      { stacks: [], registries: [registry] },
      { managed: [{ id: registryId }, { id: other.id }], registries: [registry, other] },
      { registries: [{ ...registry, loginServer: 'bad\nhost' }] },
    ]) {
      const result = discover(options);
      expect(result.status, JSON.stringify(options)).not.toBe(0);
      expect(result.output).toBe('');
    }
  });
});

describe('release workflow', () => {
  it('keeps reconciliation and migrations ahead of both first-release and revision promotion', () => {
    const workflow = readFileSync('.github/workflows/deploy-beta.yml', 'utf8');
    const steps = [
      'name: Discover existing registry',
      'name: Deploy foundation',
      'name: Build and push image',
      'name: Deploy workloads with the current app image',
      'name: Run database migrations',
      'name: Create the app (first release)',
      'name: Release new revision behind a traffic switch',
      'name: Smoke test',
    ];
    const positions = steps.map(step => workflow.indexOf(step));
    expect(positions.every(position => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(workflow).toContain("if: steps.registry.outputs.bootstrap == 'true'");
    expect(workflow).toContain("if: steps.workloads.outputs.first_release == 'true'");
    expect(workflow).toContain("if: steps.workloads.outputs.first_release == 'false'");
    expect(workflow).toContain('deployWorkloads=true deployApp="$deploy_app"');
    expect(workflow).toContain('deploy_app=$([ "$first" = true ] && echo false || echo true)');
    expect(workflow).toContain('appImage="${current:-$IMAGE}"');
    expect(workflow).toContain('@${{ steps.image.outputs.digest }}');
    execFileSync('bash', ['-n', 'scripts/deploy-registry.sh']);
  });
});
