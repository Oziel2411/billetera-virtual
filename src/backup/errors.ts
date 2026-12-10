// Errores del backup. Los mensajes son fijos: nunca llevan datos del archivo ni de la bóveda.

/** El archivo no es un backup de la billetera, está cortado o pasa los límites del formato. */
export class BackupFormatError extends Error {
  override readonly name = 'BackupFormatError';
  readonly reason: 'too-large' | 'malformed';

  constructor(reason: 'too-large' | 'malformed') {
    super(
      reason === 'too-large'
        ? 'El archivo es demasiado grande para ser un backup.'
        : 'El archivo no tiene el formato de un backup.',
    );
    this.reason = reason;
  }
}

/** El sobre es de un `formatVersion` más nuevo que el que entiende esta app. */
export class UnsupportedBackupFormatError extends Error {
  override readonly name = 'UnsupportedBackupFormatError';

  constructor() {
    super('El backup es de una versión más nueva de la app.');
  }
}

/** La frase abre el backup, pero el contenido no descifra o no valida: el archivo cambió. */
export class CorruptBackupError extends Error {
  override readonly name = 'CorruptBackupError';

  constructor(cause?: unknown) {
    super('El backup está dañado o fue modificado.', { cause });
  }
}

/** El backup recién armado no pasó su propia verificación: no se ofrece el archivo. */
export class BackupSelfCheckError extends Error {
  override readonly name = 'BackupSelfCheckError';

  constructor(cause?: unknown) {
    super('El backup no pasó la verificación.', { cause });
  }
}

/**
 * Restaurar desde la bóveda abierta falló antes de escribir o en una escritura atómica: el
 * dispositivo quedó como estaba. Viaja como `carriedError` a la pantalla de desbloqueo.
 */
export class RestoreFailedError extends Error {
  override readonly name = 'RestoreFailedError';

  constructor(cause?: unknown) {
    super('No se pudo restaurar el backup.', { cause });
  }
}
