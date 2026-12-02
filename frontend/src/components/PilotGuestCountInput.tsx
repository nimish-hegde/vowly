import { useState } from 'react';
import { useWorkspace } from '../store/workspaceStore';
import type { WeddingEvent } from '../types/vowly';

export function PilotGuestCountInput({ event, label, stepper = false }: {
  event: WeddingEvent;
  label: string;
  stepper?: boolean;
}) {
  const { updateEventGuestCount } = useWorkspace();
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? String(event.guestCount ?? '');
  const count = text === '' ? null : Math.min(2000, Number(text));
  const canSave = count !== 0 && count !== event.guestCount;

  const save = async () => {
    if (canSave && await updateEventGuestCount(event.id, count)) setDraft(null);
  };
  const step = (delta: number) => {
    setDraft(String(Math.max(1, Math.min(2000, (count ?? 100) + delta))));
  };
  const stepClass = 'w-10 h-9 rounded-lg border border-[#E5DED2] bg-[#FAF8F4] text-xs font-semibold';

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {stepper && <button type="button" className={stepClass} onClick={() => step(-10)} aria-label="Decrease guests by 10">-10</button>}
        <input
          type="text"
          inputMode="numeric"
          value={text}
          onChange={(e) => { if (/^\d*$/.test(e.target.value)) setDraft(e.target.value); }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void save();
            }
          }}
          placeholder="TBD"
          aria-label={label}
          className="w-20 h-9 rounded-lg border border-[#E5DED2] bg-white px-2.5 text-center font-num text-sm font-semibold"
        />
        {stepper && <button type="button" className={stepClass} onClick={() => step(10)} aria-label="Increase guests by 10">+10</button>}
        <button type="button" disabled={!canSave} onClick={() => void save()} className="rounded-lg bg-[#486755] px-2.5 py-2 text-xs font-semibold text-white disabled:opacity-50">
          Save guest count
        </button>
      </div>
      {count === 0 && <p className="text-xs text-[#991B1B]">Enter at least 1 guest or leave blank for TBD.</p>}
    </div>
  );
}
