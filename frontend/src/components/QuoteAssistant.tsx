import { useRef, useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import { requestedQuoteEvent } from '../engine/quoteRequest';
import type { WeddingEvent } from '../types/vowly';

export function QuoteAssistant({ events, request, selectedName, onApply }: {
  events: WeddingEvent[];
  request: string;
  selectedName?: string;
  onApply: (request: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState('');
  const eventId = requestedQuoteEvent(events, text);
  const event = events.find(event => event.id === eventId);

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#B6D7C0] bg-[#F3F8F5] p-4 text-[#234733]">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold"><Sparkles size={16} /> Vowly Assistant</h3>
        <p className="mt-1 text-xs" role="status">
          {request ? `Draft for review · ${selectedName ?? 'Choose an event during review'}`
            : 'Prepare a quote, check the known cost and flag missing details.'}
        </p>
      </div>
      <button type="button" aria-haspopup="dialog" className="rounded-lg border border-[#B6D7C0] bg-white px-3 py-2 text-xs font-semibold"
        onClick={() => {
          setText(request);
          dialog.current?.showModal();
          dialog.current?.querySelector('textarea')?.focus();
        }}>
        {request ? 'Edit request' : 'Ask Vowly'}
      </button>
      <dialog ref={dialog} aria-label="Ask Vowly" className="m-auto w-[min(32rem,94vw)] rounded-2xl bg-white p-5 text-[#22201D] shadow-xl backdrop:bg-black/40 max-sm:mb-0 max-sm:w-full max-sm:max-w-full max-sm:rounded-b-none">
        <form method="dialog" className="space-y-4" onSubmit={() => onApply(text.trim())}>
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-editorial text-xl">Prepare a vendor quote</h3>
            <button type="button" aria-label="Dismiss assistant" className="p-2" onClick={() => dialog.current?.close()}><X size={18} /></button>
          </div>
          <label className="block text-sm font-medium">
            Your request
            <textarea rows={3} maxLength={500} value={text} onChange={e => setText(e.target.value)}
              placeholder="Draft this catering quote for our reception and show me what I still need to confirm."
              className="mt-2 w-full rounded-xl border border-[#E5DED2] bg-[#FAF8F4] p-3 text-base" />
          </label>
          <p className="text-xs leading-relaxed text-[#6B655C]">I only prepare quotes for review. I use your request to match an event by name. Paste prices and terms in the vendor message or attach the quote.</p>
          <p role="status" className="rounded-lg bg-[#DFEFE4] p-3 text-sm text-[#234733]">
            {event ? `Event for review: ${event.name}` : 'Name one existing event or choose it during review.'}
          </p>
          <div className="flex justify-end gap-3">
            {request && <button type="button" className="text-sm underline" onClick={() => { onApply(''); dialog.current?.close(); }}>Clear request</button>}
            <button type="submit" disabled={!text.trim()} className="rounded-xl bg-[#486755] px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50">Use for quote review</button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
