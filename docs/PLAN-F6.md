# Plan de implementación — F6 (Objetivos de ahorro)

> Producto: `docs/PLAN.md` §2 (`Goal`, `GoalContribution` y, en "Estadísticas", el avance de cada objetivo: **% logrado y aporte mensual necesario para llegar a la fecha**) y §4 (F6: objetivos, aportes y avance, con tests de cálculo). `PLAN-F7.md` dejó ese punto de las estadísticas para F6. Base técnica: `docs/PLAN-F5.md` (`dataVersion` 6 y un módulo fuera del menú) y `docs/PLAN-F8.md` (colecciones del backup por versión y, en paralelo, F8b, el modo consulta).
> Alcance: crear objetivos en pesos o en dólares, con un monto y una fecha opcional; aportar y retirar; ver el avance. Sube `dataVersion` a 7 con la colección `goals`.
> **Fuera de alcance:**
> - convertir entre monedas: un objetivo tiene una sola moneda;
> - saldos de cuentas: la app no los lleva, y F6 no los agrega;
> - recordatorios fuera de la app (una PWA en el iPhone no puede avisar sola);
> - cambios en el Resumen (F7) y en los recurrentes (F5): decisiones 10 y 11.
>
> Estado al 15/12/2026:
> - **Base:** `main` en `bb42f56` (F0–F5, F7, F8a, F9, R1 y R2).
> - **Decisiones:** las 11, aprobadas por el usuario el 15/12, tal como están.
> - **Implementado** en la rama `claude/f6-objetivos-44e046`. Los desvíos están en el §8.

---

## 0. Decisiones (aprobadas el 15/12)

Cada una trae una propuesta, alternativas y el porqué. Lo que se ve está pensado para el iPhone, a 375px.

| # | Tema | Propuesta | Alternativas | Por qué |
|---|---|---|---|---|
| 1 | Cómo se registra un aporte | **Un registro aparte, dentro del objetivo.** No es un movimiento: no aparece en el Historial, no tiene categoría ni cuenta, y no cambia el Resumen | (b) Un movimiento de gasto con una categoría "Ahorro". (c) Un registro aparte que además dice de qué cuenta salió la plata | Aportar no es gastar. Con (b), el gasto del mes sube y la **tasa de ahorro baja justo cuando ahorrás**, y el Historial se llena de movimientos que no son gastos. (c) no sirve de nada todavía: la app no lleva saldos de cuentas, y sumaría el bloqueo "no se puede borrar la cuenta: la usa un aporte". Si algún día hay saldos, se agrega sin romper nada |
| 2 | Dónde se guardan | **Una colección nueva, `goals`**: cada objetivo lleva adentro sus aportes y retiros (`movements`) | (b) Dos colecciones, `goals` y `goalContributions`, como dice `PLAN.md` §2 | Un aporte no existe sin su objetivo. Con (a), borrar un objetivo es borrar un registro, y no puede quedar un aporte huérfano. Además es una sola pieza en el backup y en `load()`. El costo: cada aporte vuelve a cifrar el objetivo entero, que con un aporte por mes son unos pocos KB. Hay un tope de 1.000 movimientos por objetivo (§1) |
| 3 | Moneda | **Una por objetivo**, pesos o dólares, elegida al crearlo. No se cambia si ya tiene movimientos. Arriba de la lista, "En objetivos" muestra un total **por moneda** | (b) Un objetivo en pesos que acepte aportes en dólares, con la cotización | La regla de oro: ARS y USD nunca se suman. Si comprás dólares con pesos para un viaje, el objetivo es en dólares y el aporte es lo que compraste (US$ 100), no los pesos que pagaste. (b) obliga a cargar una cotización en cada aporte, y el % cambiaría con el dólar aunque no aportes nada |
| 4 | La fecha y el aporte mensual | **La fecha es opcional y es un mes** ("para junio 2027": hasta el último día de ese mes). Los meses que faltan **cuentan el mes actual**. El aporte mensual se calcula con lo ahorrado **hasta fin del mes pasado**, así no cambia con cada aporte del mes, y al lado se ve cuánto aportaste este mes ("Este mes: $ 40.000 de $ 100.000"). Sin fecha, se ve el % y lo que falta, sin aporte mensual | (b) La fecha es un día exacto. (c) El aporte mensual se recalcula con cada aporte (lo que falta dividido los meses que quedan) | Un aporte mensual pide meses: "el 15 de julio" no dice si julio cuenta. Con (c), si aportás los $ 100.000 del mes, la cifra baja a $ 85.715 hasta fin de mes, y parece que te pide menos cuando solo te falta el mes que viene. Con (a), la cifra es la misma todo el mes, y el "Este mes" te dice si ya cumpliste. Ejemplos en el §2 |
| 5 | Redondeo del aporte mensual | **Hacia arriba, a pesos (o dólares) enteros, y nunca más que lo que falta** | (b) Hacia arriba, al centavo. (c) Como las cuotas: el resto en el primer mes | Si aportás la cifra todos los meses, llegás seguro: redondear para abajo te deja corto unos centavos en la fecha. A pesos enteros, porque nadie transfiere $ 142.857,15. "Nunca más que lo que falta" hace que el último mes sea exacto. (c) da un monto distinto el primer mes, y el mes que viene se recalcula igual (decisión 4) |
| 6 | Fecha vencida y objetivo cumplido | **Cumplido** (lo ahorrado ≥ el monto): "¡Llegaste!", sin aporte mensual, y un botón **Terminar** que lo pasa a "Terminados". No se termina solo. **Vencido** (la fecha ya pasó y falta plata): "Venció en noviembre 2026 · faltan $ X", sin aporte mensual, con **Cambiar la fecha**. Los dos siguen aceptando aportes | (b) Un objetivo cumplido pasa solo a "Terminados". (c) Un objetivo vencido calcula el aporte como si la fecha fuera este mes | Llegar al monto no siempre es el final: un fondo de emergencia sigue creciendo, o el viaje salió más caro y subís el monto. Con (b) desaparecería de la lista justo cuando lo querés ver. Con (c), "aportá todo lo que falta este mes" es una cifra que asusta y no ayuda: mejor que elijas una fecha nueva |
| 7 | Retirar plata | **Sí: un retiro es un movimiento del objetivo, con fecha y nota**, y no puede dejar lo ahorrado por debajo de cero. Baja el % y sube el aporte mensual del mes que viene | (b) Sin retiros: se borra un aporte. (c) Retiros sin tope | Sacar del fondo de emergencia es justamente para lo que existe, y borrar un aporte de marzo mentiría sobre lo que pasó. El tope evita un "ahorrado: −$ 5.000". Si gastás la plata del objetivo (el viaje), el gasto se carga en Cargar como siempre, y el objetivo se termina (decisión 6) |
| 8 | Editar y borrar | Del **objetivo**: editar nombre, monto y fecha en cualquier momento (la moneda, solo sin movimientos); **borrar** en dos pasos, con sus movimientos. De un **movimiento**: solo **borrar**, en dos pasos; para corregirlo, se borra y se carga de nuevo. Los **terminados** se pueden reactivar | (b) Editar también los movimientos. (c) Borrar solo objetivos sin movimientos | Un aporte tiene tres datos: corregirlo borrando y cargando es igual de rápido, y la pantalla queda más simple. Borrar un objetivo no toca ningún movimiento del Historial (decisión 1), así que no hay nada que proteger con (c) |
| 9 | Dónde vive a 375px | **En Cargar, abajo:** un botón **Objetivos** al lado de **Recurrentes**, que abre la pantalla de objetivos (un módulo fuera del menú, como Recurrentes y Ajustes). **Sin pestaña nueva** | (b) Un botón "Objetivos" en el Resumen. (c) Una séptima pestaña. (d) Pasar Backup a Ajustes y usar su pestaña | Aportar es cargar: lo hacés cuando cobrás, en la misma pantalla donde cargás el sueldo. Sigue lo que se aprobó en F5 (decisión 7). A 375px no entra una séptima pestaña (`PLAN-F9.md`, decisión 8). (d) mueve algo que ya conocés y que el recordatorio de backup usa. (b) es razonable y se puede sumar después: hoy obliga a tocar `SummaryScreen.tsx`, que F6 no necesita |
| 10 | ¿Se cruza con el Resumen (F7)? | **No, en F6.** El Resumen no cambia: los aportes no son ingresos ni gastos, y la tasa de ahorro sigue siendo (ingresos − gastos) / ingresos. La pantalla de objetivos lo aclara en una línea: "Los aportes no son gastos: no cambian el Resumen." | (b) En el Resumen, debajo de Ahorro: "Aportado a objetivos en diciembre: $ X". (c) Un bloque "Objetivos" al final del Resumen, con el % de cada uno | El ahorro del Resumen es lo que te quedó; los objetivos dicen para qué lo apartaste. Mezclarlos en la misma tarjeta invita a leer el aporte como algo que se resta. El Resumen ya es largo (`PLAN-F7.md`, riesgo 3). (b) y (c) se pueden sumar después sin tocar los datos |
| 11 | ¿Se cruza con los recurrentes (F5)? | **No, en F6.** Un aporte no se puede programar como regla | (b) Una regla de F5 que proponga "Aportar $ X a Vacaciones" en "Para confirmar" | Las reglas de F5 cargan movimientos, y un aporte no lo es (decisión 1): habría que cambiar la plantilla de las reglas, su cursor y sus tests, que ya están publicados. El aporte mensual de la decisión 4 ya te dice cuánto y "Este mes" si ya lo hiciste. Si lo extrañás, va en una fase aparte |

---

## 1. Modelo

### `Goal` (`src/domain/goal.ts`, nuevo; colección `goals`)
```ts
export const GOAL_MOVEMENT_KINDS = ['deposit', 'withdrawal'] as const; // aporte, retiro
export type GoalMovementKind = (typeof GOAL_MOVEMENT_KINDS)[number];

/** Tope de movimientos por objetivo: con uno por mes, más de 80 años. */
export const MAX_GOAL_MOVEMENTS = 1000;

export interface GoalMovement {
  readonly id: string;
  readonly kind: GoalMovementKind;
  readonly date: LocalDate;      // hasta hoy
  readonly amountMinor: number;  // > 0 y ≤ MAX_AMOUNT_MINOR; el signo lo da `kind`
  readonly note: string;         // '' si no hay
}

export interface Goal {
  readonly id: string;
  readonly name: string;         // obligatorio, ≤ 40 caracteres, único entre los activos
  readonly currency: Currency;
  readonly targetMinor: number;  // > 0 y ≤ MAX_AMOUNT_MINOR
  readonly deadline?: YearMonth; // sin fecha: sin aporte mensual (decisión 4)
  readonly archived: boolean;    // "Terminados" (decisión 6)
  readonly movements: readonly GoalMovement[];
}

export interface GoalInput {
  readonly name: string;
  readonly currency: Currency;
  readonly targetMinor: number;
  readonly deadline: string | null; // `YYYY-MM`
}

export interface GoalMovementInput {
  readonly kind: GoalMovementKind;
  readonly amountMinor: number;
  readonly date: string;            // `YYYY-MM-DD`
  readonly note: string;
}
```
**Desvíos de `PLAN.md` §2:**
- `GoalContribution` va dentro del objetivo (`movements`), no en una colección aparte (decisión 2);
- tiene `kind`, para los retiros (decisión 7), y `note`;
- `deadline` es un mes, no un día (decisión 4);
- se agrega `archived` (decisión 6).

`parseGoal` valida la forma de un registro guardado y **conserva las claves desconocidas**, del objetivo y de cada movimiento, como los demás parsers. No revalida las reglas de negocio (un objetivo viejo puede estar vencido, o tener lo ahorrado por encima del monto).

### Reglas de negocio (puras, en `goal.ts`)
- `createGoal(id, input, goals, today)` y `updateGoal(goal, input, goals, today)`:
  - el nombre pasa por `normalizeName` (`name-required`, `name-too-long`) y no puede repetirse entre los activos (`duplicate-name`), como las cuentas;
  - el monto, entero entre 1 y `MAX_AMOUNT_MINOR` (`invalid-amount`);
  - la fecha, `null` o un mes válido **igual o posterior al de hoy** (`invalid-goal`). Al editar, solo se exige si la fecha **cambió**: así se puede renombrar un objetivo vencido sin tocarle la fecha;
  - la moneda no cambia si hay movimientos (`invalid-goal`).
- `addMovement(goal, movementId, input, today)`:
  - monto entero entre 1 y `MAX_AMOUNT_MINOR` (`invalid-amount`);
  - fecha válida y **no posterior a hoy** (`invalid-date`);
  - nota de hasta 200 caracteres (`note-too-long`);
  - objetivo terminado: `archived-goal`;
  - el movimiento 1.001: `goal-full`;
  - **lo ahorrado nunca es negativo en ninguna fecha**: se recorren los movimientos por fecha (en el mismo día, los aportes primero), y si en algún punto el saldo queda por debajo de 0, `goal-overdrawn`. Así, un retiro no puede tener fecha anterior a los aportes que lo cubren, y lo ahorrado hasta fin del mes pasado (`antes`, §2) nunca es negativo;
  - un aporte que lleva lo ahorrado por encima de `MAX_AMOUNT_MINOR`: `invalid-amount`.
- `removeMovement(goal, movementId)`: `not-found` si no existe; `goal-overdrawn` si borrar un aporte deja el saldo por debajo de 0 en alguna fecha (pasa si hubo retiros después).
- `archiveGoal`, `unarchiveGoal`: reactivar exige que el nombre no choque con un activo (`duplicate-name`).
- Códigos nuevos: `invalid-goal`, `goal-overdrawn`, `goal-full` y `archived-goal`, con su mensaje en `error-messages.ts`.
- Los objetivos no usan cuentas, tarjetas ni categorías: **ningún `assertCanDelete*` cambia**.

### "Ya tengo algo ahorrado"
El formulario de un objetivo nuevo tiene un campo opcional, "Ya tenés ahorrado". Si se completa, se crea con un aporte con la nota "Lo que ya tenía", fechado el **último día del mes anterior**: así cuenta como lo que había antes y no como el aporte de este mes (decisión 4). Va en la misma escritura que el objetivo.

---

## 2. Cálculos (puros, en `goal.ts`)

```ts
export type GoalStatus = 'done' | 'no-deadline' | 'overdue' | 'active';

export interface GoalProgress {
  readonly savedMinor: number;       // aportes − retiros
  readonly remainingMinor: number;   // max(target − saved, 0)
  readonly percent: number;          // entero, hacia abajo; puede pasar de 100
  readonly status: GoalStatus;
  readonly monthsLeft: number | null;     // con el mes actual; solo 'active'
  readonly monthlyMinor: number | null;   // solo 'active'
  readonly thisMonthMinor: number;        // neto de este mes; puede ser negativo
}

/** Puede lanzar RangeError si una suma se sale de los enteros seguros. No lee el reloj. */
export function goalProgress(goal: Goal, today: LocalDate): GoalProgress;
/** ⌈ remaining / meses ⌉ a unidades enteras, sin pasar de `remaining`. */
export function monthlyNeeded(remainingMinor: number, months: number): number;
```

### Reglas
- **Centavos, siempre enteros.** Lo ahorrado es la suma de los aportes menos la de los retiros, con la guardia de `totalsByCurrency` (`RangeError` si se sale de los enteros seguros).
- **Cumplido:** `savedMinor >= targetMinor`, comparando centavos. Nunca sale del % redondeado.
- **El %:** `⌊ saved × 100 / target ⌋` con aritmética entera (`saved × 100` entra en los enteros seguros: como mucho ~10¹⁵). 99,6 % se ve "99 %": el 100 % aparece recién al cumplirlo. Si hay algo ahorrado y el % da 0, se ve "menos de 1 %". La barra llega como mucho al 100.
- **Meses que faltan:** `monthsBetween(monthOf(today), deadline) + 1`, con `today = todayIn(now)` en hora de Buenos Aires. `monthsBetween` es nueva, en `src/domain/dates.ts`, agregada al final: la diferencia en meses entre dos `YearMonth`, negativa si el segundo es anterior. Ninguna cuenta usa `Date` ni `new Date('YYYY-MM-DD')`.
- **Estado**, en este orden:
  1. `done` si está cumplido;
  2. `no-deadline` si no tiene fecha;
  3. `overdue` si la fecha es anterior al mes de hoy;
  4. `active` en cualquier otro caso.
- **El aporte mensual** (solo `active`):
  - `antes` = lo ahorrado con movimientos de **meses anteriores** al actual;
  - `faltaba` = `target − antes`;
  - `monthlyMinor = monthlyNeeded(faltaba, monthsLeft)`.
  Si `faltaba ≤ 0`, pasa solo porque `antes` ya llegaba al monto y este mes retiraste por debajo: entonces se usa lo que falta hoy, `remainingMinor` (ejemplo 6).
- **`monthlyNeeded(r, m)` = `min(r, ⌈ r / (m × 100) ⌉ × 100)`**, con división entera: `⌈a / b⌉ = (a + b − 1) / b` truncado, sin `Math.ceil` sobre un cociente con coma. Se redondea **hacia arriba** porque la promesa es "si aportás esto todos los meses, llegás": hacia abajo, en la fecha faltarían centavos. Las cuotas reparten un total exacto y por eso ponen el resto en la primera; acá no hay un total que repartir, sino un piso que alcanzar (decisión 5).
- **Este mes:** `thisMonthMinor = saved − antes`. "Este mes: $ 40.000 de $ 100.000"; con `thisMonthMinor ≥ monthlyMinor`, "Este mes, listo". Si es negativo: "Este mes retiraste $ X".

### Ejemplos (hoy, 15/12/2026)
1. **Normal.** $ 700.000 para junio 2027, sin nada antes de diciembre. Meses: diciembre a junio, 7. Mensual: **$ 100.000**. El 20/12 aportás $ 100.000: "Este mes, listo", y la cifra sigue en $ 100.000. En enero: antes = $ 100.000, faltan $ 600.000 en 6 meses, **$ 100.000**.
2. **Redondeo.** $ 1.000.000 para junio 2027: 100.000.000 centavos / 700 = 142.857,14 → **$ 142.858**. Siete veces da $ 1.000.006: llegás.
3. **Aportaste de más.** Como el 1, pero en diciembre aportás $ 200.000: en enero, $ 500.000 en 6 meses → 83.333,33 → **$ 83.334**.
4. **La fecha es este mes.** $ 1.000.000 para diciembre 2026, con $ 899.999,50 de antes: 1 mes, y el mínimo deja **$ 100.000,50** exactos (no $ 100.001).
5. **Vencido.** Fecha noviembre 2026 y faltan $ 50.000: "Venció en noviembre 2026 · faltan $ 50.000", sin mensual.
6. **Cumplido y retiro este mes.** $ 1.000.000 para junio 2027, con $ 1.000.000 de antes. El 10/12 retirás $ 100.000: el estado sale de lo ahorrado **hoy**, así que vuelve a `active`. Como `antes` ya cubría el monto, el mensual sale de lo que falta hoy: $ 100.000 en 7 meses → 14.285,71 → **$ 14.286**, y "Este mes retiraste $ 100.000".
7. **Cambio de mes.** El 30/11/2026 a las 23:59 de Buenos Aires (`2026-12-01T02:59:00Z`) todavía es noviembre: cuenta 8 meses hasta junio. A las 00:00 del 1/12 (`2026-12-01T03:00:00Z`), 7.
8. **Sin fecha.** $ 300.000 de $ 1.000.000: "30 % · faltan $ 700.000", sin mensual.
9. **Monto editado por debajo de lo ahorrado.** $ 600.000 ahorrados y el monto pasa a $ 500.000: `done`, "¡Llegaste! Tenés $ 100.000 de más".

### Casos borde (con test)
1. Centavos: un monto de $ 0,01 a 7 meses da $ 0,01 (el tope del mínimo), no $ 1.
2. `monthsLeft = 1`: el mensual es exactamente lo que faltaba.
3. Plazos largos: 2100-12 desde 2026-12 (889 meses) no desborda.
4. Fecha vencida, cumplido, sin fecha y cumplido con fecha vencida (`done` gana).
5. Retiro mayor que lo ahorrado: `goal-overdrawn`, y el objetivo no cambia.
6. Borrar un aporte que deja lo ahorrado negativo por un retiro posterior: `goal-overdrawn`. Y un retiro con fecha anterior a los aportes que lo cubren (aporte de $ 100 el 10/12, retiro de $ 50 el 1/11): `goal-overdrawn`, aunque el total quede en $ 50. Sin esta regla, `antes` daría −$ 50 y el mensual de diciembre, $ 150.
7. Cambiar la moneda con movimientos: `invalid-goal`; sin movimientos, se puede.
8. Un aporte con fecha de mañana: `invalid-date`.
9. Sumas que se salen de los enteros seguros: `goalProgress` lanza `RangeError`, y la pantalla muestra "No disponible" solo en ese objetivo.
10. Editar el nombre de un objetivo vencido sin tocar la fecha: se permite.
11. 1.001 movimientos: `goal-full`.
12. El % con 999.999 de 1.000.000 centavos: 99, no 100.

---

## 3. `dataVersion` 7
- `DATA_VERSION = 7`, con la línea del comentario: "7: objetivos de ahorro, `goals` (F6)". La migración de `load()` es la genérica.
- **Invariante en `load()`**, después de `recurringRules`: si hay `goals` con `settings.dataVersion < 7`, `CorruptDataError('goals')`.
- `VaultSnapshot.goals` (el nombre tiene que ser el de la colección: lo exige el test de `backup.test.ts`, "todas las colecciones del store están en el backup"), `VaultExport.goals`, `EMPTY`, `exportData()` y `EMPTY_SNAPSHOT` (`use-vault.ts`).
- **Backup:**
  - `'goals'` al final de `BACKUP_COLLECTIONS`, y `goals: 7` en `REQUIRED_SINCE` (`src/backup/format.ts`);
  - el caso `'goals'` en `collectionOf` (`src/app/backup.ts`); el `switch` exhaustivo hace que el compilador lo exija;
  - el formato del archivo sigue siendo el 2. El resumen que se muestra antes de restaurar ("N movimientos, N tarjetas y N cuentas") no cambia, como con las reglas de F5.
- **Cifrado:** un `EncryptedRepo` más, con la DEK. Nada propio.
- **Siembra:** no cambia; una bóveda nueva sigue con 19 registros y `goals: []`.

### Métodos nuevos de `VaultStore`
`createGoal(input, initialMinor, now)`, `updateGoal(id, input, now)`, `archiveGoal(id)`, `unarchiveGoal(id)`, `deleteGoal(id)`, `addGoalMovement(goalId, input, now)` y `deleteGoalMovement(goalId, movementId)`.
- Van **juntos, después de `skipOverdue`** y antes de los métodos privados.
- Cada uno cifra fuera de la transacción y escribe **un solo registro**, con `enqueue` y `commit`, como `saveRule`. Borrar un objetivo es un `prepareDelete`: sus movimientos están adentro, así que es atómico.
- **Ninguno escribe sin pasar por `commit`.** Así, el chequeo de solo lectura de F8b los cubre si se pone en `commit` o en `enqueue` (§4).
- `now` fija "hoy" con `todayIn`, como en F5.

---

## 4. Archivos

| Archivo | Cambio | ¿Compartido con F8b? |
|---|---|---|
| `src/domain/goal.ts` y `goal.test.ts` (nuevos) | Tipos, `parseGoal`, reglas de negocio, `goalProgress` y `monthlyNeeded` | No |
| `src/domain/dates.ts` y `dates.test.ts` | `monthsBetween`, agregada al final | No |
| `src/domain/errors.ts` | Los cuatro códigos nuevos, al final de la unión | No |
| `src/domain/index.ts` | Exports, al final | No |
| `src/app/vault-store.ts` | §3: `DATA_VERSION`, el campo `goals` en `VaultSnapshot` y `VaultExport`, `EMPTY`, el repo y su línea en el constructor, el invariante y el campo en `load()`, `exportData()` y los métodos nuevos | **Sí.** Son líneas sueltas, junto a las de `recurringRules`, y un bloque de métodos después de `skipOverdue`. No se toca el constructor más que con una línea, ni `commit`, ni `enqueue` |
| `src/app/use-vault.ts` | `goals: []` en `EMPTY_SNAPSHOT` | **Sí** (F8b le suma `readOnly`). Una línea |
| `src/backup/format.ts`, `src/app/backup.ts` | §3 | No |
| `src/ui/GoalsScreen.tsx` (nuevo) | La pantalla (§5) | No |
| `src/ui/goal-text.ts` y `goal-text.test.ts` (nuevos) | Los textos de cada estado, puros, para testearlos sin componentes (como `recurring-text.ts`) | No |
| `src/ui/HomeScreen.tsx` | `'goals'` en el tipo `Module`; el botón **Objetivos** al lado de **Recurrentes** (los dos en una fila, ocultos con `staged`); `{module === 'goals' && <GoalsScreen … />}` al final del JSX | **Sí.** El import y tres cambios chicos, sin tocar `MODULES`, el encabezado ni la lógica de `staged` |
| `src/ui/error-messages.ts` y `error-messages.test.ts` | Los mensajes de los códigos nuevos | No |
| `src/styles.css` | Un bloque "F6: objetivos" al final, solo con clases nuevas (`.goal-*`, `.home-extras`) | **Sí.** Solo agregado al final |
| Tests: `vault-store.test.ts`, `backup.test.ts`, `goals-store.test.ts` (nuevo) | §6 | No |

**No se tocan:** `session.tsx`, `App.tsx`, `SummaryScreen.tsx`, `summary.ts`, `stats.ts`, `transaction.ts`, `recurring.ts`, `account.ts`, `card.ts`, `category.ts`, `MonthList.tsx`, `CardsScreen.tsx`, `src/storage/` ni `src/crypto/`.

### Coordinación con F8b (modo consulta)
1. **Archivos en común:** `vault-store.ts`, `use-vault.ts`, `HomeScreen.tsx` y `styles.css`. F6 no toca `session.tsx`.
2. **Las escrituras de F6 pasan todas por `commit`.** Si F8b pone el rechazo de `ReadOnlyVaultError` en `commit` (o en `enqueue`), los métodos de F6 quedan cubiertos solos. Si lo pone método por método, el que mergee segundo se lo agrega a los siete métodos de objetivos.
3. **La pantalla de objetivos en `'viewing'`:** F6 no recibe `readOnly`. El que mergee segundo decide: ocultar el botón Objetivos en el modo consulta o pasarle `readOnly` a `GoalsScreen` (sin Aportar, Retirar, Editar, Terminar ni Borrar). Es lo mismo que F8b ya planea para `MonthList` y `CardsScreen`.
4. **Choques esperables al mergear:** el final de `styles.css` (quedarse con los dos bloques), las líneas de `VaultSnapshot` y `EMPTY_SNAPSHOT`, y el JSX de Cargar en `HomeScreen.tsx`. Ninguno de fondo.

---

## 5. La pantalla (`src/ui/GoalsScreen.tsx`)

Se abre desde Cargar y vuelve con **‹ Cargar**, como Recurrentes. De arriba abajo, a 375px:
1. Título **Objetivos** y la línea "Los aportes no son gastos: no cambian el Resumen." (decisión 10).
2. **En objetivos:** lo ahorrado en los activos, por moneda ("$ 350.000 · US$ 1.200"), nunca sumado. Solo las monedas que hay.
3. **Nuevo objetivo:** nombre, moneda (Pesos | Dólares, como en la carga), monto, "¿Para cuándo?" (opcional: un `<select>` de mes y otro de año, desde el mes actual y por 30 años; con "Sin fecha" por defecto) y "Ya tenés ahorrado" (opcional, §1).
4. Una tarjeta por objetivo activo, ordenados por fecha (los sin fecha al final) y después por nombre:
   - nombre, y "$ 350.000 de $ 1.000.000 · 35 %";
   - la barra, en SVG con atributos, como las del Resumen (nada de `style=`, por la CSP);
   - la línea del estado: "Para junio 2027 · $ 100.000 por mes (7 meses)" y "Este mes: $ 40.000 de $ 100.000"; o "Sin fecha · faltan $ 650.000"; o "Venció en noviembre 2026 · faltan $ 50.000"; o "¡Llegaste!" (y "Tenés $ X de más" si se pasó);
   - botones: **Aportar**, **Retirar** (si hay algo ahorrado) y **Ver**. Aportar y Retirar abren adentro de la tarjeta un formulario corto: monto, fecha (hoy) y nota opcional. La moneda es la del objetivo y no se elige;
   - **Ver** muestra los movimientos (los más nuevos primero, con "Borrar" en dos pasos), **Editar**, **Terminar** (o **Cambiar la fecha** si venció) y **Borrar objetivo** en dos pasos.
5. **Terminados (N)**, plegado: cada uno con lo que llegó a juntar, **Reactivar** y **Borrar**.
6. Vacío: "Todavía no tenés objetivos. Un viaje, un fondo para emergencias, algo que quieras comprar: poné cuánto y para cuándo, y te digo cuánto apartar por mes."

`goalProgress` va en un `useMemo` con `try/catch` por objetivo: si uno desborda, esa tarjeta dice "No disponible" y el resto se ve igual. Nada que se ejecute al pintar puede lanzar. Los errores de escritura se muestran con `error-messages.ts`, como en Recurrentes. Botones de al menos 44px de alto y sin desborde horizontal a 375px (y a 320px, como el último arreglo de `main`).

---

## 6. Plan de pruebas

### Tests (Vitest, entorno node)
Datos inventados: ids que empiezan con 9 (`99999999-0000-4000-8000-000000000001`…), montos redondos ($ 700.000, $ 1.000.000, US$ 1.000) y "hoy" fijo con `todayIn(new Date('2026-12-15T15:00:00Z'))`.

1. **`goal.test.ts`, cálculos:** los 9 ejemplos y los 12 casos borde del §2; `monthlyNeeded` con restos y con `months = 1`; el % hacia abajo; el estado en cada orden de prioridad; el cambio de mes a las 23:59 y a las 00:00 de Buenos Aires; nunca se mezclan pesos y dólares.
2. **`goal.test.ts`, reglas:** crear, editar (nombre repetido, fecha pasada, fecha vencida sin cambiar, moneda con y sin movimientos), aportar, retirar, borrar movimientos, terminar y reactivar, con cada código de error; `parseGoal` conserva claves desconocidas y rechaza formas inválidas (`InvalidEntityError`).
3. **`dates.test.ts`:** `monthsBetween` hacia adelante, hacia atrás, el mismo mes, entre años y de 2000-01 a 2100-12.
4. **`goals-store.test.ts` (nuevo):**
   - ida y vuelta de cada método con un `VaultStore` nuevo sobre la misma base;
   - atomicidad: si el adapter falla, el snapshot no cambia;
   - "Ya tenés ahorrado" crea el objetivo y el aporte del último día del mes anterior en una sola escritura;
   - borrar un objetivo borra sus movimientos y no toca ningún movimiento del Historial;
   - nada en claro en el disco (ni el nombre ni los montos).
5. **Versiones (`vault-store.test.ts`):**
   - una bóveda v6 migra a la 7, conserva sus claves desconocidas y queda con `goals: []`;
   - una bóveda v6 con objetivos da `CorruptDataError('goals')`;
   - **cambian** los tests de hoy que dicen 6: "una bóveda nueva siembra la versión actual (6)…" (`vault-store.test.ts:380-389`, el título y los dos `toBe(6)`), que pasan a 7, y la siembra sigue en 19 registros con `goals: []`.
6. **Backup (`backup.test.ts`):**
   - un payload **v6** armado a mano (con `recurringRules` y sin `goals`) se restaura con `goals: []` en los **formatos 1 y 2** (un `for` como el de la v5, `backup.test.ts:879`);
   - un payload v6 con `goals` y uno v7 sin `goals` dan `CorruptBackupError`;
   - v7 con un objetivo se restaura igual, y la ida y vuelta completa conserva un objetivo con aportes y retiros;
   - **cambian:** "v5 … queda en v6" (`:580`, el `toBe(6)` pasa a `DATA_VERSION`) y "v7 → UnsupportedDataVersionError" (`:603`), que pasa a ser **v8**, con `goals: []`;
   - el test "todas las colecciones del store están en el backup" pasa sin cambios, porque `goals` está en las dos listas.
7. **`goal-text.test.ts` y `error-messages.test.ts`:** los textos de cada estado ("Este mes, listo", "menos de 1 %", "Venció en…") y los mensajes de los códigos nuevos.

### Chequeos automáticos, en verde
`npm run typecheck`, `npx eslint . --ignore-pattern ".claude/**"`, `npx vitest run --exclude ".claude/**" --exclude "**/node_modules/**"` y `npm run build`. Sin `any`, sin `style=` ni `style={{}}`, sin dependencias nuevas y con la CSP igual.

### Navegador, a 375×812
Con **una bóveda propia de prueba**, en dev con `VITE_ALLOW_BROWSER=true` y en el **puerto 5188** (el 5173 tiene una bóveda con datos; F5 usó el 5186 y F7 el 5187):
1. crear un objetivo en pesos con fecha y "Ya tenés ahorrado", y uno en dólares sin fecha;
2. aportar y ver "Este mes" y que el mensual no cambia;
3. retirar más de lo ahorrado (el error) y un retiro válido;
4. borrar un movimiento, editar el monto por debajo de lo ahorrado ("¡Llegaste!"), Terminar y Reactivar;
5. un objetivo vencido: desde la pantalla no se puede armar el mismo día, porque la fecha tiene que ser este mes o uno posterior. Se prueba restaurando un backup de prueba armado a mano con un objetivo con `deadline` pasado; si no se puede, queda cubierto solo por `goal.test.ts` y `goal-text.test.ts`, y se anota en "Sin verificar";
6. bloquear y desbloquear: todo sigue igual; exportar un backup y restaurarlo en otra bóveda de prueba;
7. sin desborde horizontal (también a 320px) y sin errores ni violaciones de CSP en la consola.

### Usuario, en el iPhone
1. Creá un objetivo real con fecha y fijate si el aporte mensual es el que esperabas.
2. Aportá ese monto y comprobá que dice "Este mes, listo" y que el mes que viene la cifra es la misma.
3. Comprobá que el Resumen del mes no cambió por el aporte.

---

## 7. Riesgos
1. **Lo que se aparta no está en ninguna cuenta.** La app no lleva saldos, así que nada impide aportar plata que no tenés. Es un registro de intención, como una libreta.
2. **Un objetivo con cientos de movimientos se vuelve a cifrar entero en cada aporte.** Con el tope de 1.000 son unos 100 KB: sigue siendo instantáneo.
3. **Choques con F8b** en cuatro archivos (§4). Son agregados y líneas sueltas.
4. **"Ya tenés ahorrado" queda fechado el último día del mes anterior**, no hoy. Si te confunde en la lista de movimientos, la nota "Lo que ya tenía" lo explica.

---

## 8. Desvíos de la implementación (15/12)
1. **Funciones puras de más en `goal.ts`:** `compareGoals` (el orden de la lista), `savedByCurrency` (el total de arriba) e `initialDepositDate` (la fecha del aporte de "Ya tenés ahorrado"). `createGoal` del store recibe `initialMinor`; 0 es "nada".
2. **Un objetivo cumplido muestra Terminar como botón principal**, y Aportar y Retirar al lado. **Ver** se vuelve **Ocultar** cuando el detalle está abierto.
3. **El % lleva un espacio duro** ("123 %"): a 320px el signo quedaba solo en una línea.
4. **La fecha de un aporte** es un `<input type="date">` con `max` en hoy; el dominio igual rechaza una fecha futura.
5. **Después de aportar o retirar**, el estado dice "Aporte en Vacaciones: $ X" (o "Retiro…").
6. **Tests:** 631 en 38 archivos, en verde. Los nuevos: `src/domain/goal.test.ts`, `src/app/goals-store.test.ts`, `src/ui/goal-text.test.ts`, `monthsBetween` en `dates.test.ts`, los mensajes en `error-messages.test.ts` y los casos de backup (v6 en los formatos 1 y 2, v6 con objetivos, v7 sin `goals`, v7 con un objetivo, v8 y la ida y vuelta con aportes y retiros).
7. **Verificado en el navegador** (dev, puerto 5188, bóveda de prueba nueva, 375×812 y 320×700): crear con fecha y "Ya tenés ahorrado" ($ 600.000 en 7 meses → $ 85.715), aportar ese monto ("Este mes, listo" y el mensual igual), retirar de más (el error), un retiro válido, borrar un movimiento en dos pasos, editar el monto por debajo de lo ahorrado ("¡Llegaste!"), Terminar y Reactivar, la fecha pasada (el error), un objetivo en dólares sin fecha con el total por moneda, bloquear y desbloquear. Sin desborde horizontal, botones de 44px y sin errores en la consola.
8. **El año sigue al mes** (`yearForMonth`, en `goal-text.ts`): si elegís un mes que ya pasó en el año actual, el año pasa al que viene. En diciembre, elegir marzo da marzo del año siguiente y no un error. Verificado en el navegador, junto con el mensaje después de aportar y el % sin cortar a 320px.
9. **Sin verificar en el navegador:** el objetivo vencido (no se puede armar desde la pantalla el mismo día; lo cubren `goal.test.ts` y `goal-text.test.ts`), exportar y restaurar un backup con objetivos (lo cubre `backup.test.ts`), el "No disponible" por desborde y el iPhone.
