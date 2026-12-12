const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });

export function getCountryName(cf?: IncomingRequestCfProperties): string {
  const code = typeof cf?.country === 'string' ? cf.country.trim().toUpperCase() : '';
  if (!code || code === 'XX' || code === 'T1') {
    return 'Unknown';
  }
  try {
    return regionNames.of(code) || 'Unknown';
  } catch {
    return 'Unknown';
  }
}
