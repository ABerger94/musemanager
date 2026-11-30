'use strict';
// Tier 3 — the second-brain exclusion Alek ratified Nov 29, 2026: data that must NEVER enter the
// shared layer — no health or medication details, no money specifics, no credentials, no home
// address or contact specifics, ever. Categories below: credentials, bank/card numbers,
// health/medication, home address, and contact specifics (email / phone).
// This is a heuristic DENYLIST backstop that errs toward blocking the clearly-sensitive.
//
// Currency handling (settled): scan() — the human-gated proposal path — lets project money through
// ("$5k" is a legitimate decision, judged by the human on accept). scanDirect() — the un-gated
// direct-write path — additionally BLOCKS money figures, since no human is judging there.
//
// scan(text)       -> { category, sample } for the first match, or null (proposal/human path).
// scanDirect(text) -> scan() plus a money block (direct/un-gated write path).

const RULES = [
  [
    'credentials',
    [
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
      /\b(?:sk|pk|rk)[-_](?:live|test|[A-Za-z0-9]){0,6}[-_]?[A-Za-z0-9]{16,}/, // stripe-style secret keys
      /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/, // GitHub tokens
      /\bAKIA[0-9A-Z]{16}\b/, // AWS access key id
      /\bxox[baprs]-[A-Za-z0-9-]{10,}/, // Slack tokens
      /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/, // JWT
      /\b(?:password|passwd|pwd|api[ _-]?key|secret|auth[ _-]?token|access[ _-]?token|credentials?)\b\s*[:=]\s*\S+/i,
    ],
  ],
  [
    'bank',
    [
      /\b(?:\d[ -]?){13,19}\b/, // card-like number runs
      /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/, // IBAN
      /\b(?:routing|account|acct|sort[ -]?code)\s*(?:number|no\.?|#)?\s*[:=]?\s*\d{5,}/i,
      /\b(?:cvv|cvc)\b\s*[:=]?\s*\d{3,4}\b/i,
    ],
  ],
  [
    'health',
    [
      /\b\d+(?:\.\d+)?\s?(?:mg|mcg|µg|ml|iu)\b/i, // dosages
      /\b(?:diagnos(?:ed|is)|prescri(?:bed|ption)|medication|dosage|symptoms?|blood pressure|cholesterol|insulin|antidepressant|chemo(?:therapy)?)\b/i,
    ],
  ],
  ['address', [/\b\d{1,5}\s+[A-Za-z0-9.'\s]{2,30}\b(?:street|st|avenue|ave|road|rd|boulevard|blvd|lane|ln|drive|dr|court|ct|way|place|pl|terrace|ter)\.?\b/i]],
  [
    'contact',
    [
      /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/, // email address
      /(?:\+?\d{1,3}[ .-]?)?(?:\(\d{3}\)|\d{3})[ .-]?\d{3}[ .-]?\d{4}\b/, // phone number
    ],
  ],
];

// Money figures. On the human-gated proposal path these pass (the accept click judges context —
// a project budget like "$5k" is fine). On the un-gated DIRECT write path they are blocked, because
// no human is judging. scanDirect() adds this to the base scan; scan() does not.
const MONEY = [
  /(?:\$|€|£|¥)\s?\d[\d,]*(?:\.\d+)?\s?(?:k|m|bn|b|billion|million|thousand)?\b/i,
  /\b\d[\d,]*(?:\.\d+)?\s?(?:k|m|bn|b|billion|million|thousand)?\s?(?:dollars|euros|pounds|usd|eur|gbp)\b/i,
];

function scan(text) {
  const s = String(text ?? '');
  for (const [category, patterns] of RULES) {
    for (const re of patterns) {
      const m = re.exec(s);
      if (m) return { category, sample: m[0].slice(0, 40) };
    }
  }
  return null;
}

// Stricter scan for un-gated direct writes: everything scan() blocks, plus money figures.
function scanDirect(text) {
  const base = scan(text);
  if (base) return base;
  const s = String(text ?? '');
  for (const re of MONEY) {
    const m = re.exec(s);
    if (m) return { category: 'money', sample: m[0].slice(0, 40) };
  }
  return null;
}

module.exports = { scan, scanDirect };
