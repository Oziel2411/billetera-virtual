import { useMemo, useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import type { VaultSnapshot, VaultStore } from '../app';
import {
  AmountParseError,
  compareGoals,
  formatAmountInput,
  goalProgress,
  parseAmountInput,
  savedByCurrency,
  todayIn,
} from '../domain';
import type { Currency, Goal, GoalInput, GoalMovementKind, GoalProgress, LocalDate } from '../domain';
import { draftErrorMessage, goalErrorMessage } from './error-messages';
import {
  amountsText,
  doneText,
  goalMoney,
  movementText,
  movementsNewestFirst,
  statusLines,
  totalsText,
  yearForMonth,
  yearOptions,
} from './goal-text';
import { MONTH_OPTIONS } from './recurring-text';

interface GoalsScreenProps {
  readonly snapshot: VaultSnapshot;
  readonly store: VaultStore;
  readonly onBack: () => void;
}

/** Una tarea del store con su mensaje de éxito. Los errores se muestran con `goalErrorMessage`. */
type Run = (task: () => Promise<string>) => Promise<void>;

/** El avance, o `null` si una suma desborda: esa tarjeta dice "No disponible" y el resto se ve igual. */
function safeProgress(goal: Goal, today: LocalDate): GoalProgress | null {
  try {
    return goalProgress(goal, today);
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

/** Barra fina con SVG: el ancho va en un atributo, porque la CSP no permite estilos inline. */
function Bar({ percent }: { readonly percent: number }) {
  const width = Math.min(100, Math.max(0, percent));
  return (
    <svg className="summary-bar" viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <rect className="summary-bar-track" x="0" y="0" width="100" height="4" rx="2" />
      <rect className="summary-bar-fill" x="0" y="0" width={width} height="4" rx="2" />
    </svg>
  );
}

/** Los objetivos de ahorro (docs/PLAN-F6.md). Se abre desde Cargar, como Recurrentes. */
export function GoalsScreen({ snapshot, store, onBack }: GoalsScreenProps) {
  const [editing, setEditing] = useState<string | null>(null); // 'new' o el id del objetivo
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const today = todayIn(new Date());

  const active = useMemo(() => snapshot.goals.filter((goal) => !goal.archived).sort(compareGoals), [snapshot.goals]);
  const finished = useMemo(
    () => snapshot.goals.filter((goal) => goal.archived).sort((a, b) => a.name.localeCompare(b.name, 'es')),
    [snapshot.goals],
  );
  const progress = useMemo(
    () => new Map(snapshot.goals.map((goal) => [goal.id, safeProgress(goal, today)])),
    [snapshot.goals, today],
  );
  const totals = useMemo(() => {
    try {
      return totalsText(savedByCurrency(active), new Set(active.map((goal) => goal.currency)));
    } catch (e) {
      if (e instanceof RangeError) return 'En objetivos: no disponible';
      throw e;
    }
  }, [active]);

  const run: Run = async (task) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      setStatus(await task());
    } catch (e) {
      setError(goalErrorMessage(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  function finishForm(message: string): void {
    setEditing(null);
    setStatus(message);
    window.scrollTo(0, 0);
  }

  function startEdit(id: string): void {
    setEditing(id);
    setStatus(null);
    setError(null);
    window.scrollTo(0, 0);
  }

  const editingGoal = editing !== null && editing !== 'new' ? snapshot.goals.find((goal) => goal.id === editing) : undefined;

  return (
    <main className="goals-screen">
      <header className="home-header">
        <h1>Objetivos</h1>
        <button type="button" className="secondary" onClick={onBack}>
          Volver a Cargar
        </button>
      </header>
      <p className="hint">Los aportes no son gastos: no cambian el Resumen.</p>
      {totals !== null && <p className="goal-totals">{totals}</p>}
      <p className="status" aria-live="polite">
        {status}
      </p>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {editing === 'new' || editingGoal !== undefined ? (
        <GoalForm
          key={editingGoal?.id ?? 'new'}
          store={store}
          goal={editingGoal}
          today={today}
          onDone={finishForm}
          onCancel={() => {
            setEditing(null);
          }}
        />
      ) : (
        <button
          type="button"
          className="goal-new"
          onClick={() => {
            setEditing('new');
            setStatus(null);
            setError(null);
          }}
        >
          Nuevo objetivo
        </button>
      )}

      {active.length === 0 && finished.length === 0 && editing === null && (
        <p className="hint">
          Todavía no tenés objetivos. Un viaje, un fondo para emergencias, algo que quieras comprar: poné cuánto y para
          cuándo, y te digo cuánto apartar por mes.
        </p>
      )}

      {active.map((goal) => (
        <GoalCard
          key={goal.id}
          goal={goal}
          progress={progress.get(goal.id) ?? null}
          today={today}
          store={store}
          busy={busy}
          run={run}
          onEdit={() => {
            startEdit(goal.id);
          }}
          onSaved={(message) => {
            setError(null);
            setStatus(message);
          }}
        />
      ))}

      {finished.length > 0 && (
        <details className="goal-finished">
          <summary>Terminados ({finished.length})</summary>
          {finished.map((goal) => (
            <FinishedGoal key={goal.id} goal={goal} progress={progress.get(goal.id) ?? null} store={store} busy={busy} run={run} />
          ))}
        </details>
      )}
    </main>
  );
}

interface GoalCardProps {
  readonly goal: Goal;
  readonly progress: GoalProgress | null;
  readonly today: LocalDate;
  readonly store: VaultStore;
  readonly busy: boolean;
  readonly run: Run;
  readonly onEdit: () => void;
  readonly onSaved: (message: string) => void;
}

function GoalCard({ goal, progress, today, store, busy, run, onEdit, onSaved }: GoalCardProps) {
  const [panel, setPanel] = useState<'deposit' | 'withdrawal' | 'details' | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null); // 'goal' o el id del movimiento

  function toggle(next: 'deposit' | 'withdrawal' | 'details'): void {
    setPanel(panel === next ? null : next);
    setConfirming(null);
  }

  return (
    <section className="card-panel goal-card" aria-label={goal.name}>
      <h2 className="goal-name">{goal.name}</h2>
      {progress === null ? (
        <p className="hint">No disponible: los montos de este objetivo se salen de lo que la app puede sumar.</p>
      ) : (
        <>
          <p className="goal-amounts">{amountsText(goal, progress)}</p>
          <Bar percent={progress.percent} />
          {statusLines(goal, progress).map((line) => (
            <p key={line} className="hint goal-status">
              {line}
            </p>
          ))}
        </>
      )}

      {panel === 'deposit' || panel === 'withdrawal' ? (
        <MovementForm
          key={panel}
          goal={goal}
          kind={panel}
          today={today}
          store={store}
          onDone={(message) => {
            setPanel(null);
            onSaved(message);
          }}
          onCancel={() => {
            setPanel(null);
          }}
        />
      ) : (
        <div className="card-actions">
          {progress?.status === 'done' ? (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await store.archiveGoal(goal.id);
                  return `Terminado: ${goal.name}`;
                })
              }
            >
              Terminar
            </button>
          ) : (
            <button type="button" disabled={busy} onClick={() => { toggle('deposit'); }}>
              Aportar
            </button>
          )}
          {progress?.status === 'done' && (
            <button type="button" className="secondary" disabled={busy} onClick={() => { toggle('deposit'); }}>
              Aportar
            </button>
          )}
          {(progress?.savedMinor ?? 0) > 0 && (
            <button type="button" className="secondary" disabled={busy} onClick={() => { toggle('withdrawal'); }}>
              Retirar
            </button>
          )}
          <button
            type="button"
            className="secondary"
            aria-expanded={panel === 'details'}
            disabled={busy}
            onClick={() => { toggle('details'); }}
          >
            {panel === 'details' ? 'Ocultar' : 'Ver'}
          </button>
        </div>
      )}

      {panel === 'details' && (
        <div className="goal-details">
          <div className="card-actions">
            <button type="button" className="secondary" disabled={busy} onClick={onEdit}>
              {progress?.status === 'overdue' ? 'Cambiar la fecha' : 'Editar'}
            </button>
            {progress?.status !== 'done' && (
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await store.archiveGoal(goal.id);
                    return `Terminado: ${goal.name}`;
                  })
                }
              >
                Terminar
              </button>
            )}
            {confirming === 'goal' ? null : (
              <button type="button" className="secondary" disabled={busy} onClick={() => { setConfirming('goal'); }}>
                Borrar objetivo
              </button>
            )}
          </div>
          {confirming === 'goal' && (
            <div className="card-actions">
              <span>¿Borrar el objetivo y sus movimientos?</span>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await store.deleteGoal(goal.id);
                    return `Borrado: ${goal.name}`;
                  })
                }
              >
                Borrar
              </button>
              <button type="button" className="secondary" disabled={busy} onClick={() => { setConfirming(null); }}>
                No
              </button>
            </div>
          )}
          <h3 className="goal-movements-title">Movimientos</h3>
          {goal.movements.length === 0 ? (
            <p className="hint">Todavía no hay aportes.</p>
          ) : (
            <ul className="goal-movements">
              {movementsNewestFirst(goal.movements).map((movement) => (
                <li key={movement.id}>
                  <span className="goal-movement-text">{movementText(movement, goal.currency)}</span>
                  {confirming === movement.id ? (
                    <span className="card-actions">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            await store.deleteGoalMovement(goal.id, movement.id);
                            setConfirming(null);
                            return movement.kind === 'deposit' ? 'Aporte borrado.' : 'Retiro borrado.';
                          })
                        }
                      >
                        Borrar
                      </button>
                      <button type="button" className="secondary" disabled={busy} onClick={() => { setConfirming(null); }}>
                        No
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => { setConfirming(movement.id); }}
                    >
                      Borrar
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

interface FinishedGoalProps {
  readonly goal: Goal;
  readonly progress: GoalProgress | null;
  readonly store: VaultStore;
  readonly busy: boolean;
  readonly run: Run;
}

function FinishedGoal({ goal, progress, store, busy, run }: FinishedGoalProps) {
  const [confirming, setConfirming] = useState(false);
  return (
    <section className="card-panel goal-card" aria-label={goal.name}>
      <h2 className="goal-name">{goal.name}</h2>
      <p className="hint">{progress === null ? 'No disponible' : doneText(goal, progress.savedMinor)}</p>
      {confirming ? (
        <div className="card-actions">
          <span>¿Borrar el objetivo y sus movimientos?</span>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await store.deleteGoal(goal.id);
                return `Borrado: ${goal.name}`;
              })
            }
          >
            Borrar
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={() => { setConfirming(false); }}>
            No
          </button>
        </div>
      ) : (
        <div className="card-actions">
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await store.unarchiveGoal(goal.id);
                return `Reactivado: ${goal.name}`;
              })
            }
          >
            Reactivar
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={() => { setConfirming(true); }}>
            Borrar
          </button>
        </div>
      )}
    </section>
  );
}

/** Lee un monto del formulario; `null` y el error si no es válido. */
function readAmount(text: string, setError: (message: string) => void): number | null {
  try {
    return parseAmountInput(text);
  } catch (e) {
    if (e instanceof AmountParseError) {
      setError(draftErrorMessage({ field: 'amount', reason: e.reason }));
      return null;
    }
    throw e;
  }
}

interface MovementFormProps {
  readonly goal: Goal;
  readonly kind: GoalMovementKind;
  readonly today: LocalDate;
  readonly store: VaultStore;
  readonly onDone: (message: string) => void;
  readonly onCancel: () => void;
}

function MovementForm({ goal, kind, today, store, onDone, onCancel }: MovementFormProps) {
  const [amountText, setAmountText] = useState('');
  const [date, setDate] = useState<string>(today);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const label = kind === 'deposit' ? 'Aportar' : 'Retirar';

  async function save(): Promise<void> {
    if (busyRef.current) return;
    setError(null);
    const amountMinor = readAmount(amountText, setError);
    if (amountMinor === null) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await store.addGoalMovement(goal.id, { kind, amountMinor, date, note }, new Date());
      onDone(`${kind === 'deposit' ? 'Aporte' : 'Retiro'} en ${goal.name}: ${goalMoney(amountMinor, goal.currency)}`);
    } catch (e) {
      setError(goalErrorMessage(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function onSubmit(event: SyntheticEvent): void {
    event.preventDefault();
    void save();
  }

  return (
    <form className="goal-movement-form" onSubmit={onSubmit}>
      <label className="field">
        {kind === 'deposit' ? 'Cuánto aportás' : 'Cuánto retirás'} ({goal.currency === 'USD' ? 'dólares' : 'pesos'})
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          placeholder="Monto"
          value={amountText}
          onChange={(event) => { setAmountText(event.target.value); }}
        />
      </label>
      <label className="field">
        Fecha
        <input type="date" max={today} value={date} onChange={(event) => { setDate(event.target.value); }} />
      </label>
      <label className="field">
        Nota (opcional)
        <input type="text" autoComplete="off" value={note} onChange={(event) => { setNote(event.target.value); }} />
      </label>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="card-actions">
        <button type="submit" disabled={busy}>
          {label}
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </form>
  );
}

interface GoalFormProps {
  readonly store: VaultStore;
  /** Sin objetivo, crea uno nuevo. */
  readonly goal: Goal | undefined;
  readonly today: LocalDate;
  readonly onDone: (message: string) => void;
  readonly onCancel: () => void;
}

function GoalForm({ store, goal, today, onDone, onCancel }: GoalFormProps) {
  const currentYear = parseInt(today.slice(0, 4), 10);
  const [name, setName] = useState(goal?.name ?? '');
  const [currency, setCurrency] = useState<Currency>(goal?.currency ?? 'ARS');
  const [targetText, setTargetText] = useState(goal === undefined ? '' : formatAmountInput(goal.targetMinor));
  const [month, setMonth] = useState(goal?.deadline === undefined ? 0 : parseInt(goal.deadline.slice(5, 7), 10));
  const [year, setYear] = useState(goal?.deadline === undefined ? currentYear : parseInt(goal.deadline.slice(0, 4), 10));
  const [initialText, setInitialText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const currencyLocked = goal !== undefined && goal.movements.length > 0;
  const years = yearOptions(currentYear, goal?.deadline === undefined ? null : parseInt(goal.deadline.slice(0, 4), 10));

  async function save(): Promise<void> {
    if (busyRef.current) return;
    setError(null);
    const targetMinor = readAmount(targetText, setError);
    if (targetMinor === null) return;
    let initialMinor = 0;
    if (goal === undefined && initialText.trim() !== '') {
      const parsed = readAmount(initialText, setError);
      if (parsed === null) return;
      initialMinor = parsed;
    }
    const deadline = month === 0 ? null : `${String(year)}-${String(month).padStart(2, '0')}`;
    const input: GoalInput = { name, currency, targetMinor, deadline };
    busyRef.current = true;
    setBusy(true);
    try {
      const saved =
        goal === undefined
          ? await store.createGoal(input, initialMinor, new Date())
          : await store.updateGoal(goal.id, input, new Date());
      onDone(`${goal === undefined ? 'Creado' : 'Guardado'}: ${saved.name}`);
    } catch (e) {
      setError(goalErrorMessage(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function onSubmit(event: SyntheticEvent): void {
    event.preventDefault();
    void save();
  }

  return (
    <form className="card-new goal-form" onSubmit={onSubmit}>
      <h2>{goal === undefined ? 'Nuevo objetivo' : 'Editar objetivo'}</h2>
      <label className="field">
        Nombre
        <input
          type="text"
          autoComplete="off"
          placeholder="Por ejemplo, Vacaciones"
          value={name}
          onChange={(event) => { setName(event.target.value); }}
        />
      </label>
      <div className="kind-toggle" role="group" aria-label="Moneda">
        <button type="button" aria-pressed={currency === 'ARS'} disabled={currencyLocked} onClick={() => { setCurrency('ARS'); }}>
          Pesos
        </button>
        <button type="button" aria-pressed={currency === 'USD'} disabled={currencyLocked} onClick={() => { setCurrency('USD'); }}>
          Dólares
        </button>
      </div>
      {currencyLocked && <p className="hint">La moneda no se cambia: el objetivo ya tiene movimientos.</p>}
      <label className="field">
        Cuánto querés juntar
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          placeholder="Monto"
          value={targetText}
          onChange={(event) => { setTargetText(event.target.value); }}
        />
      </label>
      <div className="field-row">
        <label className="field">
          ¿Para cuándo?
          <select
            value={month}
            onChange={(event) => {
              const next = parseInt(event.target.value, 10);
              setMonth(next);
              setYear(yearForMonth(next, year, today));
            }}
          >
            <option value={0}>Sin fecha</option>
            {MONTH_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Año
          <select value={year} disabled={month === 0} onChange={(event) => { setYear(parseInt(event.target.value, 10)); }}>
            {years.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="hint">Hasta el último día de ese mes. Con fecha, te digo cuánto apartar por mes.</p>
      {goal === undefined && (
        <label className="field">
          Ya tenés ahorrado (opcional)
          <input
            type="text"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0"
            value={initialText}
            onChange={(event) => { setInitialText(event.target.value); }}
          />
        </label>
      )}
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="card-actions">
        <button type="submit" disabled={busy}>
          Guardar
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </form>
  );
}
