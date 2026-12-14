import { describe, expect, it } from 'vitest';
import { UnsupportedDataVersionError } from '../app/errors';
import { utf8Encode } from '../crypto';
import { SETTINGS_ID, parseLocalDate } from '../domain';
import { base64ToBytes, bytesToBase64 } from './base64';
import { BackupFormatError, CorruptBackupError, UnsupportedBackupFormatError } from './errors';
import { PAD_BLOCK_BYTES, padPayload, parseEnvelope, parsePayload } from './format';

const SUPPORTED = 3;

function range(n: number): Uint8Array<ArrayBuffer> {
  return Uint8Array.from({ length: n }, (_, i) => i % 256);
}

describe('base64', () => {
  it('ida y vuelta con 0, 1, 2, 3 y 256 bytes (todos los valores)', () => {
    for (const n of [0, 1, 2, 3, 256]) {
      const bytes = range(n);
      const text = bytesToBase64(bytes);
      expect(text.length % 4).toBe(0);
      expect(base64ToBytes(text)).toStrictEqual(bytes);
    }
    expect(bytesToBase64(range(3))).toBe('AAEC');
  });

  it('ida y vuelta con un buffer grande (de a pedazos, sin pasar el límite de argumentos)', () => {
    const bytes = Uint8Array.from({ length: 600 * 1024 }, (_, i) => (i * 31 + 7) % 256);
    expect(base64ToBytes(bytesToBase64(bytes))).toStrictEqual(bytes);
  });

  it('el decodificador es estricto', () => {
    const bad = [
      'AAEC ', // espacio
      'AA EC',
      'AAEC\n',
      'AA\nEC',
      'AAE-', // fuera del alfabeto (base64url)
      'AAE_',
      'AAE*',
      'AAE', // largo no múltiplo de 4
      'AAECA',
      'A===', // relleno mal puesto
      '====',
      'A=BC',
      'AB=C',
      '=ABC',
      'AB==AAEC',
      'AQ=',
      'AR==', // bits sobrantes en 1: no canónico
    ];
    for (const text of bad) {
      expect(() => base64ToBytes(text), text).toThrow(TypeError);
    }
    expect(base64ToBytes('AQ==')).toStrictEqual(Uint8Array.of(1));
  });
});

const b64 = (n: number): string => bytesToBase64(range(n));

/** Copia sin una clave (para armar casos con una clave de menos). */
function omit(value: object, name: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== name));
}

function validEnvelope(): Record<string, unknown> {
  return {
    format: 'billetera-backup',
    formatVersion: 1,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: 600_000, salt: b64(16) },
    verifier: { iv: b64(12), ciphertext: b64(51) },
    payload: { iv: b64(12), ciphertext: b64(16_400) },
  };
}

function withKdf(patch: Record<string, unknown>): string {
  const envelope = validEnvelope();
  return JSON.stringify({ ...envelope, kdf: { ...(envelope['kdf'] as object), ...patch } });
}

function expectMalformed(text: string): void {
  let caught: unknown;
  try {
    parseEnvelope(text);
  } catch (error) {
    caught = error;
  }
  expect(caught, text.slice(0, 80)).toBeInstanceOf(BackupFormatError);
  if (caught instanceof BackupFormatError) expect(caught.reason).toBe('malformed');
}

describe('parseEnvelope', () => {
  it('acepta un sobre válido y decodifica los bytes', () => {
    const envelope = parseEnvelope(JSON.stringify(validEnvelope()));
    expect(envelope.kdf.iterations).toBe(600_000);
    expect(envelope.kdf.salt).toStrictEqual(range(16));
    expect(envelope.payload.ciphertext).toHaveLength(16_400);
  });

  it('texto vacío, JSON roto o cortado', () => {
    const full = JSON.stringify(validEnvelope());
    for (const text of ['', '{', full.slice(0, full.length / 2), full.slice(0, -1)]) {
      expectMalformed(text);
    }
  });

  it('JSON válido que no es un backup', () => {
    for (const value of [[], {}, null, 'billetera-backup', { ...validEnvelope(), format: 'otra-cosa' }]) {
      expectMalformed(JSON.stringify(value));
    }
  });

  it('una clave de más o de menos en el sobre o en kdf', () => {
    const envelope = validEnvelope();
    expectMalformed(JSON.stringify({ ...envelope, extra: 1 }));
    expectMalformed(JSON.stringify(omit(envelope, 'payload')));
    expectMalformed(withKdf({ extra: 1 }));
    expectMalformed(JSON.stringify({ ...envelope, kdf: omit(envelope['kdf'] as object, 'salt') }));
    expectMalformed(JSON.stringify({ ...envelope, payload: { iv: b64(12), ciphertext: b64(16), tag: '' } }));
  });

  it('formatVersion 3 → UnsupportedBackupFormatError, aunque el resto cambie', () => {
    expect(() => parseEnvelope(JSON.stringify({ ...validEnvelope(), formatVersion: 3 }))).toThrow(
      UnsupportedBackupFormatError,
    );
    expect(() => parseEnvelope(JSON.stringify({ format: 'billetera-backup', formatVersion: 3, otro: true }))).toThrow(
      UnsupportedBackupFormatError,
    );
  });

  it('formatVersion 0, "1" o 1,5 → malformed', () => {
    for (const formatVersion of [0, '1', 1.5, -1, null]) {
      expectMalformed(JSON.stringify({ ...validEnvelope(), formatVersion }));
    }
  });

  it('iterations fuera de rango o no enteras; name o hash distintos', () => {
    for (const iterations of [599_999, 10_000_001, 1.5, '600000']) {
      expectMalformed(withKdf({ iterations }));
    }
    expect(parseEnvelope(withKdf({ iterations: 10_000_000 })).kdf.iterations).toBe(10_000_000);
    expectMalformed(withKdf({ name: 'scrypt' }));
    expectMalformed(withKdf({ hash: 'SHA-1' }));
  });

  it('salt de 15 bytes o de más de 64, o base64 inválido en cualquier campo', () => {
    expectMalformed(withKdf({ salt: b64(15) }));
    expectMalformed(withKdf({ salt: b64(65) }));
    expect(parseEnvelope(withKdf({ salt: b64(64) })).kdf.salt).toHaveLength(64);
    expectMalformed(withKdf({ salt: `${b64(16)} ` }));
    const envelope = validEnvelope();
    expectMalformed(JSON.stringify({ ...envelope, verifier: { iv: 'AAAA AAAA AAAA', ciphertext: b64(51) } }));
    expectMalformed(JSON.stringify({ ...envelope, payload: { iv: b64(12), ciphertext: `${b64(30)}\n` } }));
    expectMalformed(JSON.stringify({ ...envelope, payload: { iv: b64(12), ciphertext: 42 } }));
  });

  it('iv de 11 o 13 bytes; ciphertext de 15 bytes', () => {
    const envelope = validEnvelope();
    for (const field of ['verifier', 'payload']) {
      expectMalformed(JSON.stringify({ ...envelope, [field]: { iv: b64(11), ciphertext: b64(16) } }));
      expectMalformed(JSON.stringify({ ...envelope, [field]: { iv: b64(13), ciphertext: b64(16) } }));
      expectMalformed(JSON.stringify({ ...envelope, [field]: { iv: b64(12), ciphertext: b64(15) } }));
    }
  });
});

const ids = {
  account: '11111111-1111-4111-8111-111111111111',
  category: '22222222-2222-4222-8222-222222222222',
  card: '33333333-3333-4333-8333-333333333333',
  tx: '44444444-4444-4444-8444-444444444444',
};

function payload(dataVersion: number, patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'billetera-backup-payload',
    dataVersion,
    exportedOn: '2026-12-02',
    collections: {
      settings: [{ id: SETTINGS_ID, dataVersion }],
      accounts: [{ id: ids.account }],
      categories: [{ id: ids.category }],
      cards: [{ id: ids.card }],
      transactions: [{ id: ids.tx }],
    },
    pad: '   ',
    ...patch,
  };
}

function withCollections(dataVersion: number, patch: Record<string, unknown>): Record<string, unknown> {
  const base = payload(dataVersion);
  return { ...base, collections: { ...(base['collections'] as object), ...patch } };
}

function without(value: Record<string, unknown>, name: string): Record<string, unknown> {
  return { ...value, collections: omit(value['collections'] as object, name) };
}

describe('parsePayload', () => {
  it('acepta un payload v3 y lo devuelve por colección', () => {
    const parsed = parsePayload(payload(3), SUPPORTED);
    expect(parsed.dataVersion).toBe(3);
    expect(parsed.exportedOn).toBe('2026-12-02');
    expect([...parsed.collections.keys()]).toStrictEqual(['settings', 'accounts', 'categories', 'cards', 'transactions']);
    expect(parsed.collections.get('transactions')).toStrictEqual([{ id: ids.tx }]);
  });

  it('settings: falta, hay dos, otro id o dataVersion distinta → CorruptBackupError', () => {
    const cases = [
      without(payload(3), 'settings'),
      withCollections(3, { settings: [] }),
      withCollections(3, {
        settings: [
          { id: SETTINGS_ID, dataVersion: 3 },
          { id: ids.account, dataVersion: 3 },
        ],
      }),
      withCollections(3, { settings: [{ id: ids.account, dataVersion: 3 }] }),
      withCollections(3, { settings: [{ id: SETTINGS_ID, dataVersion: 2 }] }),
      withCollections(3, { settings: [{ id: SETTINGS_ID }] }),
    ];
    for (const value of cases) {
      expect(() => parsePayload(value, SUPPORTED)).toThrow(CorruptBackupError);
    }
  });

  it('una colección desconocida → CorruptBackupError', () => {
    expect(() => parsePayload(withCollections(3, { backup: [] }), SUPPORTED)).toThrow(CorruptBackupError);
    expect(() => parsePayload(withCollections(3, { gastos: [] }), SUPPORTED)).toThrow(CorruptBackupError);
  });

  it('sin transactions; sin cards con dataVersion 2 o 3', () => {
    expect(() => parsePayload(without(payload(3), 'transactions'), SUPPORTED)).toThrow(CorruptBackupError);
    expect(() => parsePayload(without(payload(3), 'cards'), SUPPORTED)).toThrow(CorruptBackupError);
    expect(() => parsePayload(without(payload(2), 'cards'), SUPPORTED)).toThrow(CorruptBackupError);
  });

  it('sin cards con dataVersion 1 se acepta', () => {
    const parsed = parsePayload(without(payload(1), 'cards'), SUPPORTED);
    expect(parsed.collections.has('cards')).toBe(false);
    expect(parsed.dataVersion).toBe(1);
  });

  it('un id que no es UUID, repetido o una entidad que no es objeto → CorruptBackupError', () => {
    const cases = [
      withCollections(3, { accounts: [{ id: 'efectivo' }] }),
      withCollections(3, { accounts: [{ nombre: 'sin id' }] }),
      withCollections(3, { transactions: [{ id: ids.tx }, { id: ids.tx }] }),
      withCollections(3, { transactions: [ids.tx] }),
      withCollections(3, { transactions: {} }),
    ];
    for (const value of cases) {
      expect(() => parsePayload(value, SUPPORTED)).toThrow(CorruptBackupError);
    }
    // El mismo id en colecciones distintas no es un repetido.
    expect(() => parsePayload(withCollections(3, { categories: [{ id: ids.account }] }), SUPPORTED)).not.toThrow();
  });

  it('dataVersion 4 → UnsupportedDataVersionError, aunque traiga otras colecciones', () => {
    expect(() => parsePayload(payload(4), SUPPORTED)).toThrow(UnsupportedDataVersionError);
    expect(() => parsePayload(withCollections(4, { cardPayments: [] }), SUPPORTED)).toThrow(
      UnsupportedDataVersionError,
    );
  });

  it('kind, dataVersion, exportedOn, pad o claves de más inválidos → CorruptBackupError', () => {
    const cases = [
      payload(3, { kind: 'otro' }),
      payload(3, { dataVersion: 0 }),
      payload(3, { dataVersion: 2.5 }),
      payload(3, { exportedOn: '2026-02-30' }),
      payload(3, { pad: '  x ' }),
      payload(3, { pad: '\t' }),
      payload(3, { extra: true }),
      'no es un objeto',
    ];
    for (const value of cases) {
      expect(() => parsePayload(value, SUPPORTED)).toThrow(CorruptBackupError);
    }
  });
});

describe('padPayload', () => {
  it('el JSON mide un múltiplo de 16 KiB en bytes UTF-8, también con ñ y emojis', () => {
    for (const note of ['', 'a', 'Ñandú 🧉💸 año', '🧉'.repeat(5000), 'x'.repeat(PAD_BLOCK_BYTES)]) {
      const padded = padPayload({
        kind: 'billetera-backup-payload',
        dataVersion: 3,
        exportedOn: parseLocalDate('2026-12-02'),
        collections: {
          settings: [{ id: SETTINGS_ID, dataVersion: 3 }],
          accounts: [],
          categories: [],
          cards: [],
          transactions: [{ id: ids.tx, note }],
        },
      });
      const bytes = utf8Encode(JSON.stringify(padded)).length;
      expect(bytes % PAD_BLOCK_BYTES).toBe(0);
      expect(bytes).toBeGreaterThan(0);
      expect(padded.pad.length).toBeLessThan(PAD_BLOCK_BYTES);
      expect(() => parsePayload(JSON.parse(JSON.stringify(padded)), SUPPORTED)).not.toThrow();
    }
  });
});

describe('parseEnvelope: formato 2 (R2c)', () => {
  function v2(): Record<string, unknown> {
    return { ...validEnvelope(), formatVersion: 2, wrappedDek: { iv: b64(12), ciphertext: b64(48) } };
  }

  it('acepta un sobre formato 2 con la DEK envuelta', () => {
    const envelope = parseEnvelope(JSON.stringify(v2()));
    expect(envelope.formatVersion).toBe(2);
    if (envelope.formatVersion === 2) expect(envelope.wrappedDek.ciphertext).toHaveLength(48);
  });

  it('las claves son las exactas de cada versión', () => {
    expectMalformed(JSON.stringify({ ...validEnvelope(), wrappedDek: { iv: b64(12), ciphertext: b64(48) } }));
    const sinDek = Object.fromEntries(Object.entries(v2()).filter(([name]) => name !== 'wrappedDek'));
    expectMalformed(JSON.stringify(sinDek));
  });

  it('la DEK envuelta tiene que medir 48 bytes y el IV 12', () => {
    expectMalformed(JSON.stringify({ ...v2(), wrappedDek: { iv: b64(12), ciphertext: b64(47) } }));
    expectMalformed(JSON.stringify({ ...v2(), wrappedDek: { iv: b64(11), ciphertext: b64(48) } }));
  });
});
