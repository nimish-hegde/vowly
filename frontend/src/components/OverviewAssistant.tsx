import React, { useRef, useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import { CATEGORY_META } from '../engine/financialCalculator';
import {
  getResumableDrafts,
  matchSavedDrafts,
  type DraftMatchOutcome,
  type MatchedDraft,
} from '../engine/quoteRequest';
import type { Vendor, WeddingEvent } from '../types/vowly';

interface OverviewAssistantProps {
  vendors: Vendor[];
  events: WeddingEvent[];
  onResumeDraft: (vendorId: string) => void;
  onOpenQuoteImport: () => void;
}

export function OverviewAssistant({
  vendors,
  events,
  onResumeDraft,
  onOpenQuoteImport,
}: OverviewAssistantProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const actionListRef = useRef<HTMLDivElement>(null);
  const closingForActionRef = useRef(false);

  const [text, setText] = useState('');
  const [outcome, setOutcome] = useState<DraftMatchOutcome | null>(null);

  const resumableDrafts = getResumableDrafts(vendors, events);

  const focusFirstFallbackAction = () => {
    requestAnimationFrame(() => {
      actionListRef.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus();
    });
  };

  const openDialog = () => {
    setText('');
    setOutcome(null);
    closingForActionRef.current = false;
    dialog.current?.showModal();
    textareaRef.current?.focus();
  };

  const closeAndHandoff = (handoff: () => void) => {
    closingForActionRef.current = true;
    setOutcome(null);
    dialog.current?.close();
    handoff();
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed) return;
    const result = matchSavedDrafts(vendors, events, trimmed);
    if (result.kind === 'single') {
      closeAndHandoff(() => onResumeDraft(result.draft.vendorId));
      return;
    }
    setOutcome(result);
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

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        onClick={openDialog}
        className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 text-sm font-medium rounded-xl border border-[#B6D7C0] bg-[#F3F8F5] text-[#234733] hover:bg-[#E4EFE8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
      >
        <Sparkles className="w-4 h-4" aria-hidden="true" />
        Ask Vowly
      </button>

      <dialog
        ref={dialog}
        aria-label="Ask Vowly"
        onClick={(e) => {
          if (e.target === dialog.current) dialog.current?.close();
        }}
        onClose={() => {
          setOutcome(null);
          if (!closingForActionRef.current) triggerRef.current?.focus();
          closingForActionRef.current = false;
        }}
        className="m-auto w-[min(32rem,94vw)] rounded-2xl bg-white p-5 text-[#22201D] shadow-xl backdrop:bg-black/40 max-sm:mb-0 max-sm:w-full max-sm:max-w-full max-sm:rounded-b-none max-sm:max-h-[85dvh] overflow-y-auto"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-editorial text-xl">Resume quote work</h3>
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
                if (outcome) setOutcome(null);
              }}
              placeholder="Resume my catering quote or finish the Grand Reception quote."
              className="mt-2 w-full rounded-xl border border-[#E5DED2] bg-[#FAF8F4] p-3 text-base"
            />
          </label>

          <p className="text-xs leading-relaxed text-[#6B655C]">
            I match your request against saved quote drafts locally without changing prices or projected spend.
          </p>

          {outcome && (outcome.kind === 'multiple' || outcome.kind === 'none') && (
            <div
              ref={actionListRef}
              role="status"
              className="space-y-3 rounded-xl border border-[#B6D7C0] bg-[#F3F8F5] p-3.5"
            >
              {outcome.kind === 'multiple' ? (
                <>
                  <p className="text-xs font-semibold text-[#234733]">
                    Multiple saved drafts match — choose one to resume:
                  </p>
                  <ul className="space-y-2">{outcome.matches.map(renderDraftChoice)}</ul>
                </>
              ) : outcome.drafts.length > 0 ? (
                <>
                  <p className="text-xs font-semibold text-[#234733]">
                    No single draft matched that request. Pick a saved draft below or import a new quote.
                  </p>
                  <ul className="space-y-2">{outcome.drafts.map(renderDraftChoice)}</ul>
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => closeAndHandoff(onOpenQuoteImport)}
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
                    onClick={() => closeAndHandoff(onOpenQuoteImport)}
                    className="rounded-lg bg-[#486755] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#395344] cursor-pointer"
                  >
                    Import a quote
                  </button>
                </>
              )}
            </div>
          )}

          {!outcome && resumableDrafts.length > 0 && (
            <div className="text-xs text-[#6B655C]">
              {resumableDrafts.length} saved {resumableDrafts.length === 1 ? 'draft' : 'drafts'} available to resume.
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
              Find draft
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
