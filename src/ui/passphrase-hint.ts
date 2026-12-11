import { passphraseLength } from '../crypto';

export interface LengthStatus {
  readonly count: number;
  readonly min: number;
  readonly ok: boolean;
  readonly text: string;
}

/** Largo en code points tras NFC, igual que la validación de la frase. */
export function lengthStatus(phrase: string, min: number): LengthStatus {
  return lengthStatusFromCount(passphraseLength(phrase), min);
}

export function lengthStatusFromCount(count: number, min: number): LengthStatus {
  const ok = count >= min;
  const text = ok
    ? `Largo suficiente (${String(count)} ${count === 1 ? 'carácter' : 'caracteres'})`
    : `${String(count)} de ${String(min)} caracteres como mínimo`;
  return { count, min, ok, text };
}
