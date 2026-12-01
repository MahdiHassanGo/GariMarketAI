const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PHONE_RE = /(?:\+?\d{1,3}[\s-]?)?(?:\(?\d{3,5}\)?[\s-]?)?\d{3,4}[\s-]?\d{4,6}\b/g;
const SECRET_RE = /\b(?:sk-[a-zA-Z0-9_-]{12,}|tvly-[a-zA-Z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._-]{12,})\b/gi;

export function redactPiiAndSecrets(text: string): string {
  return text
    .replace(EMAIL_RE, '[REDACTED_EMAIL]')
    .replace(SECRET_RE, '[REDACTED_SECRET]')
    .replace(PHONE_RE, (match) => (match.replace(/\D/g, '').length >= 9 ? '[REDACTED_PHONE]' : match));
}
