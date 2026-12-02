import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  comparePilotDeploymentConfigs,
  formatSanitizedDeploymentDiff,
  parseSanitizedCloudRunManifest,
  type CloudRunResourceShape,
} from './pilot-deploy-config.ts';

function makeManifest(overrides: Partial<CloudRunResourceShape> = {}): CloudRunResourceShape {
  return {
    metadata: { name: 'vowly-pilot-staging' },
    spec: {
      template: {
        metadata: {
          annotations: {
            'run.googleapis.com/cpu-throttling': 'true',
            'run.googleapis.com/startup-cpu-boost': 'true',
            'autoscaling.knative.dev/maxScale': '1',
          },
        },
        spec: {
          containers: [
            {
              name: 'pilot',
              env: [
                { name: 'VOWLY_PILOT_ORIGIN', value: 'https://staging.example.test' },
                { name: 'SUPABASE_URL', value: 'https://supabase.example.test' },
                { name: 'SUPABASE_PUBLISHABLE_KEY', value: 'sb_publishable_secret_token' },
                { name: 'VOWLY_WORKSPACE_DATABASE_URL', valueFrom: { secretKeyRef: { name: 'ws-db', key: 'latest' } } },
                { name: 'SUPABASE_SERVICE_ROLE_KEY', valueFrom: { secretKeyRef: { name: 'sr-key', key: '1' } } },
                { name: 'VOWLY_ATTACHMENT_SCANNER_VERIFIED', value: 'true' },
                { name: 'VOWLY_GEMINI_CONFIGURATION_VERIFIED', value: 'true' },
                { name: 'VOWLY_GEMINI_PROJECT', value: 'proj-synthetic' },
                { name: 'VOWLY_GEMINI_REGION', value: 'us' },
                { name: 'VOWLY_GEMINI_INPUT_NANODOLLARS', value: '330' },
                { name: 'VOWLY_GEMINI_OUTPUT_NANODOLLARS', value: '2750' },
                { name: 'VOWLY_GEMINI_DISCLOSURE', value: 'Synthetic UAT only' },
              ],
            },
            {
              name: 'scanner',
              resources: { limits: { cpu: '1', memory: '3Gi' } },
            },
          ],
        },
      },
    },
    ...overrides,
  };
}

test('detects dropped Gemini env vars and missing startup CPU boost without leaking literal values', () => {
  const baseline = makeManifest();
  baseline.spec!.template!.spec!.containers = [
    {
      ...baseline.spec!.template!.spec!.containers![0]!,
      name: 'vowly-pilot-1',
      ports: [{ containerPort: 8080 }],
    },
  ];
  const candidate = makeManifest();
  const tpl = candidate.spec!.template!;
  tpl.metadata!.annotations!['run.googleapis.com/startup-cpu-boost'] = 'false';
  tpl.spec!.containers![0]!.env = tpl.spec!.containers![0]!.env!.filter(
    (e) => !e.name.startsWith('VOWLY_GEMINI_'),
  );
  tpl.spec!.containers![0]!.env![2] = {
    name: 'SUPABASE_PUBLISHABLE_KEY',
    value: 'sb_publishable_NEVER_PRINT_THIS_VALUE',
  };

  const report = comparePilotDeploymentConfigs(baseline, candidate);
  assert.equal(report.hasDrift, true);
  assert.equal(report.hasBlockingIssues, false);
  assert.ok(report.envDiffs.some((d) => d.name === 'VOWLY_GEMINI_REGION' && d.change === 'removed'));
  assert.ok(report.envDiffs.some((d) => d.name === 'SUPABASE_PUBLISHABLE_KEY' && d.change === 'value_changed'));
  assert.ok(report.warnings.some((w) => /dropped all VOWLY_GEMINI_/i.test(w)));
  assert.ok(report.warnings.some((w) => /startup-cpu-boost/i.test(w)));

  const formatted = formatSanitizedDeploymentDiff(report);
  assert.doesNotMatch(formatted, /NEVER_PRINT_THIS_VALUE/);
  assert.doesNotMatch(formatted, /sb_publishable_secret_token/);
  assert.doesNotMatch(formatted, /proj-synthetic/);
  assert.doesNotMatch(formatted, /Synthetic UAT only/);
});

test('flags partial Gemini env group, sidecar tcpSocket startupProbe, billing violations, and scanner credential leakage as blockers', () => {
  const baseline = makeManifest();
  baseline.spec!.template!.spec!.containers = [
    {
      ...baseline.spec!.template!.spec!.containers![0]!,
      name: 'vowly-pilot-1',
      ports: [{ containerPort: 8080 }],
    },
  ];
  const candidate = makeManifest();
  const tpl = candidate.spec!.template!;
  tpl.metadata!.annotations!['run.googleapis.com/cpu-throttling'] = 'false';
  tpl.metadata!.annotations!['autoscaling.knative.dev/minScale'] = '1';
  tpl.spec!.containers![0]!.env = tpl.spec!.containers![0]!.env!.filter(
    (e) => e.name !== 'VOWLY_GEMINI_REGION' && e.name !== 'SUPABASE_SERVICE_ROLE_KEY',
  );
  tpl.spec!.containers![1]!.startupProbe = { tcpSocket: { port: 3310 } };
  tpl.spec!.containers![1]!.ports = [{ containerPort: 3310 }];
  tpl.spec!.containers![1]!.env = [
    { name: 'SUPABASE_SERVICE_ROLE_KEY', valueFrom: { secretKeyRef: { name: 'sr-key', key: '1' } } },
  ];

  const report = comparePilotDeploymentConfigs(baseline, candidate);
  assert.equal(report.hasBlockingIssues, true);
  assert.ok(report.blockingIssues.some((i) => /Incomplete Gemini.*VOWLY_GEMINI_REGION/.test(i)));
  assert.ok(report.blockingIssues.some((i) => /must not declare ingress ports/i.test(i)));
  assert.ok(report.blockingIssues.some((i) => /tcpSocket startupProbe on port 3310/.test(i)));
  assert.ok(report.blockingIssues.some((i) => /cpu-throttling is disabled/.test(i)));
  assert.ok(report.blockingIssues.some((i) => /minScale is 1/.test(i)));
  assert.ok(report.blockingIssues.some((i) => /without SUPABASE_SERVICE_ROLE_KEY/.test(i)));
  assert.ok(report.blockingIssues.some((i) => /Scanner container must not receive.*SUPABASE_SERVICE_ROLE_KEY/.test(i)));
});

test('reports no drift when normalized service manifests match', () => {
  const report = comparePilotDeploymentConfigs(makeManifest(), makeManifest());
  assert.equal(report.hasDrift, false);
  assert.equal(report.hasBlockingIssues, false);
  assert.equal(report.warnings.length, 0);
  assert.match(formatSanitizedDeploymentDiff(report), /match baseline/i);
});

test('sanitizes malformed single-line JSON manifests without leaking embedded credentials', () => {
  const secret = 'SYNTHETIC_SECRET_TOKEN_NEVER_PRINT_987654';
  const malformed = `{"spec":{"containers":[{"env":[{"name":"API_KEY","value":"${secret}"}]`;

  assert.throws(
    () => parseSanitizedCloudRunManifest(malformed, 'candidate'),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /Invalid candidate manifest/);
      assert.doesNotMatch(error.message, new RegExp(secret));
      return true;
    },
  );

  const dir = mkdtempSync(join(tmpdir(), 'vowly-deploy-diff-'));
  try {
    const baseFile = join(dir, 'baseline.json');
    const candFile = join(dir, 'candidate.json');
    writeFileSync(baseFile, JSON.stringify(makeManifest()), 'utf8');
    writeFileSync(candFile, malformed, 'utf8');

    const res = spawnSync(process.execPath, ['scripts/compare-pilot-deploy.ts', baseFile, candFile], {
      encoding: 'utf8',
    });
    assert.equal(res.status, 2);
    assert.match(res.stderr, /Invalid candidate manifest/);
    assert.doesNotMatch(res.stderr, new RegExp(secret));
    assert.doesNotMatch(res.stdout, new RegExp(secret));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
