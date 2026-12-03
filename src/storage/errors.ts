export class VaultExistsError extends Error {
  override readonly name = 'VaultExistsError';

  constructor(message = 'Ya existe una bóveda en este dispositivo.') {
    super(message);
  }
}

export class IntegrityError extends Error {
  override readonly name = 'IntegrityError';

  constructor(message = 'Los datos guardados no son consistentes.') {
    super(message);
  }
}
