import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, X } from 'lucide-react';
import {
  applyMultiMilestoneEdits,
  buildBookingMilestones,
  buildInitialMultiMilestoneEdits,
  calculateQuoteFinancials,
  DEFAULT_DEPOSIT_ALREADY_PAID,
  deriveBookingScheduleDefaults,
  formatCurrency,
  getVendorActiveQuote,
  getVendorBookingEligibility,
  type MultiMilestoneEditState,
} from '../engine/financialCalculator';
import { useWorkspace } from '../store/workspaceStore';
import { DemoDataNote } from './DemoLabel';

interface BookingModalProps {
  vendorId: string | null;
  onClose: () => void;
}

export function BookingModal({ vendorId, onClose }: BookingModalProps) {
  const { activeWorkspace, confirmBooking, pilotAccount } = useWorkspace();
  const vendor = activeWorkspace.vendors.find((v) => v.id === vendorId);
  const activeQuote = vendor ? getVendorActiveQuote(vendor) : undefined;
  const eligibility = vendor
    ? getVendorBookingEligibility(vendor, activeWorkspace.events, activeWorkspace.currency)
    : null;
  const calc =
    vendor && activeQuote
      ? calculateQuoteFinancials(
          activeQuote,
          activeWorkspace.events,
          vendor.eventIds
        )
      : null;

  const [contractTotal, setContractTotal] = useState<string>('');
  const [depositAmount, setDepositAmount] = useState<string>('');
  const [depositAlreadyPaid, setDepositAlreadyPaid] = useState<boolean>(
    DEFAULT_DEPOSIT_ALREADY_PAID
  );
  const [depositHasKnownDate, setDepositHasKnownDate] = useState<boolean>(false);
  const [depositDate, setDepositDate] = useState<string>('');
  const [depositRelativeLabel, setDepositRelativeLabel] = useState<string>(
    'Due upon signing / date TBD'
  );
  const [balanceHasKnownDate, setBalanceHasKnownDate] = useState<boolean>(false);
  const [balanceDueDate, setBalanceDueDate] = useState<string>('');
  const [balanceRelativeLabel, setBalanceRelativeLabel] = useState<string>(
    'Balance due date TBD'
  );
  const [depositPayer, setDepositPayer] = useState<string>('Unassigned');
  const [balancePayer, setBalancePayer] = useState<string>('Unassigned');
  const [selectedAnchorEventId, setSelectedAnchorEventId] = useState<string>('');
  const [multiMilestoneEdits, setMultiMilestoneEdits] = useState<MultiMilestoneEditState[]>([]);

  const existingPaidAmount = vendor
    ? activeWorkspace.payments
        .filter((p) => p.vendorId === vendor.id && p.status === 'Paid')
        .reduce((sum, p) => sum + p.amount, 0)
    : 0;

  useEffect(() => {
    if (!vendor) return;
    const defaultTotal =
      vendor.bookedContractTotal ?? calc?.estimatedAllInTotal ?? 0;
    const schedule = deriveBookingScheduleDefaults(
      activeQuote,
      activeWorkspace.events,
      vendor.eventIds,
      defaultTotal
    );

    setContractTotal(defaultTotal > 0 ? String(Math.round(defaultTotal * 100) / 100) : '');
    setDepositAmount(schedule.depositAmount > 0 ? String(schedule.depositAmount) : '');
    setDepositAlreadyPaid(DEFAULT_DEPOSIT_ALREADY_PAID);
    setDepositHasKnownDate(schedule.depositHasKnownDate);
    setDepositDate(schedule.depositDate);
    setDepositRelativeLabel(schedule.depositRelativeLabel);
    setBalanceHasKnownDate(schedule.balanceHasKnownDate);
    setBalanceDueDate(schedule.balanceDueDate);
    setBalanceRelativeLabel(schedule.balanceRelativeLabel);
    setDepositPayer(activeWorkspace.coupleNames || 'Unassigned');
    setBalancePayer('Unassigned');
    setSelectedAnchorEventId('');
    setMultiMilestoneEdits(
      buildInitialMultiMilestoneEdits(schedule.milestones, existingPaidAmount)
    );
  }, [vendor?.id]);

  if (!vendor) return null;

  const canBook = eligibility?.canBook ?? false;
  const totalNum = parseFloat(contractTotal) || 0;
  const defaultTotal = vendor.bookedContractTotal ?? calc?.estimatedAllInTotal ?? 0;
  const derivedSchedule = deriveBookingScheduleDefaults(
    activeQuote,
    activeWorkspace.events,
    vendor.eventIds,
    totalNum > 0 ? totalNum : defaultTotal,
    selectedAnchorEventId || undefined
  );
  const effectiveMultiMilestones = applyMultiMilestoneEdits(
    derivedSchedule.milestones,
    multiMilestoneEdits,
    existingPaidAmount
  );
  const schedulableTotal = Math.max(0, Math.round((totalNum - existingPaidAmount) * 100) / 100);
  const depositNum = Math.min(schedulableTotal, Math.max(0, parseFloat(depositAmount) || 0));
  const remainingNum = Math.max(0, Math.round((schedulableTotal - depositNum) * 100) / 100);

  const scheduleBlockingReasons: string[] = [];
  if (derivedSchedule.requiresEventAnchorSelection) {
    scheduleBlockingReasons.push(
      'Select which linked event date anchors the relative payment deadline before confirming.'
    );
  }
  if (derivedSchedule.hasMultiMilestoneSchedule) {
    const allExplicitAmounts = effectiveMultiMilestones.every(
      (m) => m.amount !== null && Number.isFinite(m.amount) && m.amount >= 0
    );
    const milestonesCents = effectiveMultiMilestones.reduce(
      (sum, m) => sum + Math.round((m.amount ?? 0) * 100),
      0
    );
    const schedulableCents = Math.round(schedulableTotal * 100);
    if (!allExplicitAmounts) {
      scheduleBlockingReasons.push(
        `Enter a valid non-negative amount (0 or greater) for all ${effectiveMultiMilestones.length} payment milestones to reconcile the schedule.`
      );
    } else if (milestonesCents !== schedulableCents) {
      scheduleBlockingReasons.push(
        `The ${effectiveMultiMilestones.length} milestone amounts total ${formatCurrency(milestonesCents / 100, activeWorkspace.currency, { decimals: 2 })}, which must equal the remaining schedulable total (${formatCurrency(schedulableCents / 100, activeWorkspace.currency, { decimals: 2 })}). Adjust the installment amounts below (set already-paid milestones to 0) to reconcile.`
      );
    }
  }
  const canConfirmBooking = canBook && totalNum > 0 && scheduleBlockingReasons.length === 0;

  const handleAnchorEventChange = (nextEventId: string) => {
    setSelectedAnchorEventId(nextEventId);
    const nextSchedule = deriveBookingScheduleDefaults(
      activeQuote,
      activeWorkspace.events,
      vendor.eventIds,
      totalNum > 0 ? totalNum : defaultTotal,
      nextEventId || undefined
    );
    setDepositHasKnownDate(nextSchedule.depositHasKnownDate);
    setDepositDate(nextSchedule.depositDate);
    setDepositRelativeLabel(nextSchedule.depositRelativeLabel);
    setBalanceHasKnownDate(nextSchedule.balanceHasKnownDate);
    setBalanceDueDate(nextSchedule.balanceDueDate);
    setBalanceRelativeLabel(nextSchedule.balanceRelativeLabel);
    const defaults = buildInitialMultiMilestoneEdits(nextSchedule.milestones, existingPaidAmount);
    setMultiMilestoneEdits((prev) =>
      nextSchedule.milestones.map((m, idx) => ({
        amount: prev[idx]?.amount ?? defaults[idx]?.amount ?? '',
        hasKnownDate: m.usesRelativeDeadline ? m.hasKnownDate : (prev[idx]?.hasKnownDate ?? m.hasKnownDate),
        dueDate: m.usesRelativeDeadline ? m.dueDate : (prev[idx]?.dueDate ?? m.dueDate),
        relativeLabel: m.usesRelativeDeadline ? m.relativeLabel : (prev[idx]?.relativeLabel ?? m.relativeLabel),
      }))
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canConfirmBooking) return;

    const milestones = buildBookingMilestones({
      contractTotal: totalNum,
      existingPaidAmount,
      depositAmount: depositNum,
      depositAlreadyPaid,
      depositHasKnownDate: depositAlreadyPaid ? true : depositHasKnownDate,
      depositDate,
      depositRelativeLabel,
      depositPayer,
      coupleNames: activeWorkspace.coupleNames,
      balanceHasKnownDate,
      balanceDueDate,
      balanceRelativeLabel,
      balancePayer,
      explicitMilestones: derivedSchedule.hasMultiMilestoneSchedule
        ? effectiveMultiMilestones
        : undefined,
      defaultPayer: depositPayer,
    });

    const saved = confirmBooking({
      vendorId: vendor.id,
      contractTotal: totalNum,
      milestones,
    });
    if (await saved !== false) onClose();
  };

  const payerOptions = Array.from(
    new Set([
      'Unassigned',
      activeWorkspace.coupleNames,
      ...activeWorkspace.partners.map((p) => p.name),
      ...(activeWorkspace.isDemoWorkspace
        ? ['Gill Family', 'Sharma Family']
        : ['Bride’s Family', 'Groom’s Family']),
    ])
  ).filter(Boolean);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Confirm vendor booking"
    >
      <div className="bg-white border border-[#E5DED2] rounded-2xl w-full max-w-lg overflow-hidden shadow-xl flex flex-col max-h-[calc(100dvh-2rem)]">
        <div className="px-6 py-4 bg-[#F3F8F5] border-b border-[#C6DEC9] flex items-center justify-between shrink-0">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-semibold text-[#1F3A2B]">
                Confirm Booking — {vendor.name}
              </h2>
              {vendor.isDemoVenue && <DemoDataNote compact />}
            </div>
            <p className="text-xs text-[#2D4F3C] mt-0.5">
              Moves this contract into Committed Spend without double-counting Projected Spend.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#2D4F3C] hover:bg-white/60 cursor-pointer"
            aria-label="Close booking confirmation"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col min-h-0 flex-1">
          <div className="p-6 space-y-4 overflow-y-auto min-h-0 flex-1" data-testid="booking-modal-scroll">
          {(!canBook && eligibility && eligibility.blockingReasons.length > 0) ||
          scheduleBlockingReasons.length > 0 ? (
            <div className="rounded-xl bg-[#FEF3C7] border border-[#F59E0B]/60 p-3.5 space-y-1">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#92400E]">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                Booking blocked until unresolved items are cleared
              </div>
              <ul className="list-disc pl-5 text-xs text-[#92400E] space-y-0.5">
                {(eligibility?.blockingReasons ?? []).map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
                {scheduleBlockingReasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {derivedSchedule.candidateAnchorEvents.length > 1 &&
            derivedSchedule.milestones.some((m) => m.usesRelativeDeadline) && (
              <div className="rounded-xl bg-[#FAF8F4] border border-[#E5DED2] p-3.5 space-y-2">
                <label className="block text-xs font-medium text-[#22201D]">
                  Event date anchor for relative payment deadlines
                </label>
                <select
                  aria-label="Event date anchor"
                  value={selectedAnchorEventId}
                  onChange={(e) => handleAnchorEventChange(e.target.value)}
                  className="w-full rounded-lg border border-[#E5DED2] bg-white px-3 py-1.5 text-xs text-[#22201D]"
                >
                  <option value="">Select linked event...</option>
                  {derivedSchedule.candidateAnchorEvents.map((evt) => (
                    <option key={evt.id} value={evt.id}>
                      {evt.name} ({evt.date || 'Date TBD'})
                    </option>
                  ))}
                </select>
              </div>
            )}

          <div className={`grid grid-cols-1 ${derivedSchedule.hasMultiMilestoneSchedule ? '' : 'sm:grid-cols-2'} gap-4`}>
            <div>
              <label className="block text-xs font-medium text-[#22201D] mb-1">
                Agreed contract total ({activeWorkspace.currency}, incl. tax)
              </label>
              <input
                type="number"
                step="0.01"
                required
                value={contractTotal}
                onChange={(e) => setContractTotal(e.target.value)}
                className="w-full rounded-xl border border-[#E5DED2] px-3 py-2 font-num text-sm font-semibold text-[#22201D] focus:outline-none focus:border-[#486755]"
              />
            </div>

            {!derivedSchedule.hasMultiMilestoneSchedule && (
              <div>
                <label className="block text-xs font-medium text-[#22201D] mb-1">
                  Deposit required ({activeWorkspace.currency})
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={depositAmount}
                  onChange={(e) => setDepositAmount(e.target.value)}
                  className="w-full rounded-xl border border-[#E5DED2] px-3 py-2 font-num text-sm font-semibold text-[#22201D] focus:outline-none focus:border-[#486755]"
                />
              </div>
            )}
          </div>

          {derivedSchedule.hasMultiMilestoneSchedule ? (
            <div className="rounded-xl bg-[#FAF8F4] border border-[#E5DED2] p-3.5 space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-[#22201D]">
                  Quoted payment schedule ({derivedSchedule.milestones.length} milestones)
                </span>
                <span className="text-[11px] text-[#6B655C]">New payments start unpaid</span>
              </div>
              <div className="space-y-2">
                {effectiveMultiMilestones.map((m, idx) => {
                  const edit = multiMilestoneEdits[idx] ?? {
                    amount: m.amount !== null && m.amount > 0 ? String(m.amount) : '',
                    hasKnownDate: m.hasKnownDate,
                    dueDate: m.dueDate,
                    relativeLabel: m.relativeLabel,
                  };
                  const updateEdit = (patch: Partial<typeof edit>) => {
                    setMultiMilestoneEdits((prev) => {
                      const next = [...prev];
                      next[idx] = { ...edit, ...patch };
                      return next;
                    });
                  };
                  return (
                    <div
                      key={`${m.label}-${idx}`}
                      className="rounded-lg bg-white border border-[#E5DED2] px-3 py-2 text-xs space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                        <div className="font-medium text-[#22201D] min-w-0 break-words">
                          {m.label}
                          {m.amount === 0 && (
                            <span className="ml-1.5 text-[10px] font-normal text-[#6B655C]">
                              (covered — omitted)
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="text-[11px] text-[#6B655C]">{activeWorkspace.currency}</span>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            aria-label={`${m.label} amount`}
                            value={edit.amount}
                            onChange={(e) => updateEdit({ amount: e.target.value })}
                            placeholder="0.00"
                            className="w-24 rounded-lg border border-[#E5DED2] bg-white px-2.5 py-1 text-right font-num text-xs font-semibold text-[#22201D] focus:outline-none focus:border-[#486755]"
                          />
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        {edit.hasKnownDate ? (
                          <input
                            type="date"
                            aria-label={`${m.label} due date`}
                            value={edit.dueDate}
                            onChange={(e) => updateEdit({ dueDate: e.target.value })}
                            className="flex-1 rounded-lg border border-[#E5DED2] bg-white px-2.5 py-1 text-xs text-[#22201D]"
                          />
                        ) : (
                          <input
                            type="text"
                            aria-label={`${m.label} relative deadline`}
                            value={edit.relativeLabel}
                            onChange={(e) => updateEdit({ relativeLabel: e.target.value })}
                            placeholder="e.g. Date TBD"
                            className="flex-1 rounded-lg border border-[#E5DED2] bg-white px-2.5 py-1 text-xs text-[#22201D]"
                          />
                        )}
                        <button
                          type="button"
                          onClick={() => updateEdit({ hasKnownDate: !edit.hasKnownDate })}
                          className="text-[10px] font-medium text-[#486755] hover:underline cursor-pointer shrink-0"
                        >
                          {edit.hasKnownDate ? 'Use relative / TBD' : 'Set exact date'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div
                className={`flex items-center justify-between text-[11px] ${
                  scheduleBlockingReasons.length === 0 ? 'text-[#2D4F3C]' : 'text-[#92400E]'
                }`}
              >
                <span>
                  Outstanding to schedule:{' '}
                  {formatCurrency(schedulableTotal, activeWorkspace.currency, { decimals: 2 })}
                </span>
                <span>
                  Allocated:{' '}
                  {formatCurrency(
                    effectiveMultiMilestones.reduce((s, m) => s + (m.amount ?? 0), 0),
                    activeWorkspace.currency,
                    { decimals: 2 }
                  )}
                </span>
              </div>
              <div>
                <label className="block text-[11px] text-[#6B655C] mb-1">Payer</label>
                <select
                  value={depositPayer}
                  onChange={(e) => setDepositPayer(e.target.value)}
                  className="w-full rounded-lg border border-[#E5DED2] bg-white px-3 py-1.5 text-xs text-[#22201D]"
                >
                  {payerOptions.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          ) : (
            <>
          <div className="rounded-xl bg-[#FAF8F4] border border-[#E5DED2] p-3.5 space-y-3">
            {pilotAccount === null ? <label className="flex items-center gap-2 text-xs font-medium text-[#22201D] cursor-pointer">
              <input
                type="checkbox"
                checked={depositAlreadyPaid}
                onChange={(e) => setDepositAlreadyPaid(e.target.checked)}
                className="accent-[#486755]"
              />
              Deposit has already been paid
            </label> : <p className="text-xs text-[#6B655C]">New payments start unpaid. Record any payments after confirming the booking.</p>}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-[11px] text-[#6B655C]">
                    {depositAlreadyPaid ? 'Date deposit paid' : 'Deposit due date'}
                  </label>
                  {!depositAlreadyPaid && (
                    <button
                      type="button"
                      onClick={() => setDepositHasKnownDate((v) => !v)}
                      className="text-[10px] font-medium text-[#486755] hover:underline cursor-pointer"
                    >
                      {depositHasKnownDate ? 'Use relative / TBD' : 'Set exact date'}
                    </button>
                  )}
                </div>
                {depositAlreadyPaid || depositHasKnownDate ? (
                  <input
                    type="date"
                    value={depositDate}
                    onChange={(e) => setDepositDate(e.target.value)}
                    className="w-full rounded-lg border border-[#E5DED2] bg-white px-3 py-1.5 text-xs text-[#22201D]"
                  />
                ) : (
                  <input
                    type="text"
                    value={depositRelativeLabel}
                    onChange={(e) => setDepositRelativeLabel(e.target.value)}
                    placeholder="e.g. Due upon signing"
                    className="w-full rounded-lg border border-[#E5DED2] bg-white px-3 py-1.5 text-xs text-[#22201D]"
                  />
                )}
              </div>
              <div>
                <label className="block text-[11px] text-[#6B655C] mb-1">
                  {depositAlreadyPaid ? 'Paid by' : 'Payer'}
                </label>
                <select
                  value={depositPayer}
                  onChange={(e) => setDepositPayer(e.target.value)}
                  className="w-full rounded-lg border border-[#E5DED2] bg-white px-3 py-1.5 text-xs text-[#22201D]"
                >
                  {payerOptions.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {remainingNum > 0 && (
            <div className="rounded-xl bg-[#FAF8F4] border border-[#E5DED2] p-3.5 space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-[#22201D]">
                  Remaining balance
                </span>
                <span className="font-num font-semibold text-[#22201D]">
                  {formatCurrency(remainingNum, activeWorkspace.currency, {
                    decimals: 2,
                  })}
                </span>
              </div>

              <div className="flex items-center gap-3 text-xs">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    checked={balanceHasKnownDate}
                    onChange={() => setBalanceHasKnownDate(true)}
                    className="accent-[#486755]"
                  />
                  Concrete due date
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    checked={!balanceHasKnownDate}
                    onChange={() => setBalanceHasKnownDate(false)}
                    className="accent-[#486755]"
                  />
                  Relative to unknown date
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  {balanceHasKnownDate ? (
                    <input
                      type="date"
                      value={balanceDueDate}
                      onChange={(e) => setBalanceDueDate(e.target.value)}
                      className="w-full rounded-lg border border-[#E5DED2] bg-white px-3 py-1.5 text-xs text-[#22201D]"
                    />
                  ) : (
                    <input
                      type="text"
                      value={balanceRelativeLabel}
                      onChange={(e) => setBalanceRelativeLabel(e.target.value)}
                      placeholder="e.g., 30 days prior to event (date TBD)"
                      className="w-full rounded-lg border border-[#E5DED2] bg-white px-3 py-1.5 text-xs text-[#22201D]"
                    />
                  )}
                </div>
                <div>
                  <select
                    aria-label="Balance payer"
                    value={balancePayer}
                    onChange={(e) => setBalancePayer(e.target.value)}
                    className="w-full rounded-lg border border-[#E5DED2] bg-white px-3 py-1.5 text-xs text-[#22201D]"
                  >
                    {payerOptions.map((p) => (
                      <option key={p} value={p}>
                        Payer: {p}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          )}
            </>
          )}
          </div>

          <div className="flex items-center justify-end gap-2.5 px-6 py-3 border-t border-[#E5DED2] bg-white shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium rounded-xl border border-[#E5DED2] text-[#6B655C] hover:text-[#22201D] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!canConfirmBooking}
              className={`inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold rounded-xl ${
                !canConfirmBooking
                  ? 'bg-[#E5DED2] text-[#7A7368] cursor-not-allowed'
                  : 'bg-[#486755] text-white hover:bg-[#395344] cursor-pointer'
              }`}
            >
              <Check className="w-3.5 h-3.5" />
              {canBook ? 'Confirm Booking & Activate Schedule' : 'Resolve Blockers First'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
