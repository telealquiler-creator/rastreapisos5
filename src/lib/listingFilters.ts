export interface ListingStatusFlags {
  isFavorite?: boolean;
  isContacted: boolean;
  hasWhatsAppMessage?: boolean;
  isDiscarded: boolean;
  isUnavailable: boolean;
  isRented: boolean;
}

export interface HideStatusFilters {
  onlyFavorites: boolean;
  hideContacted: boolean;
  hideDiscarded: boolean;
  hideUnavailable: boolean;
}

export function shouldShowListingByStatus(
  status: ListingStatusFlags,
  filters: HideStatusFilters
): boolean {
  if (status.isRented) return false;
  if (filters.onlyFavorites && !status.isFavorite) return false;
  if (filters.hideContacted && status.isContacted && !status.hasWhatsAppMessage) {
    return false;
  }
  if (filters.hideDiscarded && status.isDiscarded) return false;
  if (filters.hideUnavailable && status.isUnavailable) return false;
  return true;
}

export function normalizeHideStatusFilters(
  raw: Record<string, unknown>
): HideStatusFilters {
  const legacyShow = raw.showContacted;
  const hideContacted =
    typeof raw.hideContacted === 'boolean'
      ? raw.hideContacted
      : legacyShow === 'no'
      ? true
      : false;

  return {
    onlyFavorites:
      typeof raw.onlyFavorites === 'boolean' ? raw.onlyFavorites : false,
    hideContacted,
    hideDiscarded:
      typeof raw.hideDiscarded === 'boolean' ? raw.hideDiscarded : true,
    hideUnavailable:
      typeof raw.hideUnavailable === 'boolean' ? raw.hideUnavailable : true,
  };
}

export function getOwnerDisplayName(name?: string): string {
  const trimmed = (name || '').trim();
  if (!trimmed || trimmed.toLowerCase() === 'particular') {
    return 'Propietario';
  }
  return trimmed;
}

export function formatRastreaReference(listing: {
  reference: number;
  rastreaReference?: string;
}): string {
  const custom = (listing.rastreaReference || '').trim();
  if (custom) return custom;
  return `RP-${String(listing.reference).padStart(4, '0')}`;
}

export function matchesReferenceQuery(
  listing: { reference: number; rastreaReference?: string },
  rawQuery: string
): boolean {
  const trimmed = rawQuery.trim();
  if (!trimmed) return true;

  const compact = (v: string) => v.toLowerCase().replace(/[\s\-_#]/g, '');
  const qCompact = compact(trimmed);
  const fullRef = formatRastreaReference(listing);
  const refNumStr = String(listing.reference);

  if (compact(fullRef).includes(qCompact)) return true;
  if (refNumStr === trimmed.replace(/\D/g, '') && /^\D*\d+\D*$/.test(trimmed)) {
    return true;
  }
  // Match stripped leading zeros on RP codes like "rp12" vs "RP-0012"
  const qDigits = trimmed.replace(/\D/g, '').replace(/^0+/, '');
  if (qDigits && qDigits === refNumStr && /^rp[\s\-_#]*\d+$/i.test(trimmed)) {
    return true;
  }
  if (refNumStr.includes(qCompact)) return true;

  return false;
}

export function matchesPhoneQuery(
  listing: { phoneFull: string; secondaryPhone?: string },
  rawQuery: string
): boolean {
  const qDigits = rawQuery.replace(/\D/g, '');
  if (!qDigits) return true;

  const normalizedQuery = qDigits.length > 9 ? qDigits.slice(-9) : qDigits;
  const primaryDigits = (listing.phoneFull || '').replace(/\D/g, '').slice(-9);
  const secondaryDigits = (listing.secondaryPhone || '')
    .replace(/\D/g, '')
    .slice(-9);

  if (primaryDigits && primaryDigits.includes(normalizedQuery)) return true;
  if (secondaryDigits && secondaryDigits.includes(normalizedQuery)) return true;

  return false;
}

export function normalizeSafeListingUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  // Support Excel/Sheets HYPERLINK("https://...", "label") formula
  const hyperlinkMatch = trimmed.match(/HYPERLINK\(\s*["'](https?:\/\/[^"']+)["']/i);
  const candidate = hyperlinkMatch
    ? hyperlinkMatch[1]
    : (trimmed.match(/https?:\/\/[^\s"'<>]+/i)?.[0] ?? trimmed);

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export type PriceTone = 'green' | 'blue' | 'orange';

export function calculateAveragePrice(
  items: ReadonlyArray<{ price: number }>
): number | null {
  const valid = items
    .map((item) => item.price)
    .filter((price) => Number.isFinite(price) && price > 0);
  if (valid.length === 0) return null;
  const sum = valid.reduce((acc, price) => acc + price, 0);
  return sum / valid.length;
}

export function getPriceTone(
  price: number,
  averagePrice: number | null
): PriceTone {
  if (averagePrice === null || !Number.isFinite(averagePrice)) {
    return 'blue';
  }
  if (price >= averagePrice + 100) {
    return 'orange';
  }
  if (price < averagePrice) {
    return 'green';
  }
  return 'blue';
}

