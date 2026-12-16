/**
 * Normalizes mobile phone numbers to E.164 format (+[country][number]).
 * Rejects numbers outside ITU-T E.164 bounds (8-15 digits).
 */
export function normalizePhoneNumber(
  raw: string,
  defaultCountryCode = '+1'
): { valid: boolean; normalized: string; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, normalized: '', error: 'Mobile number is required.' };
  }

  // Strip common formatting characters: spaces, hyphens, parentheses, dots
  let cleaned = trimmed.replace(/[\s\-().]/g, '');

  // Convert international prefix 00 to +
  if (cleaned.startsWith('00')) {
    cleaned = `+${cleaned.slice(2)}`;
  }

  // If no leading +, prepend defaultCountryCode when it looks like a national number
  if (!cleaned.startsWith('+')) {
    if (!/^\d+$/.test(cleaned)) {
      return {
        valid: false,
        normalized: trimmed,
        error: 'Mobile number contains invalid characters.',
      };
    }
    const ccDigits = defaultCountryCode.replace(/[^\d]/g, '');
    if (cleaned.length === 10 && ccDigits) {
      cleaned = `+${ccDigits}${cleaned}`;
    } else if (cleaned.length >= 11 && cleaned.length <= 15) {
      cleaned = `+${cleaned}`;
    } else {
      return {
        valid: false,
        normalized: trimmed,
        error: 'Include a valid country code (E.164 format, e.g. +12025550101).',
      };
    }
  }

  if (!/^\+[1-9]\d{7,14}$/.test(cleaned)) {
    return {
      valid: false,
      normalized: cleaned,
      error: 'Mobile number must be valid E.164 format (+ followed by 8–15 digits).',
    };
  }

  return { valid: true, normalized: cleaned };
}

export function isValidE164(phone: string): boolean {
  return /^\+[1-9]\d{7,14}$/.test(phone);
}
