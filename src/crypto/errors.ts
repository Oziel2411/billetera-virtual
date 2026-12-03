export class DecryptionError extends Error {
  override readonly name = 'DecryptionError';
  readonly reason: 'auth' | 'parse';

  constructor(reason: 'auth' | 'parse', cause?: unknown) {
    super(
      reason === 'auth'
        ? 'No se pudo descifrar: clave incorrecta o datos alterados.'
        : 'Los datos descifrados no tienen un formato válido.',
      { cause },
    );
    this.reason = reason;
  }
}

export class WeakPassphraseError extends Error {
  override readonly name = 'WeakPassphraseError';

  constructor(minCodePoints: number) {
    super(`La frase tiene que tener al menos ${String(minCodePoints)} caracteres.`);
  }
}
