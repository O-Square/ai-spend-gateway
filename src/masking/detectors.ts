/**
 * Finds personal data in text. Each detector returns the spans it found;
 * the masker replaces them. Patterns catch the common, well-formed cases.
 * They are a second line of defence behind the rules on which data may go
 * to which tool, never the only one.
 */
export const ENTITIES = ['email', 'phone', 'iban', 'person'] as const;
export type Entity = (typeof ENTITIES)[number];

export interface Span {
  entity: Entity;
  start: number;
  end: number;
  value: string;
}

const EMAIL =
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

// An international number (+49 30 1234567, +1 (415) 555-0100) or a national
// one with a leading 0 and separators (030 1234 5678). A bare run of digits
// is left alone: it is far more often an order or invoice number.
const PHONE =
  /(?:\+\d{1,3}[\s.-]?(?:\(\d{1,4}\)[\s.-]?)?\d{1,4}(?:[\s.-]?\d{2,4}){2,4}|\b0\d{2,4}[\s/.-]\d{3,4}(?:[\s.-]?\d{2,4}){1,2})\b/g;

// Two letters, two check digits, then 11 to 30 letters or digits, in groups
// of four or not. Only accepted if the checksum works out (below).
const IBAN = /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,3})?\b/g;

// Names are the hard one: no pattern knows "Paris" the city from "Paris"
// the person. This catches names after a cue word (salutations, titles,
// "my name is"), which is where they show up in support conversations.
// For anything stricter, put a named-entity recognizer in front.
const PERSON =
  /\b(?:(?:Dear|Hi|Hello|Hey|Thanks|Regards|Mr\.?|Mrs\.?|Ms\.?|Dr\.?|Herr|Frau|Madame|Monsieur)\s+|(?:[Mm]y name is|[Ii] am|[Ii]'m|[Nn]ame:)\s+)((?:\p{Lu}[\p{Ll}'-]+)(?:\s+\p{Lu}[\p{Ll}'-]+){0,2})/gu;

export function detect(text: string, entities: readonly Entity[]): Span[] {
  const spans: Span[] = [];
  if (entities.includes('email')) spans.push(...matches(text, EMAIL, 'email'));
  if (entities.includes('iban')) {
    spans.push(
      ...matches(text, IBAN, 'iban').filter((s) => validIban(s.value)),
    );
  }
  if (entities.includes('phone')) spans.push(...matches(text, PHONE, 'phone'));
  if (entities.includes('person')) {
    for (const m of text.matchAll(PERSON)) {
      const name = m[1]!;
      const start = m.index + m[0].length - name.length;
      spans.push({
        entity: 'person',
        start,
        end: start + name.length,
        value: name,
      });
    }
  }
  return withoutOverlaps(spans);
}

/**
 * The IBAN checksum (ISO 13616): move the first four characters to the end,
 * turn letters into numbers (A=10 ... Z=35), and the result mod 97 must be 1.
 * It turns "looks like an IBAN" into "is an IBAN", so product codes that
 * happen to start with two letters and two digits stay unmasked.
 */
export function validIban(raw: string): boolean {
  const iban = raw.replace(/\s+/g, '').toUpperCase();
  if (iban.length < 15 || iban.length > 34) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const digits = /[A-Z]/.test(char) ? String(char.charCodeAt(0) - 55) : char;
    for (const d of digits) remainder = (remainder * 10 + Number(d)) % 97;
  }
  return remainder === 1;
}

function matches(text: string, pattern: RegExp, entity: Entity): Span[] {
  return [...text.matchAll(pattern)].map((m) => ({
    entity,
    start: m.index,
    end: m.index + m[0].length,
    value: m[0],
  }));
}

/** When two detectors claim the same text (an IBAN's digits look like a phone number), the earlier, longer span wins. */
function withoutOverlaps(spans: Span[]): Span[] {
  const sorted = [...spans].sort(
    (a, b) => a.start - b.start || b.end - b.start - (a.end - a.start),
  );
  const kept: Span[] = [];
  for (const span of sorted) {
    const previous = kept.at(-1);
    if (previous && span.start < previous.end) continue;
    kept.push(span);
  }
  return kept;
}
