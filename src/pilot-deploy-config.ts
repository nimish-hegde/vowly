import { createHash } from 'node:crypto';

export interface CloudRunEnvVar {
  name: string;
  value?: string;
  valueFrom?: {
    secretKeyRef?: {
      name?: string;
      key?: string;
    };
  };
}

export interface CloudRunContainerSpec {
  name: string;
  image?: string;
  env?: CloudRunEnvVar[];
  ports?: Array<{ containerPort?: number; name?: string }>;
  resources?: { limits?: Record<string, string> };
  startupProbe?: {
    tcpSocket?: { port?: number };
    httpGet?: { path?: string; port?: number };
    timeoutSeconds?: number;
    periodSeconds?: number;
    failureThreshold?: number;
  };
}

export interface CloudRunTemplateShape {
  metadata?: {
    annotations?: Record<string, string>;
  };
  spec?: {
    containerConcurrency?: number;
    serviceAccountName?: string;
    containers?: CloudRunContainerSpec[];
  };
}

export interface CloudRunResourceShape {
  metadata?: {
    name?: string;
    annotations?: Record<string, string>;
  };
  spec?: {
    template?: CloudRunTemplateShape;
    containerConcurrency?: number;
    serviceAccountName?: string;
    containers?: CloudRunContainerSpec[];
  };
}

export interface SanitizedEnvDiff {
  container: string;
  name: string;
  change: 'added' | 'removed' | 'value_changed' | 'source_changed' | 'secret_changed';
  detail: string;
}

export interface SanitizedAnnotationDiff {
  key: string;
  baseline: string | null;
  candidate: string | null;
}

export interface DeploymentComparisonReport {
  hasDrift: boolean;
  hasBlockingIssues: boolean;
  envDiffs: SanitizedEnvDiff[];
  annotationDiffs: SanitizedAnnotationDiff[];
  blockingIssues: string[];
  warnings: string[];
}

const GEMINI_REQUIRED_VARS = [
  'VOWLY_GEMINI_CONFIGURATION_VERIFIED',
  'VOWLY_GEMINI_PROJECT',
  'VOWLY_GEMINI_REGION',
  'VOWLY_GEMINI_INPUT_NANODOLLARS',
  'VOWLY_GEMINI_OUTPUT_NANODOLLARS',
  'VOWLY_GEMINI_DISCLOSURE',
] as const;

const TRACKED_ANNOTATIONS = [
  'run.googleapis.com/cpu-throttling',
  'run.googleapis.com/startup-cpu-boost',
  'autoscaling.knative.dev/minScale',
  'autoscaling.knative.dev/maxScale',
  'run.googleapis.com/maxScale',
  'run.googleapis.com/container-dependencies',
  'run.googleapis.com/invoker-iam-disabled',
  'run.googleapis.com/ingress',
] as const;

const SCANNER_FORBIDDEN_ENV_PREFIXES = ['SUPABASE_', 'VOWLY_', 'GEMINI_'];

type NormalizedEnvEntry =
  | { kind: 'literal'; hash: string }
  | { kind: 'secret'; secretName: string; key: string };

function normalizeRevisionTemplate(resource: CloudRunResourceShape): {
  annotations: Record<string, string>;
  containers: CloudRunContainerSpec[];
} {
  if (resource.spec?.template) {
    return {
      annotations: {
        ...resource.metadata?.annotations,
        ...resource.spec.template.metadata?.annotations,
      },
      containers: resource.spec.template.spec?.containers ?? [],
    };
  }
  return {
    annotations: resource.metadata?.annotations ?? {},
    containers: resource.spec?.containers ?? [],
  };
}

function summarizeEnvVar(entry: CloudRunEnvVar): NormalizedEnvEntry {
  if (entry.valueFrom?.secretKeyRef) {
    return {
      kind: 'secret',
      secretName: entry.valueFrom.secretKeyRef.name ?? 'unknown',
      key: entry.valueFrom.secretKeyRef.key ?? 'unknown',
    };
  }
  const hash = createHash('sha256').update(entry.value ?? '', 'utf8').digest('hex').slice(0, 8);
  return { kind: 'literal', hash };
}

function toEnvMap(container: CloudRunContainerSpec | undefined): Map<string, NormalizedEnvEntry> {
  const map = new Map<string, NormalizedEnvEntry>();
  for (const item of container?.env ?? []) {
    map.set(item.name, summarizeEnvVar(item));
  }
  return map;
}

function findPrimaryAppContainer(containers: CloudRunContainerSpec[]): CloudRunContainerSpec | undefined {
  return (
    containers.find((c) => c.name === 'pilot') ??
    containers.find((c) => c.ports?.some((p) => p.containerPort === 8080)) ??
    containers.find((c) => c.name !== 'scanner')
  );
}

function findSecondaryContainers(
  containers: CloudRunContainerSpec[],
  primary: CloudRunContainerSpec | undefined,
): CloudRunContainerSpec[] {
  return containers.filter((c) => c !== primary);
}

/**
 * Parses a Cloud Run JSON manifest without ever leaking raw file contents or
 * JSON.parse error snippets (which can include literal credentials on single-line files).
 */
export function parseSanitizedCloudRunManifest(raw: string, label: string): CloudRunResourceShape {
  try {
    const parsed: unknown = JSON.parse(raw.replace(/^\uFEFF/, ''));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('non-object');
    }
    return parsed as CloudRunResourceShape;
  } catch {
    throw new Error(`Invalid ${label} manifest: expected a valid Cloud Run JSON object.`);
  }
}

/**
 * Compares two Cloud Run service or revision JSON manifests without printing
 * raw literal env values, URLs, credentials, or secret payloads.
 */
export function comparePilotDeploymentConfigs(
  baseline: CloudRunResourceShape,
  candidate: CloudRunResourceShape,
): DeploymentComparisonReport {
  const base = normalizeRevisionTemplate(baseline);
  const cand = normalizeRevisionTemplate(candidate);

  const basePrimary = findPrimaryAppContainer(base.containers);
  const candPrimary = findPrimaryAppContainer(cand.containers);

  const containerPairs: Array<{
    label: string;
    base?: CloudRunContainerSpec;
    cand?: CloudRunContainerSpec;
  }> = [];

  if (basePrimary || candPrimary) {
    const label = candPrimary?.name ?? basePrimary?.name ?? 'pilot';
    containerPairs.push({ label, base: basePrimary, cand: candPrimary });
  }

  const baseSecondary = findSecondaryContainers(base.containers, basePrimary);
  const candSecondary = findSecondaryContainers(cand.containers, candPrimary);
  const secondaryNames = new Set([
    ...baseSecondary.map((c) => c.name),
    ...candSecondary.map((c) => c.name),
  ]);
  for (const name of [...secondaryNames].sort()) {
    containerPairs.push({
      label: name,
      base: baseSecondary.find((c) => c.name === name),
      cand: candSecondary.find((c) => c.name === name),
    });
  }

  const envDiffs: SanitizedEnvDiff[] = [];
  for (const { label: container, base: baseContainer, cand: candContainer } of containerPairs) {
    const baseEnv = toEnvMap(baseContainer);
    const candEnv = toEnvMap(candContainer);
    const keys = new Set([...baseEnv.keys(), ...candEnv.keys()]);

    for (const name of [...keys].sort()) {
      const b = baseEnv.get(name);
      const c = candEnv.get(name);
      if (b && !c) {
        envDiffs.push({
          container,
          name,
          change: 'removed',
          detail: b.kind === 'secret'
            ? `removed secret ref (${b.secretName}:${b.key})`
            : `removed literal [${b.hash}]`,
        });
      } else if (!b && c) {
        envDiffs.push({
          container,
          name,
          change: 'added',
          detail: c.kind === 'secret'
            ? `added secret ref (${c.secretName}:${c.key})`
            : `added literal [${c.hash}]`,
        });
      } else if (b && c) {
        if (b.kind !== c.kind) {
          envDiffs.push({
            container,
            name,
            change: 'source_changed',
            detail: `${b.kind} -> ${c.kind}`,
          });
        } else if (b.kind === 'literal' && c.kind === 'literal' && b.hash !== c.hash) {
          envDiffs.push({
            container,
            name,
            change: 'value_changed',
            detail: `literal sha256[${b.hash}] -> sha256[${c.hash}]`,
          });
        } else if (
          b.kind === 'secret' &&
          c.kind === 'secret' &&
          (b.secretName !== c.secretName || b.key !== c.key)
        ) {
          envDiffs.push({
            container,
            name,
            change: 'secret_changed',
            detail: `secret ${b.secretName}:${b.key} -> ${c.secretName}:${c.key}`,
          });
        }
      }
    }
  }

  const annotationDiffs: SanitizedAnnotationDiff[] = [];
  for (const key of TRACKED_ANNOTATIONS) {
    const bVal = base.annotations[key] ?? null;
    const cVal = cand.annotations[key] ?? null;
    if (bVal !== cVal) {
      annotationDiffs.push({ key, baseline: bVal, candidate: cVal });
    }
  }

  const blockingIssues: string[] = [];
  const warnings: string[] = [];

  const pilot = candPrimary;
  const scanner = cand.containers.find((c) => c.name === 'scanner');
  const pilotEnv = new Map((pilot?.env ?? []).map((e) => [e.name, e]));

  // Detect unintended Vertex AI extraction drift even across single -> multi-container renames.
  const baseHadGemini = (basePrimary?.env ?? []).some((e) => e.name === 'VOWLY_GEMINI_CONFIGURATION_VERIFIED');
  const presentGemini = GEMINI_REQUIRED_VARS.filter((name) => pilotEnv.has(name));
  const missingGemini = GEMINI_REQUIRED_VARS.filter((name) => !pilotEnv.has(name));

  if (presentGemini.length > 0 && missingGemini.length > 0) {
    blockingIssues.push(
      `Incomplete Gemini extraction configuration; missing: ${missingGemini.join(', ')}.`,
    );
  } else if (baseHadGemini && missingGemini.length === GEMINI_REQUIRED_VARS.length) {
    warnings.push(
      `Baseline had Gemini extraction enabled, but candidate dropped all VOWLY_GEMINI_* env vars (${missingGemini.join(', ')}).`,
    );
  }

  // Cost / billing guardrails
  if (cand.annotations['run.googleapis.com/cpu-throttling'] === 'false') {
    blockingIssues.push('cpu-throttling is disabled (instance-based billing violates request-based cost constraint).');
  }
  const minScale = cand.annotations['autoscaling.knative.dev/minScale'];
  if (minScale && minScale !== '0') {
    blockingIssues.push(`minScale is ${minScale}; expected 0 for scale-to-zero.`);
  }
  const maxScale = cand.annotations['autoscaling.knative.dev/maxScale'] ?? cand.annotations['run.googleapis.com/maxScale'];
  if (maxScale && Number(maxScale) > 1) {
    warnings.push(`maxScale is ${maxScale}; staging policy targets max 1.`);
  }

  // Sidecar scanner invariants
  const scannerVerified = pilotEnv.get('VOWLY_ATTACHMENT_SCANNER_VERIFIED')?.value === 'true';
  if (scannerVerified && !scanner) {
    blockingIssues.push('VOWLY_ATTACHMENT_SCANNER_VERIFIED=true is set without a scanner sidecar container.');
  }
  if (scannerVerified && !pilotEnv.has('SUPABASE_SERVICE_ROLE_KEY')) {
    blockingIssues.push('VOWLY_ATTACHMENT_SCANNER_VERIFIED=true is set without SUPABASE_SERVICE_ROLE_KEY.');
  }
  if (scanner) {
    if ((scanner.ports?.length ?? 0) > 0) {
      blockingIssues.push('Scanner sidecar must not declare ingress ports.');
    }
    if (cand.annotations['run.googleapis.com/startup-cpu-boost'] !== 'true') {
      warnings.push('startup-cpu-boost should be true when the ClamAV scanner sidecar is enabled.');
    }
    if (scanner.startupProbe?.tcpSocket?.port === 3310) {
      blockingIssues.push(
        'Scanner sidecar defines a tcpSocket startupProbe on port 3310; Cloud Run probes 0.0.0.0 while clamd binds 127.0.0.1 only.',
      );
    }
    if (cand.annotations['run.googleapis.com/container-dependencies']) {
      warnings.push(
        'container-dependencies is set; pilot waits on loopback zPING/PONG directly so sidecar dependency probe gates are unnecessary.',
      );
    }
    for (const envVar of scanner.env ?? []) {
      if (envVar.valueFrom?.secretKeyRef || SCANNER_FORBIDDEN_ENV_PREFIXES.some((p) => envVar.name.startsWith(p))) {
        blockingIssues.push(`Scanner container must not receive application credentials or secret ${envVar.name}.`);
      }
    }
  }

  return {
    hasDrift: envDiffs.length > 0 || annotationDiffs.length > 0,
    hasBlockingIssues: blockingIssues.length > 0,
    envDiffs,
    annotationDiffs,
    blockingIssues,
    warnings,
  };
}

/**
 * Formats a human-readable, secret-free summary of configuration drift.
 */
export function formatSanitizedDeploymentDiff(report: DeploymentComparisonReport): string {
  const lines: string[] = [];
  if (report.envDiffs.length === 0 && report.annotationDiffs.length === 0) {
    lines.push('Environment and runtime annotations match baseline.');
  } else {
    for (const diff of report.envDiffs) {
      lines.push(`[env:${diff.container}] ${diff.change.toUpperCase()} ${diff.name}: ${diff.detail}`);
    }
    for (const ann of report.annotationDiffs) {
      lines.push(`[annotation] ${ann.key}: ${ann.baseline ?? '(unset)'} -> ${ann.candidate ?? '(unset)'}`);
    }
  }
  for (const issue of report.blockingIssues) {
    lines.push(`[BLOCKER] ${issue}`);
  }
  for (const warning of report.warnings) {
    lines.push(`[WARNING] ${warning}`);
  }
  return lines.join('\n');
}
