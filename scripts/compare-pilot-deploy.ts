import { readFileSync } from 'node:fs';
import {
  comparePilotDeploymentConfigs,
  formatSanitizedDeploymentDiff,
  parseSanitizedCloudRunManifest,
} from '../src/pilot-deploy-config.ts';

function readManifest(filePath: string, label: string) {
  let raw: string;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch {
    console.error(`Unable to read ${label} manifest file.`);
    process.exit(2);
  }
  try {
    return parseSanitizedCloudRunManifest(raw, label);
  } catch (error) {
    console.error(error instanceof Error ? error.message : `Invalid ${label} manifest.`);
    process.exit(2);
  }
}

const [baselinePath, candidatePath] = process.argv.slice(2);
if (!baselinePath || !candidatePath) {
  console.error('Usage: node scripts/compare-pilot-deploy.ts <baseline.json> <candidate.json>');
  process.exit(2);
}

const baseline = readManifest(baselinePath, 'baseline');
const candidate = readManifest(candidatePath, 'candidate');
const report = comparePilotDeploymentConfigs(baseline, candidate);

console.log(formatSanitizedDeploymentDiff(report));
if (report.hasBlockingIssues) {
  process.exit(1);
}
