import { ValidationError } from './errors';

/** Un registro guardado no tiene la forma esperada. El mensaje no incluye datos. */
export class InvalidEntityError extends Error {
  override readonly name = 'InvalidEntityError';
  readonly entity: string;
  readonly field: string;

  constructor(entity: string, field: string) {
    super(`Registro inválido: ${entity}.${field}`);
    this.entity = entity;
    this.field = field;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readString(record: Record<string, unknown>, entity: string, field: string): string {
  const value = record[field];
  if (typeof value !== 'string') throw new InvalidEntityError(entity, field);
  return value;
}

export function readBoolean(record: Record<string, unknown>, entity: string, field: string): boolean {
  const value = record[field];
  if (typeof value !== 'boolean') throw new InvalidEntityError(entity, field);
  return value;
}

export function readSafeInt(
  record: Record<string, unknown>,
  entity: string,
  field: string,
  range: { readonly min?: number; readonly max?: number } = {},
): number {
  const value = record[field];
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new InvalidEntityError(entity, field);
  }
  if ((range.min !== undefined && value < range.min) || (range.max !== undefined && value > range.max)) {
    throw new InvalidEntityError(entity, field);
  }
  return value;
}

export function readOneOf<T extends string>(
  record: Record<string, unknown>,
  entity: string,
  field: string,
  options: readonly T[],
): T {
  const value = record[field];
  const found = options.find((option) => option === value);
  if (found === undefined) throw new InvalidEntityError(entity, field);
  return found;
}

export function codePointLength(text: string): number {
  return Array.from(text).length;
}

export const MAX_NAME_CODEPOINTS = 40;
export const MAX_NOTE_CODEPOINTS = 200;
export const MAX_ICON_UTF16 = 16;

/** `trim()` + NFC; obligatorio; hasta 40 code points. */
export function normalizeName(raw: string): string {
  const name = raw.trim().normalize('NFC');
  if (name === '') throw new ValidationError('name-required');
  if (codePointLength(name) > MAX_NAME_CODEPOINTS) throw new ValidationError('name-too-long');
  return name;
}

/** Clave para comparar nombres sin distinguir mayúsculas. */
export function nameKey(name: string): string {
  return name.toLocaleLowerCase('es-AR');
}

/** String no vacío de hasta 16 unidades UTF-16. */
export function normalizeIcon(raw: string): string {
  const icon = raw.trim();
  if (icon === '' || icon.length > MAX_ICON_UTF16) throw new ValidationError('invalid-icon');
  return icon;
}
