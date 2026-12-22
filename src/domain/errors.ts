export type ValidationCode =
  | 'name-required'
  | 'name-too-long'
  | 'duplicate-name'
  | 'currency-mismatch'
  | 'archived-account'
  | 'archived-category'
  | 'unknown-account'
  | 'unknown-category'
  | 'unknown-card'
  | 'archived-card'
  | 'invalid-day'
  | 'invalid-statement-dates'
  | 'invalid-amount'
  | 'invalid-installments'
  | 'invalid-date'
  | 'invalid-icon'
  | 'note-too-long'
  | 'invalid-payment'
  | 'statement-paid'
  | 'already-imported'
  | 'invalid-recurring'
  | 'recurring-stale'
  | 'in-use'
  | 'not-found'
  | 'invalid-goal'
  | 'goal-overdrawn'
  | 'goal-full'
  | 'archived-goal'
  | 'invalid-budget'
  | 'duplicate-budget'
  | 'budget-full'
  | 'invalid-credit'
  | 'installment-paid'
  | 'credit-has-payments';

/** Error de una regla de negocio sobre datos que ingresa el usuario. El mensaje es fijo: no incluye datos. */
export class ValidationError extends Error {
  override readonly name = 'ValidationError';
  readonly code: ValidationCode;

  constructor(code: ValidationCode) {
    super(`Validación fallida: ${code}`);
    this.code = code;
  }
}

/** Se intentó operar con dos monedas distintas. ARS y USD nunca se mezclan. */
export class CurrencyMismatchError extends Error {
  override readonly name = 'CurrencyMismatchError';

  constructor() {
    super('No se pueden combinar monedas distintas.');
  }
}
