import assert from 'node:assert/strict';
import test from 'node:test';
import { reconcileNoteDraft, workspaceFormChanges } from './workspaceFormChanges.ts';

test('a reloaded workspace form sends only fields the user changed', () => {
  const original = { name: 'Wedding', location: 'Ottawa', budgetTarget: 1000 };
  const current = { ...original, location: 'Montréal' };
  const draft = { ...original, budgetTarget: 1200 };
  const fields = { name: 'Name', location: 'Location', budgetTarget: 'Budget' };
  assert.deepEqual(workspaceFormChanges(original, draft, current, fields), {
    patch: { budgetTarget: 1200 },
    conflicts: [],
  });
});

test('overlapping changes carry exact values for explicit review', () => {
  const fields = { name: 'Name', guests: 'Guests' };
  assert.deepEqual(workspaceFormChanges(
    { name: 'Ceremony', guests: 10 },
    { name: 'Ceremony', guests: 20 },
    { name: 'Dinner', guests: 30 },
    fields
  ), {
    patch: { guests: 20 },
    conflicts: [{ label: 'Guests', saved: 30, proposed: 20 }],
  });
});

test('linked pricing fields are reconciled together without treating copied links as changes', () => {
  const original = { eventIds: ['event-a'], estimate: 100, allowance: 100 };
  const draft = { ...original, eventIds: ['event-a'], estimate: 120 };
  const current = { ...original, eventIds: ['event-b'], allowance: 110 };
  assert.deepEqual(workspaceFormChanges(original, draft, current, {
    eventIds: 'Events', estimate: 'Estimate', allowance: 'Allowance',
  }, ['estimate', 'allowance']), {
    patch: { estimate: 120, allowance: 100 },
    conflicts: [{ label: 'Allowance', saved: 110, proposed: 100 }],
  });
});

test('vendor note reconciliation avoids redundant writes, preserves conflict edits, and recovers cleanly', () => {
  // Unchanged note produces zero patch
  assert.deepEqual(reconcileNoteDraft({ base: 'Initial', draft: 'Initial', saveFailed: false }, 'Initial'), {
    nextState: null, pendingPatch: undefined, conflictSavedNote: null,
  });

  // Ordinary local edit produces a note patch
  assert.deepEqual(reconcileNoteDraft({ base: 'Initial', draft: 'Updated', saveFailed: false }, 'Initial'), {
    nextState: null, pendingPatch: 'Updated', conflictSavedNote: null,
  });

  // Untouched draft syncs automatically after reload from another session
  assert.deepEqual(reconcileNoteDraft({ base: 'Initial', draft: 'Initial', saveFailed: false }, 'Session B saved'), {
    nextState: { base: 'Session B saved', draft: 'Session B saved', saveFailed: false },
    pendingPatch: undefined, conflictSavedNote: null,
  });

  // Conflicting reload preserves both saved note and pending edit without silent overwrite
  assert.deepEqual(reconcileNoteDraft({ base: 'Initial', draft: 'Session A pending', saveFailed: true }, 'Session B newer'), {
    nextState: null, pendingPatch: undefined, conflictSavedNote: 'Session B newer',
  });

  // Converged save clears failure and advances base cleanly
  assert.deepEqual(reconcileNoteDraft({ base: 'Initial', draft: 'Session A pending', saveFailed: true }, 'Session A pending'), {
    nextState: { base: 'Session A pending', draft: 'Session A pending', saveFailed: false },
    pendingPatch: undefined, conflictSavedNote: null,
  });
});
