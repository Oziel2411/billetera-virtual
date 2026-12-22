import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { looksLikePdf, orderAccounts, orderCategories, readCardStatement, readMpReport } from '../app';
import type { ImportDecisionInput, VaultSnapshot, VaultStore } from '../app';
import {
  DEFAULT_ACCOUNTS,
  classifyRows,
  creditLabel,
  creditsMatchingPurchase,
  formatDayLabel,
  formatMoney,
  isConsumerCredit,
  isCreditMark,
  linkedTransactionIds,
  matchCandidates,
} from '../domain';
import type { Category, GaliciaStatement, LocalDate, MpReport, MpRow, PendingRow, ProcessedRow } from '../domain';
import { CardStatementImport } from './CardStatementImport';
import { CreditForm } from './CreditsSection';
import {
  importBatchErrorMessage,
  importFileErrorMessage,
  statementFileErrorMessage,
  creditErrorMessage,
  unmarkErrorMessage,
} from './error-messages';
import { decisionLabel, plural, rowHint } from './import-text';

/** Lo que el usuario eligió para una fila, todavía sin guardar. */
type RowChoice =
  | { readonly kind: 'category'; readonly categoryId: string }
  | { readonly kind: 'match'; readonly transactionId: string }
  | { readonly kind: 'ignore' }
  | { readonly kind: 'cancel' };

type YieldChoice = 'register' | 'ignore' | 'split' | null;

const MP_ACCOUNT_ID = DEFAULT_ACCOUNTS.find((account) => account.name === 'Mercado Pago')?.id ?? null;
const YIELDS_NOTE = 'Rendimientos de Mercado Pago';

function money(amountMinor: number): string {
  return Number.isSafeInteger(amountMinor) ? formatMoney({ amountMinor, currency: 'ARS' }) : '—';
}

function signed(row: MpRow): string {
  return `${row.direction === 'out' ? '−' : '+'} ${money(row.amountMinor)}`;
}

/** Agrupa por día, en el orden en que llegan (ya vienen de lo más nuevo a lo más viejo). */
function byDay<T extends { readonly row: MpRow }>(items: readonly T[]): { date: LocalDate; items: T[] }[] {
  const groups: { date: LocalDate; items: T[] }[] = [];
  for (const item of items) {
    const last = groups[groups.length - 1];
    if (last?.date === item.row.date) last.items.push(item);
    else groups.push({ date: item.row.date, items: [item] });
  }
  return groups;
}

function reportRange(report: MpReport): { first: LocalDate; last: LocalDate } | null {
  let first: LocalDate | null = null;
  let last: LocalDate | null = null;
  for (const row of report.rows) {
    if (first === null || row.date < first) first = row.date;
    if (last === null || row.date > last) last = row.date;
  }
  return first === null || last === null ? null : { first, last };
}

interface ImportScreenProps {
  readonly snapshot: VaultSnapshot;
  readonly store: VaultStore;
  readonly hidden: boolean;
}

/**
 * Importar el reporte de dinero en cuenta de Mercado Pago (docs/PLAN-F9.md §3) o el resumen en PDF de
 * la Visa de Galicia (docs/PLAN-R4.md §4). El PDF se reconoce por sus primeros bytes.
 */
export function ImportScreen({ snapshot, store, hidden }: ImportScreenProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const runningRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<MpReport | null>(null);
  const [statement, setStatement] = useState<GaliciaStatement | null>(null);
  /** La lectura del PDF en curso: se cancela si la pantalla se desmonta (por ejemplo, al bloquearse). */
  const readingRef = useRef<AbortController | null>(null);
  const [choices, setChoices] = useState<ReadonlyMap<string, RowChoice>>(new Map());
  const [notes, setNotes] = useState<ReadonlyMap<string, string>>(new Map());
  const [yieldChoice, setYieldChoice] = useState<YieldChoice>(null);
  const [yieldCategoryId, setYieldCategoryId] = useState<string | null>(null);
  const [accountChoice, setAccountChoice] = useState<string | null>(null);
  const [showProcessed, setShowProcessed] = useState(false);
  /** F11 (D9): la fila de una compra con Mercado Crédito que se está cargando como crédito. */
  const [creditFormKey, setCreditFormKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(
    () => () => {
      readingRef.current?.abort();
    },
    [],
  );

  const accounts = useMemo(
    () => orderAccounts(snapshot.accounts).filter((account) => account.currency === 'ARS'),
    [snapshot.accounts],
  );
  const expenseCategories = useMemo(() => orderCategories(snapshot.categories, 'expense'), [snapshot.categories]);
  const incomeCategories = useMemo(() => orderCategories(snapshot.categories, 'income'), [snapshot.categories]);
  const categoryById = useMemo(
    () => new Map(snapshot.categories.map((category) => [category.id, category])),
    [snapshot.categories],
  );

  const accountId =
    accountChoice !== null && accounts.some((account) => account.id === accountChoice)
      ? accountChoice
      : (accounts.find((account) => account.id === MP_ACCOUNT_ID) ?? accounts[0])?.id ?? null;
  const defaultIncomeId =
    incomeCategories.find((category) => category.name === 'Otros ingresos')?.id ?? incomeCategories[0]?.id ?? '';
  const yieldsCategory = yieldCategoryId ?? defaultIncomeId;

  const classified = useMemo(
    () => (report === null ? null : classifyRows(report, snapshot.importRows)),
    [report, snapshot.importRows],
  );

  // Con "Ver una por una", los rendimientos pasan a ser filas pendientes comunes.
  const pending: readonly PendingRow[] = useMemo(() => {
    if (classified === null) return [];
    if (yieldChoice !== 'split') return classified.pending;
    const asPending = classified.yields.map((row) => ({ row, refundOf: null }));
    return [...classified.pending, ...asPending].sort((a, b) =>
      a.row.date !== b.row.date ? (a.row.date < b.row.date ? 1 : -1) : a.row.time < b.row.time ? 1 : -1,
    );
  }, [classified, yieldChoice]);
  const yields = classified !== null && yieldChoice !== 'split' ? classified.yields : [];

  const linkedOnDisk = useMemo(() => linkedTransactionIds(snapshot.importRows), [snapshot.importRows]);

  /** Movimientos ya tomados: en disco y por "Ya lo cargué" en otras filas del lote. */
  function linkedFor(rowKey: string): Set<string> {
    const ids = new Set(linkedOnDisk);
    for (const [key, choice] of choices) if (key !== rowKey && choice.kind === 'match') ids.add(choice.transactionId);
    return ids;
  }

  const pendingKeys = new Set(pending.map((item) => item.row.key));
  // Los pares anulados se marcan solos, pero hay que guardarlos: si no, un reporte posterior con una sola
  // mitad la ofrecería como un gasto o un ingreso suelto.
  const pairCount = classified?.cancelledPairs.length ?? 0;
  const chosenCount =
    [...choices.keys()].filter((key) => pendingKeys.has(key)).length +
    (yields.length > 0 && (yieldChoice === 'register' || yieldChoice === 'ignore') ? 1 : 0) +
    pairCount;

  function choose(row: MpRow, choice: RowChoice | null): void {
    setStatus(null);
    setChoices((current) => {
      const next = new Map(current);
      if (choice === null) next.delete(row.key);
      else next.set(row.key, choice);
      return next;
    });
  }

  function toggle(row: MpRow, choice: RowChoice): void {
    const current = choices.get(row.key);
    const same =
      current !== undefined &&
      current.kind === choice.kind &&
      (current.kind !== 'match' || choice.kind !== 'match' || current.transactionId === choice.transactionId);
    choose(row, same ? null : choice);
  }

  function resetDecisions(): void {
    setChoices(new Map());
    setNotes(new Map());
    setYieldChoice(null);
  }

  async function onFile(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0];
    if (file === undefined || runningRef.current) return;
    runningRef.current = true;
    setBusy(true);
    setError(null);
    setStatus(null);
    const isPdf = await looksLikePdf(file).catch(() => false);
    try {
      if (isPdf) {
        const controller = new AbortController();
        readingRef.current = controller;
        setReport(null);
        setStatement(null);
        setStatus('Leyendo el resumen…');
        const next = await readCardStatement(file, controller.signal);
        setStatus(null);
        setStatement(next);
      } else {
        const next = await readMpReport(file);
        setStatement(null);
        setReport(next);
        resetDecisions();
        setShowProcessed(false);
      }
    } catch (e) {
      setReport(null);
      setStatement(null);
      setStatus(null);
      setError(isPdf ? statementFileErrorMessage(e) : importFileErrorMessage(e));
    } finally {
      readingRef.current = null;
      // Así se puede volver a elegir el mismo archivo (por ejemplo, después de un bloqueo).
      if (fileRef.current !== null) fileRef.current.value = '';
      runningRef.current = false;
      setBusy(false);
    }
  }

  function buildDecisions(): ImportDecisionInput[] {
    if (classified === null) return [];
    const decisions: ImportDecisionInput[] = [];
    for (const item of pending) {
      const choice = choices.get(item.row.key);
      if (choice === undefined) continue;
      // Una compra con Mercado Crédito no es un ingreso (D9 de docs/PLAN-F11.md): solo se puede ignorar.
      if (isConsumerCredit(item.row) && choice.kind !== 'ignore') continue;
      switch (choice.kind) {
        case 'category':
          decisions.push({
            kind: 'create',
            rows: [item.row],
            categoryId: choice.categoryId,
            note: notes.get(item.row.key) ?? '',
          });
          break;
        case 'match':
          decisions.push({ kind: 'match', row: item.row, transactionId: choice.transactionId });
          break;
        case 'ignore':
          decisions.push({ kind: 'ignore', rows: [item.row] });
          break;
        case 'cancel':
          if (item.refundOf !== null) {
            decisions.push({ kind: 'cancel-purchase', row: item.row, purchaseMarkId: item.refundOf.id });
          }
          break;
        default: {
          const _exhaustive: never = choice;
          return _exhaustive;
        }
      }
    }
    if (yields.length > 0 && yieldChoice === 'register') {
      decisions.push({ kind: 'create', rows: yields, categoryId: yieldsCategory, note: YIELDS_NOTE });
    } else if (yields.length > 0 && yieldChoice === 'ignore') {
      decisions.push({ kind: 'ignore', rows: yields });
    }
    // Los pares anulados se resuelven solos: se guardan con lo primero que guardes, o solos.
    if (classified.cancelledPairs.length > 0) {
      decisions.push({ kind: 'refunded', rows: classified.cancelledPairs.flat() });
    }
    return decisions;
  }

  async function save(): Promise<void> {
    if (runningRef.current || accountId === null) return;
    const decisions = buildDecisions();
    if (decisions.length === 0) return;
    runningRef.current = true;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const result = await store.importBatch({ accountId, decisions });
      resetDecisions();
      setStatus(
        `Guardado: ${plural(result.rows, 'fila', 'filas')}, ${plural(result.created, 'movimiento nuevo', 'movimientos nuevos')}.`,
      );
    } catch (e) {
      setError(importBatchErrorMessage(e));
    } finally {
      runningRef.current = false;
      setBusy(false);
    }
  }

  /** "Ya está cargado como crédito" (D9): se guarda en el momento, fila por fila. */
  async function linkCredit(row: MpRow, creditId: string): Promise<void> {
    if (runningRef.current) return;
    runningRef.current = true;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      await store.linkImportToCredit(row.key, creditId);
      choose(row, null);
      setStatus('La fila quedó vinculada al crédito.');
    } catch (e) {
      setError(creditErrorMessage(e));
    } finally {
      runningRef.current = false;
      setBusy(false);
    }
  }

  async function unmark(item: ProcessedRow): Promise<void> {
    if (runningRef.current) return;
    runningRef.current = true;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      await store.unmarkImportRow(item.mark.id);
      setStatus('La fila volvió a pendientes.');
    } catch (e) {
      setError(unmarkErrorMessage(e));
    } finally {
      runningRef.current = false;
      setBusy(false);
    }
  }

  function categoryLabel(category: Category | undefined): string {
    return category === undefined ? 'Categoría desconocida' : `${category.icon} ${category.name}`;
  }

  const range = report === null ? null : reportRange(report);
  const outCount = report?.rows.filter((row) => row.direction === 'out').length ?? 0;
  const inCount = (report?.rows.length ?? 0) - outCount;
  const yieldsTotal = yields.reduce((sum, row) => sum + row.amountMinor, 0);
  const done = classified !== null && pending.length === 0 && yields.length === 0 && pairCount === 0;

  return (
    <main className="import-screen" hidden={hidden}>
      <header className="home-header">
        <h1>Importar</h1>
      </header>

      <section className="backup-section">
        <p className="hint">
          Elegí el reporte de dinero en cuenta de Mercado Pago (.csv) o el resumen de la Visa de Galicia (.pdf).
          La app te muestra lo que todavía no cargaste.
        </p>
        <label className="field">
          <span>Reporte (.csv) o resumen (.pdf)</span>
          <input
            ref={fileRef}
            type="file"
            accept=".csv,text/csv,.pdf,application/pdf"
            disabled={busy}
            onChange={(event) => {
              void onFile(event);
            }}
          />
        </label>
      </section>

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

      {statement !== null && <CardStatementImport key={statement.dates.closing} statement={statement} snapshot={snapshot} store={store} />}

      {report !== null && classified !== null && (
        <>
          <section className="backup-section import-summary" aria-label="Resumen del reporte">
            <p>
              {range === null
                ? 'El reporte no tiene movimientos.'
                : `Del ${formatDayLabel(range.first)} al ${formatDayLabel(range.last)}: ${plural(outCount, 'salida', 'salidas')} y ${plural(inCount, 'entrada', 'entradas')}.`}
            </p>
            {classified.cancelledPairs.length > 0 && (
              <p className="hint">
                {plural(classified.cancelledPairs.length, 'compra anulada', 'compras anuladas')} con su
                reintegro: no se {classified.cancelledPairs.length === 1 ? 'importa' : 'importan'} (se marca al
                guardar).
              </p>
            )}
            {report.zeroRows > 0 && (
              <p className="hint">
                {plural(report.zeroRows, 'fila en cero', 'filas en cero')}: no se{' '}
                {report.zeroRows === 1 ? 'importa' : 'importan'}.
              </p>
            )}
            <label className="field">
              <span>Cuenta para los movimientos nuevos</span>
              <select
                value={accountId ?? ''}
                disabled={busy}
                onChange={(event) => {
                  setAccountChoice(event.target.value);
                }}
              >
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name}
                  </option>
                ))}
              </select>
            </label>
            {!done && (
              <p className="warning">
                Si vas a mirar Mercado Pago, guardá antes lo que ya resolviste: después de un minuto fuera de la
                app, la billetera se bloquea y se pierde lo que no guardaste.
              </p>
            )}
          </section>

          {done && (
            <p className="status" role="status">
              Listo: no queda nada pendiente. Borrá el archivo de Descargas y de iCloud Drive: no está cifrado.
            </p>
          )}

          {yields.length > 0 && (
            <section className="backup-section" aria-label="Rendimientos">
              <div className="import-row">
                <p>
                  <strong>Parecen rendimientos:</strong> {plural(yields.length, 'acreditación', 'acreditaciones')},{' '}
                  {money(yieldsTotal)}.
                </p>
                <p className="hint">Se registran como un solo ingreso, con la fecha del último.</p>
                <label className="field">
                  <span>Categoría</span>
                  <select
                    value={yieldsCategory}
                    disabled={busy}
                    onChange={(event) => {
                      setYieldCategoryId(event.target.value);
                    }}
                  >
                    {incomeCategories.map((category) => (
                      <option key={category.id} value={category.id}>
                        {categoryLabel(category)}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="backup-actions">
                  <button
                    type="button"
                    className="chip"
                    aria-pressed={yieldChoice === 'register'}
                    disabled={busy || yieldsCategory === ''}
                    onClick={() => {
                      setYieldChoice(yieldChoice === 'register' ? null : 'register');
                    }}
                  >
                    Registrar como un ingreso
                  </button>
                  <button
                    type="button"
                    className="chip"
                    aria-pressed={yieldChoice === 'ignore'}
                    disabled={busy}
                    onClick={() => {
                      setYieldChoice(yieldChoice === 'ignore' ? null : 'ignore');
                    }}
                  >
                    Ignorar
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => {
                      setYieldChoice('split');
                    }}
                  >
                    Ver una por una
                  </button>
                </div>
              </div>
            </section>
          )}

          {pending.length > 0 && (
            <section className="backup-section" aria-label="Pendientes">
              <h2>{plural(pending.length, 'pendiente', 'pendientes')}</h2>
              {byDay(pending).map((group) => (
                <div key={group.date} className="import-day">
                  <h3>{formatDayLabel(group.date)}</h3>
                  <ul className="import-list">
                    {group.items.map((item) => {
                      const { row, refundOf } = item;
                      const choice = choices.get(row.key);
                      const consumerCredit = isConsumerCredit(row);
                      // En el formato viejo no hay PAYMENT_METHOD: una entrada digital_currency puede serlo (D9).
                      const maybeCredit =
                        !consumerCredit &&
                        row.direction === 'in' &&
                        row.type === 'SETTLEMENT' &&
                        row.paymentMethod === 'digital_currency' &&
                        row.paymentMethodDetail === '';
                      const creditMatches =
                        consumerCredit || maybeCredit
                          ? creditsMatchingPurchase(snapshot.credits, row.date, row.amountMinor, 'ARS').filter(
                              // Un crédito que ya tiene su fila del reporte no es la compra de otra fila igual.
                              (credit) => !snapshot.importRows.some((mark) => isCreditMark(mark) && mark.creditId === credit.id),
                            )
                          : [];
                      const categories = row.direction === 'out' ? expenseCategories : incomeCategories;
                      const candidates =
                        refundOf === null && !consumerCredit
                          ? matchCandidates(row, snapshot.transactions, snapshot.categories, linkedFor(row.key))
                          : [];
                      const purchase =
                        refundOf === null
                          ? undefined
                          : snapshot.transactions.find((tx) => tx.id === refundOf.transactionId);
                      return (
                        <li key={row.key} className="import-row">
                          <div className="import-row-head">
                            <span className="import-row-time">{row.time}</span>
                            <span className="import-row-amount">{signed(row)}</span>
                          </div>
                          <p className="hint">{rowHint(row)}</p>

                          {refundOf !== null && (
                            <div className="import-match">
                              <p>
                                Reintegro de un gasto que ya cargaste
                                {purchase !== undefined &&
                                  `: ${categoryLabel(categoryById.get(purchase.categoryId))} ${money(purchase.amountMinor)} · ${formatDayLabel(purchase.date)}`}
                                .
                              </p>
                              {purchase?.amountMinor === row.amountMinor ? (
                                <button
                                  type="button"
                                  className="chip"
                                  aria-pressed={choice?.kind === 'cancel'}
                                  disabled={busy}
                                  onClick={() => {
                                    toggle(row, { kind: 'cancel' });
                                  }}
                                >
                                  Anular el gasto
                                </button>
                              ) : (
                                <p className="hint">El monto no coincide: cargalo como ingreso o ignoralo.</p>
                              )}
                            </div>
                          )}

                          {candidates.map((tx) => (
                            <div key={tx.id} className="import-match">
                              <p>
                                ¿Ya lo cargaste? {categoryLabel(categoryById.get(tx.categoryId))} {money(tx.amountMinor)} ·{' '}
                                {formatDayLabel(tx.date)}
                                {tx.note !== '' && ` · ${tx.note}`}
                                {tx.recurringRuleId !== undefined && ' · Recurrente'}
                              </p>
                              <button
                                type="button"
                                className="chip"
                                aria-pressed={choice?.kind === 'match' && choice.transactionId === tx.id}
                                disabled={busy}
                                onClick={() => {
                                  toggle(row, { kind: 'match', transactionId: tx.id });
                                }}
                              >
                                Ya lo cargué
                              </button>
                            </div>
                          ))}

                          {maybeCredit && <p className="hint">¿Es una compra con Mercado Crédito?</p>}
                          {creditMatches.map((credit) => (
                            <div key={credit.id} className="import-match">
                              <p>Parece «{creditLabel(credit, snapshot.categories)}», que ya cargaste como crédito.</p>
                              <button
                                type="button"
                                className="chip"
                                disabled={busy}
                                onClick={() => {
                                  void linkCredit(row, credit.id);
                                }}
                              >
                                Ya está cargado como crédito
                              </button>
                            </div>
                          ))}

                          <div className="import-row-actions">
                            {(consumerCredit || maybeCredit) && (
                              <button
                                type="button"
                                className={consumerCredit && creditMatches.length === 0 ? undefined : 'chip'}
                                aria-expanded={creditFormKey === row.key}
                                disabled={busy}
                                onClick={() => {
                                  setCreditFormKey(creditFormKey === row.key ? null : row.key);
                                }}
                              >
                                Cargar como crédito
                              </button>
                            )}
                            {!consumerCredit && (
                              <select
                                aria-label={`Categoría de la fila de las ${row.time}`}
                                value={choice?.kind === 'category' ? choice.categoryId : ''}
                                disabled={busy}
                                onChange={(event) => {
                                  const categoryId = event.target.value;
                                  choose(row, categoryId === '' ? null : { kind: 'category', categoryId });
                                }}
                              >
                                <option value="">Categoría…</option>
                                {categories.map((category) => (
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
                                toggle(row, { kind: 'ignore' });
                              }}
                            >
                              Ignorar
                            </button>
                          </div>

                          {creditFormKey === row.key && (
                            <CreditForm
                              snapshot={snapshot}
                              store={store}
                              initial={{ purchaseDate: row.date, amountMinor: row.amountMinor }}
                              importKey={row.key}
                              submitLabel="Guardar como crédito"
                              onDone={() => {
                                setCreditFormKey(null);
                                choose(row, null);
                                setStatus('La fila se cargó como crédito.');
                              }}
                              onCancel={() => {
                                setCreditFormKey(null);
                              }}
                            />
                          )}

                          {choice?.kind === 'category' && (
                            <label className="field">
                              <span>Nota (opcional)</span>
                              <input
                                type="text"
                                maxLength={200}
                                value={notes.get(row.key) ?? ''}
                                disabled={busy}
                                onChange={(event) => {
                                  const text = event.target.value;
                                  setNotes((current) => new Map(current).set(row.key, text));
                                }}
                              />
                            </label>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </section>
          )}

          {!done && (
            <div className="import-save">
              <button
                type="button"
                disabled={busy || chosenCount === 0 || accountId === null}
                onClick={() => {
                  void save();
                }}
              >
                {busy ? 'Guardando…' : `Guardar (${String(chosenCount)})`}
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
                  {classified.processed.map((item) => (
                    <li key={item.row.key} className="import-row">
                      <div className="import-row-head">
                        <span className="import-row-time">
                          {formatDayLabel(item.row.date)} · {item.row.time}
                        </span>
                        <span className="import-row-amount">{signed(item.row)}</span>
                      </div>
                      <p className="hint">{decisionLabel(item.mark.decision)}</p>
                      {(item.mark.decision === 'matched' || item.mark.decision === 'ignored' || item.mark.decision === 'credit') && (
                        <button
                          type="button"
                          className="secondary"
                          disabled={busy}
                          onClick={() => {
                            void unmark(item);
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
      )}
    </main>
  );
}
