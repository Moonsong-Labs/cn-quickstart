/** The readable hint of a party ID, the part before `::`. */
export function partyHint(party: string) {
  return party.split('::')[0];
}

/** A Canton Coin amount with its unit, as in `100 CC`. */
export function formatCc(amount: number): string {
  return `${amount.toLocaleString(undefined, { maximumFractionDigits: 10 })} CC`;
}

/** The API's license extension in words. The API rounds it down to whole days, such as `0 days`. */
export function formatExtension(extension: string): string {
  if (extension === '0 days') return 'Less than 1 day';
  return extension === '1 days' ? '1 day' : extension;
}

export function formatDateTime(iso?: string) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    const date = d.toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
    });
    const time = d.toLocaleTimeString(undefined, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    return `${date} ${time}`;
  } catch {
    return d.toString();
  }
}
