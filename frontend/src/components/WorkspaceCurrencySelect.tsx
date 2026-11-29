import type { WeddingWorkspace } from '../types/vowly';

type Currency = WeddingWorkspace['currency'];

export function WorkspaceCurrencySelect({ id, value, onChange, className }: {
  id?: string;
  value: Currency;
  onChange: (currency: Currency) => void;
  className: string;
}) {
  return (
    <select id={id} value={value} onChange={(event) => onChange(event.target.value === 'USD' ? 'USD' : 'CAD')} className={className}>
      <option value="CAD">CAD (Canadian dollar)</option>
      <option value="USD">USD (US dollar)</option>
    </select>
  );
}
