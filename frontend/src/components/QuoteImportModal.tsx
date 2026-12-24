import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  FileUp,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Tag,
  Trash2,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  applyMilestoneDeadlineEdit,
  applyReviewedLinePricing,
  calculateQuoteFinancials,
  CATEGORY_META,
  deriveBookingScheduleDefaults,
  findUnresolvedMilestoneDates,
  formatCurrency,
  formatShortCad,
  getEffectiveQuoteDeliveryTerms,
  getEffectiveQuoteInclusions,
  getEffectiveQuotePaymentSchedule,
  getSelectedPackageOption,
  normalizeIsoDate,
  uniqueQuoteEventId,
  type MilestoneDeadlineEdit,
} from '../engine/financialCalculator';
import { findAmbiguousLegacyOvertimeItems } from '../engine/legacyOvertimeReview';
import { createManualQuoteDraft, hasIncompleteManualPricing } from '../engine/manualQuoteDraft';
import { QuoteAssistant } from './QuoteAssistant';
import { requestedQuoteEvent } from '../engine/quoteRequest';
import { buildQuoteRevisionPreview, getApprovedRevisionBaseline } from '../engine/revisionPreview';
import { extractPilotText, getPilotExtractionStatus, getPilotRequestStorageKey, isPilotExtractionTextValid, pilotConsentKey, PilotExtractionRetrySafe, PilotExtractionUnavailable, updatePilotRequestStorage } from '../services/pilotTextExtraction';
import {
  cleanupUnsavedPilotUpload,
  clearPendingPilotUpload,
  deletePilotAttachment,
  finalizePendingUploadAfterSave,
  getPilotAttachmentStatus,
  getPilotAttachmentUrl,
  loadPendingPilotUpload,
  type PilotAttachmentStatus,
  removeSavedQuoteAttachment,
  savePendingPilotUpload,
  uploadPilotAttachment,
  validatePilotUploadFile,
} from '../services/pilotAttachments';
import {
  ExtractionAttachmentInput,
  liveQuoteExtractor,
  SAMPLE_QUOTE_PRESETS,
  simulatedQuoteExtractor,
  validateUploadFile,
} from '../services/quoteExtractor';
import { useWorkspace } from '../store/workspaceStore';
import {
  CurrencyCode,
  LineItemPricingModel,
  PercentageBasis,
  PilotQuoteAttachmentRef,
  Quote,
  QuoteLineItem,
  RevisionDecision,
  TaxHandling,
  Vendor,
  VendorCategory,
} from '../types/vowly';
import { DemoDataNote } from './DemoLabel';
import { ImageLightboxModal } from './ImageLightboxModal';
import {
  clearUnmatchedPercentageTargets,
  getPercentageTargetCandidates,
  getPercentageTargetSelectionState,
  getScopedPercentageItems,
  isItemScopedToOtherPackage,
  togglePercentageTarget,
} from './percentageTargetHelpers';
import { QuoteRevisionReview } from './QuoteRevisionReview';

interface QuoteImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialPresetId?: string;
  initialVendorId?: string;
  initialEventId?: string;
  resumeDraftForVendorId?: string;
  editApprovedForVendorId?: string;
  onCompleteForOnboarding?: (payload: {
    vendorName: string;
    category: VendorCategory;
    location: string;
    isDemoVenue: boolean;
    quote: Quote;
    asDraft: boolean;
    eventName: string;
    plannedGuests: number | null;
  }) => boolean;
}

const LOADING_MESSAGES = [
  'Planning your wedding rn, brb 💍',
  'Doing wedding math. Send coffee.',
  "Reading the fine print so you don't have to.",
  'Finding those sneaky extra fees 👀',
  'Making spreadsheets jealous.',
];

const PRICING_MODEL_LABELS: Record<LineItemPricingModel, string> = {
  flat: 'Fixed price',
  per_person: 'Per guest',
  per_extra_guest: 'Per extra guest (above threshold)',
  hourly: 'Hourly rate',
  guest_ratio: 'Ratio-based staffing / units',
  percentage: 'Percentage charge',
};

const PERCENTAGE_BASIS_LABELS: Record<PercentageBasis, string> = {
  food_subtotal: 'Food subtotal',
  entire_subtotal: 'Entire applicable subtotal',
  specific_line_items: 'Specific line items',
  custom_amount: 'Confirmed custom amount',
  unknown: 'Basis unknown (confirm before booking)',
};

const GENERIC_VENDOR_NAMES = new Set([
  '',
  'imported vendor',
  'uploaded screenshot',
  'uploaded pdf',
  'unknown',
  'unknown vendor',
  'unnamed vendor',
  'vendor',
]);

function readFileAsAttachment(file: File): Promise<ExtractionAttachmentInput> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = dataUrl.indexOf(',');
      if (commaIdx === -1) {
        reject(new Error('Could not read the selected file.'));
        return;
      }
      resolve({
        mimeType: file.type,
        base64Data: dataUrl.slice(commaIdx + 1),
        fileName: file.name,
        sizeBytes: file.size,
        dataUrl,
      });
    };
    reader.onerror = () => reject(new Error('Failed to read the selected file.'));
    reader.readAsDataURL(file);
  });
}

function newRevisionDraft(vendor: Vendor | undefined, mode: 'partial' | 'manual'): Quote['revisionDraft'] {
  const approved = vendor && getApprovedRevisionBaseline(vendor);
  return approved?.approvalState === 'approved' ? { baselineQuoteId: approved.id, mode } : undefined;
}

type GuestPricingFields = Pick<QuoteLineItem, 'guestPricingGroup' | 'extraGuestTreatment' | 'guestThreshold'>;

function GuestTierFields({ item, onChange }: {
  item: GuestPricingFields & { pricingModel?: LineItemPricingModel };
  onChange: (patch: GuestPricingFields) => void;
}) {
  const extra = item.pricingModel === 'per_extra_guest';
  if (!extra && item.pricingModel !== 'per_person' && item.pricingModel !== 'flat' && item.guestPricingGroup === undefined &&
      item.extraGuestTreatment === undefined) return null;
  const inputClass = 'rounded border border-[#E5DED2] bg-white px-2 py-1 text-xs';
  return (
    <details className="text-xs" open={extra || item.guestThreshold !== undefined || Boolean(item.extraGuestTreatment)}>
      <summary className="cursor-pointer">Guest-tier pricing</summary>
      <div className="mt-2 flex flex-wrap gap-2">
        <label className="flex items-center gap-1">
          Pricing group
          <input className={inputClass} maxLength={60} value={item.guestPricingGroup ?? ''} placeholder="e.g. dinner"
            onChange={(event) => {
              const group = event.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '').replace(/^[-_]+/, '');
              onChange({
                guestPricingGroup: group || undefined,
                ...(!extra ? { extraGuestTreatment: !group && item.guestThreshold !== undefined ? 'unresolved' : undefined } : {}),
              });
            }} />
        </label>
        {extra && (
          <label className="flex items-center gap-1">
            Extra guests
            <select className={inputClass} value={item.extraGuestTreatment ?? ''} onChange={(event) =>
              onChange({ extraGuestTreatment: event.target.value as GuestPricingFields['extraGuestTreatment'] })}>
              {!item.extraGuestTreatment && <option value="" disabled>Choose how to charge</option>}
              <option value="unresolved">Needs clarification</option>
              <option value="replacement">Replace base rate</option>
              <option value="additive">Add to base price</option>
              <option value="restatement">Already included in base rate</option>
            </select>
          </label>
        )}
        {(extra || item.pricingModel === 'per_person' || item.pricingModel === 'flat') && (
          <label className="flex items-center gap-1">
            {extra ? 'Guests above' : 'Up to guests'}
            <input className={`w-20 ${inputClass}`} type="number" min={extra ? 0 : 1} step={1}
              value={!extra && item.guestThreshold === 0 ? '' : item.guestThreshold ?? ''}
              onChange={(event) => {
                const value = event.target.valueAsNumber;
                onChange({ guestThreshold: Number.isSafeInteger(value) && value >= 0 ? value
                  : extra ? undefined : item.guestThreshold === undefined ? undefined : 0 });
              }} />
          </label>
        )}
      </div>
    </details>
  );
}

export function QuoteImportModal({
  isOpen,
  onClose,
  initialPresetId,
  initialVendorId,
  initialEventId,
  resumeDraftForVendorId,
  editApprovedForVendorId,
  onCompleteForOnboarding,
}: QuoteImportModalProps) {
  const { activeWorkspace, saveDraftQuote, approveQuote, removeQuoteAttachment, pushToast, pilotAccount } = useWorkspace();
  const isPilot = pilotAccount !== null;
  const reviewGuideId = useId();
  const guide = useRef<HTMLDetailsElement>(null);
  const [assistantRequest, setAssistantRequest] = useState('');
  const assistantEventId = requestedQuoteEvent(activeWorkspace.events, assistantRequest);
  const requestedIds = assistantEventId ? [assistantEventId] : [];

  const [step, setStep] = useState<'input' | 'extracting' | 'review'>('input');
  useEffect(() => {
    if (isOpen && step === 'review' && (assistantRequest || resumeDraftForVendorId)) {
      guide.current?.querySelector('summary')?.focus();
    }
  }, [isOpen, step, assistantRequest, resumeDraftForVendorId]);
  const [loadingMsgIdx, setLoadingMsgIdx] = useState(0);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [unlinkedNotice, setUnlinkedNotice] = useState<string | null>(null);
  const isExtractingRef = useRef(false);
  const [pilotDisclosure, setPilotDisclosure] = useState<string | null>(null);
  const [pilotAttachmentExtraction, setPilotAttachmentExtraction] = useState(false);
  const [approvedConsentKey, setApprovedConsentKey] = useState<string | null>(null);
  const [uploadSelection, setUploadSelection] = useState<string | null>(null);
  const [pilotAttachmentStatus, setPilotAttachmentStatus] = useState<PilotAttachmentStatus | null>(null);
  const [pilotUploadedAttachment, setPilotUploadedAttachment] = useState<PilotQuoteAttachmentRef | null>(null);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const [removingPilotUpload, setRemovingPilotUpload] = useState(false);
  const [dismissCleanupError, setDismissCleanupError] = useState<string | null>(null);
  const [confirmRemoveReviewAttachment, setConfirmRemoveReviewAttachment] = useState(false);
  const [removingReviewAttachment, setRemovingReviewAttachment] = useState(false);
  const [removeReviewAttachmentError, setRemoveReviewAttachmentError] = useState<string | null>(null);
  const [sourceImageError, setSourceImageError] = useState(false);
  const extractionRecovery = useRef<{
    workspaceId: string;
    request: string;
    text: string;
    attachment: PilotQuoteAttachmentRef | null;
    error: string;
  } | null>(null);
  const pilotRequestIds = useRef(new Map<string, string>());
  const completedPilotRequests = useRef(new Set<string>());
  const pilotRequest = useRef<AbortController | null>(null);

  // Input state
  const [sourceType, setSourceType] = useState<'pasted_message' | 'pdf' | 'screenshot'>(
    'pasted_message'
  );
  const [sourceChannel, setSourceChannel] = useState('WhatsApp / Email message');
  const [rawText, setRawText] = useState('');
  const [uploadedAttachment, setUploadedAttachment] =
    useState<ExtractionAttachmentInput | null>(null);
  const [selectedPresetId, setSelectedPresetId] = useState<string | undefined>(undefined);

  // Review state
  const [vendorName, setVendorName] = useState('');
  const [vendorCategory, setVendorCategory] = useState<VendorCategory>('other');
  const [vendorLocation, setVendorLocation] = useState('');
  const [isDemoVenue, setIsDemoVenue] = useState(false);
  const [linkedVendorId, setLinkedVendorId] = useState<string | null>(null);
  const [selectedEventIds, setSelectedEventIds] = useState<string[]>([]);
  const [draftQuote, setDraftQuote] = useState<Quote | null>(null);
  const [activeEvidenceId, setActiveEvidenceId] = useState<string | null>(null);
  const [mobilePane, setMobilePane] = useState<'extracted' | 'source'>('extracted');
  const [feeInputs, setFeeInputs] = useState<Record<string, string>>({});
  const [percentageTargetErrors, setPercentageTargetErrors] = useState<Record<string, string>>({});
  const [pendingDeadlineEdits, setPendingDeadlineEdits] = useState<Partial<Record<number, MilestoneDeadlineEdit>>>({});
  const hasPendingDeadlineEdit = Object.keys(pendingDeadlineEdits).length > 0;
  const [showLineItemEditor, setShowLineItemEditor] = useState(false);
  const [showVendorDetails, setShowVendorDetails] = useState(false);
  const [vendorNamePromptOpen, setVendorNamePromptOpen] = useState(false);
  const [showRevisionDetails, setShowRevisionDetails] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [newInclusionText, setNewInclusionText] = useState('');
  const [newDeliveryTermText, setNewDeliveryTermText] = useState('');
  const [pkgPriceInput, setPkgPriceInput] = useState('');
  const [pkgPriceModel, setPkgPriceModel] = useState<'flat' | 'per_person'>('flat');
  const [taxPercentInput, setTaxPercentInput] = useState('');
  const [onboardingEventName, setOnboardingEventName] = useState('');
  const [onboardingPlannedGuests, setOnboardingPlannedGuests] = useState('');
  const [extractionMetaLabel, setExtractionMetaLabel] = useState<string | null>(null);
  const selectedPilotAttachment = sourceType !== 'pasted_message' ? pilotUploadedAttachment ?? undefined : undefined;
  const isPilotTextValid = isPilotExtractionTextValid(rawText);
  const pilotSourceValid = sourceType === 'pasted_message'
    ? isPilotTextValid
    : pilotAttachmentExtraction && Boolean(selectedPilotAttachment) && (rawText === '' || isPilotTextValid);
  const pilotInputKey = JSON.stringify([activeWorkspace.id, selectedPilotAttachment?.attachmentId, rawText]);
  const priorPilotRequest = pilotRequestIds.current.get(pilotInputKey);
  const pilotRequestComplete = priorPilotRequest !== undefined && completedPilotRequests.current.has(priorPilotRequest);

  const consentSource = sourceType === 'pasted_message' ? 'text'
    : uploadSelection ?? selectedPilotAttachment?.attachmentId;
  const consentKey = pilotConsentKey(activeWorkspace.id, rawText, consentSource);
  const pilotShareApproved = consentKey !== null && consentKey === approvedConsentKey;
  const canConsent = pilotSourceValid || (uploadingAttachment && Boolean(uploadSelection) &&
    (rawText === '' || isPilotTextValid));

  useEffect(() => {
    if (!isPilot || !isOpen) return;
    const controller = new AbortController();
    setPilotDisclosure(null);
    setPilotAttachmentExtraction(false);
    setApprovedConsentKey(null);
    setPilotAttachmentStatus(null);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
    void Promise.all([
      getPilotExtractionStatus(activeWorkspace.id, signal),
      getPilotAttachmentStatus(activeWorkspace.id, signal),
    ]).then(([disclosure, attachmentStatus]) => {
      if (controller.signal.aborted) return;
      setPilotDisclosure(disclosure?.disclosure ?? null);
      setPilotAttachmentExtraction(disclosure?.supportsAttachments === true);
      setPilotAttachmentStatus(attachmentStatus);
    });
    return () => {
      controller.abort();
      pilotRequest.current?.abort();
      pilotRequest.current = null;
    };
  }, [isOpen, isPilot, activeWorkspace.id]);
  useEffect(() => () => {
    pilotRequestIds.current.clear();
    completedPilotRequests.current.clear();
    extractionRecovery.current = null;
  }, [activeWorkspace.id]);

  // Rotate playful loading messages while extracting
  useEffect(() => {
    if (step !== 'extracting') return;
    setLoadingMsgIdx(0);
    const id = window.setInterval(() => {
      setLoadingMsgIdx((prev) => (prev + 1) % LOADING_MESSAGES.length);
    }, 2200);
    return () => window.clearInterval(id);
  }, [step]);

  // Reset / initialize whenever modal opens
  useEffect(() => {
    if (!isOpen) return;

    setAssistantRequest('');
    setActiveEvidenceId(null);
    setFeeInputs({});
    setPercentageTargetErrors({});
    setExtractError(null);
    setSaveError(false);
    setUploadError(null);
    setUnlinkedNotice(null);
    setExtractionMetaLabel(null);
    setShowLineItemEditor(false);
    setPendingDeadlineEdits({});
    setShowVendorDetails(false);
    setVendorNamePromptOpen(false);
    setShowRevisionDetails(false);
    setLightboxOpen(false);
    setNewInclusionText('');
    setNewDeliveryTermText('');
    setPilotUploadedAttachment(null);
    setUploadSelection(null);
    setUploadingAttachment(false);
    setRemovingPilotUpload(false);
    setDismissCleanupError(null);
    setConfirmRemoveReviewAttachment(false);
    setRemovingReviewAttachment(false);
    setRemoveReviewAttachmentError(null);
    setSourceImageError(false);
    isExtractingRef.current = false;

    if (editApprovedForVendorId) {
      const existingVendor = activeWorkspace.vendors.find(
        (v) => v.id === editApprovedForVendorId && !v.archived
      );
      const active = existingVendor ? getApprovedRevisionBaseline(existingVendor) : undefined;
      if (existingVendor && active) {
        setLinkedVendorId(existingVendor.id);
        setVendorName(existingVendor.name);
        setVendorCategory(existingVendor.category);
        setVendorLocation(existingVendor.location);
        setIsDemoVenue(Boolean(existingVendor.isDemoVenue));
        setSelectedEventIds(existingVendor.eventIds);
        const cloned = structuredClone(active);
        setDraftQuote({ ...cloned, approvalState: 'draft', revisionDraft: newRevisionDraft(existingVendor, 'manual') });
        setShowRevisionDetails(true);
        setShowLineItemEditor(true);
        setStep('review');
        setMobilePane('extracted');
        return;
      }
    }

    if (resumeDraftForVendorId) {
      const existingVendor = activeWorkspace.vendors.find(
        (v) => v.id === resumeDraftForVendorId && !v.archived
      );
      if (existingVendor?.draftQuote) {
        const staged = existingVendor.draftVendorMetadata;
        const resolvedName = staged?.name ?? existingVendor.name;
        setLinkedVendorId(existingVendor.id);
        setVendorName(resolvedName);
        setVendorNamePromptOpen(
          !resolvedName.trim() || GENERIC_VENDOR_NAMES.has(resolvedName.trim().toLowerCase())
        );
        setVendorCategory(staged?.category ?? existingVendor.category);
        setVendorLocation(staged?.location ?? existingVendor.location);
        setIsDemoVenue(Boolean(staged?.isDemoVenue ?? existingVendor.isDemoVenue));
        setSelectedEventIds(staged?.eventIds ?? existingVendor.eventIds);
        const cloned = structuredClone(existingVendor.draftQuote);
        const active = getApprovedRevisionBaseline(existingVendor);
        const revisionDraft = cloned.revisionDraft
          ?? newRevisionDraft(existingVendor, cloned.id === active?.id ? 'manual' : 'partial');
        setDraftQuote({ ...cloned, revisionDraft });
        setShowRevisionDetails(Boolean(cloned.manualEntry || revisionDraft?.mode === 'manual'));
        setShowLineItemEditor(Boolean(cloned.manualEntry || revisionDraft?.mode === 'manual'));
        setStep('review');
        setMobilePane('extracted');
        return;
      }
    }

    setStep('input');
    setDraftQuote(null);
    setLinkedVendorId(initialVendorId ?? null);
    setSelectedEventIds(activeWorkspace.vendors.find((vendor) => vendor.id === initialVendorId)?.eventIds ?? (initialEventId ? [initialEventId] : []));
    setUploadedAttachment(null);
    setUploadingAttachment(false);
    setRemovingPilotUpload(false);
    setDismissCleanupError(null);
    setSourceImageError(false);

    if (isPilot) {
      const recovery = extractionRecovery.current;
      extractionRecovery.current = null;
      if (recovery?.workspaceId === activeWorkspace.id) {
        setAssistantRequest(recovery.request);
        const attachment = recovery.attachment;
        setPilotUploadedAttachment(attachment);
        setSourceType(attachment ? (attachment.mimeType === 'application/pdf' ? 'pdf' : 'screenshot') : 'pasted_message');
        setSourceChannel(attachment ? 'Private quote attachment' : 'WhatsApp / Email message');
        setSelectedPresetId(undefined);
        setRawText(recovery.text);
        setExtractError(recovery.error);
        return;
      }
      const pending = loadPendingPilotUpload(activeWorkspace.id);
      const alreadyLinked = Boolean(
        pending &&
          activeWorkspace.vendors.some(
            (v) =>
              v.draftQuote?.attachmentRef?.attachmentId === pending.attachmentId ||
              v.quotes.some((q) => q.attachmentRef?.attachmentId === pending.attachmentId),
          ),
      );
      if (pending && alreadyLinked) {
        clearPendingPilotUpload(activeWorkspace.id);
        setPilotUploadedAttachment(null);
        setUploadSelection(null);
      } else if (pending) {
        setPilotUploadedAttachment(pending);
        setSelectedPresetId(undefined);
        setSourceType(pending.mimeType === 'application/pdf' ? 'pdf' : 'screenshot');
        setSourceChannel(pending.mimeType === 'application/pdf' ? 'Uploaded PDF Quote' : 'Uploaded Screenshot / Image');
        setRawText('');
        return;
      } else {
        setPilotUploadedAttachment(null);
        setUploadSelection(null);
      }
    } else {
      setPilotUploadedAttachment(null);
      setUploadSelection(null);
    }

    if (!isPilot && initialPresetId) {
      const preset = SAMPLE_QUOTE_PRESETS.find((p) => p.id === initialPresetId);
      if (preset) {
        setSelectedPresetId(preset.id);
        setSourceType(preset.sourceType);
        setSourceChannel(preset.sourceChannel);
        setRawText(preset.rawText);
        return;
      }
    }

    setSelectedPresetId(undefined);
    setSourceType('pasted_message');
    setSourceChannel('WhatsApp / Email message');
    setRawText('');
  }, [isOpen, initialPresetId, initialVendorId, initialEventId, resumeDraftForVendorId, editApprovedForVendorId]);

  const onboardingEventsPreview = useMemo(() => {
    if (!onCompleteForOnboarding) return activeWorkspace.events;
    const trimmed = onboardingPlannedGuests.trim();
    const parsed =
      trimmed !== '' && /^\d+$/.test(trimmed) && parseInt(trimmed, 10) > 0
        ? parseInt(trimmed, 10)
        : null;
    return [
      {
        id: 'onboarding-preview-evt',
        name: onboardingEventName.trim() || 'Wedding Event',
        date: '',
        dateDisplay: 'Date TBD',
        time: '',
        location: activeWorkspace.location,
        guestCount: parsed,
        status: 'Early planning' as const,
        budgetAllowance: null,
        tone: 'sage' as const,
      },
    ];
  }, [
    onCompleteForOnboarding,
    activeWorkspace.events,
    activeWorkspace.location,
    onboardingEventName,
    onboardingPlannedGuests,
  ]);

  const linkedVendor = activeWorkspace.vendors.find((vendor) => vendor.id === linkedVendorId);
  const revisionDraft = draftQuote?.revisionDraft;
  const bookedRevision = Boolean(revisionDraft && linkedVendor?.status === 'Booked');
  const revisionPreview = useMemo(
    () => draftQuote?.revisionDraft && linkedVendor
      ? buildQuoteRevisionPreview(activeWorkspace, linkedVendor, draftQuote, selectedEventIds, vendorCategory)
      : null,
    [activeWorkspace, draftQuote, linkedVendor, selectedEventIds, vendorCategory],
  );

  const calc = useMemo(() => {
    if (!draftQuote) return null;
    return calculateQuoteFinancials(
      draftQuote,
      onboardingEventsPreview,
      onCompleteForOnboarding ? ['onboarding-preview-evt'] : selectedEventIds
    );
  }, [
    draftQuote,
    onboardingEventsPreview,
    onCompleteForOnboarding,
    selectedEventIds,
  ]);

  const primarySelectedEvent = useMemo(() => {
    if (onCompleteForOnboarding) return onboardingEventsPreview[0];
    return activeWorkspace.events.find((e) => e.id === selectedEventIds[0]);
  }, [
    onCompleteForOnboarding,
    onboardingEventsPreview,
    activeWorkspace.events,
    selectedEventIds,
  ]);

  const percentageTargetCandidates = useMemo(
    () => (draftQuote && calc ? getPercentageTargetCandidates(draftQuote, calc) : []),
    [draftQuote, calc]
  );
  const {
    unresolvedLineItems: unresolvedPercentageLineItems,
    packagePercentageFees,
    unresolvedAddOns: unresolvedPercentageAddOns,
  } = useMemo(
    () =>
      draftQuote && calc
        ? getScopedPercentageItems(draftQuote, calc, percentageTargetCandidates)
        : { unresolvedLineItems: [], packagePercentageFees: [], unresolvedAddOns: [] },
    [draftQuote, calc, percentageTargetCandidates]
  );

  if (!isOpen) return null;

  const isVendorNameValid =
    vendorName.trim().length > 0 &&
    !GENERIC_VENDOR_NAMES.has(vendorName.trim().toLowerCase());

  const legacyOvertimeItems = draftQuote ? findAmbiguousLegacyOvertimeItems(draftQuote) : [];
  const hasOtherDraft = Boolean(!onCompleteForOnboarding && linkedVendor?.draftQuote && linkedVendor.draftQuote.id !== draftQuote?.id);
  const hasPendingMetadataChange = Boolean(
    linkedVendor &&
      linkedVendor.status !== 'Booked' &&
      (vendorName.trim() !== linkedVendor.name ||
        vendorLocation.trim() !== linkedVendor.location ||
        vendorCategory !== linkedVendor.category ||
        selectedEventIds.join('\0') !== linkedVendor.eventIds.join('\0'))
  );
  const revisionBlockers: string[] = [];
  if (revisionPreview && findAmbiguousLegacyOvertimeItems(revisionPreview.quote).length > 0) {
    revisionBlockers.push('Confirm the hourly quantity or mark the rate as conditional before approving.');
  }
  if (revisionDraft && !isVendorNameValid) revisionBlockers.push('Enter a vendor name in quote details.');
  if (hasOtherDraft && (!revisionPreview?.duplicate || hasPendingMetadataChange)) {
    revisionBlockers.push('Resume the saved draft before approving a different quote.');
  }
  const eventRequired = !onCompleteForOnboarding && selectedEventIds.length === 0;
  const canApproveWithVendor = Boolean(isVendorNameValid && !eventRequired && !hasPendingDeadlineEdit && (
    revisionDraft
      ? revisionPreview && (
          (revisionPreview.duplicate && !revisionBlockers.length) || (
            !revisionPreview.stale && revisionPreview.proposedCalc.canApprove
            && !revisionPreview.blockingReasons.length && !revisionBlockers.length
          )
        )
      : calc?.canApprove && !legacyOvertimeItems.length && !revisionBlockers.length
  ));
  const selectedPackage = draftQuote ? getSelectedPackageOption(draftQuote).selectedPackage : undefined;
  const activeMilestones = draftQuote ? getEffectiveQuotePaymentSchedule(draftQuote).milestones : [];
  const unresolvedMilestoneDates = findUnresolvedMilestoneDates(activeMilestones);
  const schedulePreview = deriveBookingScheduleDefaults(
    draftQuote ?? undefined, onboardingEventsPreview,
    onCompleteForOnboarding ? ['onboarding-preview-evt'] : bookedRevision && linkedVendor ? linkedVendor.eventIds : selectedEventIds,
    calc?.estimatedAllInTotal ?? 0,
  );
  const discardMilestoneDeadlineEdit = (index: number) => setPendingDeadlineEdits((previous) => {
    const next = { ...previous };
    delete next[index];
    return next;
  });
  const updateActiveMilestoneDeadline = (index: number, edit: MilestoneDeadlineEdit) => {
    updateQuote((q) => {
      const { packageId, milestones } = getEffectiveQuotePaymentSchedule(q);
      const updated = milestones.map((item, idx) => idx === index ? applyMilestoneDeadlineEdit(item, edit) : item);
      return packageId
        ? { ...q, packages: q.packages?.map((p) => p.id === packageId ? { ...p, paymentMilestones: updated } : p) }
        : { ...q, paymentMilestones: updated };
    });
    discardMilestoneDeadlineEdit(index);
  };
  const editableLineItems = [...(draftQuote?.lineItems ?? []), ...(selectedPackage?.fees ?? [])];

  const handleSelectPreset = (presetId: string) => {
    const preset = SAMPLE_QUOTE_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setExtractError(null);
    setUploadError(null);
    setUploadedAttachment(null);
    setSelectedPresetId(preset.id);
    setSourceType(preset.sourceType);
    setSourceChannel(preset.sourceChannel);
    setRawText(preset.rawText);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadError(null);
    setExtractError(null);
    setSelectedPresetId(undefined);

    if (isPilot) {
      const validationError = validatePilotUploadFile(file);
      if (validationError) {
        setUploadError(validationError);
        e.target.value = '';
        return;
      }
      setApprovedConsentKey(null);
      const selection = crypto.randomUUID();
      setUploadSelection(selection);
      setUploadingAttachment(true);
      setDismissCleanupError(null);
      try {
        if (pilotUploadedAttachment) {
          const cleanup = await cleanupUnsavedPilotUpload({
            workspaceId: activeWorkspace.id,
            attachment: pilotUploadedAttachment,
          });
          if (!cleanup.cleaned) {
            setUploadSelection(null);
            setUploadError(cleanup.error);
            return;
          }
          setPilotUploadedAttachment(null);
        }
        const uploaded = await uploadPilotAttachment(activeWorkspace.id, file);
        savePendingPilotUpload(activeWorkspace.id, uploaded);
        setPilotUploadedAttachment(uploaded);
        setSourceImageError(false);
        setSourceType(uploaded.mimeType === 'application/pdf' ? 'pdf' : 'screenshot');
        setSourceChannel(uploaded.mimeType === 'application/pdf' ? 'Uploaded PDF Quote' : 'Uploaded Screenshot / Image');
      } catch (err) {
        setUploadError(
          err instanceof Error ? err.message : 'Could not upload the selected file.'
        );
        setUploadSelection(null);
      } finally {
        setUploadingAttachment(false);
        e.target.value = '';
      }
      return;
    }

    const validationError = validateUploadFile(file);
    if (validationError) {
      setUploadError(validationError);
      setUploadedAttachment(null);
      e.target.value = '';
      return;
    }

    try {
      const attachment = await readFileAsAttachment(file);
      setUploadedAttachment(attachment);
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : 'Could not read the selected file.'
      );
      setUploadedAttachment(null);
    }
  };

  const handleRemovePilotUpload = async () => {
    if (!pilotUploadedAttachment || removingPilotUpload) return;
    setRemovingPilotUpload(true);
    setUploadError(null);
    setDismissCleanupError(null);
    try {
      const cleanup = await cleanupUnsavedPilotUpload({
        workspaceId: activeWorkspace.id,
        attachment: pilotUploadedAttachment,
      });
      if (cleanup.cleaned) {
        setPilotUploadedAttachment(null);
        setUploadSelection(null);
      } else {
        setUploadError(cleanup.error);
      }
    } finally {
      setRemovingPilotUpload(false);
    }
  };

  const handleDismissModal = async () => {
    if (uploadingAttachment || removingPilotUpload) return;
    if (isPilot && step === 'input' && extractError) {
      extractionRecovery.current = { workspaceId: activeWorkspace.id, request: assistantRequest, text: rawText, attachment: selectedPilotAttachment ?? null, error: extractError };
      onClose();
      return;
    }
    if (!isPilot || !pilotUploadedAttachment) {
      onClose();
      return;
    }
    setRemovingPilotUpload(true);
    setDismissCleanupError(null);
    try {
      const cleanup = await cleanupUnsavedPilotUpload({
        workspaceId: activeWorkspace.id,
        attachment: pilotUploadedAttachment,
      });
      if (cleanup.cleaned) {
        setPilotUploadedAttachment(null);
        setUploadSelection(null);
        onClose();
      } else {
        setDismissCleanupError(cleanup.error);
      }
    } finally {
      setRemovingPilotUpload(false);
    }
  };

  const handleRunExtraction = async () => {
    if (isPilot && (!pilotDisclosure || !pilotShareApproved || !pilotSourceValid ||
        pilotRequestComplete || uploadingAttachment || removingPilotUpload)) return;
    if (isExtractingRef.current) return;
    if (!rawText.trim() && !uploadedAttachment && !selectedPilotAttachment) return;

    isExtractingRef.current = true;
    setExtractError(null);
    setUnlinkedNotice(null);
    setStep('extracting');
    const request = isPilot ? new AbortController() : null;
    if (request) pilotRequest.current = request;
    let requestId: string | undefined;
    let storageKey: string | undefined;

    const targetEvents = assistantRequest ? requestedIds : selectedEventIds;
    const contextualEvent = activeWorkspace.events.find((event) => event.id === targetEvents[0]);

    try {
      if (request) {
        storageKey = await getPilotRequestStorageKey(pilotInputKey).catch(() => undefined);
        if (pilotRequest.current !== request) return;
        requestId = priorPilotRequest ?? updatePilotRequestStorage(storageKey) ?? crypto.randomUUID();
        pilotRequestIds.current.set(pilotInputKey, requestId);
        updatePilotRequestStorage(storageKey, requestId);
      }
      const useDemoPreset = Boolean(selectedPresetId && !uploadedAttachment);
      const adapter = useDemoPreset ? simulatedQuoteExtractor : liveQuoteExtractor;

      const extractionInput = {
        sourceType,
        sourceChannel,
        rawText,
        fileName: uploadedAttachment?.fileName,
        attachments: uploadedAttachment ? [uploadedAttachment] : undefined,
        guestCount: contextualEvent?.guestCount ?? undefined,
        presetId: selectedPresetId,
        targetVendorId: initialVendorId ?? undefined,
        targetEventIds: targetEvents.length > 0 ? targetEvents : undefined,
      };
      const result = request && requestId
        ? await extractPilotText(
          activeWorkspace.id, requestId, rawText,
          AbortSignal.any([request.signal, AbortSignal.timeout(60_000)]),
          selectedPilotAttachment,
        )
        : await adapter.extractQuote(extractionInput);
      if (request && pilotRequest.current !== request) return;
      if (requestId) completedPilotRequests.current.add(requestId);

      setVendorName(result.suggestedVendorName);
      const suggestedClean = result.suggestedVendorName.trim().toLowerCase();
      setVendorNamePromptOpen(
        !suggestedClean || GENERIC_VENDOR_NAMES.has(suggestedClean)
      );
      setVendorCategory(result.suggestedCategory);
      setVendorLocation(result.suggestedLocation);
      setIsDemoVenue(result.isDemoVenue);

      if (result.extractionMeta) {
        setExtractionMetaLabel(
          `${result.extractionMeta.provider} · ${result.extractionMeta.model} · ${(
            result.extractionMeta.latencyMs / 1000
          ).toFixed(1)}s`
        );
      } else {
        setExtractionMetaLabel(isPilot ? 'AI extraction' : useDemoPreset ? 'Demo preset (offline)' : null);
      }

      if (onCompleteForOnboarding) {
        setOnboardingEventName(
          result.suggestedCategory === 'venue' ? 'Reception' : 'Wedding Event'
        );
        setOnboardingPlannedGuests('');
      }

      // Safe existing-vendor linking: never silently overwrite an unrelated vendor
      const suggestedNorm = result.suggestedVendorName.trim().toLowerCase();
      const hasRealSuggestedName = !GENERIC_VENDOR_NAMES.has(suggestedNorm);

      let resolvedVendor: Vendor | undefined;
      if (initialVendorId) {
        const target = activeWorkspace.vendors.find((v) => v.id === initialVendorId && !v.archived);
        if (target) {
          const targetNorm = target.name.trim().toLowerCase();
          if (
            !hasRealSuggestedName ||
            targetNorm === suggestedNorm ||
            targetNorm.includes(suggestedNorm) ||
            suggestedNorm.includes(targetNorm)
          ) {
            resolvedVendor = target;
            if (!hasRealSuggestedName) {
              setVendorName(target.name);
            }
          } else {
            // Different vendor extracted than the one originally opened — do not overwrite!
            setUnlinkedNotice(
              `This quote appears to be from "${result.suggestedVendorName}" rather than "${target.name}", so it will be saved as a new vendor instead of overwriting ${target.name}.`
            );
          }
        }
      } else if (result.isRevisionOfExistingVendorId) {
        resolvedVendor = activeWorkspace.vendors.find(
          (v) => v.id === result.isRevisionOfExistingVendorId && !v.archived
        );
      } else if (hasRealSuggestedName) {
        resolvedVendor = activeWorkspace.vendors.find(
          (v) => !v.archived && v.name.trim().toLowerCase() === suggestedNorm
        );
      }

      if (isPilot && resolvedVendor?.draftQuote) {
        setUnlinkedNotice(`This quote will be saved separately to keep the draft for ${resolvedVendor.name} intact.`);
        resolvedVendor = undefined;
      }
      const importedRevision = onCompleteForOnboarding
        ? undefined
        : newRevisionDraft(resolvedVendor, 'partial');
      setDraftQuote({ ...result.quote, revisionDraft: importedRevision });
      setShowRevisionDetails(false);
      if (resolvedVendor) {
        if (importedRevision) {
          setVendorCategory(resolvedVendor.category);
          setVendorLocation(result.suggestedLocation || resolvedVendor.location);
        }
        setLinkedVendorId(resolvedVendor.id);
        setSelectedEventIds(resolvedVendor.status === 'Booked' || (!assistantRequest && !targetEvents.length)
          ? resolvedVendor.eventIds : targetEvents);
      } else {
        setLinkedVendorId(null);
        const matchedEvent = uniqueQuoteEventId(activeWorkspace.events, result.suggestedEventNames ?? []);
        if (assistantRequest || targetEvents.length) setSelectedEventIds(targetEvents);
        else setSelectedEventIds(matchedEvent ? [matchedEvent] : []);
      }

      setStep('review');
      setMobilePane('extracted');
    } catch (err) {
      if (request && pilotRequest.current !== request) return;
      if (requestId && err instanceof PilotExtractionUnavailable) {
        completedPilotRequests.current.add(requestId);
      }
      if (err instanceof PilotExtractionRetrySafe) {
        pilotRequestIds.current.delete(pilotInputKey);
        updatePilotRequestStorage(storageKey, null);
      }
      setExtractError(
        err instanceof Error
          ? err.message
          : 'Could not analyze this quote. Your source is preserved — please try again.'
      );
      setStep('input');
    } finally {
      if (!request || pilotRequest.current === request) {
        isExtractingRef.current = false;
        if (request) pilotRequest.current = null;
      }
    }
  };

  const handleManualEntry = () => {
    if (uploadingAttachment) return;
    if (!isPilot && !rawText.trim() && !uploadedAttachment) return;
    if (isPilot) {
      pilotRequest.current?.abort();
      pilotRequest.current = null;
      isExtractingRef.current = false;
      setExtractionMetaLabel(null);
    }

    const target = activeWorkspace.vendors.find((vendor) => vendor.id === initialVendorId && !vendor.archived);
    const linked = target?.draftQuote ? undefined : target;
    const attachmentPreview = !isPilot && uploadedAttachment?.dataUrl ? {
      fileName: uploadedAttachment.fileName,
      mimeType: uploadedAttachment.mimeType,
      dataUrl: uploadedAttachment.dataUrl,
      sizeBytes: uploadedAttachment.sizeBytes,
    } : undefined;
    const attachmentRef = isPilot && sourceType !== 'pasted_message'
      ? (pilotUploadedAttachment ?? undefined)
      : undefined;
    const effectiveSourceType: Quote['sourceType'] = isPilot
      ? attachmentRef
        ? (attachmentRef.mimeType === 'application/pdf' ? 'pdf' : 'screenshot')
        : 'pasted_message'
      : sourceType;
    const effectiveSourceChannel = isPilot && !attachmentRef && sourceType !== 'pasted_message'
      ? 'WhatsApp / Email message'
      : sourceChannel;
    const draft = createManualQuoteDraft({
      sourceType: effectiveSourceType,
      sourceChannel: effectiveSourceChannel,
      sourceText: rawText,
      attachmentPreview,
      attachmentRef,
    });

    if (target?.draftQuote) {
      setUnlinkedNotice(`This quote will be saved separately to keep the draft for ${target.name} intact.`);
    }
    setVendorName(linked?.name ?? '');
    setVendorNamePromptOpen(!linked);
    setVendorCategory(linked?.category ?? 'other');
    setVendorLocation(linked?.location ?? '');
    setIsDemoVenue(Boolean(linked?.isDemoVenue));
    setLinkedVendorId(linked?.id ?? null);
    if (assistantRequest && linked?.status !== 'Booked') setSelectedEventIds(requestedIds);
    else setSelectedEventIds(onCompleteForOnboarding ? [] : (selectedEventIds.length ? selectedEventIds : linked?.eventIds ?? []));
    setOnboardingEventName('');
    setOnboardingPlannedGuests('');
    setDraftQuote({ ...draft, revisionDraft: newRevisionDraft(linked, 'partial') });
    setShowRevisionDetails(true);
    setShowLineItemEditor(true);
    setStep('review');
    setMobilePane('extracted');
  };

  const updateQuote = (updater: (q: Quote) => Quote) => {
    setDraftQuote((prev) => (prev ? updater(prev) : prev));
  };

  const updateRevisionDecision = (changeId: string, decision?: RevisionDecision) => {
    updateQuote((quote) => {
      if (!quote.revisionDraft) return quote;
      const decisions = { ...quote.revisionDraft.decisions };
      if (decision) decisions[changeId] = decision;
      else delete decisions[changeId];
      return { ...quote, revisionDraft: { ...quote.revisionDraft, decisions } };
    });
  };

  const updateRevisionNote = (note: string) => {
    updateQuote((quote) => quote.revisionDraft
      ? { ...quote, revisionDraft: { ...quote.revisionDraft, note } }
      : quote);
  };

  const latestApprovedQuote = linkedVendor && getApprovedRevisionBaseline(linkedVendor);
  const refreshRevisionBaseline = () => {
    if (!linkedVendor || latestApprovedQuote?.approvalState !== 'approved' || !revisionDraft) return;
    const manual = revisionDraft.mode === 'manual';
    updateQuote((quote) => ({
      ...(manual ? { ...structuredClone(latestApprovedQuote), id: quote.id, approvalState: 'draft' as const } : quote),
      revisionDraft: {
        baselineQuoteId: latestApprovedQuote.id,
        mode: revisionDraft.mode,
        note: manual ? undefined : revisionDraft.note,
      },
    }));
    if (manual) {
      setVendorName(linkedVendor.name);
      setVendorCategory(linkedVendor.category);
      setVendorLocation(linkedVendor.location);
      setSelectedEventIds(linkedVendor.eventIds);
      setFeeInputs({});
    setPercentageTargetErrors({});
      setActiveEvidenceId(null);
    }
  };

  const handleVendorLinkChange = (vendorId: string | null) => {
    setLinkedVendorId(vendorId);
    const vendor = activeWorkspace.vendors.find((candidate) => candidate.id === vendorId && !candidate.archived);
    const nextRevision = newRevisionDraft(vendor, 'partial');
    updateQuote((quote) => ({ ...quote, revisionDraft: nextRevision }));
    if (vendor && (vendor.status === 'Booked' || !selectedEventIds.length)) setSelectedEventIds(vendor.eventIds);
  };

  const updateQuoteLineItem = (id: string, patch: Partial<QuoteLineItem>) => {
    const updateLine = (item: QuoteLineItem) => item.id === id ? applyReviewedLinePricing(item, patch) : item;
    updateQuote((q) => ({
      ...q,
      lineItems: q.lineItems.map(updateLine),
      packages: q.packages?.map((pkg) =>
        pkg.fees?.some((fee) => fee.id === id)
          ? { ...pkg, fees: pkg.fees.map(updateLine) }
          : pkg
      ),
    }));
  };

  const updateEffectiveTaxHandling = (nextTax: TaxHandling, nextPercent?: number) => {
    updateQuote((q) => {
      const updatedPackages = q.packages?.map((pkg) => {
        if (q.selectedPackageId && pkg.id === q.selectedPackageId && pkg.taxHandling !== undefined) {
          return {
            ...pkg,
            taxHandling: nextTax,
            taxPercent: nextPercent !== undefined ? nextPercent : pkg.taxPercent,
          };
        }
        return pkg;
      });
      return {
        ...q,
        taxHandling: nextTax,
        taxPercent: nextPercent !== undefined ? nextPercent : q.taxPercent,
        packages: updatedPackages,
      };
    });
  };

  const editGratuity = (patch: Pick<Quote, 'gratuityBasis' | 'gratuityPercent' | 'gratuityStatus'>) => {
    if (patch.gratuityPercent != null && (!Number.isFinite(patch.gratuityPercent) || patch.gratuityPercent < 0)) return;
    updateQuote((quote) => {
      const pkg = getSelectedPackageOption(quote).selectedPackage;
      return pkg
        ? { ...quote, packages: quote.packages?.map((option) => option.id === pkg.id ? { ...option, ...patch } : option) }
        : { ...quote, ...patch };
    });
  };

  const handleSave = async (asDraft: boolean) => {
    if (!draftQuote || hasPendingDeadlineEdit) return;
    if (!asDraft && !canApproveWithVendor) return;
    setSaveError(false);

    const cleanName = vendorName.trim() || 'Unnamed Vendor';

    if (onCompleteForOnboarding) {
      const parsedPlanned =
        onboardingPlannedGuests.trim() !== '' &&
        /^\d+$/.test(onboardingPlannedGuests.trim()) &&
        parseInt(onboardingPlannedGuests.trim(), 10) > 0
          ? parseInt(onboardingPlannedGuests.trim(), 10)
          : null;
      const saved = onCompleteForOnboarding({
        vendorName: cleanName,
        category: vendorCategory,
        location: vendorLocation.trim(),
        isDemoVenue,
        quote: draftQuote,
        asDraft,
        eventName:
          onboardingEventName.trim() ||
          (vendorCategory === 'venue' ? 'Reception' : 'Wedding Event'),
        plannedGuests: parsedPlanned,
      });
      if (saved) onClose();
      else if (draftQuote.manualEntry) setSaveError(true);
      return;
    }

    const newVendorPayload: Omit<Vendor, 'id' | 'quotes'> = {
      name: cleanName,
      category: vendorCategory,
      eventIds: selectedEventIds,
      location: vendorLocation.trim(),
      contactName: draftQuote.vendorContact?.name ?? '',
      contactEmail: draftQuote.vendorContact?.email ?? '',
      contactPhone: draftQuote.vendorContact?.phone ?? '',
      status: asDraft ? 'Revision pending' : 'Quoted',
      isPreferred: !asDraft,
      isDemoVenue,
      notes: '',
    };

    if (asDraft) {
      if (!(await saveDraftQuote(linkedVendorId, newVendorPayload, draftQuote))) {
        setSaveError(true);
        return;
      }
    } else {
      const approvedVendorId = await approveQuote(
        linkedVendorId,
        newVendorPayload,
        draftQuote,
        revisionDraft?.note?.trim() || (revisionDraft?.mode === 'manual' ? 'Manual quote edit' : undefined)
      );
      if (!approvedVendorId) {
        setSaveError(true);
        return;
      }
    }
    if (isPilot) {
      const uploads = new Map([pilotUploadedAttachment, draftQuote.attachmentRef].flatMap((ref) =>
        ref ? [[ref.attachmentId, ref] as const] : []));
      for (const attachment of uploads.values()) {
        const finalized = await finalizePendingUploadAfterSave({
          workspaceId: activeWorkspace.id,
          pendingAttachment: attachment,
        });
        if (finalized.cleared && attachment.attachmentId === pilotUploadedAttachment?.attachmentId) {
          setPilotUploadedAttachment(null);
        } else if (!finalized.cleared) {
          pushToast(finalized.error, 'amber');
        }
      }
    }
    onClose();
  };

  const renderHighlightedSource = () => {
    if (!draftQuote) return null;
    const text = draftQuote.sourceText;
    const activeSpan = draftQuote.evidenceSpans.find(
      (s) => s.id === activeEvidenceId
    );
    if (!activeSpan || !text.includes(activeSpan.excerpt)) {
      return (
        <pre className="whitespace-pre-wrap font-sans text-xs sm:text-sm text-[#22201D] leading-relaxed">
          {text}
        </pre>
      );
    }
    const idx = text.indexOf(activeSpan.excerpt);
    const before = text.slice(0, idx);
    const match = text.slice(idx, idx + activeSpan.excerpt.length);
    const after = text.slice(idx + activeSpan.excerpt.length);
    return (
      <pre className="whitespace-pre-wrap font-sans text-xs sm:text-sm text-[#22201D] leading-relaxed">
        {before}
        <mark className="bg-[#FCE9B8] text-[#22201D] px-1 py-0.5 rounded font-medium">
          {match}
        </mark>
        {after}
      </pre>
    );
  };

  const reviewAttachment = draftQuote?.attachmentRef
    ? {
        url: getPilotAttachmentUrl(activeWorkspace.id, draftQuote.attachmentRef.attachmentId),
        fileName: draftQuote.attachmentRef.fileName,
        mimeType: draftQuote.attachmentRef.mimeType,
        sizeBytes: draftQuote.attachmentRef.sizeBytes,
      }
    : draftQuote?.attachmentPreview
      ? {
          url: draftQuote.attachmentPreview.dataUrl,
          fileName: draftQuote.attachmentPreview.fileName,
          mimeType: draftQuote.attachmentPreview.mimeType,
          sizeBytes: draftQuote.attachmentPreview.sizeBytes,
        }
      : null;

  const needsAttentionCount =
    (eventRequired ? 1 : 0) +
    (isVendorNameValid && !vendorNamePromptOpen ? 0 : 1) +
    (draftQuote && hasIncompleteManualPricing(draftQuote) ? 1 : 0) +
    (calc?.unresolvedPackageSelection ? 1 : 0) +
    (calc?.unresolvedPackagePrice ? 1 : 0) +
    (calc?.isCurrencyUnknown ? 1 : 0) +
    (calc?.gratuityUnresolved ? 1 : 0) +
    (calc?.unresolvedMandatoryFeesCount ?? 0) +
    (calc?.unresolvedConflictsCount ?? 0) +
    (calc?.unresolvedPercentageCount ?? 0) +
    (calc?.unresolvedPricingRuleCount ?? 0) +
    unresolvedMilestoneDates.length +
    legacyOvertimeItems.length +
    (draftQuote?.sourceWarnings &&
    draftQuote.sourceWarnings.length > 0 &&
    !draftQuote.sourceWarningsAcknowledged
      ? 1
      : 0);

  const scopedFees = draftQuote
    ? draftQuote.unconfirmedFees.filter(
        (fee) => !fee.packageId || fee.packageId === selectedPackage?.id
      )
    : [];
  const unresolvedScopedFees = scopedFees.filter(
    (fee) => fee.status === 'unconfirmed'
  );
  const unresolvedMandatoryScopedFees = unresolvedScopedFees.filter(
    (fee) => fee.mandatory
  );
  const unresolvedOptionalScopedFees = unresolvedScopedFees.filter(
    (fee) => !fee.mandatory
  );
  const resolvedScopedFees = scopedFees.filter(
    (fee) => fee.status !== 'unconfirmed'
  );

  const nextReviewFee = unresolvedMandatoryScopedFees[0];
  const feeEvidence = nextReviewFee?.evidenceId
    ? draftQuote?.evidenceSpans.find(span => span.id === nextReviewFee.evidenceId)
    : undefined;

  const collapseGuide = () => {
    if (guide.current && window.matchMedia('(max-width: 1023px)').matches) guide.current.open = false;
  };

  const getFeeInputId = (feeId: string) => `${reviewGuideId}-fee-${feeId}`;

  const focusFeeInput = (fee: (typeof scopedFees)[number]) => {
    if (fee.evidenceId) setActiveEvidenceId(fee.evidenceId);
    collapseGuide();
    if (!fee.mandatory) setShowLineItemEditor(true);
    const focusTarget = (allowFallback: boolean) => {
      const target = document.getElementById(getFeeInputId(fee.id));
      if (target) {
        target.scrollIntoView({ block: 'center' });
        target.focus();
      } else if (allowFallback) {
        const attention = document.getElementById(`${reviewGuideId}-attention`);
        (attention?.querySelector<HTMLElement>('input:enabled, select:enabled, button:enabled') ?? attention)?.focus();
      }
    };
    focusTarget(false);
    requestAnimationFrame(() => focusTarget(true));
  };

  const reviewNextItem = () => {
    if (nextReviewFee?.evidenceId) setActiveEvidenceId(nextReviewFee.evidenceId);
    collapseGuide();
    if (!nextReviewFee && eventRequired) setShowVendorDetails(true);
    const focusTarget = () => {
      const attention = document.getElementById(`${reviewGuideId}-attention`);
      const target = nextReviewFee ? document.getElementById(getFeeInputId(nextReviewFee.id))
        : eventRequired ? document.getElementById(`${reviewGuideId}-events`)?.querySelector<HTMLButtonElement>('button:enabled')
        : document.getElementById('review-vendor-prompt');
      (target ?? attention?.querySelector<HTMLElement>('input:enabled, select:enabled, button:enabled') ?? attention)?.focus();
    };
    focusTarget();
    // The event picker mounts after Vendor details expands.
    requestAnimationFrame(focusTarget);
  };

  const renderFeeEditor = (fee: (typeof scopedFees)[number]) => (
    <div
      key={fee.id}
      onClick={() => fee.evidenceId && setActiveEvidenceId(fee.evidenceId)}
      className="rounded-xl bg-white border border-[#E5DED2] p-3 space-y-2"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-xs font-semibold text-[#22201D]">
            {fee.label}
          </div>
          <p className="text-[11px] text-[#6B655C]">{fee.description}</p>
        </div>
        <span className="text-[11px] font-semibold text-[#B45309]">
          {fee.status === 'unconfirmed'
            ? 'Unresolved'
            : fee.status === 'confirmed_amount'
              ? formatShortCad(fee.confirmedAmount)
              : 'Included / Waived'}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input
          id={getFeeInputId(fee.id)}
          type="number"
          aria-label={`Confirmed amount for ${fee.label}`}
          placeholder="Confirmed amount"
          value={feeInputs[fee.id] ?? (fee.confirmedAmount ?? '')}
          onChange={(e) =>
            setFeeInputs((prev) => ({
              ...prev,
              [fee.id]: e.target.value,
            }))
          }
          className="w-36 rounded-lg border border-[#E5DED2] px-2.5 py-1.5 font-num text-xs"
        />
        <button
          type="button"
          onClick={() => {
            const parsed = parseFloat(feeInputs[fee.id] ?? '');
            if (Number.isNaN(parsed) || parsed < 0) return;
            updateQuote((q) => ({
              ...q,
              unconfirmedFees: q.unconfirmedFees.map((f) =>
                f.id === fee.id
                  ? {
                      ...f,
                      status: 'confirmed_amount',
                      confirmedAmount: parsed,
                    }
                  : f
              ),
            }));
          }}
          className="px-3 py-1.5 text-xs font-medium rounded-lg bg-[#486755] text-white cursor-pointer"
        >
          Confirm amount
        </button>
        <button
          type="button"
          onClick={() =>
            updateQuote((q) => ({
              ...q,
              unconfirmedFees: q.unconfirmedFees.map((f) =>
                f.id === fee.id
                  ? {
                      ...f,
                      status: 'waived_or_included',
                      confirmedAmount: 0,
                    }
                  : f
              ),
            }))
          }
          className="px-3 py-1.5 text-xs font-medium rounded-lg border border-[#E5DED2] bg-white cursor-pointer"
        >
          Mark included / waived
        </button>
      </div>
    </div>
  );

  const renderPercentageBasisControls = (
    item: {
      id: string;
      label: string;
      percentageBasis?: PercentageBasis;
      percentageTargetLabels?: string[];
      customBasisAmount?: number;
    },
    onPatch: (patch: {
      percentageBasis?: PercentageBasis;
      percentageTargetLabels?: string[];
      customBasisAmount?: number;
    }) => void,
    options?: { crossPackage?: boolean }
  ) => {
    const basis = item.percentageBasis ?? 'unknown';
    const targetState =
      basis === 'specific_line_items' && !options?.crossPackage
        ? getPercentageTargetSelectionState(item.percentageTargetLabels, percentageTargetCandidates)
        : null;
    const chargeLabel = item.label.trim() || 'percentage charge';
    const targetError = percentageTargetErrors[item.id];
    const clearTargetError = () => {
      setPercentageTargetErrors((prev) => {
        if (!(item.id in prev)) return prev;
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
    };

    return (
      <div className="space-y-2 text-[11px] text-[#6B655C]">
        <div className="flex flex-wrap items-center gap-2">
          <span>Applies to:</span>
          <select
            aria-label={`Calculation basis for ${chargeLabel}`}
            value={basis}
            onChange={(e) => {
              clearTargetError();
              onPatch({ percentageBasis: e.target.value as PercentageBasis });
            }}
            className="rounded border border-[#E5DED2] bg-white px-2 py-1 text-xs text-[#22201D]"
          >
            {(Object.keys(PERCENTAGE_BASIS_LABELS) as PercentageBasis[]).map((b) => (
              <option key={b} value={b}>
                {PERCENTAGE_BASIS_LABELS[b]}
              </option>
            ))}
          </select>
          {basis === 'custom_amount' && (
            <input
              type="number"
              min="0"
              step="any"
              aria-label={`Confirmed custom amount for ${chargeLabel}`}
              placeholder="Confirmed basis $"
              value={item.customBasisAmount ?? ''}
              onChange={(e) => {
                const val = parseFloat(e.target.value);
                onPatch({
                  customBasisAmount: Number.isNaN(val) || val < 0 ? undefined : val,
                });
              }}
              className="w-32 rounded border border-[#E5DED2] bg-white px-2 py-1 font-num text-xs text-[#22201D]"
            />
          )}
        </div>

        {basis === 'specific_line_items' && (
          <div className="rounded-lg border border-[#E5DED2] bg-white p-2.5 space-y-1.5">
            {options?.crossPackage ? (
              <p className="text-[11px] text-[#6B655C]">
                Select this item’s package to choose target line items.
              </p>
            ) : (
              <>
                <div className="font-medium text-[#22201D]">
                  Target items for {chargeLabel}
                </div>
                {targetError && (
                  <div
                    role="alert"
                    className="rounded bg-[#FFFBEB] border border-[#F59E0B]/50 px-2.5 py-2 text-[#92400E] space-y-1.5"
                  >
                    <p>{targetError}</p>
                    <button
                      type="button"
                      onClick={() => {
                        clearTargetError();
                        onPatch({
                          percentageBasis: 'custom_amount',
                          percentageTargetLabels: undefined,
                        });
                      }}
                      className="inline-flex items-center rounded border border-[#D97706]/50 bg-white px-2 py-1 text-[11px] font-semibold text-[#92400E] hover:bg-[#FEF3C7] cursor-pointer"
                    >
                      Use Confirmed custom amount
                    </button>
                  </div>
                )}
                {targetState && targetState.unmatchedTargets.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded bg-[#FFFBEB] border border-[#F59E0B]/40 px-2 py-1 text-[#92400E]">
                    <span>
                      Target not found in current quote scope: {targetState.unmatchedTargets.join(', ')}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        clearTargetError();
                        onPatch({
                          percentageTargetLabels: clearUnmatchedPercentageTargets(
                            item.percentageTargetLabels,
                            percentageTargetCandidates
                          ),
                        });
                      }}
                      className="font-semibold underline cursor-pointer"
                    >
                      Clear invalid target
                    </button>
                  </div>
                )}
                {percentageTargetCandidates.length === 0 ? (
                  <p className="text-[11px] text-[#6B655C]">
                    Add or name a non-percentage line item first, or switch to Confirmed custom amount.
                  </p>
                ) : (
                  <div className="space-y-1">
                    {percentageTargetCandidates.map((candidate) => {
                      const checked = targetState?.selectedKeys.has(candidate.key) ?? false;
                      return (
                        <label
                          key={candidate.key}
                          className="flex items-center justify-between gap-2 rounded px-1.5 py-1 hover:bg-[#FAF8F4] cursor-pointer text-[#22201D]"
                        >
                          <span className="inline-flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {
                                const result = togglePercentageTarget(
                                  item.percentageTargetLabels,
                                  candidate,
                                  percentageTargetCandidates
                                );
                                if (result.safe) {
                                  clearTargetError();
                                } else if (result.conflictReason) {
                                  setPercentageTargetErrors((prev) => ({
                                    ...prev,
                                    [item.id]: result.conflictReason!,
                                  }));
                                }
                                onPatch({ percentageTargetLabels: result.nextTargetLabels });
                              }}
                              className="accent-[#486755]"
                            />
                            <span className="truncate font-medium">{candidate.label}</span>
                          </span>
                          <span className="shrink-0 font-num text-[11px] text-[#6B655C]">
                            {candidate.amount !== null
                              ? formatCurrency(candidate.amount, calc?.currencyLabel ?? draftQuote?.currency ?? 'CAD', {
                                  decimals: 2,
                                })
                              : candidate.statusNote ?? 'Amount TBD'}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
                {targetState && targetState.selectedKeys.size === 0 && (
                  <p className="text-[11px] text-[#92400E]">
                    Select at least one target item to calculate this charge, or Save as Draft.
                  </p>
                )}
                {targetState && targetState.unconfirmedSelectedLabels.length > 0 && (
                  <p className="text-[11px] text-[#92400E]">
                    Confirm or waive {targetState.unconfirmedSelectedLabels.join(', ')} to calculate this charge.
                  </p>
                )}
              </>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px] p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={isPilot ? 'Quote Import and Review' : 'AI Quote Import and Review'}
    >
      <div className="bg-[#FAF8F4] border border-[#E5DED2] rounded-2xl w-full max-w-6xl max-h-[92vh] flex flex-col overflow-hidden shadow-xl">
        {/* Top Modal Header */}
        <div className="px-5 py-4 bg-white border-b border-[#E5DED2] flex items-center justify-between gap-4 shrink-0">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-base sm:text-lg font-semibold text-[#22201D]">
                {step === 'input'
                  ? 'Import Vendor Quote'
                  : step === 'extracting'
                    ? 'Analyzing Your Quote'
                    : revisionDraft ? 'Review quote revision' : isPilot ? 'Review Quote' : 'Review Extracted Quote'}
              </h2>
              {step === 'review' && isDemoVenue && <DemoDataNote />}
              {step === 'review' && extractionMetaLabel && (
                <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-[#F3EFE8] text-[#6B655C]">
                  {extractionMetaLabel}
                </span>
              )}
            </div>
            <p className="text-xs text-[#6B655C]">
              {step === 'input'
                ? isPilot
                  ? pilotAttachmentStatus?.enabled
                    ? 'Paste a vendor message or upload a PDF, PNG, or JPEG quote for review or manual entry.'
                    : 'Paste a vendor message or enter quote details manually. File uploads are currently unavailable.'
                  : 'Paste a vendor message or upload a screenshot/PDF. Vowly extracts prices, inclusions, and payment terms.'
                : step === 'extracting'
                  ? 'Extracting structured pricing, inclusions, and fine print.'
                  : revisionDraft
                    ? 'Review changes against the previous approved quote.'
                    : 'Resolve only what needs your attention, then approve into your projected budget.'}
            </p>
          </div>
          <button
            type="button"
            disabled={uploadingAttachment || removingPilotUpload}
            onClick={() => void handleDismissModal()}
            className="p-2 rounded-lg text-[#6B655C] hover:text-[#22201D] hover:bg-[#F3EFE8] cursor-pointer disabled:opacity-50"
            aria-label="Close modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {dismissCleanupError && (
          <div role="alert" className="px-5 py-3 bg-[#FEE2E2] border-b border-[#FCA5A5] flex flex-wrap items-center justify-between gap-3 text-xs text-[#991B1B]">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{dismissCleanupError}</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={removingPilotUpload}
                onClick={() => void handleDismissModal()}
                className="px-2.5 py-1 rounded-lg bg-[#991B1B] text-white font-semibold hover:bg-[#7F1D1D] disabled:opacity-50 cursor-pointer"
              >
                {removingPilotUpload ? 'Removing...' : 'Retry delete & close'}
              </button>
              <button
                type="button"
                disabled={removingPilotUpload}
                onClick={() => {
                  setDismissCleanupError(null);
                  onClose();
                }}
                className="px-2.5 py-1 rounded-lg border border-[#FCA5A5] bg-white text-[#991B1B] font-medium cursor-pointer"
              >
                Close and keep for retry
              </button>
            </div>
          </div>
        )}

        {/* STEP 1: INPUT */}
        {step === 'input' && (
          <div className="p-5 sm:p-6 overflow-y-auto space-y-5">
            {!onCompleteForOnboarding && (
              <QuoteAssistant
                events={activeWorkspace.events}
                request={assistantRequest}
                selectedName={activeWorkspace.events.find(event => event.id === assistantEventId)?.name}
                onApply={setAssistantRequest}
              />
            )}
            {extractError && (
              <div className="rounded-xl bg-[#FEE2E2] border border-[#FCA5A5] p-4 flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-[#991B1B] mt-0.5 shrink-0" />
                  <div className="text-xs text-[#991B1B] space-y-1">
                    <div className="font-semibold">Extraction did not complete</div>
                    <div>{extractError}</div>
                  </div>
                </div>
                {!isPilot && <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={handleManualEntry}
                    disabled={!rawText.trim() && !uploadedAttachment}
                    className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-[#486755] text-white hover:bg-[#395344] cursor-pointer disabled:opacity-50"
                  >
                    Continue with manual entry
                  </button>
                  <button
                    type="button"
                    onClick={handleRunExtraction}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-white text-[#991B1B] hover:bg-[#FEF2F2] cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Retry
                  </button>
                </div>}
              </div>
            )}

            {/* Source Input Card */}
            <div className="bg-white rounded-2xl border border-[#E5DED2] p-5 space-y-4">
              {isPilot && (
                <details className="rounded-lg border border-[#E5DED2] p-3 text-xs">
                  <summary className="cursor-pointer font-semibold">Unlinked uploads</summary>
                  <p className="mt-2 text-[#6B655C]">Remove files that are no longer needed or were left by a failed upload or save.</p>
                  <button type="button" className="mt-2 underline" onClick={async () => {
                    const status = await getPilotAttachmentStatus(activeWorkspace.id, AbortSignal.timeout(10_000));
                    if (status) setPilotAttachmentStatus(status);
                    else pushToast('Could not refresh uploaded files. Try again.', 'amber');
                  }}>Refresh files</button>
                  <ul className="mt-2 space-y-2">
                    {(pilotAttachmentStatus?.unlinkedAttachments ?? []).filter((ref) =>
                      ref.attachmentId !== pilotUploadedAttachment?.attachmentId || sourceType === 'pasted_message').map((ref) => (
                      <li key={ref.attachmentId} className="flex flex-wrap items-center justify-between gap-2">
                        <span className="break-all">{ref.fileName}</span>
                        <button type="button" disabled={removingPilotUpload || uploadingAttachment} className="underline" onClick={async () => {
                          if (!window.confirm('Remove this unlinked file from private storage?')) return;
                          if (ref.attachmentId === pilotUploadedAttachment?.attachmentId) {
                            await handleRemovePilotUpload();
                          } else {
                            const removed = await deletePilotAttachment(activeWorkspace.id, ref.attachmentId, true);
                            if (!removed) {
                              pushToast('Could not remove this file. Try again.', 'amber');
                              return;
                            }
                          }
                          const status = await getPilotAttachmentStatus(activeWorkspace.id, AbortSignal.timeout(10_000));
                          if (status) setPilotAttachmentStatus(status);
                        }}>Remove unlinked file</button>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {(!isPilot || pilotAttachmentStatus?.enabled) && <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={uploadingAttachment}
                  onClick={() => {
                    if (sourceType !== 'pasted_message') setApprovedConsentKey(null);
                    setSourceType('pasted_message');
                    setSourceChannel('WhatsApp / Email message');
                    setUploadedAttachment(null);
                    setUploadError(null);
                  }}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-xl cursor-pointer transition-colors ${
                    sourceType === 'pasted_message'
                      ? 'bg-[#486755] text-white'
                      : 'bg-[#F3EFE8] text-[#6B655C] hover:text-[#22201D]'
                  }`}
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  Paste Email / WhatsApp / IG Message
                </button>
                <button
                  type="button"
                  disabled={uploadingAttachment}
                  onClick={() => {
                    if (sourceType !== 'screenshot') setApprovedConsentKey(null);
                    setSourceType('screenshot');
                    setSourceChannel('Uploaded Screenshot / Image');
                    setSelectedPresetId(undefined);
                    setUploadError(null);
                  }}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-xl cursor-pointer transition-colors ${
                    sourceType === 'screenshot'
                      ? 'bg-[#486755] text-white'
                      : 'bg-[#F3EFE8] text-[#6B655C] hover:text-[#22201D]'
                  }`}
                >
                  <ImageIcon className="w-3.5 h-3.5" />
                  Upload Screenshot / Image
                </button>
                <button
                  type="button"
                  disabled={uploadingAttachment}
                  onClick={() => {
                    if (sourceType !== 'pdf') setApprovedConsentKey(null);
                    setSourceType('pdf');
                    setSourceChannel('Uploaded PDF Quote');
                    setSelectedPresetId(undefined);
                    setUploadError(null);
                  }}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-xl cursor-pointer transition-colors ${
                    sourceType === 'pdf'
                      ? 'bg-[#486755] text-white'
                      : 'bg-[#F3EFE8] text-[#6B655C] hover:text-[#22201D]'
                  }`}
                >
                  <FileText className="w-3.5 h-3.5" />
                  Upload PDF
                </button>
              </div>}

              {(!isPilot || pilotAttachmentStatus?.enabled) && (sourceType === 'pdf' || sourceType === 'screenshot') && (
                <div className="space-y-3">
                  {isPilot && pilotAttachmentStatus?.privacyNotice && (
                    <div className="rounded-xl border border-[#E5DED2] bg-[#FAF8F4] p-3 text-xs text-[#6B655C]">
                      {pilotAttachmentStatus.privacyNotice}
                    </div>
                  )}
                  <label className="block rounded-xl border border-dashed border-[#C5DEC9] bg-[#F3F8F5] p-5 text-center cursor-pointer hover:bg-[#E7F1EA] transition-colors">
                    <FileUp className="w-5 h-5 text-[#486755] mx-auto" />
                    <div className="mt-2 text-xs font-medium text-[#22201D]">
                      {uploadingAttachment
                        ? 'Checking and uploading file...'
                        : isPilot && pilotUploadedAttachment
                          ? `Attached: ${pilotUploadedAttachment.fileName} (${Math.max(1, Math.round(pilotUploadedAttachment.sizeBytes / 1024))} KB)`
                          : uploadedAttachment
                            ? `Selected: ${uploadedAttachment.fileName} (${Math.max(
                                1,
                                Math.round(uploadedAttachment.sizeBytes / 1024)
                              )} KB)`
                            : isPilot
                              ? `Choose a ${sourceType === 'pdf' ? 'PDF document (max 10 pages, 10 MB)' : 'PNG or JPEG screenshot (max 20 MP, 10 MB)'}`
                              : `Choose a ${sourceType === 'pdf' ? 'PDF document' : 'PNG, JPG, WebP, or GIF screenshot'} (max 10 MB)`}
                    </div>
                    <div className="mt-1 text-[11px] text-[#6B655C]">
                      {isPilot
                        ? 'Attached files are stored privately for this workspace so you can revisit them while entering or reviewing quote details.'
                        : 'Uploaded documents are processed by the configured AI provider to extract quote details.'}
                    </div>
                    <input
                      type="file"
                      disabled={uploadingAttachment}
                      accept={
                        sourceType === 'pdf'
                          ? 'application/pdf,.pdf'
                          : isPilot
                            ? 'image/png,image/jpeg,.png,.jpg,.jpeg'
                            : 'image/png,image/jpeg,image/webp,image/gif'
                      }
                      onChange={handleFileChange}
                      className="hidden"
                    />
                  </label>
                  {!isPilot && uploadedAttachment &&
                    uploadedAttachment.mimeType.startsWith('image/') &&
                    uploadedAttachment.dataUrl && (
                      <div className="flex items-center gap-3 rounded-xl border border-[#E5DED2] bg-[#FAF8F4] p-2.5">
                        <img
                          src={uploadedAttachment.dataUrl}
                          alt={uploadedAttachment.fileName}
                          className="w-16 h-16 object-cover rounded-lg border border-[#E5DED2]"
                        />
                        <div className="text-xs text-[#22201D] flex-1 min-w-0">
                          <div className="font-medium truncate">
                            {uploadedAttachment.fileName}
                          </div>
                          <div className="text-[11px] text-[#6B655C]">
                            Ready for real multimodal AI extraction
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setUploadedAttachment(null)}
                          className="text-xs text-[#6B655C] hover:text-[#991B1B] px-2 py-1 cursor-pointer"
                        >
                          Remove
                        </button>
                      </div>
                    )}
                  {!isPilot && uploadError && (
                    <div role="alert" className="text-xs text-[#991B1B] font-medium">
                      {uploadError}
                    </div>
                  )}
                </div>
              )}

              {isPilot && pilotUploadedAttachment && (
                <div className="flex items-center gap-3 rounded-xl border border-[#E5DED2] bg-[#FAF8F4] p-2.5">
                  {pilotUploadedAttachment.mimeType.startsWith('image/') ? (
                    <img
                      src={getPilotAttachmentUrl(activeWorkspace.id, pilotUploadedAttachment.attachmentId)}
                      alt={pilotUploadedAttachment.fileName}
                      className="w-16 h-16 object-cover rounded-lg border border-[#E5DED2]"
                    />
                  ) : (
                    <div className="w-12 h-12 rounded-lg border border-[#E5DED2] bg-white flex items-center justify-center shrink-0">
                      <FileText className="w-5 h-5 text-[#486755]" />
                    </div>
                  )}
                  <div className="text-xs text-[#22201D] flex-1 min-w-0">
                    <div className="font-medium truncate">
                      {pilotUploadedAttachment.fileName}
                    </div>
                    <div className="text-[11px] text-[#6B655C]">
                      Stored privately for manual review · {Math.max(1, Math.round(pilotUploadedAttachment.sizeBytes / 1024))} KB
                    </div>
                    {pilotUploadedAttachment.mimeType === 'application/pdf' && (
                      <a
                        href={getPilotAttachmentUrl(activeWorkspace.id, pilotUploadedAttachment.attachmentId)}
                        download={pilotUploadedAttachment.fileName}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-block mt-1 text-[11px] font-medium text-[#486755] underline"
                      >
                        Download original PDF
                      </a>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={removingPilotUpload}
                    onClick={() => void handleRemovePilotUpload()}
                    className="text-xs text-[#6B655C] hover:text-[#991B1B] px-2 py-1 cursor-pointer disabled:opacity-50"
                  >
                    {removingPilotUpload ? 'Removing...' : 'Remove'}
                  </button>
                </div>
              )}

              {isPilot && uploadError && (
                <div role="alert" className="text-xs text-[#991B1B] font-medium">
                  {uploadError}
                </div>
              )}

              <div>
                <label
                  htmlFor="quote-raw-text"
                  className="block text-xs font-medium text-[#22201D] mb-1.5"
                >
                  {uploadedAttachment || pilotUploadedAttachment
                    ? 'Optional accompanying note (e.g. context from DM or email)'
                    : isPilot ? 'Paste vendor message or quote text (optional)' : 'Paste vendor message or quote text'}
                </label>
                <textarea
                  id="quote-raw-text"
                  rows={6}
                  value={rawText}
                  onChange={(e) => {
                    setRawText(e.target.value);
                    setSelectedPresetId(undefined);
                    if (isPilot) {
                      setApprovedConsentKey(null);
                      setExtractError(null);
                    }
                  }}
                  placeholder="Paste an email, WhatsApp thread, or Instagram DM from a vendor..."
                  className="w-full rounded-xl border border-[#E5DED2] bg-[#FAF8F4] p-3.5 text-sm text-[#22201D] placeholder:text-[#9A9388] focus:outline-none focus:border-[#486755]"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                {isPilot ? (
                  <div className="w-full space-y-4">
                    {(sourceType === 'pasted_message' || pilotAttachmentExtraction) && pilotDisclosure && (
                      <div className="space-y-2 rounded-xl border border-[#E5DED2] bg-[#FAF8F4] p-3 text-xs text-[#6B655C]">
                        <p>{pilotDisclosure}</p>
                        <p>Remove any personal details you do not want to send.</p>
                        {rawText.trim() && !isPilotTextValid && (
                          <p role="status">The pasted text exceeds the 8,192-byte limit for AI extraction. Manual entry is still available.</p>
                        )}
                        <label className="flex items-start gap-2 font-medium text-[#22201D]">
                          <input
                            type="checkbox"
                            checked={pilotShareApproved}
                            onChange={(event) => setApprovedConsentKey(event.target.checked ? consentKey : null)}
                            disabled={!canConsent}
                            className="mt-0.5 accent-[#486755]"
                          />
                          I agree to send {(selectedPilotAttachment || uploadingAttachment) ? (rawText.trim() ? 'this file and accompanying text' : 'this file') : 'this pasted text'} for AI extraction.
                        </label>
                      </div>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={handleManualEntry}
                        disabled={uploadingAttachment}
                        className="rounded-xl border border-[#486755] px-4 py-2.5 text-sm font-medium text-[#395344] disabled:opacity-50"
                      >
                        Continue with manual entry
                      </button>
                      {(sourceType === 'pasted_message' || pilotAttachmentExtraction) && pilotDisclosure && (
                        <button
                          type="button"
                          onClick={handleRunExtraction}
                          disabled={!pilotShareApproved || !pilotSourceValid || pilotRequestComplete || uploadingAttachment || removingPilotUpload}
                          className="rounded-xl bg-[#486755] px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50"
                        >
                          {pilotRequestComplete ? 'Extraction already requested' : priorPilotRequest ? 'Check extraction request' : extractError ? 'Retry extraction' : 'Analyze quote with AI'}
                        </button>
                      )}
                    </div>
                  </div>
                ) : <>
                <span className="text-[11px] text-[#6B655C]">
                  {selectedPresetId
                    ? 'Demo preset selected (runs offline simulation)'
                    : 'Powered by Vowly AI backend · Never invents missing prices or currencies'}
                </span>
                <button
                  type="button"
                  disabled={!rawText.trim() && !uploadedAttachment}
                  onClick={handleRunExtraction}
                  className={`inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium rounded-xl transition-colors ${
                    !rawText.trim() && !uploadedAttachment
                      ? 'bg-[#E5DED2] text-[#9A9388] cursor-not-allowed'
                      : 'bg-[#486755] text-white hover:bg-[#395344] cursor-pointer'
                  }`}
                >
                  <Sparkles className="w-4 h-4" />
                  Analyze Quote
                </button>
                </>}
              </div>
            </div>

            {/* Collapsible Demo Presets */}
            {!isPilot && <details className="rounded-xl border border-[#E5DED2] bg-white p-4">
              <summary className="text-xs font-semibold text-[#6B655C] cursor-pointer select-none">
                Or try an offline GTA sample preset (4 examples)
              </summary>
              <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                {SAMPLE_QUOTE_PRESETS.map((preset) => {
                  const isActive = selectedPresetId === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handleSelectPreset(preset.id)}
                      className={`text-left rounded-xl border p-3 transition-all cursor-pointer ${
                        isActive
                          ? 'bg-[#E7F1EA] border-[#486755]'
                          : 'bg-[#FAF8F4] border-[#E5DED2] hover:bg-[#F7F4FC]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#22201D]">
                          {preset.label}
                        </span>
                        {preset.isDemoVenue && <DemoDataNote compact />}
                      </div>
                      <div className="mt-0.5 text-[11px] font-medium text-[#4C3B70]">
                        {preset.badge}
                      </div>
                    </button>
                  );
                })}
              </div>
            </details>}
          </div>
        )}

        {/* STEP 2: SMART LOADING EXPERIENCE */}
        {step === 'extracting' && (
          <div className="p-12 sm:p-20 flex flex-col items-center justify-center text-center space-y-5">
            <div className="w-14 h-14 rounded-2xl bg-[#E7F1EA] border border-[#C6DEC9] flex items-center justify-center shadow-sm">
              <Loader2 className="w-7 h-7 text-[#486755] animate-spin" />
            </div>
            <div className="space-y-1.5 max-w-md">
              <h3 className="text-lg font-semibold text-[#22201D]">
                {isPilot ? 'Analyzing the pasted text…' : LOADING_MESSAGES[loadingMsgIdx]}
              </h3>
              <p className="text-xs text-[#6B655C]">
                Reading your {uploadedAttachment ? uploadedAttachment.fileName : 'vendor message'} — checking pricing, inclusions, taxes, and payment terms.
              </p>
            </div>
            {isPilot && (
              <button type="button" onClick={handleManualEntry} className="rounded-xl border border-[#486755] px-4 py-2.5 text-sm font-medium text-[#395344]">
                Continue with manual entry
              </button>
            )}
          </div>
        )}

        {/* STEP 3: PROGRESSIVE-DISCLOSURE INTELLIGENT QUOTE REVIEW */}
        {step === 'review' && draftQuote && calc && (
          <>
            {/* Mobile Source / Extracted Switch */}
            <div className="lg:hidden px-4 py-2.5 bg-white border-b border-[#E5DED2] flex items-center gap-2">
              <button
                type="button"
                onClick={() => setMobilePane('extracted')}
                className={`flex-1 py-2 text-xs font-medium rounded-lg cursor-pointer ${
                  mobilePane === 'extracted'
                    ? 'bg-[#486755] text-white'
                    : 'bg-[#F3EFE8] text-[#6B655C]'
                }`}
              >
                Quote Summary
              </button>
              <button
                type="button"
                onClick={() => { collapseGuide(); setMobilePane('source'); }}
                className={`flex-1 py-2 text-xs font-medium rounded-lg cursor-pointer ${
                  mobilePane === 'source'
                    ? 'bg-[#486755] text-white'
                    : 'bg-[#F3EFE8] text-[#6B655C]'
                }`}
              >
                Original Source
              </button>
            </div>

            <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 overflow-hidden">
              {/* LEFT PANE: Original Source & Evidence */}
              <div
                className={`lg:col-span-5 border-r border-[#E5DED2] bg-white p-5 overflow-y-auto space-y-4 ${
                  mobilePane === 'source' ? 'block' : 'hidden lg:block'
                }`}
              >
                <div className="flex items-center justify-between text-xs text-[#6B655C]">
                  <span className="font-semibold text-[#22201D]">
                    Original source · {draftQuote.sourceChannel}
                  </span>
                  <span>{draftQuote.receivedDate}</span>
                </div>

                {reviewAttachment && (
                  <div className="rounded-xl border border-[#E5DED2] bg-[#FAF8F4] p-3 space-y-2">
                    <div className="flex items-center justify-between text-xs gap-2">
                      <span className="font-medium text-[#22201D] truncate">
                        {reviewAttachment.fileName}
                      </span>
                      <span className="text-[11px] text-[#6B655C] shrink-0">
                        {Math.max(1, Math.round(reviewAttachment.sizeBytes / 1024))} KB
                      </span>
                    </div>
                    {reviewAttachment.mimeType.startsWith('image/') ? (
                      sourceImageError ? (
                        <div className="text-xs text-[#6B655C] py-3 px-2 bg-white rounded-lg border border-[#E5DED2]">
                          Original file unavailable; saved quote data is preserved.
                        </div>
                      ) : (
                        <div className="space-y-1.5">
                          <img
                            src={reviewAttachment.url}
                            alt={reviewAttachment.fileName}
                            onClick={() => setLightboxOpen(true)}
                            onError={() => setSourceImageError(true)}
                            className="w-full max-h-72 object-contain rounded-lg border border-[#E5DED2] bg-white cursor-zoom-in"
                          />
                          <button
                            type="button"
                            onClick={() => setLightboxOpen(true)}
                            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#486755] hover:underline cursor-pointer"
                          >
                            <ZoomIn className="w-3.5 h-3.5" />
                            Enlarge source image
                          </button>
                        </div>
                      )
                    ) : (
                      <div className="flex items-center gap-2 text-xs text-[#6B655C] py-3 px-2 bg-white rounded-lg border border-[#E5DED2]">
                        <FileText className="w-4 h-4 text-[#486755]" />
                        <a
                          href={reviewAttachment.url}
                          download={reviewAttachment.fileName}
                          target={draftQuote.attachmentRef ? '_blank' : undefined}
                          rel={draftQuote.attachmentRef ? 'noopener noreferrer' : undefined}
                          className="underline hover:text-[#486755]"
                        >
                          Download original PDF
                        </a>
                      </div>
                    )}
                    {(() => {
                      const ref = draftQuote.attachmentRef;
                      if (!ref) return null;
                      const isSavedDraftAttachment = Boolean(
                        linkedVendor &&
                          !linkedVendor.archived &&
                          linkedVendor.draftQuote?.id === draftQuote.id &&
                          linkedVendor.draftQuote.attachmentRef?.attachmentId === ref.attachmentId,
                      );
                      const isUnsavedReviewAttachment = Boolean(
                        isPilot &&
                          pilotUploadedAttachment &&
                          ref.attachmentId === pilotUploadedAttachment.attachmentId &&
                          !isSavedDraftAttachment,
                      );
                      if (!isSavedDraftAttachment && !isUnsavedReviewAttachment) return null;

                      const handleConfirmRemoveReviewAttachment = async () => {
                        if (removingReviewAttachment) return;
                        setRemovingReviewAttachment(true);
                        setRemoveReviewAttachmentError(null);
                        try {
                          if (isSavedDraftAttachment && linkedVendor) {
                            const result = await removeSavedQuoteAttachment({
                              workspaceId: activeWorkspace.id,
                              vendorId: linkedVendor.id,
                              quoteId: draftQuote.id,
                              attachmentId: ref.attachmentId,
                              isPilot,
                              unlinkQuote: removeQuoteAttachment,
                            });
                            if (!result.ok) {
                              setRemoveReviewAttachmentError(result.error);
                              return;
                            }
                            updateQuote((q) => {
                              const { attachmentRef: _removed, ...rest } = q;
                              return rest;
                            });
                            setConfirmRemoveReviewAttachment(false);
                            pushToast('Original file removed — entered quote details unchanged.');
                            return;
                          }
                          const cleanup = await cleanupUnsavedPilotUpload({
                            workspaceId: activeWorkspace.id,
                            attachment: ref,
                          });
                          if (!cleanup.cleaned) {
                            setRemoveReviewAttachmentError(cleanup.error);
                            return;
                          }
                          setPilotUploadedAttachment(null);
                          updateQuote((q) => {
                            const { attachmentRef: _removed, ...rest } = q;
                            return {
                              ...rest,
                              sourceType: 'pasted_message',
                              sourceChannel: 'WhatsApp / Email message',
                            };
                          });
                          setConfirmRemoveReviewAttachment(false);
                          pushToast('Uploaded file removed — entered quote details unchanged.');
                        } finally {
                          setRemovingReviewAttachment(false);
                        }
                      };

                      return (
                        <div className="pt-1.5 border-t border-[#E5DED2]">
                          {!confirmRemoveReviewAttachment ? (
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmRemoveReviewAttachment(true);
                                setRemoveReviewAttachmentError(null);
                              }}
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-[#6B655C] hover:text-[#991B1B] cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                              Remove original file
                            </button>
                          ) : (
                            <div className="space-y-2 rounded-lg border border-[#FCA5A5] bg-[#FEF2F2] p-2.5 text-[11px] text-[#991B1B]">
                              <p>
                                Removing the original file deletes it from private storage. Entered line items, pricing, and financial details stay unchanged.
                              </p>
                              {removeReviewAttachmentError && (
                                <p role="alert" className="font-semibold">
                                  {removeReviewAttachmentError}
                                </p>
                              )}
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  disabled={removingReviewAttachment}
                                  onClick={() => void handleConfirmRemoveReviewAttachment()}
                                  className="px-2.5 py-1 rounded bg-[#991B1B] text-white font-semibold hover:bg-[#7F1D1D] disabled:opacity-50 cursor-pointer"
                                >
                                  {removingReviewAttachment
                                    ? 'Removing...'
                                    : removeReviewAttachmentError
                                      ? 'Retry file removal'
                                      : 'Confirm file removal'}
                                </button>
                                <button
                                  type="button"
                                  disabled={removingReviewAttachment}
                                  onClick={() => {
                                    setConfirmRemoveReviewAttachment(false);
                                    setRemoveReviewAttachmentError(null);
                                  }}
                                  className="px-2.5 py-1 rounded border border-[#E5DED2] bg-white text-[#22201D] font-medium cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                )}

                {draftQuote.sourceText && (
                  <div className="rounded-xl bg-[#FAF8F4] border border-[#E5DED2] p-4">
                    {renderHighlightedSource()}
                  </div>
                )}

                {draftQuote.evidenceSpans.length > 0 && (
                  <div>
                    <div className="text-xs font-semibold text-[#22201D] mb-2">
                      Source evidence (click to highlight)
                    </div>
                    <div className="space-y-1.5">
                      {draftQuote.evidenceSpans.map((span) => {
                        const selected = activeEvidenceId === span.id;
                        return (
                          <button
                            key={span.id}
                            type="button"
                            onClick={() => setActiveEvidenceId(span.id)}
                            className={`w-full text-left rounded-lg border px-3 py-2 text-xs transition-colors cursor-pointer ${
                              selected
                                ? 'bg-[#FEF3C7] border-[#F59E0B] text-[#22201D]'
                                : 'bg-white border-[#E5DED2] text-[#6B655C] hover:bg-[#FAF8F4]'
                            }`}
                          >
                            <div className="font-semibold text-[11px] text-[#22201D]">
                              {span.sourceLabel}
                            </div>
                            <div className="mt-0.5 line-clamp-2">“{span.excerpt}”</div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* RIGHT PANE: Progressive-Disclosure Review Sections */}
              <div
                className={`lg:col-span-7 p-5 overflow-y-auto space-y-4 ${
                  mobilePane === 'extracted' ? 'block' : 'hidden lg:block'
                }`}
              >
                {unlinkedNotice && (
                  <div className="rounded-xl bg-[#EEF4FB] border border-[#B5D3EE] p-3 text-xs text-[#214869]">
                    {unlinkedNotice}
                  </div>
                )}

                {revisionDraft && (
                  <>
                    {revisionPreview ? (
                      <QuoteRevisionReview
                        vendorName={linkedVendor?.name ?? vendorName}
                        preview={revisionPreview}
                        decisions={revisionDraft.decisions}
                        note={revisionDraft.note}
                        onDecision={updateRevisionDecision}
                        onNoteChange={updateRevisionNote}
                        onRefresh={latestApprovedQuote?.approvalState === 'approved' ? refreshRevisionBaseline : undefined}
                        restartManual={revisionDraft.mode === 'manual'}
                        isBooked={bookedRevision}
                        additionalBlockers={revisionBlockers}
                      />
                    ) : (
                      <div role="status" className="space-y-2 rounded-xl border border-[#F59E0B]/60 bg-[#FFFBEB] p-3 text-xs text-[#92400E]">
                        <p>The approved quote for this revision is unavailable. You can save the draft for review.</p>
                        {latestApprovedQuote?.approvalState === 'approved' && (
                          <button type="button" onClick={refreshRevisionBaseline} className="rounded-md border border-[#D49A49] bg-white px-2.5 py-1.5 font-semibold">
                            {revisionDraft.mode === 'manual' ? 'Restart from latest approved quote' : 'Use latest approved quote'}
                          </button>
                        )}
                      </div>
                    )}
                    <button
                      type="button"
                      aria-expanded={showRevisionDetails}
                      aria-controls="quote-revision-details"
                      onClick={() => setShowRevisionDetails((current) => !current)}
                      className="rounded-lg border border-[#E5DED2] bg-white px-3 py-2 text-xs font-semibold text-[#486755]"
                    >
                      {showRevisionDetails ? 'Hide quote details' : 'Open quote details'}
                    </button>
                  </>
                )}

                <div id={revisionDraft ? 'quote-revision-details' : undefined}
                  hidden={Boolean(revisionDraft && !showRevisionDetails)} className="space-y-4">
                {/* 1. PROMINENT SUMMARY CARD: Vendor identity + Estimated Total */}
                {!revisionDraft && <div className="rounded-2xl bg-white border border-[#E5DED2] p-5 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-lg font-semibold text-[#22201D]">
                          {isVendorNameValid ? vendorName : 'Vendor name needed'}
                        </h3>
                        <span className="text-[11px] font-medium px-2.5 py-0.5 rounded-full bg-[#F3EFE8] text-[#6B655C]">
                          {CATEGORY_META[vendorCategory]?.label ?? 'Other'}
                        </span>
                        {!calc.isEstimateComplete && (
                          <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-[#FEF3C7] text-[#92400E]">
                            Incomplete estimate
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-[#6B655C] mt-1 flex flex-wrap items-center gap-2">
                        {vendorLocation ? (
                          <span>{vendorLocation}</span>
                        ) : (
                          <span>Location not stated</span>
                        )}
                        {primarySelectedEvent && (
                          <span>
                            · {primarySelectedEvent.name}
                            {primarySelectedEvent.guestCount
                              ? ` (${primarySelectedEvent.guestCount} guests)`
                              : ''}
                          </span>
                        )}
                        {draftQuote.minGuests && (
                          <span>· Min {draftQuote.minGuests} guests</span>
                        )}
                        {draftQuote.maxCapacity && (
                          <span>· Max {draftQuote.maxCapacity}</span>
                        )}
                      </div>
                    </div>

                    <div className="text-right ml-auto">
                      <div className="text-[11px] font-medium text-[#6B655C]">
                        {calc.isEstimateComplete ? 'Estimated total' : 'Known total so far'}
                      </div>
                      <div className="font-num text-2xl font-semibold text-[#1F3A2B]">
                        {formatCurrency(calc.estimatedAllInTotal, calc.currencyLabel, {
                          decimals: 2,
                        })}
                      </div>
                      {!calc.isEstimateComplete && (
                        <div className="text-[11px] text-[#6B655C] mt-0.5">
                          {formatCurrency(calc.preTaxTotal, calc.currencyLabel, {
                            decimals: Number.isInteger(calc.preTaxTotal) ? 0 : 2,
                          })}{' '}
                          before tax
                          {calc.unresolvedMandatoryFeesCount > 0
                            ? ` · ${calc.unresolvedMandatoryFeesCount} mandatory ${calc.unresolvedMandatoryFeesCount === 1 ? 'fee' : 'fees'} excluded`
                            : unresolvedScopedFees.length > 0
                              ? ` · ${unresolvedScopedFees.length} ${unresolvedScopedFees.length === 1 ? 'fee' : 'fees'} excluded`
                              : ''}
                        </div>
                      )}
                      {calc.negotiatedSavings > 0 && (
                        <div className="inline-flex items-center gap-1 mt-1 text-xs font-semibold text-[#234733] bg-[#DFEFE4] px-2.5 py-0.5 rounded-full">
                          <Tag className="w-3 h-3" />
                          Saved {formatShortCad(calc.negotiatedSavings)} negotiated
                        </div>
                      )}
                    </div>
                  </div>
                </div>}

                {!revisionDraft && !onCompleteForOnboarding && (
                  <details ref={guide} open className="rounded-xl border border-[#B6D7C0] bg-[#F3F8F5] px-4 py-3 space-y-2">
                    <summary className="cursor-pointer text-sm font-semibold text-[#234733]">
                      <Sparkles aria-hidden="true" className="inline size-4" /> Vowly Assistant · {draftQuote.manualEntry ? 'Manual draft' : resumeDraftForVendorId ? 'Draft resumed' : 'Draft prepared'}
                    </summary>
                    <div role="status" className="space-y-1">
                      <p className="text-xs text-[#234733]">
                        {nextReviewFee
                          ? `The total excludes ${nextReviewFee.label}. Confirm the full fee, mark it included or waived, or save a draft while you check.`
                          : eventRequired && !activeWorkspace.events.length ? 'Save this draft, then create an event to assign it to.'
                          : eventRequired ? 'Choose the event this quote covers so Vowly can use its guest count.'
                          : canApproveWithVendor ? 'Check the estimate and payment terms before approving.'
                          : calc.blockingReasons[0] ?? 'Review the outstanding details below before approving.'}
                      </p>
                      {feeEvidence && <blockquote className="border-l-2 border-[#B6D7C0] pl-2 text-xs text-[#395344]">“{feeEvidence.excerpt}”</blockquote>}
                    </div>
                    {needsAttentionCount > 0 && (
                      <button
                        type="button"
                        onClick={reviewNextItem}
                        className="rounded text-xs font-semibold text-[#234733] underline underline-offset-2"
                      >
                        {nextReviewFee ? 'Review fee' : eventRequired && activeWorkspace.events.length ? 'Choose event' : 'Review outstanding details'}
                      </button>
                    )}
                  </details>
                )}

                {/* 2. NEEDS YOUR ATTENTION (only shown when items require user action) */}
                {needsAttentionCount > 0 && (
                  <div id={`${reviewGuideId}-attention`} tabIndex={-1} className="rounded-2xl bg-[#FFFBEB] border border-[#F59E0B]/60 p-4 space-y-3.5">
                    <div className="flex items-center gap-2 text-xs font-semibold text-[#92400E]">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      Needs your attention ({needsAttentionCount})
                    </div>

                    {/* Missing Vendor Name (stays mounted while typing until confirmed) */}
                    {(!isVendorNameValid || vendorNamePromptOpen) && (
                      <div className="rounded-xl bg-white border border-[#E5DED2] p-3 space-y-2">
                        <label htmlFor="review-vendor-prompt" className="block text-xs font-semibold text-[#22201D]">
                          Vendor name (required to approve)
                        </label>
                        <p className="text-[11px] text-[#6B655C]">
                          You can save a draft without a vendor name.
                        </p>
                        <div className="flex items-center gap-2">
                          <input
                            id="review-vendor-prompt"
                            type="text"
                            value={vendorName}
                            onChange={(e) => setVendorName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && isVendorNameValid) {
                                setVendorNamePromptOpen(false);
                              }
                            }}
                            placeholder="e.g. Grand Palace Banquet Hall"
                            className="flex-1 rounded-lg border border-[#E5DED2] px-3 py-2 text-xs font-medium text-[#22201D] focus:outline-none focus:border-[#486755]"
                          />
                          {isVendorNameValid && (
                            <button
                              type="button"
                              onClick={() => setVendorNamePromptOpen(false)}
                              className="px-3 py-2 text-xs font-semibold rounded-lg bg-[#486755] text-white hover:bg-[#395344] cursor-pointer whitespace-nowrap"
                            >
                              Done
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    {legacyOvertimeItems.map((item) => (
                      <div key={item.id} className="rounded-xl bg-white border border-[#E5DED2] p-3 space-y-2">
                        <div className="text-xs font-semibold text-[#22201D]">Confirm hours for {item.label}</div>
                        <p className="text-[11px] text-[#6B655C]">
                          Your saved estimate includes one hour. Confirm that hour or treat this as a rate for extra hours.
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => updateQuoteLineItem(item.id, { isConditionalOvertime: false, quantity: 1 })}
                            className="rounded-lg border border-[#E5DED2] px-3 py-1.5 text-xs font-semibold"
                          >
                            Keep one hour
                          </button>
                          <button
                            type="button"
                            onClick={() => updateQuoteLineItem(item.id, { isConditionalOvertime: true, quantity: undefined })}
                            className="rounded-lg border border-[#E5DED2] px-3 py-1.5 text-xs font-semibold"
                          >
                            Treat as overtime
                          </button>
                        </div>
                      </div>
                    ))}

                    {/* Mutually Exclusive Package Selection Required */}
                    {calc.unresolvedPackageSelection && draftQuote.packages && (
                      <div className="rounded-xl bg-white border border-[#E5DED2] p-3 space-y-2">
                        <div className="text-xs font-semibold text-[#22201D]">
                          Choose one package option
                        </div>
                        <p className="text-[11px] text-[#6B655C]">
                          This quote includes multiple package tiers. Select one package to calculate your estimate (all options are preserved for future comparison), or Save as Draft.
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {draftQuote.packages.map((pkg) => (
                            <button
                              key={pkg.id}
                              type="button"
                              disabled={hasPendingDeadlineEdit}
                              onClick={() =>
                                updateQuote((q) => ({
                                  ...q,
                                  selectedPackageId: pkg.id,
                                  minGuests: pkg.minGuests ?? q.minGuests,
                                  maxCapacity: pkg.maxCapacity ?? q.maxCapacity,
                                }))
                              }
                              className="text-left rounded-xl border border-[#E5DED2] bg-[#FAF8F4] hover:border-[#486755] hover:bg-[#EAF5EE] p-3 space-y-1 cursor-pointer transition-colors"
                            >
                              <div className="text-xs font-semibold text-[#22201D]">
                                {pkg.name}
                              </div>
                              <div className="font-num text-sm font-semibold text-[#1F3A2B]">
                                {pkg.unitPrice !== null
                                  ? `${formatShortCad(pkg.unitPrice)}${pkg.pricingModel === 'per_person' ? '/person' : ' flat'}`
                                  : 'Price TBD'}
                              </div>
                              <div className="text-[11px] text-[#6B655C]">
                                {pkg.minGuests ? `Min ${pkg.minGuests} guests` : 'No minimum stated'}
                                {pkg.extraGuestRate
                                  ? ` · +$${pkg.extraGuestRate}/extra guest`
                                  : ''}
                              </div>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {hasIncompleteManualPricing(draftQuote) && (
                      <p className="text-xs text-[#92400E]">Enter a name and amount for each quoted charge before approving. You can save incomplete details as a draft.</p>
                    )}

                    {/* Ambiguous Currency — suggest workspace currency */}
                    {calc.isCurrencyUnknown && (
                      <div className="rounded-xl bg-white border border-[#E5DED2] p-3 space-y-2">
                        <div className="text-xs font-semibold text-[#22201D]">
                          Confirm currency
                        </div>
                        <p className="text-[11px] text-[#6B655C]">
                          Which currency does the original quote use? Your workspace uses {activeWorkspace.currency}.
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              updateQuote((q) => ({
                                ...q,
                                currency: activeWorkspace.currency,
                                currencySource: 'user_confirmed',
                              }))
                            }
                            className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-[#486755] text-white hover:bg-[#395344] cursor-pointer"
                          >
                            Use {activeWorkspace.currency} (workspace default)
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              updateQuote((q) => ({
                                ...q,
                                currency: activeWorkspace.currency === 'CAD' ? 'USD' : 'CAD',
                                currencySource: 'user_confirmed',
                              }))
                            }
                            className="px-3 py-1.5 text-xs font-medium rounded-lg border border-[#E5DED2] bg-white text-[#22201D] hover:bg-[#F3EFE8] cursor-pointer"
                          >
                            Use {activeWorkspace.currency === 'CAD' ? 'USD' : 'CAD'}
                          </button>
                        </div>
                      </div>
                    )}

                    {eventRequired && (activeWorkspace.events.length === 0 ? (
                      <p className="text-xs">An event is required to approve. Save a draft, then create an event.</p>
                    ) : (
                      <button type="button" className="text-xs font-semibold text-[#486755] underline"
                        onClick={() => setShowVendorDetails(true)}>
                        Choose an associated event in Vendor details before approving
                      </button>
                    ))}

                    {unresolvedMilestoneDates.map(({ index, label, rawDueDate }) => (
                      <p key={index} className="text-xs text-[#92400E]">
                        Confirm the due date for “{label}” (“{rawDueDate}”) in Payment schedule, or save as a draft.
                      </p>
                    ))}

                    {draftQuote.conflicts.map((conflict) => (
                      <div
                        key={conflict.id}
                        className="rounded-xl bg-white border border-[#EED0BE] p-3 space-y-2"
                      >
                        <div className="text-xs font-semibold text-[#7A4329]">
                          Conflicting prices for {conflict.fieldLabel} — pick one
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {conflict.options.map((opt) => {
                            const chosen = conflict.resolvedOptionId === opt.id;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => {
                                  if (opt.evidenceId) setActiveEvidenceId(opt.evidenceId);
                                  const applyOption = (li: QuoteLineItem): QuoteLineItem =>
                                    li.id === conflict.targetLineItemId
                                      ? {
                                          ...li,
                                          unitPrice: opt.amount,
                                          pricingModel: opt.pricingModel ?? li.pricingModel,
                                        }
                                      : li;
                                  updateQuote((q) => ({
                                    ...q,
                                    conflicts: q.conflicts.map((c) =>
                                      c.id === conflict.id
                                        ? { ...c, resolvedOptionId: opt.id }
                                        : c
                                    ),
                                    lineItems: q.lineItems.map(applyOption),
                                    packages: q.packages?.map((pkg) =>
                                      pkg.fees?.some((fee) => fee.id === conflict.targetLineItemId)
                                        ? { ...pkg, fees: pkg.fees.map(applyOption) }
                                        : pkg
                                    ),
                                  }));
                                }}
                                className={`text-left rounded-lg border p-2.5 cursor-pointer ${
                                  chosen
                                    ? 'bg-[#E7F1EA] border-[#486755]'
                                    : 'bg-[#FAF8F4] border-[#E5DED2]'
                                }`}
                              >
                                <div className="font-num text-sm font-semibold text-[#22201D]">
                                  {formatShortCad(opt.amount)}
                                  {opt.pricingModel === 'per_person'
                                    ? '/person'
                                    : opt.pricingModel === 'hourly'
                                      ? '/hr'
                                      : ''}
                                </div>
                                <div className="text-[11px] text-[#6B655C]">
                                  {opt.sourceLabel}
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}

                    {/* Unresolved Selected Package Base Price */}
                    {calc.unresolvedPackagePrice && draftQuote.selectedPackageId && (
                      <div className="rounded-xl bg-white border border-[#E5DED2] p-3 space-y-2">
                        <div className="text-xs font-semibold text-[#22201D]">
                          Confirm base price for {calc.selectedPackageName ?? 'selected package'}
                        </div>
                        <p className="text-[11px] text-[#6B655C]">
                          This package’s price wasn’t stated in the quote. Enter the confirmed price to approve, or Save as Draft.
                        </p>
                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            value={pkgPriceModel}
                            onChange={(e) => setPkgPriceModel(e.target.value as 'flat' | 'per_person')}
                            className="rounded-lg border border-[#E5DED2] bg-white px-2.5 py-1.5 text-xs"
                          >
                            <option value="flat">Fixed price</option>
                            <option value="per_person">Per guest</option>
                          </select>
                          <input
                            type="number"
                            placeholder="Confirmed amount"
                            value={pkgPriceInput}
                            onChange={(e) => setPkgPriceInput(e.target.value)}
                            className="w-36 rounded-lg border border-[#E5DED2] px-2.5 py-1.5 font-num text-xs"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              const parsed = parseFloat(pkgPriceInput);
                              if (Number.isNaN(parsed) || parsed < 0) return;
                              updateQuote((q) => ({
                                ...q,
                                packages: q.packages?.map((p) =>
                                  p.id === q.selectedPackageId
                                    ? { ...p, pricingModel: pkgPriceModel, unitPrice: parsed }
                                    : p
                                ),
                              }));
                              setPkgPriceInput('');
                            }}
                            className="px-3 py-1.5 text-xs font-medium rounded-lg bg-[#486755] text-white cursor-pointer"
                          >
                            Confirm package price
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Unconfirmed Mandatory Fees (quote-wide + selected package) */}
                    {unresolvedMandatoryScopedFees.map(renderFeeEditor)}

                    {/* Unresolved Percentage Calculation Bases (line items, package percentage fees, selected add-ons) */}
                    {unresolvedPercentageLineItems.map((item) => {
                      const excerpt = item.sourceExcerpt
                        ?? (item.evidenceId
                          ? draftQuote.evidenceSpans.find((span) => span.id === item.evidenceId)?.excerpt
                          : undefined);
                      return (
                        <div
                          key={item.id}
                          onClick={() => item.evidenceId && setActiveEvidenceId(item.evidenceId)}
                          className="rounded-xl bg-white border border-[#E5DED2] p-3 space-y-2"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <div className="text-xs font-semibold text-[#22201D]">
                                Confirm basis for {item.label.trim() || 'Percentage charge'} ({item.unitPrice}%)
                              </div>
                              {excerpt && (
                                <p className="text-[11px] text-[#6B655C]">“{excerpt}”</p>
                              )}
                            </div>
                            <span className="text-[11px] font-semibold text-[#B45309]">
                              Needs basis
                            </span>
                          </div>
                          {renderPercentageBasisControls(item, (patch) =>
                            updateQuoteLineItem(item.id, patch)
                          )}
                        </div>
                      );
                    })}
                    {unresolvedPercentageAddOns.map((addOn) => {
                      const excerpt = addOn.evidenceId
                        ? draftQuote.evidenceSpans.find((span) => span.id === addOn.evidenceId)?.excerpt
                        : undefined;
                      return (
                        <div
                          key={addOn.id}
                          onClick={() => addOn.evidenceId && setActiveEvidenceId(addOn.evidenceId)}
                          className="rounded-xl bg-white border border-[#E5DED2] p-3 space-y-2"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <div className="text-xs font-semibold text-[#22201D]">
                                Confirm basis for {addOn.label.trim() || 'Percentage add-on'} ({addOn.pricePreTax}%)
                              </div>
                              {excerpt && (
                                <p className="text-[11px] text-[#6B655C]">“{excerpt}”</p>
                              )}
                            </div>
                            <span className="text-[11px] font-semibold text-[#B45309]">
                              Needs basis
                            </span>
                          </div>
                          {renderPercentageBasisControls(addOn, (patch) =>
                            updateQuote((q) => ({
                              ...q,
                              addOns: q.addOns.map((a) =>
                                a.id === addOn.id ? { ...a, ...patch } : a
                              ),
                            }))
                          )}
                        </div>
                      );
                    })}

                    {/* Source Evidence Warnings */}
                    {draftQuote.sourceWarnings &&
                      draftQuote.sourceWarnings.length > 0 &&
                      !draftQuote.sourceWarningsAcknowledged && (
                        <div className="rounded-xl bg-[#FEF2F2] border border-[#FCA5A5] p-3 space-y-2">
                          <div className="text-xs font-semibold text-[#991B1B]">
                            Verify flagged evidence against original source
                          </div>
                          <ul className="list-disc pl-4 text-[11px] text-[#991B1B] space-y-0.5">
                            {draftQuote.sourceWarnings.map((w, i) => (
                              <li key={i}>{w}</li>
                            ))}
                          </ul>
                          <button
                            type="button"
                            onClick={() =>
                              updateQuote((q) => ({
                                ...q,
                                sourceWarningsAcknowledged: true,
                              }))
                            }
                            className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-[#991B1B] text-white cursor-pointer"
                          >
                            I checked these against the source
                          </button>
                        </div>
                      )}
                  </div>
                )}

                {/* 2B. PACKAGE OPTION SWITCHER (always visible when multiple packages exist) */}
                {draftQuote.packages && draftQuote.packages.length >= 2 && (
                  <div className="rounded-2xl bg-white border border-[#E5DED2] p-4 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <h4 className="text-xs font-semibold text-[#22201D]">
                        Package options ({draftQuote.packages.length} preserved)
                      </h4>
                      <span className="text-[11px] text-[#6B655C]">
                        Mutually exclusive — only selected package is counted
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {draftQuote.packages.map((pkg) => {
                        const selected = draftQuote.selectedPackageId === pkg.id;
                        return (
                          <button
                            key={pkg.id}
                            type="button"
                            disabled={hasPendingDeadlineEdit}
                            onClick={() =>
                              updateQuote((q) => ({
                                ...q,
                                selectedPackageId: pkg.id,
                                minGuests: pkg.minGuests ?? q.minGuests,
                                maxCapacity: pkg.maxCapacity ?? q.maxCapacity,
                              }))
                            }
                            className={`text-left rounded-xl border p-3 space-y-1 cursor-pointer transition-colors ${
                              selected
                                ? 'bg-[#E7F1EA] border-[#486755]'
                                : 'bg-[#FAF8F4] border-[#E5DED2] hover:border-[#486755]/60'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-[#22201D]">
                                {pkg.name}
                              </span>
                              {selected && (
                                <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[#486755] text-white">
                                  Selected
                                </span>
                              )}
                            </div>
                            <div className="font-num text-sm font-semibold text-[#1F3A2B]">
                              {formatShortCad(pkg.unitPrice)}
                              {pkg.pricingModel === 'per_person' ? '/person' : ' flat'}
                            </div>
                            <div className="text-[11px] text-[#6B655C]">
                              {pkg.minGuests ? `Min ${pkg.minGuests} guests` : 'No minimum stated'}
                              {pkg.extraGuestRate ? ` · +$${pkg.extraGuestRate}/extra guest` : ''}
                              {pkg.inclusions.length > 0
                                ? ` · ${pkg.inclusions.length} inclusions`
                                : ''}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {(calc.gratuityUnresolved || showLineItemEditor || calc.gratuityAmount > 0 ||
              (selectedPackage?.gratuityStatus ?? draftQuote.gratuityStatus) === 'excluded') && (
                  <div className="rounded-xl bg-white border border-[#E5DED2] p-3 space-y-2">
                    <div className="text-xs font-semibold text-[#22201D]">Gratuity</div>
                    {calc.gratuityUnresolved && (
                      <p className="text-[11px] text-[#6B655C]">
                        Confirm the rate and what it applies to, or save as a draft.
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      <select aria-label="Gratuity treatment"
                        value={selectedPackage?.gratuityStatus ?? draftQuote.gratuityStatus ?? 'unknown'}
                        onChange={(e) => editGratuity({
                          gratuityStatus: e.target.value as Quote['gratuityStatus'],
                          ...(e.target.value === 'unknown' ? { gratuityPercent: null } : {}),
                          ...((selectedPackage?.gratuityBasis ?? draftQuote.gratuityBasis) === undefined
                            ? { gratuityBasis: 'unknown' } : {}),
                        })}
                        className="rounded-lg border border-[#E5DED2] px-2 py-1 text-xs">
                        <option value="unknown">Not stated</option>
                        <option value="included">Included</option>
                        <option value="excluded">Extra</option>
                      </select>
                      <label className="text-xs">Gratuity %
                        <input type="number" min="0" step="any"
                          value={(selectedPackage?.gratuityPercent === undefined
                            ? draftQuote.gratuityPercent : selectedPackage.gratuityPercent) ?? ''}
                          onChange={(e) => editGratuity({
                            gratuityPercent: e.target.value === '' ? null : e.target.valueAsNumber,
                            ...((selectedPackage?.gratuityBasis ?? draftQuote.gratuityBasis) === undefined
                              ? { gratuityBasis: 'unknown' } : {}),
                          })}
                          className="ml-1 w-20 rounded-lg border border-[#E5DED2] px-2 py-1 font-num" />
                      </label>
                      <label className="text-xs">Gratuity basis
                        <select value={selectedPackage?.gratuityBasis ?? draftQuote.gratuityBasis ??
                          (calc.gratuityAmount > 0 ? 'entire_subtotal' : 'unknown')}
                          onChange={(e) => editGratuity({ gratuityBasis: e.target.value as PercentageBasis })}
                          className="ml-1 rounded-lg border border-[#E5DED2] px-2 py-1 text-xs">
                          <option value="unknown">Confirm basis</option>
                          <option value="food_subtotal">Food subtotal</option>
                          <option value="entire_subtotal">Entire pre-tax subtotal, including fees</option>
                        </select>
                      </label>
                    </div>
                  </div>
                )}

                {/* 3. PRICE & COST BREAKDOWN (Plain language + expandable editor) */}
                <div className="rounded-2xl bg-white border border-[#E5DED2] p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-semibold text-[#22201D]">
                      Price &amp; cost breakdown
                    </h4>
                    <button
                      type="button"
                      onClick={() => { collapseGuide(); setShowLineItemEditor((prev) => !prev); }}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#486755] hover:underline cursor-pointer"
                    >
                      {showLineItemEditor ? (
                        <ChevronDown className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5" />
                      )}
                      {showLineItemEditor ? 'Hide line-item editor' : 'Edit line items & tax'}
                    </button>
                  </div>

                    {/* Clean Readable Breakdown */}
                    <div className="divide-y divide-[#F0EAE0] text-xs">
                      {calc.lineItemBreakdowns.map((row) => {
                        const matchingOvertimeItem = row.conditionalOvertime
                          ? editableLineItems.find((li) => li.id === row.id)
                          : undefined;
                        const extraHours = row.billableHours ?? matchingOvertimeItem?.quantity ?? 0;
                        return (
                          <div
                            key={row.id}
                            className="py-2 flex items-start justify-between gap-3"
                          >
                            <div>
                              <div className="font-medium text-[#22201D] flex items-center gap-1.5 flex-wrap">
                                <span>{row.label}</span>
                                {row.isThirdParty && (
                                  <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-[#EAE2F7] text-[#42306B]">
                                    Third-party{row.thirdPartyProvider ? ` · ${row.thirdPartyProvider}` : ''}
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-[#6B655C] mt-0.5">
                                {row.formulaText}
                              </div>
                              {matchingOvertimeItem && (
                                <div className="mt-1.5 inline-flex items-center gap-2 text-[11px] text-[#22201D]">
                                  <span className="text-[#6B655C]">Extra hours:</span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateQuoteLineItem(matchingOvertimeItem.id, { quantity: Math.max(0, extraHours - 1) })
                                    }
                                    className="w-6 h-6 rounded border border-[#E5DED2] bg-[#FAF8F4] font-semibold cursor-pointer"
                                    aria-label="Decrease extra hours"
                                  >
                                    −
                                  </button>
                                  <span className="font-num font-semibold min-w-[1.5rem] text-center">
                                    {extraHours}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateQuoteLineItem(matchingOvertimeItem.id, { quantity: extraHours + 1 })
                                    }
                                    className="w-6 h-6 rounded border border-[#E5DED2] bg-[#FAF8F4] font-semibold cursor-pointer"
                                    aria-label="Increase extra hours"
                                  >
                                    +
                                  </button>
                                </div>
                              )}
                              {row.negotiatedSavings && row.negotiatedOriginalAmount && (
                                <div className="text-[11px] font-medium text-[#234733] mt-0.5">
                                  Normally {formatShortCad(row.negotiatedOriginalAmount)} · You save{' '}
                                  {formatShortCad(row.negotiatedSavings)}
                                </div>
                              )}
                            </div>
                            <div className={row.amount === null
                              ? 'max-w-[45%] wrap-anywhere text-right text-xs font-semibold text-[#9A4A06]'
                              : 'font-num font-semibold text-[#22201D] whitespace-nowrap'}>
                              {row.amount !== null
                                ? formatCurrency(row.amount, calc.currencyLabel, { decimals: 2 })
                                : row.pricingRuleNote ?? 'Needs basis'}
                            </div>
                          </div>
                        );
                      })}

                  {calc.confirmedFeeBreakdowns.map((fee) => (
                    <div key={fee.id} className="py-2 flex justify-between gap-2 text-xs">
                      <span>{fee.label} · Confirmed fee</span>
                      <span className="font-num">{formatCurrency(fee.amount, calc.currencyLabel, { decimals: 2 })}</span>
                    </div>
                  ))}

                    <div className="py-2 flex items-center justify-between gap-3">
                      <span className="font-medium text-[#22201D]">Known subtotal</span>
                      <span className="font-num font-semibold text-[#22201D] whitespace-nowrap">
                        {formatCurrency(calc.preTaxTotal, calc.currencyLabel, { decimals: 2 })}
                      </span>
                    </div>

                    {unresolvedScopedFees.length > 0 && (
                      <div className="py-2.5 space-y-2">
                        {unresolvedScopedFees.map((fee) => (
                          <div
                            key={fee.id}
                            className="rounded-lg bg-[#FFF9ED] border border-[#F5E0B7]/80 px-3 py-2 flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0">
                              <div className="font-medium text-[#22201D]">{fee.label}</div>
                              <div className="text-[11px] text-[#8C6A3B] mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                                <span>
                                  {fee.mandatory ? 'Mandatory fee' : 'Optional fee'} · Excluded from total
                                </span>
                                <button
                                  type="button"
                                  onClick={() => focusFeeInput(fee)}
                                  className="text-[#3A5A46] underline underline-offset-2 font-medium hover:text-[#2F4A39] cursor-pointer"
                                >
                                  Review fee
                                </button>
                              </div>
                            </div>
                            <div className="text-xs font-semibold text-[#B45309] shrink-0 whitespace-nowrap">
                              Price TBD
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {calc.gratuityAmount > 0 && (
                      <div className="py-2 flex items-center justify-between text-[#6B655C]">
                        <span>
                          Gratuity ({(selectedPackage?.gratuityPercent ?? draftQuote.gratuityPercent) ?? 0}% of{' '}
                          {calc.gratuityBasisLabel ?? 'subtotal'})
                        </span>
                        <span className="font-num font-medium text-[#22201D]">
                          {formatCurrency(calc.gratuityAmount, calc.currencyLabel, {
                            decimals: 2,
                          })}
                        </span>
                      </div>
                    )}

                    <div className="py-2 space-y-2">
                      <div className="flex items-center justify-between text-[#6B655C]">
                        <span>{calc.taxStatusLabel}</span>
                        <span className="font-num font-medium text-[#22201D]">
                          {formatCurrency(calc.taxAmount, calc.currencyLabel, {
                            decimals: 2,
                          })}
                        </span>
                      </div>
                      {calc.taxRateUnresolved && (
                        <div className="rounded-lg bg-[#FFFBEB] border border-[#F59E0B]/50 p-2.5 space-y-1.5">
                          <div className="text-[11px] text-[#92400E]">
                            This quote states “plus tax” without a percentage. Enter the confirmed tax rate (or estimate 13% HST) before booking.
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              placeholder="Tax % (e.g. 13)"
                              value={taxPercentInput}
                              onChange={(e) => setTaxPercentInput(e.target.value)}
                              className="w-28 rounded-md border border-[#E5DED2] bg-white px-2 py-1 font-num text-[11px]"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                const parsed = parseFloat(taxPercentInput);
                                if (Number.isNaN(parsed) || parsed < 0) return;
                                updateEffectiveTaxHandling('excluded_plus_hst', parsed);
                                setTaxPercentInput('');
                              }}
                              className="px-2.5 py-1 text-[11px] font-semibold rounded-md bg-[#486755] text-white cursor-pointer"
                            >
                              Apply rate
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                updateEffectiveTaxHandling('unspecified_ontario_assumed', 13)
                              }
                              className="px-2.5 py-1 text-[11px] font-medium rounded-md bg-white border border-[#E5DED2] text-[#22201D] hover:bg-[#FAF8F4] cursor-pointer"
                            >
                              Estimate 13% HST
                            </button>
                          </div>
                        </div>
                      )}
                      {calc.taxNotStated && (
                        <div className="rounded-lg bg-[#FFFBEB] border border-[#F59E0B]/50 p-2.5 space-y-1.5">
                          <div className="text-[11px] text-[#92400E]">
                            Tax not stated — excluded from estimate. You can approve for your projected budget now, but tax must be confirmed before booking.
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                updateEffectiveTaxHandling(
                                  'unspecified_ontario_assumed',
                                  draftQuote.taxPercent ?? 13
                                )
                              }
                              className="px-2.5 py-1 text-[11px] font-medium rounded-md bg-white border border-[#E5DED2] text-[#22201D] hover:bg-[#FAF8F4] cursor-pointer"
                            >
                              Estimate 13% HST
                            </button>
                            <button
                              type="button"
                              onClick={() => updateEffectiveTaxHandling('included')}
                              className="px-2.5 py-1 text-[11px] font-medium rounded-md bg-white border border-[#E5DED2] text-[#22201D] hover:bg-[#FAF8F4] cursor-pointer"
                            >
                              Tax included
                            </button>
                            <button
                              type="button"
                              onClick={() => updateEffectiveTaxHandling('tax_exempt')}
                              className="px-2.5 py-1 text-[11px] font-medium rounded-md bg-white border border-[#E5DED2] text-[#22201D] hover:bg-[#FAF8F4] cursor-pointer"
                            >
                              Confirmed no tax charged
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="border-t border-[#D8D3C8] pt-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-[#22201D]">
                        {calc.isEstimateComplete ? 'Estimated total' : 'Known total so far'}
                      </div>
                      {!calc.isEstimateComplete && unresolvedScopedFees.length > 0 && (
                        <div className="text-[11px] text-[#6B655C]">
                          Excludes {unresolvedScopedFees.length} unresolved{' '}
                          {unresolvedScopedFees.length === 1 ? 'fee' : 'fees'}
                        </div>
                      )}
                    </div>
                    <div className="font-num text-sm font-bold text-[#1F3A2B] whitespace-nowrap">
                      {formatCurrency(calc.estimatedAllInTotal, calc.currencyLabel, { decimals: 2 })}
                    </div>
                  </div>

                  {/* Expandable Detailed Line-Item & Tax Editor */}
                  {showLineItemEditor && (
                    <div className="pt-3 border-t border-[#E5DED2] space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] font-medium text-[#6B655C] mb-1">
                            Currency
                          </label>
                          <select
                            value={draftQuote.currency}
                            onChange={(e) =>
                              updateQuote((q) => ({
                                ...q,
                                currency: e.target.value as CurrencyCode,
                                currencySource:
                                  e.target.value === 'UNKNOWN'
                                    ? 'unknown'
                                    : 'user_confirmed',
                              }))
                            }
                            className="w-full rounded-lg border border-[#E5DED2] px-2.5 py-1.5 text-xs"
                          >
                            <option value="CAD">CAD ($ Canadian Dollar)</option>
                            <option value="USD">USD ($ US Dollar)</option>
                            <option value="UNKNOWN">Unknown / Unspecified</option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-[#6B655C] mb-1">
                            Tax handling
                          </label>
                          <select
                            value={calc.effectiveTaxHandling}
                            onChange={(e) =>
                              updateEffectiveTaxHandling(e.target.value as TaxHandling)
                            }
                            className="w-full rounded-lg border border-[#E5DED2] px-2.5 py-1.5 text-xs"
                          >
                            <option value="excluded_plus_hst">Excluded — add tax/HST</option>
                            <option value="unspecified_ontario_assumed">
                              Estimated jurisdiction tax (13% HST)
                            </option>
                            <option value="included">Tax already included</option>
                            <option value="tax_exempt">Confirmed no tax charged (0%)</option>
                            <option value="unspecified">
                              Tax not stated — confirm later (0%)
                            </option>
                          </select>
                        </div>
                      </div>

                      {draftQuote.lineItems.map((item) => {
                        const row = calc.lineItemBreakdowns.find((line) => line.id === item.id);
                        const conditional = row?.conditionalOvertime ?? item.isConditionalOvertime ?? false;
                        return (
                        <div
                          key={item.id}
                          onClick={() =>
                            item.evidenceId && setActiveEvidenceId(item.evidenceId)
                          }
                          className="rounded-xl border border-[#E5DED2] bg-[#FAF8F4] p-3 space-y-2"
                        >
                          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                            <input
                              type="text"
                              value={item.label}
                              onChange={(e) =>
                                updateQuote((q) => ({
                                  ...q,
                                  lineItems: q.lineItems.map((li) =>
                                    li.id === item.id ? { ...li, label: e.target.value } : li
                                  ),
                                }))
                              }
                              className="sm:col-span-5 rounded-lg border border-[#E5DED2] bg-white px-2.5 py-1.5 text-xs font-medium"
                            />
                            <select
                              value={item.pricingModel}
                              onChange={(e) => {
                                const pricingModel = e.target.value as LineItemPricingModel;
                                updateQuoteLineItem(item.id, item.pricingModel === 'per_extra_guest' && pricingModel === 'flat'
                                  ? { pricingModel, guestPricingGroup: undefined, guestThreshold: undefined, extraGuestTreatment: undefined }
                                  : { pricingModel });
                              }}
                              className="sm:col-span-4 rounded-lg border border-[#E5DED2] bg-white px-2 py-1.5 text-xs"
                            >
                              {(Object.keys(PRICING_MODEL_LABELS) as LineItemPricingModel[]).map(
                                (m) => (
                                  <option key={m} value={m}>
                                    {PRICING_MODEL_LABELS[m]}
                                  </option>
                                )
                              )}
                            </select>
                            <input
                              type="number"
                              value={item.manualAmountPending ? '' : item.unitPrice}
                              onChange={(e) => {
                                const val = e.target.valueAsNumber;
                                if (Number.isFinite(val)) {
                                  updateQuoteLineItem(item.id, { unitPrice: val, manualAmountPending: undefined });
                                  return;
                                }
                                updateQuote((q) => ({
                                  ...q,
                                  lineItems: q.lineItems.map((li) => li.id === item.id
                                    ? { ...li, unitPrice: 0, manualAmountPending: q.manualEntry || undefined }
                                    : li),
                                }));
                              }}
                              className="sm:col-span-3 rounded-lg border border-[#E5DED2] bg-white px-2.5 py-1.5 text-right font-num text-xs font-semibold"
                            />
                          </div>

                          {(selectedPackage?.gratuityBasis ?? draftQuote.gratuityBasis) === 'food_subtotal' && (
                            <label className="flex items-center gap-2 text-xs">
                              Food subtotal
                              <select value={item.isFoodItem === undefined ? 'auto' : item.isFoodItem ? 'food' : 'other'}
                                onChange={(e) => updateQuoteLineItem(item.id, {
                                  isFoodItem: e.target.value === 'auto' ? undefined : e.target.value === 'food',
                                })}
                                className="rounded-lg border border-[#E5DED2] bg-white px-2 py-1">
                                <option value="auto">Use line description</option>
                                <option value="food">Include this charge</option>
                                <option value="other">Exclude this charge</option>
                              </select>
                            </label>
                          )}

                          {/* Conditional fields by pricing model */}
                          {item.pricingModel === 'guest_ratio' && (
                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#6B655C]">
                              <span>1</span>
                              <input
                                type="text"
                                value={item.unitLabel ?? ''}
                                placeholder="e.g. bartender"
                                onChange={(e) =>
                                  updateQuote((q) => ({
                                    ...q,
                                    lineItems: q.lineItems.map((li) =>
                                      li.id === item.id
                                        ? { ...li, unitLabel: e.target.value }
                                        : li
                                    ),
                                  }))
                                }
                                className="w-28 rounded border border-[#E5DED2] bg-white px-2 py-1 text-xs text-[#22201D]"
                              />
                              <span>per</span>
                              <input
                                type="number"
                                min="1"
                                value={item.ratioDivisor ?? 75}
                                onChange={(e) => {
                                  const val = parseInt(e.target.value, 10);
                                  updateQuote((q) => ({
                                    ...q,
                                    lineItems: q.lineItems.map((li) =>
                                      li.id === item.id
                                        ? {
                                            ...li,
                                            ratioDivisor: Number.isNaN(val) ? 1 : val,
                                          }
                                        : li
                                    ),
                                  }));
                                }}
                                className="w-20 rounded border border-[#E5DED2] bg-white px-2 py-1 font-num text-xs text-[#22201D]"
                              />
                              <span>guests</span>
                            </div>
                          )}

                          {item.pricingModel === 'percentage' &&
                            renderPercentageBasisControls(
                              item,
                              (patch) => updateQuoteLineItem(item.id, patch),
                              { crossPackage: isItemScopedToOtherPackage(draftQuote, item.packageId) }
                            )}
                          {/* Extra-guest threshold, minGuests, or quantity editing + Delete */}
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#6B655C]">
                            <div className="flex flex-wrap items-center gap-2">
                              {item.pricingModel === 'per_person' && (
                                <label className="inline-flex items-center gap-1.5">
                                  <span>Min guests:</span>
                                  <input
                                    type="number"
                                    min="0"
                                    value={item.minGuests ?? ''}
                                    placeholder="None"
                                    onChange={(e) => {
                                      const val = parseInt(e.target.value, 10);
                                      updateQuote((q) => ({
                                        ...q,
                                        lineItems: q.lineItems.map((li) =>
                                          li.id === item.id
                                            ? { ...li, minGuests: Number.isNaN(val) ? undefined : val }
                                            : li
                                        ),
                                      }));
                                    }}
                                    className="w-20 rounded border border-[#E5DED2] bg-white px-2 py-1 font-num text-xs text-[#22201D]"
                                  />
                                </label>
                              )}
                              <GuestTierFields item={item} onChange={(patch) => updateQuoteLineItem(item.id, patch)} />
                              {item.pricingModel === 'flat' && item.extraGuestTreatment === 'unresolved' &&
                                (item.guestThreshold !== undefined || item.guestPricingGroup !== undefined) && (
                                <button type="button" className="font-semibold text-[#486755] hover:underline"
                                  onClick={() => updateQuoteLineItem(item.id, {
                                    guestPricingGroup: undefined, guestThreshold: undefined, extraGuestTreatment: undefined,
                                  })}>
                                  Use as a fixed charge without a guest cap
                                </button>
                              )}
                              {item.pricingModel === 'hourly' && (
                                <div className="flex flex-wrap items-center gap-3">
                                  <label className="inline-flex items-center gap-1.5">
                                    <span>{conditional ? 'Extra hours:' : 'Planned hours:'}</span>
                                    <input
                                      type="number"
                                      min="0"
                                      value={row?.billableHours ?? item.quantity ?? (conditional ? 0 : item.extractedHours ?? 1)}
                                      onChange={(e) => {
                                        const val = parseFloat(e.target.value);
                                        updateQuote((q) => ({
                                          ...q,
                                          lineItems: q.lineItems.map((li) =>
                                            li.id === item.id
                                              ? { ...li, quantity: Number.isNaN(val) ? 0 : val }
                                              : li
                                          ),
                                        }));
                                      }}
                                      className="w-20 rounded border border-[#E5DED2] bg-white px-2 py-1 font-num text-xs text-[#22201D]"
                                    />
                                  </label>
                                  <label className="inline-flex items-center gap-1.5 cursor-pointer text-[#22201D]">
                                    <input
                                      type="checkbox"
                                      checked={conditional}
                                      onChange={(e) => {
                                        const checked = e.target.checked;
                                        updateQuote((q) => ({
                                          ...q,
                                          lineItems: q.lineItems.map((li) =>
                                            li.id === item.id
                                              ? {
                                                  ...li,
                                                  isConditionalOvertime: checked,
                                                  quantity: checked
                                                    ? 0
                                                    : Math.max(1, row?.billableHours ?? li.quantity ?? 1),
                                                }
                                              : li
                                          ),
                                        }));
                                      }}
                                      className="accent-[#486755]"
                                    />
                                    <span>Conditional rate (0 hrs default)</span>
                                  </label>
                                </div>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                updateQuote((q) => ({
                                  ...q,
                                  lineItems: q.lineItems.filter((li) => li.id !== item.id),
                                }))
                              }
                              className="inline-flex items-center gap-1 text-[11px] text-[#991B1B] hover:underline cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                              Remove
                            </button>
                          </div>
                        </div>
                        );
                      })}

                      <button
                        type="button"
                        onClick={() =>
                          updateQuote((q) => ({
                            ...q,
                            lineItems: [
                              ...q.lineItems,
                              {
                                id: `li-manual-${Date.now()}`,
                                label: q.manualEntry ? '' : 'New line item',
                                pricingModel: 'flat',
                                unitPrice: 0,
                                manualAmountPending: q.manualEntry,
                                eventId: selectedEventIds[0],
                              },
                            ],
                          }))
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-dashed border-[#486755] text-[#486755] hover:bg-[#EAF5EE] cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Add line item
                      </button>

                      {packagePercentageFees.length > 0 && (
                        <div className="space-y-2 pt-2 border-t border-[#F0EAE0]">
                          <div className="text-[11px] font-medium text-[#6B655C]">
                            Package percentage charges
                          </div>
                          {packagePercentageFees.map((fee) => (
                            <div
                              key={fee.id}
                              onClick={() => fee.evidenceId && setActiveEvidenceId(fee.evidenceId)}
                              className="rounded-xl border border-[#E5DED2] bg-[#FAF8F4] p-3 space-y-2"
                            >
                              <div className="text-xs font-medium text-[#22201D]">
                                {fee.label} ({fee.unitPrice}%)
                              </div>
                              {renderPercentageBasisControls(fee, (patch) =>
                                updateQuoteLineItem(fee.id, patch)
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                      {unresolvedOptionalScopedFees.length > 0 && (
                        <div className="space-y-2 pt-2 border-t border-[#F0EAE0]">
                          <div className="text-[11px] font-medium text-[#6B655C]">
                            Optional unpriced fees
                          </div>
                          {unresolvedOptionalScopedFees.map(renderFeeEditor)}
                        </div>
                      )}

                      {resolvedScopedFees.length > 0 && (
                        <div className="space-y-2 pt-2 border-t border-[#F0EAE0]">
                          <div className="text-[11px] font-medium text-[#6B655C]">
                            Confirmed & included fees
                          </div>
                          {resolvedScopedFees.map(renderFeeEditor)}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Optional Add-Ons */}
                {draftQuote.addOns.length > 0 && (
                  <div className="rounded-2xl bg-white border border-[#E5DED2] p-4 space-y-2">
                    <h4 className="text-xs font-semibold text-[#22201D]">
                      Optional add-ons
                    </h4>
                    {calc.addOnImpacts.map((addon) => {
                      const rawAddOn = draftQuote.addOns.find((a) => a.id === addon.id);
                      const rawPkgName = rawAddOn?.packageId
                        ? draftQuote.packages?.find((p) => p.id === rawAddOn.packageId)?.name?.trim().toLowerCase()
                        : undefined;
                      const effectiveSelected =
                        revisionDraft?.mode === 'partial' && revisionPreview && !rawAddOn?.selectionConfirmed
                          ? (revisionPreview.quote.addOns.find((a) => {
                              if (a.id === addon.id) return true;
                              if (a.label.trim().toLowerCase() !== addon.label.trim().toLowerCase()) return false;
                              if ((a.packageId ?? undefined) === (rawAddOn?.packageId ?? undefined)) return true;
                              if (!rawPkgName || !a.packageId) return false;
                              const revPkgName = revisionPreview.quote.packages?.find((p) => p.id === a.packageId)?.name?.trim().toLowerCase();
                              return revPkgName === rawPkgName;
                            })?.selected ?? addon.selected)
                          : addon.selected;
                      return (
                      <div key={addon.id}>
                      <label
                        className="flex items-start justify-between gap-3 rounded-lg border border-[#F0EAE0] p-2.5 cursor-pointer hover:bg-[#FAF8F4]"
                      >
                        <div className="flex items-start gap-2">
                          <input
                            type="checkbox"
                            checked={effectiveSelected}
                            onChange={() =>
                              updateQuote((q) => ({
                                ...q,
                                addOns: q.addOns.map((a) =>
                                  a.id === addon.id
                                    ? { ...a, selected: !effectiveSelected, selectionConfirmed: true }
                                    : a
                                ),
                              }))
                            }
                            className="mt-0.5 accent-[#486755]"
                          />
                          <div>
                            <div className="text-xs font-medium text-[#22201D]">
                              {addon.label}
                            </div>
                            <div className="text-[11px] text-[#6B655C]">
                              {addon.description}
                            </div>
                          </div>
                        </div>
                        <span className="font-num text-xs font-semibold text-[#4C3B70] whitespace-nowrap">
                          +{formatShortCad(addon.impactWithTax)}
                        </span>
                      </label>
                      {rawAddOn && <GuestTierFields item={rawAddOn} onChange={(patch) => updateQuote((q) => ({
                        ...q, addOns: q.addOns.map((a) => a.id === addon.id ? { ...a, ...patch } : a),
                      }))} />}
                      {rawAddOn && rawAddOn.pricingModel === 'percentage' && effectiveSelected && (
                        <div className="mt-2 pl-6">
                          {renderPercentageBasisControls(rawAddOn, (patch) =>
                            updateQuote((q) => ({
                              ...q,
                              addOns: q.addOns.map((a) =>
                                a.id === addon.id ? { ...a, ...patch } : a
                              ),
                            }))
                          )}
                        </div>
                      )}
                      </div>
                      );
                    })}
                  </div>
                )}

                {/* 4. WHAT'S INCLUDED & DELIVERY TERMS */}
                {(getEffectiveQuoteInclusions(draftQuote).length > 0 ||
                  getEffectiveQuoteDeliveryTerms(draftQuote).length > 0 ||
                  draftQuote.serviceDurationHours ||
                  showLineItemEditor ||
                  (draftQuote.exclusions && draftQuote.exclusions.length > 0) ||
                  (draftQuote.restrictions && draftQuote.restrictions.length > 0)) && (
                  <div className="rounded-2xl bg-white border border-[#E5DED2] p-4 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <h4 className="text-xs font-semibold text-[#22201D]">
                        What’s included{calc.selectedPackageName ? ` · ${calc.selectedPackageName}` : ''}
                      </h4>
                      {draftQuote.serviceDurationHours && (
                        <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-[#DFEFE4] text-[#234733]">
                          {draftQuote.serviceDurationHours} hours coverage
                        </span>
                      )}
                    </div>
                    {getEffectiveQuoteInclusions(draftQuote).length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {getEffectiveQuoteInclusions(draftQuote).map((inc, idx) => (
                          <span
                            key={idx}
                            className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-lg bg-[#FAF8F4] border border-[#E5DED2] text-[#22201D]"
                          >
                            {inc}
                            {showLineItemEditor && (
                              <button
                                type="button"
                                onClick={() =>
                                  updateQuote((q) => ({
                                    ...q,
                                    inclusions: q.inclusions.filter((item) => item !== inc),
                                    packages: q.packages?.map((p) =>
                                      p.id === q.selectedPackageId
                                        ? { ...p, inclusions: p.inclusions.filter((item) => item !== inc) }
                                        : p
                                    ),
                                  }))
                                }
                                className="text-[#6B655C] hover:text-[#991B1B] cursor-pointer"
                                aria-label={`Remove inclusion ${inc}`}
                              >
                                <X className="w-3 h-3" />
                              </button>
                            )}
                          </span>
                        ))}
                      </div>
                    )}
                    {showLineItemEditor && (
                      <div className="flex items-center gap-2 pt-1">
                        <input
                          type="text"
                          value={newInclusionText}
                          onChange={(e) => setNewInclusionText(e.target.value)}
                          placeholder="Add package inclusion..."
                          className="flex-1 rounded-lg border border-[#E5DED2] px-2.5 py-1.5 text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const val = newInclusionText.trim();
                            if (!val) return;
                            updateQuote((q) => ({
                              ...q,
                              inclusions: [...q.inclusions, val],
                            }));
                            setNewInclusionText('');
                          }}
                          className="px-2.5 py-1.5 text-xs font-medium rounded-lg bg-[#FAF8F4] border border-[#E5DED2] hover:bg-[#F3EFE8] cursor-pointer"
                        >
                          Add
                        </button>
                      </div>
                    )}
                    {(getEffectiveQuoteDeliveryTerms(draftQuote).length > 0 || showLineItemEditor) && (
                      <div className="pt-1 space-y-1.5">
                        <div className="text-[11px] font-semibold text-[#22201D]">
                          Delivery &amp; turnaround
                        </div>
                        {getEffectiveQuoteDeliveryTerms(draftQuote).length > 0 && (
                          <ul className="list-disc pl-4 text-xs text-[#22201D] space-y-0.5">
                            {getEffectiveQuoteDeliveryTerms(draftQuote).map((term, idx) => (
                              <li key={idx}>{term}</li>
                            ))}
                          </ul>
                        )}
                        {showLineItemEditor && (
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              value={newDeliveryTermText}
                              onChange={(e) => setNewDeliveryTermText(e.target.value)}
                              placeholder="Add delivery term (e.g. Online gallery in 6–8 weeks)..."
                              className="flex-1 rounded-lg border border-[#E5DED2] px-2.5 py-1.5 text-xs"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                const val = newDeliveryTermText.trim();
                                if (!val) return;
                                updateQuote((q) => ({
                                  ...q,
                                  deliveryTerms: [...(q.deliveryTerms ?? []), val],
                                }));
                                setNewDeliveryTermText('');
                              }}
                              className="px-2.5 py-1.5 text-xs font-medium rounded-lg bg-[#FAF8F4] border border-[#E5DED2] hover:bg-[#F3EFE8] cursor-pointer"
                            >
                              Add
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                    {draftQuote.exclusions && draftQuote.exclusions.length > 0 && (
                      <div className="text-[11px] text-[#6B655C]">
                        <strong className="text-[#22201D]">Not included:</strong>{' '}
                        {draftQuote.exclusions.join('; ')}
                      </div>
                    )}
                    {draftQuote.restrictions && draftQuote.restrictions.length > 0 && (
                      <div className="text-[11px] text-[#6B655C]">
                        <strong className="text-[#22201D]">Conditions:</strong>{' '}
                        {draftQuote.restrictions.join('; ')}
                      </div>
                    )}
                  </div>
                )}

                {/* 5. PAYMENT SCHEDULE */}
                <div className="rounded-2xl bg-white border border-[#E5DED2] p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-semibold text-[#22201D]">
                      Payment schedule
                    </h4>
                    <span className="text-[11px] text-[#6B655C]">
                      Deposits default to unpaid until confirmed
                    </span>
                  </div>
                  {showLineItemEditor ? (
                    <textarea
                      rows={2}
                      value={draftQuote.paymentTermsSummary}
                      onChange={(e) =>
                        updateQuote((q) => ({
                          ...q,
                          paymentTermsSummary: e.target.value,
                        }))
                      }
                      className="w-full rounded-lg border border-[#E5DED2] bg-[#FAF8F4] px-2.5 py-1.5 text-xs text-[#22201D]"
                    />
                  ) : (
                    <p className="text-xs text-[#22201D]">
                      {draftQuote.paymentTermsSummary}
                    </p>
                  )}
                  {activeMilestones.length > 0 && (
                      <div className="space-y-1.5 pt-1">
                        {activeMilestones.map((m, idx) => {
                          const normalizedDueDate = normalizeIsoDate(m.dueDate);
                          const hasUnresolvedDate = Boolean(m.dueDate && m.dueDate.trim() && !normalizedDueDate);
                          const deadline = schedulePreview.milestones[idx];
                          const pending = pendingDeadlineEdits[idx];
                          const canApply = pending?.kind === 'exact' ? Boolean(normalizeIsoDate(pending.dueDate))
                            : pending?.kind === 'relative' && Boolean(pending.text.trim());
                          return (
                            <div
                              key={idx}
                              className={`text-xs rounded-lg px-3 py-2 space-y-1.5 ${
                                hasUnresolvedDate
                                  ? 'bg-[#FFFBEB] border border-[#F59E0B]/60'
                                  : 'bg-[#FAF8F4]'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-medium text-[#22201D]">{m.label}</span>
                                <span className={hasUnresolvedDate ? 'font-medium text-[#92400E]' : 'text-[#6B655C]'}>
                                  {m.amount
                                    ? formatShortCad(m.amount)
                                    : m.percent
                                      ? `${m.percent}%`
                                      : ''}
                                  {hasUnresolvedDate
                                    ? ' · Unresolved date: “' + m.dueDate + '”'
                                    : deadline?.hasKnownDate
                                      ? ' · Due ' + deadline.dueDate
                                      : ' · ' + (deadline?.relativeLabel || 'Date TBD')}
                                  {!hasUnresolvedDate && schedulePreview.requiresEventAnchorSelection && deadline?.usesRelativeDeadline &&
                                    ' · Choose the linked event when booking.'
                                  }
                                </span>
                              </div>
                              <div className="flex flex-wrap items-center gap-2 pt-1">
                                <input
                                  type="date"
                                  aria-label={m.label + ' milestone due date'}
                                  value={pending?.kind === 'exact' ? pending.dueDate : pending ? '' : normalizedDueDate ?? ''}
                                  onChange={(e) => setPendingDeadlineEdits((prev) => ({ ...prev, [idx]: { kind: 'exact', dueDate: e.target.value } }))}
                                  className="rounded-lg border border-[#E5DED2] bg-white px-2.5 py-1 text-xs text-[#22201D]"
                                />
                                <input
                                  type="text"
                                  aria-label={m.label + ' milestone relative deadline'}
                                  value={pending?.kind === 'relative' ? pending.text : pending ? '' : m.relativeDeadlineText ?? ''}
                                  placeholder="Or relative / TBD text"
                                  maxLength={4000}
                                  onChange={(e) => setPendingDeadlineEdits((prev) => ({ ...prev, [idx]: { kind: 'relative', text: e.target.value } }))}
                                  className="flex-1 min-w-[140px] rounded-lg border border-[#E5DED2] bg-white px-2.5 py-1 text-xs text-[#22201D]"
                                />
                                {pending && (
                                  <>
                                    <button type="button" disabled={!canApply} onClick={() => updateActiveMilestoneDeadline(idx, pending)}
                                      className="rounded-lg border border-[#E5DED2] bg-white px-2 py-1 font-medium disabled:opacity-50">
                                      Apply deadline
                                    </button>
                                    <button type="button" onClick={() => discardMilestoneDeadlineEdit(idx)} className="underline">
                                      Cancel deadline edit
                                    </button>
                                  </>
                                )}
                                {(pending || m.dueDate || m.relativeDeadlineText || m.relativeDaysBeforeEvent !== undefined) && (
                                  <button type="button" onClick={() => updateActiveMilestoneDeadline(idx, { kind: 'clear' })} className="underline">
                                    Clear date
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                </div>

                {/* 6. VENDOR DETAILS & EVENT ASSIGNMENT (Collapsible) */}
                <div className="rounded-2xl bg-white border border-[#E5DED2] p-4 space-y-3">
                  <button
                    type="button"
                    onClick={() => { collapseGuide(); setShowVendorDetails((prev) => !prev); }}
                    className="w-full flex items-center justify-between text-xs font-semibold text-[#22201D] cursor-pointer"
                  >
                    <span>Vendor details &amp; event assignment</span>
                    {showVendorDetails ? (
                      <ChevronDown className="w-4 h-4 text-[#6B655C]" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-[#6B655C]" />
                    )}
                  </button>

                  {showVendorDetails && (
                    <div className="pt-2 border-t border-[#F0EAE0] space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label htmlFor="review-vendor-name" className="block text-[11px] font-medium text-[#6B655C] mb-1">
                            Vendor name (required to approve)
                          </label>
                          <input
                            id="review-vendor-name"
                            type="text"
                            value={vendorName}
                            onChange={(e) => setVendorName(e.target.value)}
                            placeholder="Enter vendor name"
                            className="w-full rounded-lg border border-[#E5DED2] px-3 py-1.5 text-xs font-medium text-[#22201D]"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-[#6B655C] mb-1">
                            Category
                          </label>
                          <select
                            value={vendorCategory}
                            disabled={bookedRevision}
                            onChange={(e) =>
                              setVendorCategory(e.target.value as VendorCategory)
                            }
                            className="w-full rounded-lg border border-[#E5DED2] px-3 py-1.5 text-xs text-[#22201D]"
                          >
                            {(Object.keys(CATEGORY_META) as VendorCategory[]).map((cat) => (
                              <option key={cat} value={cat}>
                                {CATEGORY_META[cat].label}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      {!onCompleteForOnboarding && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-[11px] font-medium text-[#6B655C] mb-1">
                              Vendor location (leave blank if unstated)
                            </label>
                            <input
                              type="text"
                              value={vendorLocation}
                              onChange={(e) => setVendorLocation(e.target.value)}
                              placeholder="Not stated in quote"
                              className="w-full rounded-lg border border-[#E5DED2] px-3 py-1.5 text-xs text-[#22201D]"
                            />
                          </div>
                          <div>
                            <label htmlFor="quote-vendor-link" className="block text-[11px] font-medium text-[#6B655C] mb-1">
                              {revisionDraft?.mode === 'manual' ? 'Linked vendor' : 'Save as new or link to existing vendor'}
                            </label>
                            <select
                              id="quote-vendor-link"
                              value={linkedVendorId ?? ''}
                              disabled={revisionDraft?.mode === 'manual'}
                              onChange={(e) => handleVendorLinkChange(e.target.value || null)}
                              className="w-full rounded-lg border border-[#E5DED2] px-3 py-1.5 text-xs text-[#22201D]"
                            >
                              <option value="">Create as new vendor</option>
                              {activeWorkspace.vendors.filter((v) => !v.archived).map((v) => (
                                <option
                                  key={v.id}
                                  value={v.id}
                                  disabled={Boolean((isPilot || draftQuote.manualEntry) && v.draftQuote && v.draftQuote.id !== draftQuote.id)}
                                >
                                  Update {v.name} ({v.status})
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      )}

                      {activeWorkspace.events.length > 0 && !onCompleteForOnboarding && (
                        <fieldset id={`${reviewGuideId}-events`}>
                          <legend className="text-[11px] font-medium text-[#6B655C] mb-1.5">
                            Associated events (at least one required to approve)
                          </legend>
                          <div className="flex flex-wrap gap-1.5">
                            {activeWorkspace.events.map((evt) => {
                              const checked = selectedEventIds.includes(evt.id);
                              return (
                                <button
                                  key={evt.id}
                                  type="button"
                                  disabled={bookedRevision}
                                  aria-pressed={checked}
                                  onClick={() =>
                                    setSelectedEventIds((prev) =>
                                      checked
                                        ? prev.filter((id) => id !== evt.id)
                                        : [...prev, evt.id]
                                    )
                                  }
                                  className={`px-2.5 py-1 text-xs rounded-lg border cursor-pointer ${
                                    checked
                                      ? 'bg-[#E7F1EA] border-[#486755] text-[#2D4F3C] font-medium'
                                      : 'bg-[#FAF8F4] border-[#E5DED2] text-[#6B655C]'
                                  }`}
                                >
                                  {evt.name}
                                </button>
                              );
                            })}
                          </div>
                        </fieldset>
                      )}
                    </div>
                  )}
                </div>
                </div>
              </div>
            </div>

            {/* Bottom Review Action Footer */}
            {saveError && (
              <p role="alert" className="px-5 py-2 text-xs text-[#991B1B] bg-[#FEE2E2]">
                {isPilot
                  ? 'This quote has not been confirmed saved. Your edits are still open for review.'
                  : 'Browser storage could not save this quote and its source. Keep this review open and try again after freeing up storage.'}
              </p>
            )}
            <div className="px-5 py-3.5 bg-white border-t border-[#E5DED2] flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
              <div className="text-xs text-[#6B655C]">
                {hasPendingDeadlineEdit
                  ? 'Apply, clear or cancel your pending deadline edits before saving.'
                  : revisionDraft
                  ? canApproveWithVendor
                    ? 'Approving updates the active quote and preserves its revision history.'
                    : 'Resolve the revision for approval or save your review as a draft.'
                  : canApproveWithVendor
                    ? 'Approving adds this quote to your projected budget. Booking is confirmed separately.'
                    : 'Resolve the items under “Needs your attention” to approve, or save as a Draft.'}
              </div>
              <div className="flex items-center gap-2.5 justify-end shrink-0">
                <button
                  type="button"
                  disabled={hasPendingDeadlineEdit}
                  onClick={() => handleSave(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl border border-[#D7CBEB] bg-[#EFEAF8] text-[#4C3B70] hover:bg-[#E5DCF4] whitespace-nowrap cursor-pointer disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5" />
                  {revisionDraft ? 'Save revision draft' : 'Save as Draft'}
                </button>
                <button
                  type="button"
                  disabled={!canApproveWithVendor}
                  onClick={() => handleSave(false)}
                  className={`inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold rounded-xl whitespace-nowrap ${
                    canApproveWithVendor
                      ? 'bg-[#486755] text-white hover:bg-[#395344] cursor-pointer'
                      : 'bg-[#E5DED2] text-[#9A9388] cursor-not-allowed'
                  }`}
                >
                  <Check className="w-3.5 h-3.5" />
                  {revisionDraft ? 'Approve revision' : 'Approve Quote'}
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {reviewAttachment &&
        reviewAttachment.mimeType.startsWith('image/') &&
        !sourceImageError && (
          <ImageLightboxModal
            isOpen={lightboxOpen}
            onClose={() => setLightboxOpen(false)}
            imageUrl={reviewAttachment.url}
            fileName={reviewAttachment.fileName}
          />
        )}
    </div>
  );
}
