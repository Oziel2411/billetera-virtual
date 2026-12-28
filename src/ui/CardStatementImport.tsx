import { useMemo, useRef, useState } from 'react';
import { orderCards, orderCategories } from '../app';
import type { CardStatementDecision, VaultSnapshot, VaultStore } from '../app';
import {
  PERIOD_WARNING_DAYS,
  cancelCandidates,
  cardDaysFrom,
  cardIdForLast4,
  classifyStatement,
  formatDayLabel,
  formatMoney,
  formatMonthLabel,
  installmentLink,
  matchCardCandidates,
  planStatementDates,
  redateImported,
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
import { CategorySelect } from './CategorySelect';
import { cardErrorMessage, cardStatementBatchErrorMessage, unmarkErrorMessage } from './error-messages';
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

/**
 * La tarjeta del resumen (R5): la que ya tiene resúmenes de esos últimos 4, aunque esté archivada. Si no,
 * `null`: la elige el usuario, para no mezclar los consumos de dos tarjetas.
 */
function knownCard(statement: GaliciaStatement, snapshot: VaultSnapshot): Card | null {
  const known = cardIdForLast4(statement.cards.map((item) => item.last4), snapshot.importRows, snapshot.transactions);
  return snapshot.cards.find((item) => item.id === known) ?? null;
}

/** El valor de la opción "Nueva tarjeta…". */
const NEW_CARD = 'nueva tarjeta';

interface StatementCardFormProps {
  readonly statement: GaliciaStatement;
  readonly store: VaultStore;
  readonly onCreated: (card: Card) => void;
  /** Vuelve sin crearla; no está si no hay otra tarjeta para elegir. */
  readonly onCancel?: (() => void) | undefined;
}

/** Crear la tarjeta con los datos del resumen (R5): los días salen del PDF; el nombre se puede cambiar. */
function StatementCardForm({ statement, store, onCreated, onCancel }: StatementCardFormProps) {
  const days = cardDaysFrom(statement.dates);
  const [name, setName] = useState(`Visa Galicia ${statement.cards[0]?.last4 ?? ''}`.trim());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);

  async function create(): Promise<void> {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      onCreated(await store.createCard({ name, ...days }));
    } catch (e) {
      setError(cardErrorMessage(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <form
      className="new-category"
      onSubmit={(event) => {
        event.preventDefault();
        void create();
      }}
    >
      <label className="field">
        <span>Nombre de la tarjeta nueva</span>
        <input
          type="text"
          value={name}
          required
          autoComplete="off"
          disabled={busy}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
      </label>
      <p className="hint">
        Cierra cerca del {days.closingDay} y vence cerca del {days.dueDay}, según el resumen.
      </p>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="card-actions">
        <button type="submit" disabled={busy}>
          Crear tarjeta
        </button>
        {onCancel !== undefined && (
          <button type="button" className="secondary" disabled={busy} onClick={onCancel}>
            Cancelar
          </button>
        )}
      </div>
    </form>
  );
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
  const [creatingCard, setCreatingCard] = useState(false);
  const [applyDates, setApplyDates] = useState(true);
  const [choices, setChoices] = useState<ReadonlyMap<string, Choice>>(new Map());
  const [showProcessed, setShowProcessed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const cards = useMemo(() => orderCards(snapshot.cards), [snapshot.cards]);
  const expenseCategories = useMemo(() => orderCategories(snapshot.categories, 'expense'), [snapshot.categories]);
  const categoryById = useMemo(() => new Map(snapshot.categories.map((c) => [c.id, c])), [snapshot.categories]);
  const chargesCategory = expenseCategories.find((category) => category.name === CHARGES_CATEGORY.name) ?? null;

  const known = knownCard(statement, snapshot);
  const card = cards.find((item) => item.id === (cardChoice ?? known?.id)) ?? null;
  const period = card === null ? null : statementPeriodOf(card, statement.dates.closing);

  const datesPlan = useMemo(() => {
    if (card === null || period === null) return null;
    if (!applyDates) return { card, applied: [], skipped: [] };
    return planStatementDates(card, period.period, statement.dates, snapshot.cardPayments, statement.minimumPayment, snapshot.transactions, snapshot.importRows);
  }, [card, period, applyDates, statement.dates, statement.minimumPayment, snapshot.cardPayments, snapshot.transactions, snapshot.importRows]);

  /** Los movimientos como quedan con las fechas del PDF, igual que al guardar. */
  const transactions = useMemo(() => {
    if (card === null || datesPlan === null) return snapshot.transactions;
    const changed = redateImported(card, datesPlan.card, snapshot.transactions, snapshot.importRows);
    const byId = new Map(changed.map((tx) => [tx.id, tx]));
    return changed.length === 0 ? snapshot.transactions : snapshot.transactions.map((tx) => byId.get(tx.id) ?? tx);
  }, [card, datesPlan, snapshot.transactions, snapshot.importRows]);

  const classified = useMemo(
    () =>
      datesPlan === null || period === null
        ? null
        : classifyStatement(statement, datesPlan.card, period.period, transactions, snapshot.importRows),
    [statement, datesPlan, period, transactions, snapshot.importRows],
  );

  const last4 = statement.cards.map((item) => item.last4).join(', ');
  /** Cambia de tarjeta. Lo ya elegido se pierde solo si es otra. */
  function selectCard(id: string): void {
    setCreatingCard(false);
    if (id === card?.id) return;
    setCardChoice(id);
    setChoices(new Map());
    setStatus(null);
    setError(null);
  }

  const cardField = (
    <>
      {cards.length > 0 && (
        <label className="field">
          <span>Tarjeta de la app</span>
          <select
            value={creatingCard ? NEW_CARD : (card?.id ?? '')}
            disabled={busy}
            onChange={(event) => {
              if (event.target.value === NEW_CARD) setCreatingCard(true);
              else selectCard(event.target.value);
            }}
          >
            {card === null && (
              <option value="" disabled>
                Elegí una
              </option>
            )}
            {cards.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
            <option value={NEW_CARD}>➕ Nueva tarjeta…</option>
          </select>
        </label>
      )}
      {(cards.length === 0 || creatingCard) && (
        <StatementCardForm
          statement={statement}
          store={store}
          onCreated={(created) => {
            selectCard(created.id);
          }}
          onCancel={
            cards.length === 0
              ? undefined
              : () => {
                  setCreatingCard(false);
                }
          }
        />
      )}
    </>
  );

  if (card === null) {
    return (
      <section className="backup-section import-summary" aria-label="Tarjeta del resumen">
        <p>
          Es el resumen de una tarjeta terminada en {last4}, que cierra el {formatDayLabel(statement.dates.closing)}.
        </p>
        <p className="hint">
          {known !== null
            ? known.archived
              ? `Los otros resúmenes de esta tarjeta están en «${known.name}», que está archivada. Si lo importás a otra, se pueden repetir compras.`
              : `Los otros resúmenes de esta tarjeta están en «${known.name}».`
            : cards.length === 0
              ? 'Todavía no tenés tarjetas en la app. Creala con los datos del resumen.'
              : 'Todavía no importaste un resumen de esa tarjeta. Elegí a cuál corresponde o creá una nueva.'}
        </p>
        {cardField}
      </section>
    );
  }
  if (period === null || datesPlan === null || classified === null) {
    return (
      <p className="warning" role="alert">
        No se pudo ubicar este resumen en la tarjeta.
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
    // Si puede ser una compra que ya está, no se propone crearla otra vez (R5).
    if (candidatesFor(item).length > 0) return undefined;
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

  /** Las compras que pueden ser esta línea. */
  function candidatesFor(item: StatementPending): readonly Transaction[] {
    if (item.plan !== null) return [item.plan];
    return matchCardCandidates(item.line, plannedCard, activePeriod, transactions, takenFor(item.line));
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
    // Las cuotas de una compra que ya está se marcan solas (decisión 6). Primero: una compra igual del mismo
    // día se distingue porque esta cuota ya tiene la suya.
    for (const auto of classified?.auto ?? []) {
      decisions.push({ kind: 'match', line: auto.line, transactionId: auto.transactionId });
    }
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
    return decisions;
  }

  const decisions = buildDecisions();
  const datesToApply = applyDates ? datesPlan.applied : [];
  // Con "Nueva tarjeta" abierta no se guarda: todavía no se sabe en cuál.
  const canSave = !creatingCard && (decisions.length > 0 || datesToApply.length > 0);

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
      // Lo que se dejó sin categoría a propósito sigue así: la sugerencia no vuelve sola.
      setChoices((current) => new Map([...current].filter(([, choice]) => choice.kind === 'none')));
      setCardChoice(activeCard.id);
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
    setCardChoice(activeCard.id);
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
  const older = classified.auto.filter((item) => item.extends === true).length;
  const same = classified.auto.length - older;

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
          Tarjeta terminada en {last4}. Total a pagar:{' '}
          {signedMoney(statement.total.ars, 'ARS')}
          {statement.total.usd !== 0 && ` y ${signedMoney(statement.total.usd, 'USD')}`}.
        </p>
        {cardField}
        {Math.abs(period.daysOff) > PERIOD_WARNING_DAYS && (
          <p className="warning">
            El cierre del PDF está a {plural(Math.abs(period.daysOff), 'día', 'días')} del que espera la app para esta
            tarjeta. ¿Elegiste la tarjeta correcta?
          </p>
        )}
        <p className="hint">
          Va al resumen de {formatMonthLabel(activePeriod)} de {activeCard.name}.
          {same > 0 &&
            ` ${plural(same, 'cuota de una compra que ya tenés', 'cuotas de compras que ya tenés')}: se ${same === 1 ? 'marca' : 'marcan'} sola${same === 1 ? '' : 's'} al guardar.`}
          {older > 0 &&
            ` ${plural(older, 'cuota más vieja', 'cuotas más viejas')} de compras que ya tenés: se ${older === 1 ? 'suma' : 'suman'} a la misma compra al guardar, sin duplicarla.`}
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
                  const candidates = candidatesFor(item);
                  const cancels = cancelCandidates(line, plannedCard, transactions, activePeriod, takenFor(line));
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
                          {installmentLink(line, plannedCard, tx, activePeriod) === 'extends' && (
                            <p className="hint">Es de un resumen más nuevo: se le suma esta cuota.</p>
                          )}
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

                      {plan === null && candidates.length > 0 && choice?.kind === 'category' && (
                        <p className="warning" role="alert">
                          Se va a cargar como otra compra. Si es la misma, tocá «Ya lo cargué»: si no, queda dos veces.
                        </p>
                      )}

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
                          <CategorySelect
                            label={`Categoría de ${line.reference}`}
                            value={choice?.kind === 'category' ? choice.categoryId : ''}
                            categories={expenseCategories}
                            kind="expense"
                            store={store}
                            disabled={busy}
                            decided={choice !== undefined && choice.kind !== 'category'}
                            onChange={(categoryId) => {
                              choose(line.key, categoryId === '' ? { kind: 'none' } : { kind: 'category', categoryId });
                            }}
                          />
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
                      <CategorySelect
                        label={`Categoría de ${charge.label}`}
                        value={choice?.kind === 'category' ? choice.categoryId : ''}
                        categories={expenseCategories}
                        kind="expense"
                        store={store}
                        disabled={busy}
                        decided={choice !== undefined && choice.kind !== 'category'}
                        onChange={(categoryId) => {
                          choose(charge.key, categoryId === '' ? { kind: 'none' } : { kind: 'category', categoryId });
                        }}
                      />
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
