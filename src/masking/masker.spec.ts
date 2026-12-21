import { describe, expect, it } from 'vitest';
import { detect, ENTITIES, validIban } from './detectors.js';
import { Masker } from './masker.js';

const all = new Masker(ENTITIES);

describe('detect', () => {
  const found = (text: string) =>
    detect(text, ENTITIES).map((s) => [s.entity, s.value]);

  it('finds email addresses', () => {
    expect(found('Write to jane.doe+billing@example.co.uk today')).toEqual([
      ['email', 'jane.doe+billing@example.co.uk'],
    ]);
  });

  it.each([
    '+49 30 1234567',
    '+1 (415) 555-0100',
    '+33 6 12 34 56 78',
    '030 1234 5678',
  ])('finds the phone number %s', (phone) => {
    expect(found(`Call me on ${phone}.`)).toEqual([['phone', phone]]);
  });

  it('leaves order numbers, dates and amounts alone', () => {
    expect(found('Order 123456789 of 2026-12-21 came to 1,234.56 EUR')).toEqual(
      [],
    );
  });

  it('finds IBANs, grouped or not, and only valid ones', () => {
    expect(found('Pay to DE89 3704 0044 0532 0130 00 please')).toEqual([
      ['iban', 'DE89 3704 0044 0532 0130 00'],
    ]);
    expect(found('IBAN GB82WEST12345698765432')).toEqual([
      ['iban', 'GB82WEST12345698765432'],
    ]);
    // Same shape, wrong check digits: a product code, not an IBAN.
    const productCode = found('Part DE00 3704 0044 0532 0130 00');
    expect(productCode.filter(([entity]) => entity === 'iban')).toEqual([]);
    // A known limit: its digit groups look like a national phone number,
    // so the phone pattern still masks part of it. Over-masking a product
    // code costs a little answer quality; under-masking a phone number
    // leaks it. The detectors err on the first side.
    expect(productCode).toEqual([['phone', '0044 0532 0130 00']]);
  });

  it('finds names after a salutation, a title or an introduction', () => {
    expect(found('Dear Anna Schmidt, thanks for writing.')).toEqual([
      ['person', 'Anna Schmidt'],
    ]);
    expect(found('Hi Tom, my name is Lea Martin.')).toEqual([
      ['person', 'Tom'],
      ['person', 'Lea Martin'],
    ]);
    expect(found('Frau Müller called about Herr Özdemir.')).toEqual([
      ['person', 'Müller'],
      ['person', 'Özdemir'],
    ]);
  });

  it('does not guess at capitalized words without a cue (a known limit)', () => {
    expect(found('Anna Schmidt flew to Paris.')).toEqual([]);
  });
});

describe('validIban', () => {
  it('checks the mod-97 checksum', () => {
    expect(validIban('DE89370400440532013000')).toBe(true);
    expect(validIban('DE89370400440532013001')).toBe(false);
    expect(validIban('FR1420041010050500013M02606')).toBe(true);
  });
});

describe('Masker', () => {
  it('replaces personal data with numbered placeholders, and restores them', () => {
    const masker = new Masker(ENTITIES);
    const masked = masker.mask(
      'Dear Anna Schmidt, we will email anna@example.com or call +49 30 1234567.',
    );
    expect(masked).toBe(
      'Dear [PERSON_1], we will email [EMAIL_1] or call [PHONE_1].',
    );
    expect(masker.restore('Sent to [EMAIL_1], [PERSON_1] informed.')).toBe(
      'Sent to anna@example.com, Anna Schmidt informed.',
    );
    expect(masker.count).toBe(3);
  });

  it('gives the same value the same placeholder across messages', () => {
    const masker = new Masker(['email']);
    expect(masker.mask('From a@x.io')).toBe('From [EMAIL_1]');
    expect(masker.mask('To b@x.io, cc a@x.io')).toBe(
      'To [EMAIL_2], cc [EMAIL_1]',
    );
  });

  it('restores placeholders whose case the model changed', () => {
    const masker = new Masker(['email']);
    masker.mask('a@x.io');
    expect(masker.restore('Reply to [Email_1]')).toBe('Reply to a@x.io');
  });

  it('leaves placeholders it did not create alone', () => {
    expect(all.restore('see [EMAIL_9]')).toBe('see [EMAIL_9]');
  });

  it('masks only the entities it was asked to', () => {
    expect(new Masker(['email']).mask('a@x.io, +49 30 1234567')).toBe(
      '[EMAIL_1], +49 30 1234567',
    );
    expect(new Masker([]).mask('a@x.io')).toBe('a@x.io');
  });
});

describe('StreamRestorer', () => {
  const setup = () => {
    const masker = new Masker(['email', 'person']);
    masker.mask('Hi Lea, lea@example.com');
    return masker.streamRestorer();
  };

  it('restores a placeholder split across chunks', () => {
    const r = setup();
    const out = [
      'Hello [PERS',
      'ON_',
      '1], your ',
      'address is [EMAIL',
      '_1].',
    ].map((p) => r.push(p));
    expect(out.join('') + r.flush()).toBe(
      'Hello Lea, your address is lea@example.com.',
    );
    // Nothing that might be a placeholder leaks out half-restored.
    expect(out[0]).toBe('Hello ');
  });

  it('releases a bracket that turns out not to be a placeholder', () => {
    const r = setup();
    expect(r.push('Options [a')).toBe('Options ');
    expect(r.push('] and [b]')).toBe('[a] and [b]');
  });

  it('flushes what it held back at the end', () => {
    const r = setup();
    expect(r.push('Cost [')).toBe('Cost ');
    expect(r.flush()).toBe('[');
  });
});
