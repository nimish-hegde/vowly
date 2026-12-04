import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, X } from 'lucide-react';
import {
  applyMultiMilestoneEdits,
  buildBookingMilestones,
  calculateQuoteFinancials,
  DEFAULT_DEPOSIT_ALREADY_PAID,
  deriveBookingScheduleDefaults,
  explicitInstallmentsReconcile,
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
  const [depositDeadlineEdited, setDepositDeadlineEdited] = useState(false);
  const [balanceDeadlineEdited, setBalanceDeadlineEdited] = useState(false);
  const [selectedAnchorEventId, setSelectedAnchorEventId] = useState<string>('');
  const [multiMilestoneEdits, setMultiMilestoneEdits] = useState<MultiMilestoneEditState[]>([]);

  const existingPaidCents = vendor
    ? activeWorkspace.payments
        .filter((p) => p.vendorId === vendor.id && p.status === 'Paid')
        .reduce((sum, p) => sum + Math.round(p.amount * 100), 0)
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
    setDepositDeadlineEdited(false);
    setBalanceDeadlineEdited(false);
    setMultiMilestoneEdits([]);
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
  const effectiveMultiMilestones = applyMultiMilestoneEdits(derivedSchedule.milestones, multiMilestoneEdits);
  const outstandingCents = Math.round(totalNum * 100) - existingPaidCents;
  const fullyPaid = totalNum > 0 && outstandingCents === 0;
  const schedulableTotal = Math.max(0, outstandingCents) / 100;
  const depositNum = Math.min(schedulableTotal, Math.max(0, parseFloat(depositAmount) || 0));
  const remainingNum = Math.max(0, Math.round((schedulableTotal - depositNum) * 100) / 100);
  const usesExplicitSchedule = derivedSchedule.usesExplicitSchedule ||
    (existingPaidCents > 0 && derivedSchedule.milestones.length === 2);
  const needsAnchor = usesExplicitSchedule
    ? effectiveMultiMilestones.some((m, i) =>
        m.amount !== 0 && m.usesRelativeDeadline && !multiMilestoneEdits[i]?.deadline)
    : (depositNum > 0 && !depositAlreadyPaid && derivedSchedule.depositUsesRelativeDeadline && !depositDeadlineEdited) ||
      (remainingNum > 0 && derivedSchedule.balanceUsesRelativeDeadline && !balanceDeadlineEdited);

  const scheduleBlockingReasons: string[] = [];
  if (totalNum > 0 && outstandingCents < 0) {
    scheduleBlockingReasons.push('The contract total cannot be less than payments already recorded.');
  }
  if (outstandingCents > 0 && derivedSchedule.requiresEventAnchorSelection && needsAnchor) {
    scheduleBlockingReasons.push('Select the linked event for the relative deadline, or edit that deadline directly.');
  }
  const allocatedCents = effectiveMultiMilestones.reduce((sum, m) => sum + Math.round((m.amount ?? 0) * 100), 0);
  if (usesExplicitSchedule && outstandingCents > 0 && !explicitInstallmentsReconcile(effectiveMultiMilestones, outstandingCents)) {
    scheduleBlockingReasons.push(
      effectiveMultiMilestones.some((m) => m.amount === null)
        ? 'Enter an amount for each installment. Enter 0 for an installment you want to omit.'
        : 'Adjust the allocated installments to match the outstanding balance.'
    );
  }
  const canConfirmBooking = canBook && totalNum > 0 && scheduleBlockingReasons.length === 0;

  const handleAnchorEventChange = (nextEventId: string) => {
    setSelectedAnchorEventId(nextEventId);
    const schedule = deriveBookingScheduleDefaults(activeQuote, activeWorkspace.events, vendor.eventIds, totalNum, nextEventId);
    if (!depositDeadlineEdited && schedule.depositUsesRelativeDeadline) {
      setDepositHasKnownDate(schedule.depositHasKnownDate);
      setDepositDate(schedule.depositDate);
      setDepositRelativeLabel(schedule.depositRelativeLabel);
    }
    if (!balanceDeadlineEdited && schedule.balanceUsesRelativeDeadline) {
      setBalanceHasKnownDate(schedule.balanceHasKnownDate);
      setBalanceDueDate(schedule.balanceDueDate);
      setBalanceRelativeLabel(schedule.balanceRelativeLabel);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canConfirmBooking) return;

    const milestones = buildBookingMilestones({
      contractTotal: totalNum,
      existingPaidAmount: existingPaidCents / 100,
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
      explicitMilestones: usesExplicitSchedule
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
        <div className="px-4 sm:px-6 py-4 bg-[#F3F8F5] border-b border-[#C6DEC9] flex items-center justify-between shrink-0">
          <div className="min-w-0 break-words">
            <div className="flex flex-wrap items-center gap-2">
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
            className="shrink-0 p-1.5 rounded-lg text-[#2D4F3C] hover:bg-white/60 cursor-pointer"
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

          {outstandingCents > 0 && derivedSchedule.candidateAnchorEvents.length > 1 &&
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

          <div className={`grid grid-cols-1 ${usesExplicitSchedule ? '' : 'sm:grid-cols-2'} gap-4`}>
            <div>
              <label className="block text-xs font-medium text-[#22201D] mb-1">
                Agreed contract total ({activeWorkspace.currency}, incl. tax)
              </label>
              <input
                type="number"
                step="0.01"
                aria-label="Agreed contract total"
                required
                value={contractTotal}
                onChange={(e) => setContractTotal(e.target.value)}
                className="w-full rounded-xl border border-[#E5DED2] px-3 py-2 font-num text-sm font-semibold text-[#22201D] focus:outline-none focus:border-[#486755]"
              />
            </div>

            {!usesExplicitSchedule && !fullyPaid && (
              <div>
                <label className="block text-xs font-medium text-[#22201D] mb-1">
                  Deposit required ({activeWorkspace.currency})
                </label>
                <input
                  type="number"
                  step="0.01"
                  aria-label="Deposit required"
                  value={depositAmount}
                  onChange={(e) => setDepositAmount(e.target.value)}
                  className="w-full rounded-xl border border-[#E5DED2] px-3 py-2 font-num text-sm font-semibold text-[#22201D] focus:outline-none focus:border-[#486755]"
                />
              </div>
            )}
          </div>

          {existingPaidCents > 0 && (
            <p className="text-xs text-[#6B655C]">
              Already paid: {formatCurrency(existingPaidCents / 100, activeWorkspace.currency, { decimals: 2 })}.{' '}
              {fullyPaid ? 'No new installments are needed.' : 'Enter only the amounts still due. Enter 0 for a covered installment.'}
            </p>
          )}

          {fullyPaid ? null : usesExplicitSchedule ? (
            <div className="rounded-xl bg-[#FAF8F4] border border-[#E5DED2] p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
                <span className="font-medium text-[#22201D]">
                  Quoted payment schedule ({derivedSchedule.milestones.length} milestones)
                </span>
                <span className="text-[11px] text-[#6B655C]">New payments start unpaid</span>
              </div>
              <div className="space-y-2">
                {effectiveMultiMilestones.map((m, idx) => {
                  const edit = multiMilestoneEdits[idx];
                  const amount = edit?.amount ?? (m.amount === null ? '' : String(m.amount));
                  const deadline = edit?.deadline ?? {
                    hasKnownDate: m.hasKnownDate, dueDate: m.dueDate, relativeLabel: m.relativeLabel,
                  };
                  const updateEdit = (patch: MultiMilestoneEditState) => {
                    setMultiMilestoneEdits((prev) => {
                      const next = [...prev];
                      next[idx] = { ...prev[idx], ...patch };
                      return next;
                    });
                  };
                  const updateDeadline = (patch: Partial<typeof deadline>) => {
                    updateEdit({ deadline: { ...deadline, ...patch } });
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
                              (omitted)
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
                            value={amount}
                            onChange={(e) => updateEdit({ amount: e.target.value })}
                            placeholder="0.00"
                            className="w-24 rounded-lg border border-[#E5DED2] bg-white px-2.5 py-1 text-right font-num text-xs font-semibold text-[#22201D] focus:outline-none focus:border-[#486755]"
                          />
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        {deadline.hasKnownDate ? (
                          <input
                            type="date"
                            aria-label={`${m.label} due date`}
                            required={m.amount !== 0}
                            value={deadline.dueDate}
                            onChange={(e) => updateDeadline({ dueDate: e.target.value })}
                            className="min-w-0 flex-1 rounded-lg border border-[#E5DED2] bg-white px-2.5 py-1 text-xs text-[#22201D]"
                          />
                        ) : (
                          <input
                            type="text"
                            aria-label={`${m.label} relative deadline`}
                            value={deadline.relativeLabel}
                            onChange={(e) => updateDeadline({ relativeLabel: e.target.value })}
                            placeholder="e.g. Date TBD"
                            className="min-w-0 flex-1 rounded-lg border border-[#E5DED2] bg-white px-2.5 py-1 text-xs text-[#22201D]"
                          />
                        )}
                        <button
                          type="button"
                          onClick={() => updateDeadline({ hasKnownDate: !deadline.hasKnownDate })}
                          className="text-[10px] font-medium text-[#486755] hover:underline cursor-pointer shrink-0"
                        >
                          {deadline.hasKnownDate ? 'Use relative / TBD' : 'Set exact date'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div
                className={`flex flex-wrap items-center justify-between gap-1 text-[11px] ${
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
                    allocatedCents / 100,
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
                      onClick={() => { setDepositDeadlineEdited(true); setDepositHasKnownDate((v) => !v); }}
                      className="text-[10px] font-medium text-[#486755] hover:underline cursor-pointer"
                    >
                      {depositHasKnownDate ? 'Use relative / TBD' : 'Set exact date'}
                    </button>
                  )}
                </div>
                {depositAlreadyPaid || depositHasKnownDate ? (
                  <input
                    type="date"
                    aria-label={depositAlreadyPaid ? "Date deposit paid" : "Deposit due date"}
                    required={depositNum > 0 && !depositAlreadyPaid}
                    value={depositDate}
                    onChange={(e) => { setDepositDeadlineEdited(true); setDepositDate(e.target.value); }}
                    className="w-full rounded-lg border border-[#E5DED2] bg-white px-3 py-1.5 text-xs text-[#22201D]"
                  />
                ) : (
                  <input
                    type="text"
                    value={depositRelativeLabel}
                    onChange={(e) => { setDepositDeadlineEdited(true); setDepositRelativeLabel(e.target.value); }}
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
                    onChange={() => { setBalanceDeadlineEdited(true); setBalanceHasKnownDate(true); }}
                    className="accent-[#486755]"
                  />
                  Concrete due date
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    checked={!balanceHasKnownDate}
                    onChange={() => { setBalanceDeadlineEdited(true); setBalanceHasKnownDate(false); }}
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
                      aria-label="Balance due date"
                      required
                      value={balanceDueDate}
                      onChange={(e) => { setBalanceDeadlineEdited(true); setBalanceDueDate(e.target.value); }}
                      className="w-full rounded-lg border border-[#E5DED2] bg-white px-3 py-1.5 text-xs text-[#22201D]"
                    />
                  ) : (
                    <input
                      type="text"
                      value={balanceRelativeLabel}
                      onChange={(e) => { setBalanceDeadlineEdited(true); setBalanceRelativeLabel(e.target.value); }}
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

          <div className="flex flex-wrap items-center justify-end gap-2.5 px-4 sm:px-6 py-3 border-t border-[#E5DED2] bg-white shrink-0">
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
              {canConfirmBooking ? (fullyPaid ? 'Confirm Booking' : 'Confirm Booking & Activate Schedule') : 'Resolve Blockers First'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
