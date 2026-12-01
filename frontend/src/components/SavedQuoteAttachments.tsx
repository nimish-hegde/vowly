import { useState } from 'react';
import { getPilotAttachmentUrl, listVendorAttachmentSources, removeSavedQuoteAttachment } from '../services/pilotAttachments';
import { useWorkspace } from '../store/workspaceStore';
import type { PilotQuoteAttachmentRef, Vendor } from '../types/vowly';
import { ImageLightboxModal } from './ImageLightboxModal';

export function SavedQuoteAttachments({ vendor, activeQuoteId }: { vendor: Vendor; activeQuoteId?: string }) {
  const { activeWorkspace, removeQuoteAttachment, pushToast } = useWorkspace();
  const [viewing, setViewing] = useState<PilotQuoteAttachmentRef | null>(null);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sources = listVendorAttachmentSources(vendor, activeQuoteId);
  if (!sources.length) return null;

  const remove = async (quoteId: string, attachmentId: string) => {
    setRemoving(true);
    setError(null);
    try {
      const result = await removeSavedQuoteAttachment({
        workspaceId: activeWorkspace.id, vendorId: vendor.id, quoteId, attachmentId,
        isPilot: true, unlinkQuote: removeQuoteAttachment,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setConfirmation(null);
      pushToast('Original file removed. Quote amounts and commitments are unchanged.');
    } finally {
      setRemoving(false);
    }
  };

  return (
    <details className="rounded-xl border border-[#E5DED2] bg-white p-4 text-xs">
      <summary className="cursor-pointer font-semibold">Original quote files ({sources.length})</summary>
      <ul className="mt-3 space-y-3">
        {sources.map(({ quoteId, label, date, ref }) => (
          <li key={ref.attachmentId} className="rounded-lg border border-[#E5DED2] p-3">
            <p className="font-semibold break-words">{ref.fileName}</p>
            <p className="text-[#6B655C]">{label}{date ? ` · ${date}` : ''}</p>
            <div className="mt-2 flex flex-wrap gap-3">
              {ref.mimeType.startsWith('image/') ? (
                <button type="button" className="underline" onClick={() => setViewing(ref)}>View screenshot</button>
              ) : (
                <a href={getPilotAttachmentUrl(activeWorkspace.id, ref.attachmentId)} download={ref.fileName} className="underline">Download PDF</a>
              )}
              {confirmation !== ref.attachmentId && (
                <button type="button" disabled={removing} className="underline" onClick={() => { setConfirmation(ref.attachmentId); setError(null); }}>
                  Remove original file
                </button>
              )}
            </div>
            {confirmation === ref.attachmentId && (
              <div className="mt-2 space-y-2">
                <p>This deletes the original file wherever it is referenced in this workspace. Quote details and payments stay unchanged.</p>
                {error && <p role="alert">{error}</p>}
                <div className="flex gap-3">
                  <button type="button" disabled={removing} className="font-semibold underline" onClick={() => void remove(quoteId, ref.attachmentId)}>
                    {removing ? 'Removing…' : error ? 'Retry file removal' : 'Confirm file removal'}
                  </button>
                  <button type="button" disabled={removing} onClick={() => setConfirmation(null)}>Cancel</button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
      {viewing && <ImageLightboxModal isOpen onClose={() => setViewing(null)} imageUrl={getPilotAttachmentUrl(activeWorkspace.id, viewing.attachmentId)} fileName={viewing.fileName} />}
    </details>
  );
}
