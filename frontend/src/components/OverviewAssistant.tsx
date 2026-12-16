import React, { useRef, useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import { CATEGORY_META } from '../engine/financialCalculator';
import {
  getComparisonGroups,
  getResumableDrafts,
  matchOverviewRequest,
  type ComparisonGroup,
  type MatchedDraft,
  type OverviewAssistantOutcome,
} from '../engine/quoteRequest';
import type { Vendor, VendorCategory, WeddingEvent } from '../types/vowly';

interface OverviewAssistantProps {
  vendors: Vendor[];
  events: WeddingEvent[];
  onResumeDraft: (vendorId: string) => void;
  onOpenComparison: (eventId: string, category: VendorCategory) => void;
  onOpenQuoteImport: (presetId?: string, vendorId?: string, eventId?: string) => void;
}

export function OverviewAssistant({
  vendors,
  events,
  onResumeDraft,
  onOpenComparison,
  onOpenQuoteImport,
}: OverviewAssistantProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const actionListRef = useRef<HTMLDivElement>(null);
  const closingForActionRef = useRef(false);

  const [text, setText] = useState('');
  const [result, setResult] = useState<OverviewAssistantOutcome | null>(null);

  const resumableDrafts = getResumableDrafts(vendors, events);
  const comparisonGroups = getComparisonGroups(vendors, events);

  const focusFirstFallbackAction = () => {
    requestAnimationFrame(() => {
      actionListRef.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus();
    });
  };

  const openDialog = () => {
    setText('');
    setResult(null);
    closingForActionRef.current = false;
    dialog.current?.showModal();
    textareaRef.current?.focus();
  };

  const closeAndHandoff = (handoff: () => void) => {
    closingForActionRef.current = true;
    setResult(null);
    dialog.current?.close();
    handoff();
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed) return;
    const matched = matchOverviewRequest(vendors, events, trimmed);
    if (matched.mode === 'draft' && matched.outcome.kind === 'single') {
      const vendorId = matched.outcome.draft.vendorId;
      closeAndHandoff(() => onResumeDraft(vendorId));
      return;
    }
    if (matched.mode === 'compare' && matched.outcome.kind === 'single') {
      const { eventId, category } = matched.outcome.group;
      closeAndHandoff(() => onOpenComparison(eventId, category));
      return;
    }
    setResult(matched);
    focusFirstFallbackAction();
  };

  const renderDraftChoice = (draft: MatchedDraft) => (
    <li
      key={draft.vendorId}
      className="flex items-center justify-between gap-3 rounded-xl border border-[#E5DED2] bg-[#FAF8F4] px-3 py-2.5"
    >
      <div className="min-w-0">
        <div className="text-sm font-semibold text-[#22201D] truncate">
          {draft.vendorName}
        </div>
        <div className="text-xs text-[#6B655C] truncate">
          {CATEGORY_META[draft.category].label}
          {draft.eventNames.length > 0 ? ` · ${draft.eventNames.join(', ')}` : ''}
        </div>
      </div>
      <button
        type="button"
        onClick={() => closeAndHandoff(() => onResumeDraft(draft.vendorId))}
        className="shrink-0 rounded-lg bg-[#486755] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#395344] cursor-pointer"
      >
        Resume review
      </button>
    </li>
  );

  const renderComparisonChoice = (group: ComparisonGroup) => (
    <li
      key={`${group.eventId}:${group.category}`}
      className="flex items-center justify-between gap-3 rounded-xl border border-[#E5DED2] bg-[#FAF8F4] px-3 py-2.5"
    >
      <div className="min-w-0">
        <div className="text-sm font-semibold text-[#22201D] truncate">
          {CATEGORY_META[group.category].label} · {group.eventName}
        </div>
        <div className="text-xs text-[#6B655C] truncate">
          {group.eligibleCount} reviewed quotes ({group.vendorNames.join(', ')})
        </div>
      </div>
      <button
        type="button"
        onClick={() => closeAndHandoff(() => onOpenComparison(group.eventId, group.category))}
        className="shrink-0 rounded-lg bg-[#486755] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#395344] cursor-pointer"
      >
        Compare quotes
      </button>
    </li>
  );

  const renderInsufficientMessage = (
    eligibleCount: number,
    eventName?: string,
    category?: VendorCategory,
  ) => {
    const categoryLabel = category ? CATEGORY_META[category].label : undefined;
    if (eventName && categoryLabel) {
      return eligibleCount === 1
        ? `${eventName} has only 1 reviewed ${categoryLabel} quote — at least 2 reviewed quotes are needed to compare.`
        : `${eventName} has no reviewed ${categoryLabel} quotes yet — at least 2 reviewed quotes are needed to compare.`;
    }
    if (eventName) {
      return eligibleCount === 1
        ? `${eventName} does not have 2 reviewed quotes in the same category yet.`
        : `${eventName} has no reviewed quotes ready to compare yet.`;
    }
    if (categoryLabel) {
      return `You need at least 2 reviewed ${categoryLabel} quotes for the same event to compare.`;
    }
    return 'You need at least 2 reviewed quotes for the same event and category to compare.';
  };

  const showStatusPanel =
    result !== null &&
    ((result.mode === 'draft' &&
      (result.outcome.kind === 'multiple' || result.outcome.kind === 'none')) ||
      (result.mode === 'compare' &&
        (result.outcome.kind === 'multiple' ||
          result.outcome.kind === 'insufficient' ||
          result.outcome.kind === 'none')));

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        onClick={openDialog}
        className="inline-flex flex-auto min-h-12 items-center gap-2 px-4 font-semibold rounded-xl border border-[#C6DACC] bg-[#E2EEE5] text-[#284737] hover:bg-[#D5E7DA] transition-colors whitespace-nowrap cursor-pointer"
      >
        <Sparkles className="w-4 h-4" aria-hidden="true" />
        Ask Vowly
        <span aria-hidden="true" className="ml-auto hidden sm:inline text-sm font-normal text-[#456250]">Resume a draft or compare quotes</span>
      </button>

      <dialog
        ref={dialog}
        aria-label="Ask Vowly"
        onClick={(e) => {
          if (e.target === dialog.current) dialog.current?.close();
        }}
        onClose={() => {
          setResult(null);
          if (!closingForActionRef.current) triggerRef.current?.focus();
          closingForActionRef.current = false;
        }}
        className="m-auto w-[min(32rem,94vw)] rounded-2xl bg-[#FFFEFA] p-5 sm:p-6 text-[#22201D] shadow-xl backdrop:bg-black/40 max-sm:mb-0 max-sm:w-full max-sm:max-w-full max-sm:rounded-b-none max-sm:max-h-[85dvh] overflow-y-auto"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-editorial text-2xl">Ask Vowly</h3>
            <button
              type="button"
              aria-label="Dismiss assistant"
              className="p-2 text-[#6B655C] hover:text-[#22201D] cursor-pointer"
              onClick={() => dialog.current?.close()}
            >
              <X size={18} />
            </button>
          </div>

          <label className="block text-sm font-medium">
            Your request
            <textarea
              ref={textareaRef}
              rows={3}
              maxLength={500}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                if (result) setResult(null);
              }}
              placeholder="Resume my catering quote."
              className="mt-2 w-full rounded-xl border border-[#E5DED2] bg-[#FAF8F4] p-3 text-base"
            />
          </label>

          <p className="text-xs leading-relaxed text-[#6B655C]">
            Resume a draft or compare quotes. Your projected spend stays the same.
          </p>

          {showStatusPanel && result && (
            <div
              ref={actionListRef}
              role="status"
              className="space-y-3 rounded-xl border border-[#B6D7C0] bg-[#F3F8F5] p-3.5"
            >
              {result.mode === 'draft' ? (
                result.outcome.kind === 'multiple' ? (
                  <>
                    <p className="text-xs font-semibold text-[#234733]">
                      Multiple saved drafts match — choose one to resume:
                    </p>
                    <ul className="space-y-2">{result.outcome.matches.map(renderDraftChoice)}</ul>
                  </>
                ) : result.outcome.drafts.length > 0 ? (
                  <>
                    <p className="text-xs font-semibold text-[#234733]">
                      No single draft matched that request. Pick a saved draft below or import a new quote.
                    </p>
                    <ul className="space-y-2">{result.outcome.drafts.map(renderDraftChoice)}</ul>
                    <div className="pt-1">
                      <button
                        type="button"
                        onClick={() => closeAndHandoff(() => onOpenQuoteImport())}
                        className="text-xs font-semibold text-[#234733] underline underline-offset-2 cursor-pointer"
                      >
                        Import a quote
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="text-xs font-semibold text-[#234733]">
                      No saved quote drafts yet. Import a quote to start one.
                    </p>
                    <button
                      type="button"
                      onClick={() => closeAndHandoff(() => onOpenQuoteImport())}
                      className="rounded-lg bg-[#486755] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#395344] cursor-pointer"
                    >
                      Import a quote
                    </button>
                  </>
                )
              ) : result.outcome.kind === 'multiple' ? (
                <>
                  <p className="text-xs font-semibold text-[#234733]">
                    Multiple comparison groups match — choose one to compare:
                  </p>
                  <ul className="space-y-2">
                    {result.outcome.matches.map(renderComparisonChoice)}
                  </ul>
                </>
              ) : result.outcome.kind === 'insufficient' ? (
                <>
                  <p className="text-xs font-semibold text-[#234733]">
                    {renderInsufficientMessage(
                      result.outcome.eligibleCount,
                      result.outcome.eventName,
                      result.outcome.category,
                    )}
                  </p>
                  {result.outcome.relevantDrafts.length > 0 && (
                    <div className="space-y-2">
                      <p className="text-xs text-[#234733]">
                        Finish a saved draft to include it in this comparison:
                      </p>
                      <ul className="space-y-2">
                        {result.outcome.relevantDrafts.map(renderDraftChoice)}
                      </ul>
                    </div>
                  )}
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        const eventId = result.outcome.kind === 'insufficient' ? result.outcome.eventId : undefined;
                        closeAndHandoff(() => onOpenQuoteImport(undefined, undefined, eventId));
                      }}
                      className={
                        result.outcome.relevantDrafts.length > 0
                          ? 'text-xs font-semibold text-[#234733] underline underline-offset-2 cursor-pointer'
                          : 'rounded-lg bg-[#486755] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#395344] cursor-pointer'
                      }
                    >
                      Import a quote
                    </button>
                  </div>
                </>
              ) : result.outcome.groups.length > 0 ? (
                <>
                  <p className="text-xs font-semibold text-[#234733]">
                    No single comparison matched that request. Pick a comparison below or import a quote.
                  </p>
                  <ul className="space-y-2">
                    {result.outcome.groups.map(renderComparisonChoice)}
                  </ul>
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => closeAndHandoff(() => onOpenQuoteImport())}
                      className="text-xs font-semibold text-[#234733] underline underline-offset-2 cursor-pointer"
                    >
                      Import a quote
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p className="text-xs font-semibold text-[#234733]">
                    No event and category has 2 reviewed quotes to compare yet.
                  </p>
                  {resumableDrafts.length > 0 && (
                    <ul className="space-y-2">{resumableDrafts.map(renderDraftChoice)}</ul>
                  )}
                  <button
                    type="button"
                    onClick={() => closeAndHandoff(() => onOpenQuoteImport())}
                    className="rounded-lg bg-[#486755] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#395344] cursor-pointer"
                  >
                    Import a quote
                  </button>
                </>
              )}
            </div>
          )}

          {!result && (resumableDrafts.length > 0 || comparisonGroups.length > 0) && (
            <div className="text-xs text-[#6B655C]">
              {[
                comparisonGroups.length > 0
                  ? `${comparisonGroups.length} ${comparisonGroups.length === 1 ? 'comparison' : 'comparisons'} ready`
                  : null,
                resumableDrafts.length > 0
                  ? `${resumableDrafts.length} saved ${resumableDrafts.length === 1 ? 'draft' : 'drafts'} to resume`
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
          )}

          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={() => dialog.current?.close()}
              className="px-3 py-2 text-sm text-[#6B655C] hover:text-[#22201D] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!text.trim()}
              className="rounded-xl bg-[#486755] px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50 cursor-pointer"
            >
              Continue
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
