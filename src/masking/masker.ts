import { detect, type Entity } from './detectors.js';

/**
 * Reversible masking for one request.
 *
 * Before the request leaves, every email, phone number, IBAN and name is
 * replaced with a placeholder: `[EMAIL_1]`, `[PERSON_2]`. The same value
 * always gets the same placeholder, across all messages of the request, so
 * the model can still tell that "the customer" in message 1 and message 5
 * are the same person. The mapping stays in the gateway's memory for the
 * length of the request and is never stored or sent anywhere.
 *
 * When the answer comes back, placeholders are swapped back for the
 * original values, so the app sees real names and the provider never did.
 */
export class Masker {
  private readonly toPlaceholder = new Map<string, string>();
  private readonly toValue = new Map<string, string>();
  private readonly counters = new Map<Entity, number>();

  constructor(private readonly entities: readonly Entity[]) {}

  /** How many distinct values were masked. */
  get count(): number {
    return this.toValue.size;
  }

  get active(): boolean {
    return this.entities.length > 0;
  }

  mask(text: string): string {
    if (!this.active) return text;
    const spans = detect(text, this.entities);
    let out = '';
    let cursor = 0;
    for (const span of spans) {
      out +=
        text.slice(cursor, span.start) +
        this.placeholderFor(span.entity, span.value);
      cursor = span.end;
    }
    return out + text.slice(cursor);
  }

  /**
   * Puts the original values back. Models sometimes change a placeholder's
   * case ("[Email_1]"), so the match ignores case.
   */
  restore(text: string): string {
    if (this.toValue.size === 0) return text;
    return text.replace(
      PLACEHOLDER,
      (match) => this.toValue.get(match.toUpperCase()) ?? match,
    );
  }

  /** A restorer for a streamed answer, where a placeholder can arrive in pieces. */
  streamRestorer(): StreamRestorer {
    return new StreamRestorer(this);
  }

  private placeholderFor(entity: Entity, value: string): string {
    const key = `${entity}:${value}`;
    const existing = this.toPlaceholder.get(key);
    if (existing) return existing;
    const n = (this.counters.get(entity) ?? 0) + 1;
    this.counters.set(entity, n);
    const placeholder = `[${entity.toUpperCase()}_${n}]`;
    this.toPlaceholder.set(key, placeholder);
    this.toValue.set(placeholder, value);
    return placeholder;
  }
}

const PLACEHOLDER = /\[(?:EMAIL|PHONE|IBAN|PERSON)_\d+\]/gi;
/** Longest placeholder we hold back for: "[PERSON_99999]" with room to spare. */
const MAX_PLACEHOLDER_LENGTH = 16;

/**
 * Streams arrive in arbitrary pieces: "[PERS", "ON_1] said". Restoring each
 * piece on its own would miss that placeholder. The restorer holds back a
 * tail that could still be the start of a placeholder and releases it when
 * the next piece shows it is one (restored) or isn't (passed through).
 */
export class StreamRestorer {
  private pending = '';

  constructor(private readonly masker: Masker) {}

  push(piece: string): string {
    const text = this.pending + piece;
    const open = text.lastIndexOf('[');
    const mightBePlaceholder =
      open !== -1 &&
      !text.includes(']', open) &&
      text.length - open < MAX_PLACEHOLDER_LENGTH &&
      /^\[[A-Za-z]*_?\d*$/.test(text.slice(open));
    if (mightBePlaceholder) {
      this.pending = text.slice(open);
      return this.masker.restore(text.slice(0, open));
    }
    this.pending = '';
    return this.masker.restore(text);
  }

  /** Whatever was held back, at the end of the stream. */
  flush(): string {
    const rest = this.masker.restore(this.pending);
    this.pending = '';
    return rest;
  }
}
