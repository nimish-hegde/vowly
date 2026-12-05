const MONTH_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

/**
 * Validates and formats year/month/day into YYYY-MM-DD in pure UTC,
 * ensuring leap years and month lengths are respected independently of local timezone.
 */
export function formatCalendarIsoDate(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return null;
  }
  if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    !Number.isFinite(dt.getTime()) ||
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Parses an unambiguous calendar date ("2027-08-13", "2027/08/13",
 * "January 15, 2027", "Aug 13, 2027", "13 August 2027") into canonical YYYY-MM-DD.
 * Returns null for empty, invalid (e.g. non-leap Feb 29), partial (missing year/day),
 * relative, or ambiguous numeric slash/dash formats (e.g. "03/04/2027", "01/15/2027").
 */
export function normalizeIsoDate(raw: string | undefined | null): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const isoMatch = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (isoMatch) {
    return formatCalendarIsoDate(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
  }

  const slashMatch = trimmed.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  if (slashMatch) {
    return formatCalendarIsoDate(Number(slashMatch[1]), Number(slashMatch[2]), Number(slashMatch[3]));
  }

  // "January 15, 2027", "Aug. 13th, 2027"
  const mdyMatch = trimmed.match(/^([A-Za-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/);
  if (mdyMatch) {
    const month = MONTH_MAP[mdyMatch[1].toLowerCase()];
    if (month) {
      return formatCalendarIsoDate(Number(mdyMatch[3]), month, Number(mdyMatch[2]));
    }
  }

  // "15 January 2027", "13th Aug., 2027"
  const dmyMatch = trimmed.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+)\.?,?\s+(\d{4})$/);
  if (dmyMatch) {
    const month = MONTH_MAP[dmyMatch[2].toLowerCase()];
    if (month) {
      return formatCalendarIsoDate(Number(dmyMatch[3]), month, Number(dmyMatch[1]));
    }
  }

  return null;
}

export interface MilestoneDateFields {
  label?: string;
  dueDate?: string;
}

/**
 * Normalizes an unambiguous milestone dueDate to YYYY-MM-DD, omits empty dates,
 * and preserves non-empty ambiguous/invalid dueDate strings unchanged so callers
 * can require explicit human resolution without inventing or dropping data.
 */
export function normalizeQuoteMilestone<T extends { dueDate?: string }>(milestone: T): T {
  if (typeof milestone.dueDate !== 'string') return milestone;
  const trimmed = milestone.dueDate.trim();
  if (!trimmed) {
    const copy = { ...milestone };
    delete copy.dueDate;
    return copy;
  }
  const normalized = normalizeIsoDate(trimmed);
  if (normalized) {
    return normalized === milestone.dueDate ? milestone : { ...milestone, dueDate: normalized };
  }
  return trimmed === milestone.dueDate ? milestone : { ...milestone, dueDate: trimmed };
}

export function findUnresolvedMilestoneDates<T extends MilestoneDateFields>(
  milestones: readonly T[] | undefined | null
): Array<{ index: number; label: string; rawDueDate: string }> {
  if (!milestones || milestones.length === 0) return [];
  const unresolved: Array<{ index: number; label: string; rawDueDate: string }> = [];
  milestones.forEach((m, index) => {
    if (typeof m.dueDate !== 'string') return;
    const trimmed = m.dueDate.trim();
    if (!trimmed) return;
    if (normalizeIsoDate(trimmed) === null) {
      unresolved.push({
        index,
        label: m.label?.trim() || `Milestone ${index + 1}`,
        rawDueDate: trimmed,
      });
    }
  });
  return unresolved;
}

export type MilestoneDeadlineEdit =
  | { kind: 'exact'; dueDate: string }
  | { kind: 'relative'; text: string }
  | { kind: 'clear' };

const RELATIVE_EVENT_DEADLINE_PATTERN =
  /^\s*(\d{1,4})\s*(?:days?|d)\s+(?:before|prior(?:\s+to)?)\s+(?:the\s+)?(?:wedding|event)(?:\s+(?:date|day))?\s*\.?\s*$/i;

/**
 * Transitions a milestone deadline between exact calendar date, relative/TBD text,
 * and cleared state without leaving conflicting dueDate or stale relativeDaysBeforeEvent
 * values behind, while preserving amounts, labels, and source evidence.
 */
export function applyMilestoneDeadlineEdit<
  T extends {
    dueDate?: string;
    relativeDaysBeforeEvent?: number;
    relativeDeadlineText?: string;
  },
>(milestone: T, edit: MilestoneDeadlineEdit): T {
  const base: T = { ...milestone };
  delete base.dueDate;
  delete base.relativeDaysBeforeEvent;
  delete base.relativeDeadlineText;

  if (edit.kind === 'clear') {
    // An explicit empty deadline survives partial-revision merging and JSON transport.
    base.relativeDeadlineText = '';
    return base;
  }
  if (edit.kind === 'exact') {
    const normalized = normalizeIsoDate(edit.dueDate);
    return normalized ? { ...base, dueDate: normalized } : milestone;
  }
  const text = edit.text.trim();
  if (!text) return milestone;
  base.relativeDeadlineText = text;
  const daysMatch = edit.text.match(RELATIVE_EVENT_DEADLINE_PATTERN);
  if (daysMatch) {
    const days = Number(daysMatch[1]);
    if (Number.isSafeInteger(days) && days >= 0) {
      base.relativeDaysBeforeEvent = days;
    }
  }
  return base;
}
