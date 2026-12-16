import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Calendar,
  Check,
  FileUp,
} from 'lucide-react';
import {
  classifyPaymentDueStatus,
  formatCurrency,
  formatShortCad,
  getLocalTodayIso,
} from '../engine/financialCalculator';
import { getResumableDrafts } from '../engine/quoteRequest';
import { useWorkspace } from '../store/workspaceStore';
import { getActivePlanningTasks } from '../store/workspaceTransitions';
import { PASTEL_TONES } from '../utils/pastelStyles';
import { DemoDataNote, StatusText } from './DemoLabel';
import { OverviewAssistant } from './OverviewAssistant';
import type { VendorCategory } from '../types/vowly';

interface OverviewViewProps {
  onOpenQuoteImport: (presetId?: string, vendorId?: string, eventId?: string) => void;
  onResumeDraft: (vendorId: string) => void;
  onOpenComparison: (eventId: string, category: VendorCategory) => void;
  onOpenEvent: (eventId: string) => void;
  onOpenVendor: (vendorId: string) => void;
  onOpenUnpricedBudget: () => void;
}

function formatReadableDate(iso: string): string {
  const d = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-CA', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function OverviewView({
  onOpenQuoteImport,
  onResumeDraft,
  onOpenComparison,
  onOpenEvent,
  onOpenVendor,
  onOpenUnpricedBudget,
}: OverviewViewProps) {
  const {
    activeWorkspace,
    pilotAccount,
    financials,
    setActiveNav,
    updateWorkspaceMeta,
    reassignTask,
    toggleTaskStatus,
  } = useWorkspace();

  const [editingTarget, setEditingTarget] = useState(false);
  const [targetInput, setTargetInput] = useState(
    financials.budgetTarget !== null ? String(financials.budgetTarget) : ''
  );

  // Single highest-priority next action
  const openTasks = getActivePlanningTasks(activeWorkspace).filter((task) => task.status === 'Open');
  const nextAction = openTasks.find((task) => task.priority === 'high') ?? openTasks[0];
  const drafts = getResumableDrafts(activeWorkspace.vendors, activeWorkspace.events);
  const resumeDraft = drafts.find((draft) => draft.vendorId === nextAction?.vendorId) ?? drafts[0];

  const draftIsNext = resumeDraft && nextAction?.kind === 'draft_quote' && nextAction.vendorId === resumeDraft.vendorId;
  const taskControls = nextAction && (
    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#F0EAE0] text-xs">
      <div className="flex items-center gap-1.5">
        <label
          htmlFor="overview-next-owner"
          className="text-[#6B655C]"
        >
          Owner:
        </label>
        <select
          id="overview-next-owner"
          value={nextAction.assigneePartnerId}
          onChange={(e) => reassignTask(nextAction.id, e.target.value)}
          className="rounded-lg border border-[#E5DED2] bg-[#FAF8F4] px-2 py-1 text-xs font-medium text-[#22201D]"
        >
          {activeWorkspace.partners.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {nextAction.vendorId ? (
          <button
            type="button"
            onClick={() => onOpenVendor(nextAction.vendorId!)}
            className={`${resumeDraft?.vendorId === nextAction.vendorId ? 'font-medium text-[#6B655C] hover:text-[#22201D]' : 'font-semibold text-[#486755]'} hover:underline cursor-pointer`}
          >
            Open vendor
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onOpenQuoteImport()}
            className="font-semibold text-[#486755] hover:underline cursor-pointer"
          >
            Import quote
          </button>
        )}
        <button
          type="button"
          onClick={() => toggleTaskStatus(nextAction.id)}
          className="inline-flex items-center gap-1 text-[#6B655C] hover:text-[#22201D] cursor-pointer"
        >
          <Check className="w-3.5 h-3.5" />
          Done
        </button>
      </div>
    </div>
  );

  // Next unpaid payment chronologically (overdue first, then soonest dated, then undated)
  const nextPayment = useMemo(() => {
    const unpaid = activeWorkspace.payments.filter((p) => p.status !== 'Paid');
    if (unpaid.length === 0) return null;
    const dated = unpaid
      .filter((p) => Boolean(p.dueDate))
      .sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''));
    return dated[0] ?? unpaid[0];
  }, [activeWorkspace.payments]);

  const todayIso = getLocalTodayIso();
  const nextPaymentStatus = nextPayment ? classifyPaymentDueStatus(nextPayment, todayIso) : null;
  const isNextPaymentOverdue = nextPaymentStatus === 'overdue';
  const isNextPaymentDueToday = nextPaymentStatus === 'due_today';

  const upcomingEvents = activeWorkspace.events
    .filter((event) => !event.date || event.date >= todayIso)
    .sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'))
    .slice(0, 3);

  const isOverTarget =
    financials.remainingBudget !== null && financials.remainingBudget < 0;

  const handleSaveTarget = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseFloat(targetInput);
    if (!Number.isNaN(parsed) && parsed > 0) {
      if (await updateWorkspaceMeta({ budgetTarget: parsed }) !== false) setEditingTarget(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Compact Header */}
      <section className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#6B655C]">
            <span>{activeWorkspace.dateRangeLabel}</span>
            {activeWorkspace.isDemoWorkspace && (
              <>
                <span aria-hidden="true">·</span>
                <DemoDataNote />
              </>
            )}
          </div>
          <h1 className="mt-1 font-editorial text-3xl sm:text-4xl font-medium tracking-tight text-[#22201D]">
            {pilotAccount === null ? activeWorkspace.coupleNames : activeWorkspace.name}
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <OverviewAssistant
            vendors={activeWorkspace.vendors}
            events={activeWorkspace.events}
            onResumeDraft={onResumeDraft}
            onOpenComparison={onOpenComparison}
            onOpenQuoteImport={onOpenQuoteImport}
          />
          <button
            type="button"
            onClick={() => onOpenQuoteImport()}
            className="inline-flex min-h-11 items-center justify-center gap-2 px-4 text-sm font-medium rounded-xl border border-[#D7DED5] bg-white text-[#31493B] hover:bg-[#F3F8F5] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FileUp className="w-4 h-4" />
            Import quote
          </button>
        </div>
        {resumeDraft && (
          <div className="flex flex-wrap items-center justify-between gap-3 w-full rounded-2xl border border-[#D7DED5] bg-[#EDF4EE] px-4 py-3">
            <div className="min-w-0">
              <p className="text-xs font-medium text-[#486755]">Saved draft</p>
              <h2 className="font-editorial text-xl break-words">{resumeDraft.vendorName || 'Unnamed vendor'}</h2>
            </div>
            <button
              type="button"
              onClick={() => onResumeDraft(resumeDraft.vendorId)}
              className="rounded-xl bg-[#3E5C4B] px-4 py-3 text-sm font-semibold text-white hover:bg-[#31493B] cursor-pointer"
            >
              Resume review
            </button>
            {draftIsNext && (
              <details className="w-full">
                <summary className="cursor-pointer text-xs font-medium text-[#486755]">Task details</summary>
                <p className="my-2 text-xs text-[#6B655C]">{nextAction.description}</p>
                {taskControls}
              </details>
            )}
          </div>
        )}
      </section>

      <section className="rounded-2xl bg-[#FFFEFA] border border-[#E5DED2] p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <h2 className="font-medium text-[#6B655C]">Projected spend</h2>
          <button
            type="button"
            onClick={() => setActiveNav('budget')}
            className="inline-flex items-center gap-1 font-semibold text-[#486755] hover:underline cursor-pointer"
          >
            Budget breakdown <ArrowRight className="size-3.5" />
          </button>
        </div>
        <div className="mt-1 flex flex-wrap items-baseline gap-2">
          <span className="font-num text-3xl font-semibold text-[#22201D]">
            {formatShortCad(financials.projectedSpend)}
          </span>
          <span className="text-xs text-[#6B655C]">{activeWorkspace.currency} incl. est. tax</span>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-[#6B655C]">
          {editingTarget ? (
            <form
              onSubmit={handleSaveTarget}
              className="mt-1 flex flex-wrap items-center gap-1.5"
            >
              <input
                type="number"
                aria-label="Budget target"
                min={1000}
                step={500}
                autoFocus
                value={targetInput}
                onChange={(e) => setTargetInput(e.target.value)}
                placeholder="e.g. 100000"
                className="w-32 rounded-lg border border-[#486755] px-2.5 py-1.5 font-num text-sm text-[#22201D]"
              />
              <button
                type="submit"
                className="px-2.5 py-1.5 rounded-lg bg-[#486755] text-white text-xs font-semibold cursor-pointer"
              >
                Save
              </button>
              <button
                type="button"
                onClick={() => setEditingTarget(false)}
                className="px-2 py-1.5 text-xs text-[#6B655C] cursor-pointer"
              >
                Cancel
              </button>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => {
                setTargetInput(String(financials.budgetTarget ?? ''));
                setEditingTarget(true);
              }}
              className="underline underline-offset-4 decoration-[#C3C9BF] cursor-pointer hover:text-[#234733]"
            >
              {financials.budgetTarget === null ? 'Set budget target' : (
                <>Budget target {formatShortCad(financials.budgetTarget)}<span className="sr-only"> · Edit target</span></>
              )}
            </button>
          )}
          {isOverTarget && <span className="font-semibold text-[#991B1B]">Over target</span>}
          {financials.unpricedExpenseCount > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={onOpenUnpricedBudget}
                className="font-semibold text-[#9A4A06] hover:underline cursor-pointer"
              >
                {financials.unpricedExpenseCount} unpriced
              </button>
            </>
          )}
          {financials.incompleteEstimateCount > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-semibold text-[#9A4A06]">
                {financials.incompleteEstimateCount}{' '}
                {financials.incompleteEstimateCount === 1
                  ? 'incomplete estimate'
                  : 'incomplete estimates'}
              </span>
            </>
          )}
        </div>
      </section>

      <section aria-label="Wedding events">
        <div className="flex items-center justify-between gap-4 mb-2">
          <h2 className="text-sm font-semibold text-[#22201D]">
            {activeWorkspace.events.length ? 'Upcoming events' : 'Events (0)'}
          </h2>
          <button
            type="button"
            onClick={() => setActiveNav('events')}
            className="text-sm font-medium text-[#486755] hover:underline cursor-pointer"
          >
            {activeWorkspace.events.length ? 'View all events' : 'Manage events'}
          </button>
        </div>
        {activeWorkspace.events.length > 0 && !upcomingEvents.length && (
          <p className="text-sm text-[#6B655C]">No upcoming events.</p>
        )}
        <ul className="divide-y divide-[#E5DED2]">
          {upcomingEvents.map((evt) => (
            <li key={evt.id}>
              <button
                type="button"
                onClick={() => onOpenEvent(evt.id)}
                className="flex w-full items-center gap-3 py-3 text-left rounded-lg hover:bg-white cursor-pointer"
              >
                <span aria-hidden="true" className={`size-3 shrink-0 rounded-full border ${(PASTEL_TONES[evt.tone] ?? PASTEL_TONES.sage).surfaceBg}`} />
                <span className="flex-1 sm:flex sm:items-center gap-4">
                  <span className="block flex-1 text-sm font-medium">{evt.name}</span>
                  <span className="text-xs text-[#6B655C]">{evt.dateDisplay}</span>
                </span>
                <span className="text-xs sm:w-28 sm:text-right"><StatusText status={evt.status} /></span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      {/* Bottom 2-Column Strip: One Next Action + Next Payment */}
      <div className={draftIsNext ? undefined : "grid grid-cols-1 lg:grid-cols-2 gap-4"}>
        {!draftIsNext && (
          <section className="rounded-2xl bg-white border border-[#E5DED2] p-5 flex flex-col justify-between gap-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold text-[#6B655C]">
                Next action
              </h2>
              {openTasks.length > 1 && (
                <span className="text-[11px] text-[#6B655C]">
                  {openTasks.length} open
                </span>
              )}
            </div>

            {!nextAction ? (
              <div className="flex items-center justify-between gap-3">
                <div className="text-sm font-medium text-[#22201D]">
                  No open follow-ups
                </div>
                <button
                  type="button"
                  onClick={() => onOpenQuoteImport()}
                  className="text-xs font-semibold text-[#486755] hover:underline cursor-pointer"
                >
                  Import quote →
                </button>
              </div>
            ) : (
              <div className="space-y-3">
                <div>
                  <div className="flex items-start gap-2">
                    {(nextAction.kind === 'unresolved_fee' ||
                      nextAction.kind === 'draft_quote') && (
                      <AlertTriangle className="w-4 h-4 text-[#9A4A06] mt-0.5 shrink-0" />
                    )}
                    <div className="text-sm font-semibold text-[#22201D]">
                      {nextAction.title}
                    </div>
                  </div>
                  <div className="mt-0.5 text-xs text-[#6B655C]">
                    {nextAction.description}
                  </div>
                </div>

                {taskControls}
              </div>
            )}
          </section>
        )}

        {/* Next Payment */}
        <section className="rounded-2xl bg-white border border-[#E5DED2] p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold text-[#6B655C]">
              Next payment
            </h2>
            <button
              type="button"
              onClick={() => setActiveNav('payments')}
              className="text-xs font-semibold text-[#486755] hover:underline cursor-pointer"
            >
              All payments →
            </button>
          </div>

          {!nextPayment ? (
            <div className="flex items-center justify-between gap-3">
              <div className="text-sm text-[#6B655C]">
                No unpaid booked installments
              </div>
              <button
                type="button"
                onClick={() => setActiveNav('vendors')}
                className="text-xs font-semibold text-[#486755] hover:underline cursor-pointer"
              >
                Review vendors
              </button>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-semibold text-[#22201D]">
                      {nextPayment.vendorName}
                    </span>
                    {nextPayment.isDemoVenue && <DemoDataNote compact />}
                  </div>
                  <div className="mt-0.5 text-xs text-[#6B655C] truncate">
                    {nextPayment.label}
                    {nextPayment.eventLabel ? ` · ${nextPayment.eventLabel}` : ''}
                  </div>
                </div>
                <div className="font-num text-lg font-semibold text-[#22201D] shrink-0">
                  {formatCurrency(nextPayment.amount, activeWorkspace.currency)}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#F0EAE0] text-xs">
                <span
                  className={`inline-flex items-center gap-1 font-medium ${
                    isNextPaymentOverdue ? 'text-[#991B1B]' : 'text-[#22201D]'
                  }`}
                >
                  {isNextPaymentOverdue ? (
                    <AlertTriangle className="w-3.5 h-3.5" />
                  ) : (
                    <Calendar className="w-3.5 h-3.5 text-[#6B655C]" />
                  )}
                  {nextPayment.dueDate
                    ? `${isNextPaymentOverdue ? 'Overdue · ' : isNextPaymentDueToday ? 'Due today · ' : 'Due '}${formatReadableDate(
                        nextPayment.dueDate
                      )}`
                    : nextPayment.relativeDueLabel ?? 'Date TBD'}
                </span>
                <span className="text-[#6B655C]">
                  Payer:{' '}
                  <strong className="font-medium text-[#22201D]">
                    {nextPayment.payer ?? 'Unassigned'}
                  </strong>
                </span>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
