import { readFileSync } from 'node:fs';
import {
  comparePilotDeploymentConfigs,
  formatSanitizedDeploymentDiff,
  type CloudRunResourceShape,
} from '../src/pilot-deploy-config.ts';

const [baselinePath, candidatePath] = process.argv.slice(2);
if (!baselinePath || !candidatePath) {
  console.error('Usage: node scripts/compare-pilot-deploy.ts <baseline.json> <candidate.json>');
  process.exit(2);
}

const baseline = JSON.parse(readFileSync(baselinePath, 'utf8').replace(/^\uFEFF/, '')) as CloudRunResourceShape;
const candidate = JSON.parse(readFileSync(candidatePath, 'utf8').replace(/^\uFEFF/, '')) as CloudRunResourceShape;
const report = comparePilotDeploymentConfigs(baseline, candidate);

console.log(formatSanitizedDeploymentDiff(report));
if (report.hasBlockingIssues) {
  process.exit(1);
}
