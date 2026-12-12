const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });

export function getCountryName(cf?: unknown): string {
  const raw =
    cf && typeof cf === 'object' && 'country' in cf
      ? (cf as { country?: unknown }).country
      : undefined;
  const code = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (!code || code === 'XX' || code === 'T1') {
    return 'Unknown';
  }
  try {
    return regionNames.of(code) || 'Unknown';
  } catch {
    return 'Unknown';
  }
}
