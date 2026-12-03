type FieldLabels<T extends object> = Partial<Record<keyof T, string>>;

function equalField(first: unknown, second: unknown): boolean {
  if (Array.isArray(first) && Array.isArray(second)) {
    return first.length === second.length && first.every((value, index) => value === second[index]);
  }
  return Object.is(first, second);
}

export function workspaceFormChanges<T extends object>(
  original: T,
  draft: Partial<T>,
  current: T,
  fields: FieldLabels<T>,
  linkedFields: (keyof T)[] = [],
) {
  const patch: Partial<T> = {};
  const conflicts: Array<{ label: string; saved: unknown; proposed: unknown }> = [];
  const linkedEdit = linkedFields.some((key) => !equalField(original[key], draft[key]));
  for (const key of Object.keys(fields) as Array<keyof T>) {
    const value = draft[key];
    const changed = !equalField(original[key], value) || (linkedEdit && linkedFields.includes(key));
    if (!changed || equalField(current[key], value)) continue;
    patch[key] = value;
    if (!equalField(current[key], original[key])) {
      conflicts.push({ label: fields[key]!, saved: current[key], proposed: value });
    }
  }
  return { patch, conflicts };
}

export function confirmWorkspaceFormChanges(
  conflicts: Array<{ label: string; saved: unknown; proposed: unknown }>,
  formatList: (ids: string[]) => string = (ids) => ids.join(', '),
) {
  if (!conflicts.length) return true;
  const describe = (value: unknown): string =>
    (Array.isArray(value) ? formatList(value) : String(value ?? '')) || 'Empty';
  const details = conflicts.map(({ label, saved, proposed }) =>
    `${label}\nSaved: ${describe(saved)}\nYour edit: ${describe(proposed)}`,
  ).join('\n\n');
  return window.confirm(`Another edit changed these fields after you opened this form. Review the values before replacing them.\n\n${details}\n\nSave your edits over the values shown?`);
}

export interface NoteDraftState {
  base: string;
  draft: string;
  saveFailed: boolean;
}

export function reconcileNoteDraft(
  state: NoteDraftState,
  saved: string
): {
  nextState: NoteDraftState | null;
  pendingPatch: string | undefined;
  conflictSavedNote: string | null;
} {
  if (state.draft === saved) {
    if (state.base !== saved || state.saveFailed) {
      return {
        nextState: { base: saved, draft: saved, saveFailed: false },
        pendingPatch: undefined,
        conflictSavedNote: null,
      };
    }
    return { nextState: null, pendingPatch: undefined, conflictSavedNote: null };
  }
  if (state.draft === state.base && saved !== state.base) {
    return {
      nextState: { base: saved, draft: saved, saveFailed: false },
      pendingPatch: undefined,
      conflictSavedNote: null,
    };
  }
  const { patch, conflicts } = workspaceFormChanges(
    { notes: state.base },
    { notes: state.draft },
    { notes: saved },
    { notes: 'Notes' }
  );
  return {
    nextState: null,
    pendingPatch: conflicts.length > 0 ? undefined : patch.notes,
    conflictSavedNote: conflicts.length > 0 ? String(conflicts[0]!.saved ?? '') : null,
  };
}
