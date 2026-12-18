import { useMemo, useRef, useState } from 'react';
import { orderCards, orderCategories } from '../app';
import type { CardStatementDecision, VaultSnapshot, VaultStore } from '../app';
import {
  PERIOD_WARNING_DAYS,
  STATEMENT_PROVIDER,
  cancelCandidates,
  classifyStatement,
  formatDayLabel,
  formatMoney,
  formatMonthLabel,
  isLinked,
  matchCardCandidates,
  planStatementDates,
  shiftMonth,
  statementPeriodOf,
  suggestedCategoryId,
  takenTransactionIds,
} from '../domain';
import type {
  Card,
  Category,
  Currency,
  GaliciaStatement,
  LocalDate,
  StatementCharge,
  StatementLine,
  StatementPending,
  Transaction,
} from '../domain';
import { cardStatementBatchErrorMessage, unmarkErrorMessage } from './error-messages';
import { decisionLabel, plural } from './import-text';
import { CHARGES_CATEGORY, installmentLabel, lineAmount, minimumAmounts, minimumLabel, rateLabel } from './statement-text';

/** Lo que el usuario eligió para una línea o un cargo, todavía sin guardar. `none` deshace una sugerencia. */
type Choice =
  | { readonly kind: 'category'; readonly categoryId: string }
  | { readonly kind: 'match'; readonly transactionId: string }
  | { readonly kind: 'cancel'; readonly transactionId: string }
  | { readonly kind: 'ignore' }
  | { readonly kind: 'none' };

function money(amountMinor: number, currency: Currency): string {
  return Number.isSafeInteger(amountMinor) ? formatMoney({ amountMinor, currency }) : '—';
}

function signedMoney(amountMinor: number, currency: Currency): string {
  return `${amountMinor < 0 ? '−' : ''}${money(Math.abs(amountMinor), currency)}`;
}

function byDay(items: readonly StatementPending[]): { date: LocalDate; items: StatementPending[] }[] {
  const groups: { date: LocalDate; items: StatementPending[] }[] = [];
  for (const item of items) {
    const last = groups[groups.length - 1];
    if (last?.date === item.line.date) last.items.push(item);
    else groups.push({ date: item.line.date, items: [item] });
  }
  return groups;
}

/** La tarjeta de la última importación de un resumen, si sigue activa; si no, la primera. */
function defaultCard(cards: readonly Card[], snapshot: VaultSnapshot): Card | null {
  const txById = new Map(snapshot.transactions.map((tx) => [tx.id, tx]));
  for (let index = snapshot.importRows.length - 1; index >= 0; index--) {
    const mark = snapshot.importRows[index];
    if (mark === undefined || mark.provider !== STATEMENT_PROVIDER || !isLinked(mark)) continue;
    const tx = txById.get(mark.transactionId);
    const card = tx?.source.kind === 'card' ? cards.find((item) => tx.source.kind === 'card' && item.id === tx.source.cardId) : undefined;
    if (card !== undefined) return card;
  }
  return cards[0] ?? null;
}

interface CardStatementImportProps {
  readonly statement: GaliciaStatement;
  readonly snapshot: VaultSnapshot;
  readonly store: VaultStore;
}

/** Importar el resumen en PDF de la Visa de Galicia (docs/PLAN-R4.md §4). */
export function CardStatementImport({ statement, snapshot, store }: CardStatementImportProps) {
  const runningRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [cardChoice, setCardChoice] = useState<string | null>(null);
  const [applyDates, setApplyDates] = useState(true);
  const [choices, setChoices] = useState<ReadonlyMap<string, Choice>>(new Map());
  const [showProcessed, setShowProcessed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const cards = useMemo(() => orderCards(snapshot.cards), [snapshot.cards]);
  const expenseCategories = useMemo(() => orderCategories(snapshot.categories, 'expense'), [snapshot.categories]);
  const categoryById = useMemo(() => new Map(snapshot.categories.map((c) => [c.id, c])), [snapshot.categories]);
  const chargesCategory = expenseCategories.find((category) => category.name === CHARGES_CATEGORY.name) ?? null;

  const card =
    (cardChoice === null ? undefined : cards.find((item) => item.id === cardChoice)) ?? defaultCard(cards, snapshot);
  const period = card === null ? null : statementPeriodOf(card, statement.dates.closing);

  const datesPlan = useMemo(() => {
    if (card === null || period === null) return null;
    if (!applyDates) return { card, applied: [], skipped: [] };
    return planStatementDates(card, period.period, statement.dates, snapshot.cardPayments, statement.minimumPayment);
  }, [card, period, applyDates, statement.dates, statement.minimumPayment, snapshot.cardPayments]);

  const classified = useMemo(
    () =>
      datesPlan === null || period === null
        ? null
        : classifyStatement(statement, datesPlan.card, period.period, snapshot.transactions, snapshot.importRows),
    [statement, datesPlan, period, snapshot.transactions, snapshot.importRows],
  );

  if (card === null || period === null || datesPlan === null || classified === null) {
    return (
      <p className="warning" role="alert">
        Primero creá la tarjeta en Tarjetas: el resumen se importa a una tarjeta de la app.
      </p>
    );
  }
  const activeCard = card;
  const activePeriod = period.period;
  const plannedCard = datesPlan.card;

  /** La elección efectiva de una línea: la del usuario o, si no eligió, la sugerencia (decisión 5). */
  function lineChoice(item: StatementPending): Choice | undefined {
    const chosen = choices.get(item.line.key);
    if (chosen !== undefined) return chosen.kind === 'none' ? undefined : chosen;
    if (item.purchase === null) return undefined;
    const suggestion = suggestedCategoryId(item.line.reference, snapshot.transactions, snapshot.categories);
    return suggestion === null ? undefined : { kind: 'category', categoryId: suggestion };
  }

  function chargeChoice(charge: StatementCharge): Choice | undefined {
    const chosen = choices.get(charge.key);
    if (chosen !== undefined) return chosen.kind === 'none' ? undefined : chosen;
    if (charge.credit || chargesCategory === null) return undefined;
    return { kind: 'category', categoryId: chargesCategory.id };
  }

  /** Movimientos ya tomados por otras líneas del lote (y en disco, salvo las cuotas de la misma compra). */
  function takenFor(line: StatementLine): Set<string> {
    const ids = takenTransactionIds(snapshot.importRows, line);
    for (const auto of classified?.auto ?? []) ids.add(auto.transactionId);
    for (const [key, choice] of choices) {
      if (key !== line.key && (choice.kind === 'match' || choice.kind === 'cancel')) ids.add(choice.transactionId);
    }
    return ids;
  }

  function choose(key: string, choice: Choice | null): void {
    setStatus(null);
    setChoices((current) => {
      const next = new Map(current);
      if (choice === null) next.delete(key);
      else next.set(key, choice);
      return next;
    });
  }

  function toggle(key: string, current: Choice | undefined, choice: Choice): void {
    const same =
      current !== undefined &&
      current.kind === choice.kind &&
      (!('transactionId' in current) || !('transactionId' in choice) || current.transactionId === choice.transactionId);
    choose(key, same ? { kind: 'none' } : choice);
  }

  function buildDecisions(): CardStatementDecision[] {
    const decisions: CardStatementDecision[] = [];
    for (const item of classified?.pending ?? []) {
      const choice = lineChoice(item);
      if (choice === undefined) continue;
      switch (choice.kind) {
        case 'category':
          if (item.purchase !== null) decisions.push({ kind: 'create', line: item.line, categoryId: choice.categoryId });
          break;
        case 'match':
          decisions.push({ kind: 'match', line: item.line, transactionId: choice.transactionId });
          break;
        case 'cancel':
          decisions.push({ kind: 'cancel-purchase', line: item.line, transactionId: choice.transactionId });
          break;
        case 'ignore':
          decisions.push({ kind: 'ignore', item: item.line });
          break;
        case 'none':
          break;
        default: {
          const _exhaustive: never = choice;
          return _exhaustive;
        }
      }
    }
    for (const charge of classified?.charges ?? []) {
      const choice = chargeChoice(charge);
      if (choice?.kind === 'category') decisions.push({ kind: 'charge', charge, categoryId: choice.categoryId });
      else if (choice?.kind === 'ignore') decisions.push({ kind: 'ignore', item: charge });
    }
    // Las cuotas de una compra que ya está se marcan solas (decisión 6).
    for (const auto of classified?.auto ?? []) {
      decisions.push({ kind: 'match', line: auto.line, transactionId: auto.transactionId });
    }
    return decisions;
  }

  const decisions = buildDecisions();
  const datesToApply = applyDates ? datesPlan.applied : [];
  const canSave = decisions.length > 0 || datesToApply.length > 0;

  async function run(task: () => Promise<string>, onError: (e: unknown) => string): Promise<void> {
    if (runningRef.current) return;
    runningRef.current = true;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      setStatus(await task());
    } catch (e) {
      setError(onError(e));
    } finally {
      runningRef.current = false;
      setBusy(false);
    }
  }

  function save(): void {
    void run(async () => {
      const result = await store.importCardStatement({
        cardId: activeCard.id,
        period: activePeriod,
        dates: datesToApply,
        decisions,
      });
      setChoices(new Map());
      return `Guardado: ${plural(result.rows, 'línea', 'líneas')}, ${plural(result.created, 'movimiento nuevo', 'movimientos nuevos')}.`;
    }, cardStatementBatchErrorMessage);
  }

  function createChargesCategory(): void {
    void run(async () => {
      await store.createCategory(CHARGES_CATEGORY);
      return `Se creó la categoría «${CHARGES_CATEGORY.name}».`;
    }, cardStatementBatchErrorMessage);
  }

  function unmark(markId: string): void {
    void run(async () => {
      await store.unmarkImportRow(markId);
      return 'La línea volvió a pendientes.';
    }, unmarkErrorMessage);
  }

  function categoryLabel(category: Category | undefined): string {
    return category === undefined ? 'Categoría desconocida' : `${category.icon} ${category.name}`;
  }

  function txLabel(tx: Transaction): string {
    const installments = tx.source.kind === 'card' && tx.source.installments > 1 ? ` en ${String(tx.source.installments)} cuotas` : '';
    const note = tx.note === '' ? '' : ` · ${tx.note}`;
    return `${categoryLabel(categoryById.get(tx.categoryId))} ${money(tx.amountMinor, tx.currency)}${installments} · ${formatDayLabel(tx.date)}${note}`;
  }

  const paymentsInfo = statement.info.filter((info) => info.kind === 'payment');
  const bankPaid = paymentsInfo.reduce((sum, info) => sum + info.ars, 0);
  const previous = shiftMonth(activePeriod, -1);
  const appPayments = snapshot.cardPayments.filter((p) => p.cardId === activeCard.id && p.statement === previous);
  const appPaidArs = appPayments.filter((p) => p.debtCurrency === 'ARS').reduce((sum, p) => sum + p.appliedMinor, 0);
  const appPaidUsd = appPayments.filter((p) => p.debtCurrency === 'USD').reduce((sum, p) => sum + p.appliedMinor, 0);
  const transfers = statement.info.filter((info) => info.kind === 'debt-transfer');
  const pending = classified.pending;
  const done = pending.length === 0 && classified.charges.length === 0 && classified.auto.length === 0;
  const consumos = statement.lines.length;

  return (
    <>
      <section className="backup-section import-summary" aria-label="Resumen de la tarjeta">
        <p>
          Cierra el {formatDayLabel(statement.dates.closing)} · vence el {formatDayLabel(statement.dates.due)} ·{' '}
          {plural(consumos, 'consumo', 'consumos')}, {plural(statement.charges.length, 'cargo', 'cargos')}.
        </p>
        {statement.minimumPayment !== null && (
          <p className="hint">
            Pago mínimo: {minimumAmounts(statement.minimumPayment.ars ?? undefined, statement.minimumPayment.usd ?? undefined)}.
          </p>
        )}
        <p className="hint">
          Tarjeta terminada en {statement.cards.map((item) => item.last4).join(', ')}. Total a pagar:{' '}
          {signedMoney(statement.total.ars, 'ARS')}
          {statement.total.usd !== 0 && ` y ${signedMoney(statement.total.usd, 'USD')}`}.
        </p>
        <label className="field">
          <span>Tarjeta de la app</span>
          <select
            value={activeCard.id}
            disabled={busy}
            onChange={(event) => {
              setCardChoice(event.target.value);
              setChoices(new Map());
            }}
          >
            {cards.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        {Math.abs(period.daysOff) > PERIOD_WARNING_DAYS && (
          <p className="warning">
            El cierre del PDF está a {plural(Math.abs(period.daysOff), 'día', 'días')} del que espera la app para esta
            tarjeta. ¿Elegiste la tarjeta correcta?
          </p>
        )}
        <p className="hint">
          Va al resumen de {formatMonthLabel(activePeriod)} de {activeCard.name}.
          {classified.auto.length > 0 &&
            ` ${plural(classified.auto.length, 'cuota de una compra que ya tenés', 'cuotas de compras que ya tenés')}: se ${classified.auto.length === 1 ? 'marca' : 'marcan'} sola${classified.auto.length === 1 ? '' : 's'} al guardar.`}
          {classified.processed.length > 0 && ` ${plural(classified.processed.length, 'ya procesada', 'ya procesadas')}.`}
        </p>
        <label className="statement-toggle">
          <input
            type="checkbox"
            checked={applyDates}
            disabled={busy}
            onChange={(event) => {
              setApplyDates(event.target.checked);
            }}
          />
          <span>Actualizar las fechas de la tarjeta con las del resumen</span>
        </label>
        {applyDates && datesPlan.applied.length > 0 && (
          <ul className="statement-dates">
            {datesPlan.applied.map((item) => (
              <li key={item.period}>
                {formatMonthLabel(item.period)}: cierre {formatDayLabel(item.closing)}, vencimiento {formatDayLabel(item.due)}
                {minimumLabel(item.minimumPaymentMinor, item.minimumPaymentUsdMinor)}
              </li>
            ))}
          </ul>
        )}
        {applyDates &&
          datesPlan.skipped.map((item) => (
            <p key={item.period} className="hint">
              Las fechas de {formatMonthLabel(item.period)} no se cambian:{' '}
              {item.reason === 'statement-paid' ? 'ese resumen ya tiene pagos' : 'no cumplen las reglas de la tarjeta'}
              {item.period === activePeriod && statement.minimumPayment !== null ? ', y el pago mínimo no se guarda.' : '.'}
            </p>
          ))}
        {!done && (
          <p className="warning">
            Si vas a mirar otra app, guardá antes lo que ya resolviste: después de un minuto fuera, la billetera se bloquea y
            se pierde lo que no guardaste.
          </p>
        )}
      </section>

      {(paymentsInfo.length > 0 || transfers.length > 0) && (
        <section className="backup-section" aria-label="Pagos y transferencias">
          {paymentsInfo.length > 0 && (
            <p className="hint">
              El banco registró pagos por {signedMoney(Math.abs(bankPaid), 'ARS')}. En la app, el resumen de{' '}
              {previous === null ? 'antes' : formatMonthLabel(previous)} tiene pagos por {money(appPaidArs, 'ARS')}
              {appPaidUsd > 0 && ` y ${money(appPaidUsd, 'USD')}`}. Los pagos se cargan en Tarjetas.
            </p>
          )}
          {transfers.map((info, index) => (
            <p key={index} className="hint">
              Pasó {money(Math.abs(info.usd), 'USD')} a pesos
              {info.rateMilli !== null && ` a ${rateLabel(info.rateMilli)}`}. Si la pagaste en pesos, cargala en Tarjetas como
              pago en pesos con esa cotización.
            </p>
          ))}
        </section>
      )}

      {done && (
        <p className="status" role="status">
          Listo: no queda nada pendiente. Borrá el PDF de Archivos: no está cifrado.
        </p>
      )}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {status !== null && (
        <p className="status" role="status">
          {status}
        </p>
      )}

      {pending.length > 0 && (
        <section className="backup-section" aria-label="Consumos pendientes">
          <h2>{plural(pending.length, 'consumo pendiente', 'consumos pendientes')}</h2>
          {byDay(pending).map((group) => (
            <div key={group.date} className="import-day">
              <h3>{formatDayLabel(group.date)}</h3>
              <ul className="import-list">
                {group.items.map((item) => {
                  const { line, plan, purchase, outOfPeriod } = item;
                  const choice = lineChoice(item);
                  const taken = takenFor(line);
                  const candidates = plan === null ? matchCardCandidates(line, activeCard.id, snapshot.transactions, taken) : [plan];
                  const cancels = cancelCandidates(line, plannedCard, snapshot.transactions, activePeriod, taken);
                  return (
                    <li key={line.key} className="import-row">
                      <div className="import-row-head">
                        <span className="import-row-time">{installmentLabel(line)}</span>
                        <span className="import-row-amount">{lineAmount(line)}</span>
                      </div>
                      <p>{line.reference}</p>
                      {purchase?.rest === true && <p className="hint">Se carga lo que falta: {purchase.note}.</p>}
                      {outOfPeriod !== null && (
                        <p className="hint">La app la pone en el resumen de {formatMonthLabel(outOfPeriod)}.</p>
                      )}
                      {plan !== null && (
                        <p className="hint">Esta compra ya está cargada: marcala como esa compra o ignorala.</p>
                      )}

                      {candidates.map((tx) => (
                        <div key={tx.id} className="import-match">
                          <p>
                            {plan === null ? '¿Es esta?' : 'La compra:'} {txLabel(tx)}
                          </p>
                          <button
                            type="button"
                            className="chip"
                            aria-pressed={choice?.kind === 'match' && choice.transactionId === tx.id}
                            disabled={busy}
                            onClick={() => {
                              toggle(line.key, choice, { kind: 'match', transactionId: tx.id });
                            }}
                          >
                            {plan === null ? 'Ya lo cargué' : 'Es esta compra'}
                          </button>
                        </div>
                      ))}

                      {cancels.map((tx) => (
                        <div key={tx.id} className="import-match">
                          <p>¿Es la devolución de esta compra? {txLabel(tx)}</p>
                          <button
                            type="button"
                            className="chip"
                            aria-pressed={choice?.kind === 'cancel' && choice.transactionId === tx.id}
                            disabled={busy}
                            onClick={() => {
                              toggle(line.key, choice, { kind: 'cancel', transactionId: tx.id });
                            }}
                          >
                            Anular la compra
                          </button>
                        </div>
                      ))}
                      {line.credit && cancels.length === 0 && (
                        <p className="hint">Es una devolución o una bonificación: no hay una compra igual para anular.</p>
                      )}

                      <div className="import-row-actions">
                        {purchase !== null ? (
                          <select
                            aria-label={`Categoría de ${line.reference}`}
                            value={choice?.kind === 'category' ? choice.categoryId : ''}
                            disabled={busy}
                            onChange={(event) => {
                              const categoryId = event.target.value;
                              choose(line.key, categoryId === '' ? { kind: 'none' } : { kind: 'category', categoryId });
                            }}
                          >
                            <option value="">Categoría…</option>
                            {expenseCategories.map((category) => (
                              <option key={category.id} value={category.id}>
                                {categoryLabel(category)}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span />
                        )}
                        <button
                          type="button"
                          className="chip"
                          aria-pressed={choice?.kind === 'ignore'}
                          disabled={busy}
                          onClick={() => {
                            toggle(line.key, choice, { kind: 'ignore' });
                          }}
                        >
                          Ignorar
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </section>
      )}

      {classified.charges.length > 0 && (
        <section className="backup-section" aria-label="Cargos">
          <h2>Intereses, impuestos y otros cargos</h2>
          {chargesCategory === null && (
            <div className="import-match">
              <p>Para estos cargos, la app propone la categoría «{CHARGES_CATEGORY.name}».</p>
              <button type="button" className="chip" disabled={busy} onClick={createChargesCategory}>
                Crear «{CHARGES_CATEGORY.name}»
              </button>
            </div>
          )}
          <ul className="import-list">
            {classified.charges.map((charge) => {
              const choice = chargeChoice(charge);
              return (
                <li key={charge.key} className="import-row">
                  <div className="import-row-head">
                    <span className="import-row-time">{formatDayLabel(statement.dates.closing)}</span>
                    <span className="import-row-amount">
                      {charge.credit ? '+ ' : ''}
                      {money(charge.amountMinor, charge.currency)}
                    </span>
                  </div>
                  <p>{charge.label}</p>
                  {charge.credit && <p className="hint">Es una bonificación: solo se puede ignorar.</p>}
                  <div className="import-row-actions">
                    {charge.credit ? (
                      <span />
                    ) : (
                      <select
                        aria-label={`Categoría de ${charge.label}`}
                        value={choice?.kind === 'category' ? choice.categoryId : ''}
                        disabled={busy}
                        onChange={(event) => {
                          const categoryId = event.target.value;
                          choose(charge.key, categoryId === '' ? { kind: 'none' } : { kind: 'category', categoryId });
                        }}
                      >
                        <option value="">Categoría…</option>
                        {expenseCategories.map((category) => (
                          <option key={category.id} value={category.id}>
                            {categoryLabel(category)}
                          </option>
                        ))}
                      </select>
                    )}
                    <button
                      type="button"
                      className="chip"
                      aria-pressed={choice?.kind === 'ignore'}
                      disabled={busy}
                      onClick={() => {
                        toggle(charge.key, choice, { kind: 'ignore' });
                      }}
                    >
                      Ignorar
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {!done && (
        <div className="import-save">
          <button type="button" disabled={busy || !canSave} onClick={save}>
            {busy ? 'Guardando…' : decisions.length === 0 && datesToApply.length > 0 ? 'Guardar las fechas' : `Guardar (${String(decisions.length)})`}
          </button>
        </div>
      )}

      {classified.processed.length > 0 && (
        <section className="backup-section" aria-label="Ya procesadas">
          <button
            type="button"
            className="secondary"
            aria-expanded={showProcessed}
            onClick={() => {
              setShowProcessed(!showProcessed);
            }}
          >
            {showProcessed ? 'Ocultar procesadas' : `Ver procesadas (${String(classified.processed.length)})`}
          </button>
          {showProcessed && (
            <ul className="import-list">
              {classified.processed.map(({ item, mark }) => (
                <li key={item.key} className="import-row">
                  <div className="import-row-head">
                    <span className="import-row-time">
                      {item.kind === 'line' ? formatDayLabel(item.date) : formatDayLabel(statement.dates.closing)}
                    </span>
                    <span className="import-row-amount">
                      {item.kind === 'line' ? lineAmount(item) : money(item.amountMinor, item.currency)}
                    </span>
                  </div>
                  <p>{item.kind === 'line' ? item.reference : item.label}</p>
                  <p className="hint">{decisionLabel(mark.decision)}</p>
                  {(mark.decision === 'matched' || mark.decision === 'ignored') && (
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => {
                        unmark(mark.id);
                      }}
                    >
                      Volver a pendientes
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  );
}
