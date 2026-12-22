import {
  CorruptDataError,
  FaceIdMismatchError,
  FaceIdSetupInterruptedError,
  ImportBatchError,
  InstallGuardError,
  PasskeyUnsupportedError,
  PrfUnavailableError,
  isPasskeyCancel,
  InvalidVaultError,
  ReadOnlyVaultError,
  UnsupportedDataVersionError,
  VaultOpenedElsewhereError,
  WrongPassphraseError,
} from '../app';
import {
  BackupFormatError,
  BackupSelfCheckError,
  CorruptBackupError,
  RestoreFailedError,
  UnsupportedBackupFormatError,
} from '../backup';
import { DecryptionError, MIN_PASSPHRASE_CODEPOINTS, WeakPassphraseError } from '../crypto';
import {
  AmountParseError,
  CurrencyMismatchError,
  ImportFormatError,
  StatementFormatError,
  formatDayLabel,
  formatMoney,
  InvalidDateError,
  InvalidEntityError,
  ValidationError,
} from '../domain';
import type { AmountParseReason, ImportFormatReason, StatementFormatReason, ValidationCode } from '../domain';
import { CardStatementBatchError } from '../app';
import type { DraftError } from '../app';
import { IntegrityError, VaultChangedError, VaultExistsError } from '../storage';

// Mensajes fijos: nunca se muestra el texto de una excepción desconocida.

const CORRUPT_MESSAGE =
  'Los datos guardados parecen dañados. No se borró nada: restaurá un backup o pedí ayuda antes de seguir.';

const VALIDATION_MESSAGES: Record<ValidationCode, string> = {
  'name-required': 'El nombre es obligatorio.',
  'name-too-long': 'El nombre es demasiado largo.',
  'duplicate-name': 'Ya existe uno con ese nombre.',
  'currency-mismatch': 'La moneda del movimiento tiene que ser la de la cuenta.',
  'archived-account': 'Esa cuenta está archivada.',
  'archived-category': 'Esa categoría está archivada.',
  'unknown-account': 'La cuenta no existe.',
  'unknown-category': 'La categoría no existe.',
  'unknown-card': 'La tarjeta no existe.',
  'archived-card': 'Esa tarjeta está archivada.',
  'invalid-day': 'El día tiene que estar entre 1 y 31.',
  'invalid-statement-dates': 'Esas fechas no sirven para este resumen.',
  'invalid-amount': 'El monto no es válido.',
  'invalid-installments': 'Elegí entre 1 y 72 cuotas, y un monto de al menos 1 centavo por cuota.',
  'invalid-date': 'La fecha no es válida.',
  'invalid-icon': 'El ícono no es válido.',
  'note-too-long': 'La nota es demasiado larga.',
  'invalid-payment': 'Revisá el pago: montos y cotización mayores a 0.',
  'statement-paid': 'Ese resumen tiene pagos: borralos antes de cambiar las fechas.',
  'already-imported': 'Eso ya se importó o ya está vinculado. Volvé a abrir el archivo.',
  'invalid-recurring':
    'Revisá la regla: el día va de 1 a 31, con tarjeta solo gastos en un pago, y "Desde" como mucho 12 meses atrás.',
  'recurring-stale': 'Ese período ya se resolvió. Fijate en la lista: no se cargó nada de nuevo.',
  'in-use': 'Está en uso: archivalo en lugar de borrarlo.',
  'not-found': 'No se encontró el elemento.',
  'invalid-goal':
    'Revisá el objetivo: la fecha tiene que ser este mes o uno posterior, y la moneda no se cambia si ya tiene movimientos.',
  'goal-overdrawn':
    'No alcanza: lo ahorrado no puede quedar por debajo de cero, ni un retiro tener fecha anterior a los aportes que lo cubren.',
  'goal-full': 'Este objetivo llegó al máximo de 1.000 movimientos.',
  'archived-goal': 'Ese objetivo está terminado: reactivalo para aportar o retirar.',
  'invalid-budget': 'Elegí una categoría de gasto.',
  'duplicate-budget': 'Esa categoría ya tiene tope en esa moneda.',
  'budget-full': 'Ese presupuesto ya no admite más cambios de monto.',
  'invalid-credit': 'Revisá las fechas y la cantidad de cuotas.',
  'installment-paid': 'Esa cuota ya está pagada.',
  'credit-has-payments': 'Primero deshacé los pagos de este crédito.',
};

/** Errores de datos y de dominio/parsers: ninguno cae en el mensaje genérico. */
function dataErrorMessage(error: unknown): string | null {
  if (
    error instanceof CorruptDataError ||
    error instanceof DecryptionError ||
    error instanceof IntegrityError ||
    error instanceof InvalidVaultError ||
    error instanceof InvalidEntityError
  ) {
    return CORRUPT_MESSAGE;
  }
  if (error instanceof UnsupportedDataVersionError) {
    return 'Estos datos son de una versión más nueva de la app. Actualizala antes de abrirlos.';
  }
  if (error instanceof VaultOpenedElsewhereError) {
    return 'La billetera se abrió en otra ventana. Para seguir acá, desbloqueá de nuevo.';
  }
  if (error instanceof ValidationError) return VALIDATION_MESSAGES[error.code];
  if (error instanceof CurrencyMismatchError) return VALIDATION_MESSAGES['currency-mismatch'];
  if (error instanceof AmountParseError) return VALIDATION_MESSAGES['invalid-amount'];
  if (error instanceof InvalidDateError) return VALIDATION_MESSAGES['invalid-date'];
  return null;
}

export function setupErrorMessage(error: unknown): string {
  if (error instanceof WeakPassphraseError) {
    return `La frase tiene que tener al menos ${String(MIN_PASSPHRASE_CODEPOINTS)} caracteres.`;
  }
  if (error instanceof InstallGuardError) {
    return 'Para crear la bóveda, instalá la app en el inicio de tu iPhone y abrila desde el ícono.';
  }
  if (error instanceof VaultExistsError) {
    return 'Ya hay una bóveda o datos guardados en este dispositivo. No se creó una nueva.';
  }
  return dataErrorMessage(error) ?? 'No se pudo crear la bóveda. Probá de nuevo.';
}

export function unlockErrorMessage(error: unknown): string {
  if (error instanceof WrongPassphraseError) {
    return 'Frase incorrecta.';
  }
  if (error instanceof RestoreFailedError) {
    return 'No se pudo restaurar. Tus datos siguen como estaban.';
  }
  if (error instanceof VaultChangedError) {
    return 'La bóveda cambió en otra pestaña. Volvé a desbloquear.';
  }
  if (error instanceof VaultOpenedElsewhereError) {
    return 'La billetera se abrió en otra ventana. Para seguir acá, desbloqueá de nuevo.';
  }
  return dataErrorMessage(error) ?? 'No se pudo desbloquear. Probá de nuevo.';
}

/** Entrar con Face ID (R2d §3.2). La frase siempre queda como salida. */
export function faceIdUnlockErrorMessage(error: unknown): string {
  if (isPasskeyCancel(error)) {
    return 'Cancelaste Face ID o se venció el tiempo. Probá de nuevo o entrá con la frase.';
  }
  if (error instanceof PrfUnavailableError || error instanceof PasskeyUnsupportedError) {
    return 'Face ID no devolvió la clave. Entrá con la frase.';
  }
  if (error instanceof FaceIdMismatchError) {
    return 'Face ID no abrió la bóveda. Entrá con la frase y volvé a activarlo en Ajustes.';
  }
  if (error instanceof VaultChangedError) {
    return 'La bóveda cambió en otra pestaña. Volvé a intentar.';
  }
  return dataErrorMessage(error) ?? 'No se pudo entrar con Face ID. Entrá con la frase.';
}

/** Activar o desactivar Face ID (R2d §3.1 y §3.3). Si falla, no se escribió nada. */
export function faceIdSetupErrorMessage(error: unknown): string {
  if (isPasskeyCancel(error)) {
    return 'Cancelaste Face ID o se venció el tiempo. Probá de nuevo.';
  }
  if (error instanceof PasskeyUnsupportedError) {
    return 'Este navegador no soporta passkeys.';
  }
  if (error instanceof PrfUnavailableError) {
    return 'Este iPhone no devolvió la clave de Face ID (extensión PRF). No se puede activar.';
  }
  if (error instanceof WrongPassphraseError) {
    return 'La frase no es correcta.';
  }
  if (error instanceof FaceIdSetupInterruptedError) {
    return 'Se cortó la activación (por ejemplo, se bloqueó la app). Empezá de nuevo.';
  }
  if (error instanceof VaultChangedError) {
    return 'La bóveda cambió en otra pestaña. Bloqueá y volvé a entrar.';
  }
  return dataErrorMessage(error) ?? 'No se pudo cambiar Face ID. Todo sigue como antes.';
}

/** Cambiar la frase (R2c §2.6). Si falla, la frase sigue siendo la de antes. */
export function passphraseChangeErrorMessage(error: unknown): string {
  if (error instanceof WrongPassphraseError) {
    return 'La frase actual no es correcta.';
  }
  if (error instanceof WeakPassphraseError) {
    return `La frase nueva tiene que tener al menos ${String(MIN_PASSPHRASE_CODEPOINTS)} caracteres.`;
  }
  if (error instanceof VaultChangedError) {
    return 'La bóveda cambió en otra pestaña. Bloqueá y volvé a entrar.';
  }
  return dataErrorMessage(error) ?? 'No se pudo cambiar la frase. Sigue siendo la de antes.';
}

const EXPORT_MESSAGE = 'No se pudo preparar el backup. Probá de nuevo.';

export interface BackupErrorContext {
  /**
   * La app corre en una pestaña del navegador, no instalada (F8b, decisión 10): para actualizarla
   * hay que tocar «Actualizar» en el aviso de versión nueva, que aparece al recargar.
   */
  readonly inTab?: boolean;
}

/** Errores al abrir, validar o restaurar un backup. Nunca incluye `error.message`. */
export function backupErrorMessage(error: unknown, { inTab = false }: BackupErrorContext = {}): string {
  if (error instanceof BackupFormatError) {
    return error.reason === 'too-large'
      ? 'El archivo es demasiado grande para ser un backup de la billetera.'
      : 'Ese archivo no es un backup de la billetera, o está dañado. No se cambió nada.';
  }
  if (error instanceof UnsupportedBackupFormatError || error instanceof UnsupportedDataVersionError) {
    return inTab
      ? 'Este backup es de una versión más nueva de la app. Tocá «Actualizar» en el aviso de versión nueva (si no aparece, recargá la página) y probá de nuevo.'
      : 'Este backup es de una versión más nueva de la app. Actualizala y probá de nuevo.';
  }
  if (error instanceof ReadOnlyVaultError) {
    return 'Estás viendo un backup: no se puede modificar.';
  }
  if (error instanceof WrongPassphraseError) {
    return 'Esa frase no abre este backup. Si estás seguro de la frase, el archivo puede estar dañado.';
  }
  if (error instanceof CorruptBackupError) {
    return 'El backup está dañado o fue modificado. No se cambió nada.';
  }
  if (error instanceof InstallGuardError) {
    return 'Para restaurar, abrí la app desde el ícono de inicio.';
  }
  if (error instanceof VaultExistsError) {
    return 'Para reemplazar los datos de este dispositivo, marcá «Entiendo».';
  }
  if (error instanceof BackupSelfCheckError) return EXPORT_MESSAGE;
  if (error instanceof VaultOpenedElsewhereError) {
    // La restauración ya se escribió: lo que no pasó es abrirla en esta ventana.
    return 'Se restauró el backup, pero la billetera se abrió en otra ventana. Para seguir acá, desbloqueá de nuevo.';
  }
  return 'No se pudo abrir el backup. No se cambió nada.';
}

/** Cualquier falla al armar o verificar el backup: no se ofrece el archivo. */
export function exportErrorMessage(): string {
  return EXPORT_MESSAGE;
}

const AMOUNT_MESSAGES: Record<AmountParseReason | 'zero', string> = {
  empty: 'Ingresá un monto.',
  'invalid-chars': 'Usá solo números y una coma para los centavos.',
  malformed: 'Revisá el monto: por ejemplo 1500 o 1500,50.',
  ambiguous: 'Usá la coma para los centavos: 12,50.',
  'bad-grouping': 'Los puntos separan miles de a 3 dígitos: 1.500.',
  'too-many-decimals': 'Hasta 2 decimales.',
  'too-large': 'El monto es demasiado grande.',
  zero: 'El monto tiene que ser mayor a 0.',
};

/** Error del borrador de carga rápida (monto, categoría o medio de pago). */
export function draftErrorMessage(error: DraftError): string {
  switch (error.field) {
    case 'amount':
      return AMOUNT_MESSAGES[error.reason];
    case 'installments':
      return 'Elegí una cantidad de cuotas entre 1 y 72.';
    case 'category':
      return 'Elegí una categoría.';
    case 'source':
      return 'Elegí un medio de pago.';
    default: {
      const _exhaustive: never = error;
      return _exhaustive;
    }
  }
}

const GENERIC_MESSAGES = {
  save: 'No se pudo guardar. Probá de nuevo.',
  delete: 'No se pudo borrar. Probá de nuevo.',
} as const;
const OTHER_MESSAGES = {
  save: 'No se pudo guardar el movimiento.',
  delete: 'No se pudo borrar el movimiento.',
} as const;

type TransactionAction = 'save' | 'delete';

function validationMessage(code: ValidationCode, action: TransactionAction): string {
  switch (code) {
    case 'invalid-amount':
      return 'El monto no es válido.';
    case 'invalid-date':
      return 'La fecha no es válida.';
    case 'invalid-installments':
      return VALIDATION_MESSAGES['invalid-installments'];
    case 'note-too-long':
      return 'La nota puede tener hasta 200 caracteres.';
    case 'unknown-account':
      return 'Esa cuenta ya no existe. Elegí otra.';
    case 'unknown-category':
      return 'Esa categoría ya no existe. Elegí otra.';
    case 'archived-account':
      return 'Esa cuenta está archivada.';
    case 'archived-category':
      return 'Esa categoría está archivada.';
    case 'currency-mismatch':
      return 'La moneda no coincide con la de la cuenta.';
    case 'unknown-card':
      return 'Esa tarjeta ya no existe. Elegí otra.';
    case 'archived-card':
      return 'Esa tarjeta está archivada.';
    case 'invalid-day':
      return 'El día tiene que estar entre 1 y 31.';
    case 'invalid-statement-dates':
      return 'Fechas no válidas: el cierre va en ese mes o a principios del siguiente, después del cierre anterior y antes del siguiente, y el vencimiento hasta 31 días después del cierre.';
    case 'invalid-payment':
      return VALIDATION_MESSAGES['invalid-payment'];
    case 'statement-paid':
      return VALIDATION_MESSAGES['statement-paid'];
    case 'already-imported':
      return VALIDATION_MESSAGES['already-imported'];
    case 'invalid-recurring':
      return VALIDATION_MESSAGES['invalid-recurring'];
    case 'recurring-stale':
      return VALIDATION_MESSAGES['recurring-stale'];
    case 'not-found':
      return 'Ese movimiento ya no existe.';
    case 'name-required':
    case 'name-too-long':
    case 'duplicate-name':
    case 'invalid-icon':
    case 'in-use':
    case 'invalid-goal':
    case 'goal-overdrawn':
    case 'goal-full':
    case 'archived-goal':
    case 'invalid-budget':
    case 'duplicate-budget':
    case 'budget-full':
    case 'invalid-credit':
    case 'installment-paid':
    case 'credit-has-payments':
      return OTHER_MESSAGES[action];
    default: {
      const _exhaustive: never = code;
      return _exhaustive;
    }
  }
}

/** Errores del store al crear o borrar un movimiento. Nunca incluye montos, notas ni `error.message`. */
export function transactionErrorMessage(error: unknown, action: TransactionAction = 'save'): string {
  if (error instanceof ValidationError) return validationMessage(error.code, action);
  return GENERIC_MESSAGES[action];
}

/** Errores del store al crear, editar o resolver reglas recurrentes. Nunca incluye `error.message`. */
export function recurringErrorMessage(error: unknown): string {
  if (error instanceof ValidationError) {
    if (error.code === 'not-found') return 'Esa regla ya no existe.';
    return VALIDATION_MESSAGES[error.code];
  }
  return dataErrorMessage(error) ?? 'No se pudo guardar. Probá de nuevo.';
}

/** Errores del store al crear o renombrar categorías en Ajustes. Nunca incluye `error.message`. */
export function categoryErrorMessage(error: unknown): string {
  if (error instanceof ValidationError) {
    if (error.code === 'not-found') return 'Esa categoría ya no existe.';
    if (error.code === 'duplicate-name') return 'Ya tenés una categoría con ese nombre.';
    return VALIDATION_MESSAGES[error.code];
  }
  return dataErrorMessage(error) ?? 'No se pudo guardar. Probá de nuevo.';
}

/** Errores del store con los objetivos de ahorro (docs/PLAN-F6.md). Nunca incluye `error.message`. */
export function goalErrorMessage(error: unknown): string {
  if (error instanceof ValidationError) {
    if (error.code === 'not-found') return 'Ese objetivo o movimiento ya no existe.';
    return VALIDATION_MESSAGES[error.code];
  }
  return dataErrorMessage(error) ?? 'No se pudo guardar. Probá de nuevo.';
}

/** Errores del store al operar con tarjetas o sus resúmenes. Nunca incluye `error.message`. */
export function cardErrorMessage(error: unknown): string {
  if (error instanceof ValidationError) {
    switch (error.code) {
      case 'in-use':
        return 'Tiene compras o pagos: archivala.';
      case 'duplicate-name':
        return 'Ya tenés una tarjeta con ese nombre.';
      case 'name-required':
        return 'El nombre es obligatorio.';
      case 'name-too-long':
        return 'El nombre es demasiado largo.';
      case 'not-found':
        return 'Esa tarjeta ya no existe.';
      default:
        return validationMessage(error.code, 'save');
    }
  }
  return 'No se pudo guardar. Probá de nuevo.';
}

/** Errores del store al registrar o borrar un pago de resumen. Nunca incluye `error.message`. */
export function paymentErrorMessage(error: unknown): string {
  if (error instanceof ValidationError && error.code === 'not-found') return 'Ese pago ya no existe.';
  return cardErrorMessage(error);
}

const IMPORT_FORMAT_MESSAGES: Record<ImportFormatReason, string> = {
  'too-large': 'El archivo es demasiado grande para ser un reporte de Mercado Pago.',
  'not-mp-report':
    'Ese archivo no es el reporte de dinero en cuenta de Mercado Pago, o cambió su formato. No se importó nada.',
  'bad-line': 'El reporte tiene una línea con un formato inesperado. No se importó nada.',
  'duplicate-row': 'El reporte tiene una fila repetida. No se importó nada.',
  'unsupported-currency':
    'El reporte tiene una línea en otra moneda. Por ahora solo se importa el saldo en pesos. No se importó nada.',
};

/** Errores al abrir un reporte. Lleva el número de línea, nunca su contenido. */
export function importFileErrorMessage(error: unknown): string {
  if (error instanceof ImportFormatError) {
    const base = IMPORT_FORMAT_MESSAGES[error.reason];
    return error.line === null ? base : `${base} (línea ${String(error.line)})`;
  }
  return 'No se pudo leer el archivo. Probá de nuevo.';
}

/** Errores al guardar un lote de la importación: dice qué fila, por su día y su hora. */
export function importBatchErrorMessage(error: unknown): string {
  if (error instanceof ImportBatchError) {
    const where = `La fila de las ${error.row.time} del ${formatDayLabel(error.row.date)}`;
    return `${where}: ${validationMessage(error.validation.code, 'save')} No se guardó nada.`;
  }
  if (error instanceof ValidationError) return `${validationMessage(error.code, 'save')} No se guardó nada.`;
  return 'No se pudo guardar. No se guardó nada: probá de nuevo.';
}

/** "Volver a pendientes". */
export function unmarkErrorMessage(error: unknown): string {
  if (error instanceof ValidationError && error.code === 'in-use') {
    return 'Esa fila creó un movimiento: para volver a importarla, borrá el movimiento desde el Historial.';
  }
  if (error instanceof ValidationError && error.code === 'not-found') return 'Esa fila ya no estaba marcada.';
  return 'No se pudo cambiar. Probá de nuevo.';
}

const STATEMENT_FORMAT_MESSAGES: Record<StatementFormatReason, string> = {
  'too-large': 'El archivo es demasiado grande para ser un resumen de tarjeta.',
  'not-pdf': 'Ese archivo no es un PDF, o está dañado.',
  'pdf-password': 'Ese PDF pide una contraseña: la app todavía no puede abrirlo.',
  'no-text': 'Este PDF no tiene texto. ¿Es una foto o un escaneo?',
  'not-galicia-visa': 'Ese PDF no es un resumen de la Visa de Galicia, o cambió su formato. No se importó nada.',
  'layout-changed': 'El resumen tiene una página con un formato distinto. No se importó nada.',
  'unknown-line': 'El resumen tiene una fila que la app no reconoce. No se importó nada.',
  'bad-line': 'El resumen tiene una fila con un formato inesperado. No se importó nada.',
  'totals-mismatch': 'Los consumos leídos no suman el total de la tarjeta. No se importó nada.',
  'total-mismatch': 'Lo leído no suma el TOTAL A PAGAR. No se importó nada.',
  'missing-dates': 'No se encontraron las fechas de cierre y vencimiento del resumen. No se importó nada.',
  'usd-mismatch': 'Una compra en dólares tiene dos montos distintos. No se importó nada.',
};

/**
 * Errores al abrir un resumen en PDF (docs/PLAN-R4.md §3.5). Lleva la página y la fila, nunca el texto
 * del PDF. Con una suma que no da, dice cuánto suma y cuánto dice: lo ve solo el usuario, y le sirve
 * para avisar qué pasó sin mandar el PDF.
 */
export function statementFileErrorMessage(error: unknown): string {
  if (error instanceof StatementFormatError) {
    let text = STATEMENT_FORMAT_MESSAGES[error.reason];
    if (error.page !== null && error.row !== null) {
      text += ` (fila ${String(error.row)} de la página ${String(error.page)})`;
    }
    const mismatch = error.mismatch;
    if (mismatch !== null) {
      const sum = formatMoney({ amountMinor: mismatch.sumMinor, currency: mismatch.currency });
      const stated = formatMoney({ amountMinor: mismatch.statedMinor, currency: mismatch.currency });
      text += ` La suma da ${mismatch.sumMinor < 0 ? '−' : ''}${sum} y el resumen dice ${mismatch.statedMinor < 0 ? '−' : ''}${stated}.`;
    }
    return text;
  }
  return 'No se pudo leer el PDF. Probá de nuevo.';
}

/** Errores al guardar un lote del resumen: dice qué línea, por su día y su texto. */
export function cardStatementBatchErrorMessage(error: unknown): string {
  if (error instanceof CardStatementBatchError) {
    const item = error.item;
    const where = item.kind === 'line' ? `El consumo del ${formatDayLabel(item.date)}, ${item.reference}` : `El cargo «${item.label}»`;
    return `${where}: ${validationMessage(error.validation.code, 'save')} No se guardó nada.`;
  }
  if (error instanceof ValidationError) return `${VALIDATION_MESSAGES[error.code]} No se guardó nada.`;
  return 'No se pudo guardar. No se guardó nada: probá de nuevo.';
}

/** Errores del store al crear, cambiar o quitar un presupuesto (F10). Nunca incluye `error.message`. */
export function budgetErrorMessage(error: unknown): string {
  if (error instanceof ValidationError) {
    if (error.code === 'not-found') return 'Ese presupuesto ya no existe.';
    return VALIDATION_MESSAGES[error.code];
  }
  return dataErrorMessage(error) ?? 'No se pudo guardar. Probá de nuevo.';
}

/** Errores al crear, pagar o borrar un crédito (F11). Nunca incluye `error.message`. */
export function creditErrorMessage(error: unknown): string {
  if (error instanceof ValidationError) {
    if (error.code === 'not-found') return 'Ese crédito o esa cuota ya no existen.';
    if (error.code === 'already-imported') return 'Esa fila del reporte ya está resuelta.';
    return VALIDATION_MESSAGES[error.code];
  }
  return dataErrorMessage(error) ?? 'No se pudo guardar. Probá de nuevo.';
}
