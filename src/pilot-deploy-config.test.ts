import assert from 'node:assert/strict';
import test from 'node:test';
import {
  comparePilotDeploymentConfigs,
  formatSanitizedDeploymentDiff,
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
  tpl.spec!.containers![1]!.env = [
    { name: 'SUPABASE_SERVICE_ROLE_KEY', valueFrom: { secretKeyRef: { name: 'sr-key', key: '1' } } },
  ];

  const report = comparePilotDeploymentConfigs(baseline, candidate);
  assert.equal(report.hasBlockingIssues, true);
  assert.ok(report.blockingIssues.some((i) => /Incomplete Gemini.*VOWLY_GEMINI_REGION/.test(i)));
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
