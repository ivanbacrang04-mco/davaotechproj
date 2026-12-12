export interface GmailValidationResult {
  valid: boolean;
  email: string;
  reason?: string;
}

const DISPOSABLE_OR_NON_GMAIL_HINTS: Record<string, string> = {
  'gmal.com': 'Did you mean @gmail.com? Check your spelling.',
  'gmial.com': 'Did you mean @gmail.com? Check your spelling.',
  'gmaill.com': 'Did you mean @gmail.com? Check your spelling.',
  'gnail.com': 'Did you mean @gmail.com? Check your spelling.',
  'gmail.com.ph': 'Only official @gmail.com accounts are allowed (not @gmail.com.ph).',
  'googlemail.com': 'Please use your standard @gmail.com address.',
};

const BLOCKED_FAKE_PREFIXES = new Set([
  'test',
  'testing',
  'tester',
  'fake',
  'sample',
  'example',
  'dummy',
  'admin',
  'administrator',
  'superadmin',
  'staff',
  'user',
  'demo',
  'asdf',
  'asdfg',
  'asdfgh',
  'qwerty',
  'abcdef',
  'noreply',
  'no-reply',
  'nobody',
  'null',
  'none',
  'unknown',
  'invalid',
  'temp',
  'tempmail',
  'throwaway',
  'changeme',
  'placeholder',
]);

export function validateRealGmailAddress(rawEmail: unknown): GmailValidationResult {
  const email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';
  if (!email) {
    return {
      valid: false,
      email: '',
      reason: 'Gmail address is required. Enter an active @gmail.com account.',
    };
  }

  if (/\s/.test(email) || !email.includes('@')) {
    return {
      valid: false,
      email,
      reason: 'Invalid email format. Please enter a real @gmail.com address.',
    };
  }

  const parts = email.split('@');
  if (parts.length !== 2) {
    return {
      valid: false,
      email,
      reason: 'Invalid email address format.',
    };
  }

  const [localPart, domain] = parts;
  if (domain in DISPOSABLE_OR_NON_GMAIL_HINTS) {
    return {
      valid: false,
      email,
      reason: DISPOSABLE_OR_NON_GMAIL_HINTS[domain],
    };
  }

  if (domain !== 'gmail.com') {
    return {
      valid: false,
      email,
      reason: `Only real @gmail.com accounts are accepted for Admin and Staff accounts (got "@${domain}").`,
    };
  }

  if (localPart.startsWith('.') || localPart.endsWith('.') || localPart.includes('..')) {
    return {
      valid: false,
      email,
      reason: 'Invalid Gmail username: dots cannot appear at the start, end, or consecutively.',
    };
  }

  if (!/^[a-z0-9.]+$/.test(localPart)) {
    return {
      valid: false,
      email,
      reason: 'Real Gmail usernames only allow letters (a-z), numbers (0-9), and dots (.).',
    };
  }

  const canonical = localPart.replace(/\./g, '');
  if (canonical.length < 6 || localPart.length > 30) {
    return {
      valid: false,
      email,
      reason:
        'Invalid Gmail account: Google requires Gmail usernames to be 6 to 30 characters long.',
    };
  }

  if (!/[a-z]/.test(canonical)) {
    return {
      valid: false,
      email,
      reason: 'Invalid Gmail account: Google usernames must contain at least one letter (a-z).',
    };
  }

  if (/^(.)\1{4,}$/.test(canonical) || /^(123456|1234567|12345678|654321)/.test(canonical)) {
    return {
      valid: false,
      email,
      reason: 'Dummy or placeholder Gmail patterns are not allowed. Use a real personal Gmail account.',
    };
  }

  const strippedDigits = canonical.replace(/\d+$/g, '');
  if (BLOCKED_FAKE_PREFIXES.has(canonical) || BLOCKED_FAKE_PREFIXES.has(strippedDigits)) {
    return {
      valid: false,
      email,
      reason:
        'Placeholder/test Gmail addresses (like test, fake, admin, staff, demo) are blocked. Connect a real Gmail account.',
    };
  }

  return { valid: true, email };
}
