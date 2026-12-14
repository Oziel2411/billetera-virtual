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

/** La meta cambió entre que se leyó y se quiso escribir (otra pestaña). No se escribió nada. */
export class VaultChangedError extends Error {
  override readonly name = 'VaultChangedError';

  constructor() {
    super('La bóveda cambió en otra pestaña.');
  }
}
