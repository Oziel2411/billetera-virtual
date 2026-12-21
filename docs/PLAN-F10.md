# Plan de implementación — F10 (Presupuestos por categoría)

> Producto: el usuario eligió "Presupuestos" como la fase que sigue. Es un tope mensual por categoría que muestra cuánto llevás gastado y te avisa cuando te acercás al tope.
> Base técnica:
> - `docs/PLAN-F7.md`: el Resumen, las vistas *flujo* y *consumo*, y la regla de que los colores no juzgan;
> - `docs/PLAN-F6.md`: un módulo que se abre desde Cargar, una colección nueva y los cálculos con centavos enteros;
> - `docs/PLAN-F8.md` y `docs/PLAN-F8b.md`: las colecciones del backup por versión y el modo consulta;
> - `docs/PLAN-R4.md` §5: el último cambio de `dataVersion`.
>
> Alcance:
> - poner un tope mensual a una categoría de gasto, en pesos o en dólares, y opcionalmente un tope total del mes;
> - ver, mes por mes, cuánto llevás gastado contra cada tope;
> - avisar dentro de la app al llegar al 80 % y al 100 %.
>
> Sube `dataVersion` a 10 con la colección `budgets`.
>
> **Fuera de alcance:** ver §9.
>
> Estado al 21/12/2026:
> - **Base:** `main` en `55e166f` (F0 a F9, R1 a R4 y la pantalla nueva de Tarjetas), con `DATA_VERSION` 9.
> - **Decisiones:** las 14, **aprobadas por el usuario** el 21/12, tal como están (§0).
> - **Implementado** el 21/12 en la rama `claude/f10-presupuestos-6b1b1f`. Los desvíos están en el §11.

---

## 0. Decisiones (aprobadas el 21/12)

Cada una trae una propuesta, alternativas y el porqué. Lo que se ve está pensado para el iPhone, a 375px (y sin desborde a 320px).

### Lo que el código ya resuelve (no hace falta decidirlo)
- **Pagos de tarjeta:** un pago de resumen es un `CardPayment`, en su propia colección, y no un movimiento. La compra con tarjeta cuenta una sola vez y el pago nunca cuenta, así que **no hay doble conteo** posible.
- **Transferencias:** la app no tiene transferencias entre cuentas propias. El importador de Mercado Pago las marca "Ignorar" y no crea nada. Si alguien carga a mano una transferencia como gasto, cuenta como cualquier gasto de esa categoría.
- **Subcategorías:** no existen. Una categoría es plana (`src/domain/category.ts`).
- **Aportes a objetivos (F6):** no son movimientos, así que no cuentan.
- **Qué categorías pueden tener tope:** solo las de gasto (`kind: 'expense'`). Un movimiento con una categoría que no existe no suma, igual que en el Resumen.
- **Ingresos, recurrentes e importados:** un ingreso no suma nunca. Un recurrente cuenta recién cuando se confirma, porque recién ahí es un movimiento. Los movimientos que cargan los importadores, incluidos los intereses, el IVA y las percepciones del PDF, cuentan como cualquier otro gasto de su categoría.
- **Avisos fuera de la app:** no hay. Una PWA en el iPhone no puede avisar sola (`PLAN-F6.md`, fuera de alcance).

### Decisiones

| # | Tema | Propuesta | Alternativas | Por qué |
|---|---|---|---|---|
| D1 | Qué es un presupuesto | **Un tope mensual que se repite todos los meses**, por categoría y moneda, desde el mes en que lo creás. Cambiar el monto vale **desde el mes actual**, y los meses anteriores conservan el tope que tenían (D2) | (b) Un tope para un mes puntual, que hay que volver a cargar cada mes. (c) Un tope que se repite, más excepciones de un mes ("en diciembre, $ 600.000") | Casi todos los topes son fijos ("$ 400.000 de súper por mes"). Con (b), el 1 de cada mes te quedás sin presupuestos hasta que los cargues de nuevo. (c) es útil para diciembre o las vacaciones, pero suma una pantalla de excepciones. Se puede agregar después sin cambiar los datos (§9) |
| D2 | Cambiar el monto | **El presupuesto guarda la historia de sus montos**: una lista de `{ desde: mes, monto }`. Al editarlo en diciembre, si ya tenía un monto desde diciembre se reemplaza; si no, se agrega uno nuevo desde diciembre. Mirar noviembre muestra el tope de noviembre | (b) Un solo monto: noviembre se ve con el tope de hoy. (c) Un registro por mes | Con (b), subir el tope en diciembre cambia cómo se ve noviembre: un mes en que te pasaste podría aparecer "bien", y eso es mentir sobre el pasado. (c) multiplica registros y obliga a crearlos cada mes. (a) cuesta poco: un monto nuevo cada vez que lo cambiás, con un tope de 1.200 montos (§2) |
| D3 | Tope total | **Sí, opcional y por moneda:** "Total del mes". Cuenta **todos** los gastos de esa moneda, tengan tope o no, y es el mismo número que "Gastos" en el Resumen. Si los topes por categoría suman más que el total, se avisa en una línea sin bloquear nada | (b) Sin total en F10. (c) El total como suma de los topes por categoría | El total responde la pregunta de fondo: "¿me alcanza este mes?". Con (c), lo que gastás en categorías sin tope no aparece en ningún lado. Es el mismo modelo, con `scope: 'total'` en lugar de una categoría, así que no agrega complejidad |
| D4 | Monedas | **Cada presupuesto tiene una moneda.** Una categoría puede tener uno en pesos y otro en dólares, y nunca se convierten. Si gastaste en dólares en una categoría que solo tiene tope en pesos, debajo dice "Además, US$ 20,00 en dólares, sin tope" | (b) Solo pesos. (c) Convertir los dólares con una cotización | La regla de oro de `PLAN.md`: ARS y USD nunca se suman. (c) obliga a elegir una cotización, y el % cambiaría con el dólar aunque no gastes nada. (b) deja afuera las suscripciones en dólares, que son un caso típico de tope. Al crear, la moneda arranca en **Pesos** |
| D5 | Qué fecha cuenta (**la más importante**) | **La vista *flujo*, la misma del Resumen y del Historial:** un gasto con cuenta cuenta en el mes de su fecha. Una compra con tarjeta cuenta en el mes **de su resumen**, cuota por cuota. Lo gastado en una categoría es **exactamente** la fila de esa categoría en el Resumen (vista Flujo), y un test lo exige. Ejemplos en el §2 | (b) La vista *consumo*: la compra entera en el mes de su fecha, aunque sea en cuotas. (c) Que cada presupuesto elija su vista | Con (a), el número del presupuesto es el mismo que ves en el Resumen y en el Historial, y las cuotas se reparten en los meses en que las pagás. Una compra de $ 240.000 en 12 cuotas ocupa $ 20.000 por mes y no se come el tope de ropa de un mes y deja libres los otros once. Además se ve lo que ya está comprometido: enero arranca con las cuotas que vienen. **El costo:** una compra con tarjeta hecha después del cierre cuenta en el mes que viene. Por eso, el aviso después de guardar dice **en qué mes cuenta** (D9). (c) hace que dos presupuestos de la misma pantalla no se puedan comparar |
| D6 | Cuotas de compras anteriores | **Cuentan en el mes de su resumen** (D5), y la tarjeta del presupuesto separa esa parte: "Incluye $ 20.000 de cuotas". Mirar un mes futuro muestra lo que ya tiene comprometido | (b) Que las cuotas no cuenten | Las cuotas son plata que ese mes vas a pagar. Si no contaran, el presupuesto diría que te sobra cuando no te sobra. La línea "Incluye … de cuotas" explica por qué un mes arranca con algo gastado |
| D7 | Umbrales | **Dos, fijos: 80 % y 100 %.** Hay tres estados: **bien** (menos del 80 %), **cerca** (del 80 % hasta antes del tope) y **llegaste** (lo gastado ≥ el tope). Si te pasaste: "Te pasaste por $ X". Se calculan **comparando centavos**, nunca con el % redondeado, como los objetivos | (b) Umbrales configurables por presupuesto. (c) Un solo aviso, al 100 % | El 80 % da tiempo para frenar, y el 100 % es el tope. Configurarlos suma un campo que casi nadie toca, y se puede agregar después. Comparar centavos evita que $ 99.999,50 de $ 100.000 se vea como "llegaste" por redondear a 100 % |
| D8 | Colores | **La barra y el estado cambian de color en "cerca" (ámbar) y "llegaste" (rojo)**, siempre con el texto y un ícono al lado: nunca solo el color. El Resumen sigue sin juzgar | (b) Sin colores, como el Resumen (`PLAN-F7.md`, decisión 7) | En F7 los colores no juzgan porque gastar más que el mes pasado no es bueno ni malo. Un tope, en cambio, lo pusiste vos: pasarlo es justamente lo que querés ver. El texto y el ícono cubren a quien no distingue colores |
| D9 | Dónde se ve el aviso | En tres lugares, todos dentro de la app:<br>1. **La pantalla Presupuestos** (D11).<br>2. **Después de guardar un gasto en Cargar**, si su categoría o el total tienen tope en esa moneda, el mensaje de "Guardado" suma una línea con el mes en que cuenta: "Supermercado: $ 340.000 de $ 400.000 (85 %) en diciembre". Si con ese gasto pasás al 80 % o al 100 %, empieza con "Ojo:".<br>3. **Un aviso arriba de Cargar**, solo si en el mes actual hay algún presupuesto cerca o pasado: "Presupuestos de diciembre: 1 pasado y 2 cerca del tope", con un botón **Ver** | (b) Solo la pantalla. (c) Además, en el Resumen, cada categoría con "de $ X" | Un aviso que solo está en una pantalla que no abrís no avisa. El momento útil es al cargar el gasto, y el mes en que cuenta evita la sorpresa de D5. El aviso de arriba sigue el patrón de "Para confirmar" de F5. (c) se puede sumar después (D12) |
| D10 | Lo que sobra o falta | **No se arrastra:** cada mes empieza de cero con su tope | (b) Lo que sobra se suma al mes siguiente. (c) Lo que te pasaste se resta del mes siguiente | Es la idea más común de un tope mensual y la más fácil de leer. Con cuotas en *flujo* (D5), arrastrar se vuelve difícil de seguir. Lo gastado no se guarda: se calcula de los movimientos. Por eso (b) o (c) se pueden agregar después **sin cambiar los datos** |
| D11 | Dónde vive a 375px | **Una pantalla propia, "Presupuestos"**, que se abre desde Cargar con un botón al lado de **Recurrentes** y **Objetivos**, y desde el aviso de D9. Es un módulo fuera del menú, como esos dos. **Sin pestaña nueva** | (b) Una séptima pestaña. (c) Una sección dentro del Resumen. (d) Una sección fija en Cargar | A 375px no entra una séptima pestaña (`PLAN-F9.md`, decisión 8). El presupuesto se mira mientras gastás, no cuando analizás el mes, y por eso va cerca de la carga, como Objetivos (`PLAN-F6.md`, decisión 9). (c) alarga un Resumen que ya es largo. (d) empuja hacia abajo el formulario, que es lo que más usás |
| D12 | ¿Se cruza con el Resumen? | **No, en F10.** El Resumen no cambia. Los números coinciden por construcción (D5) | (b) En "Por categoría" del Resumen, "de $ X" debajo de cada categoría con tope | Mantiene F10 chica, y `SummaryScreen.tsx` no se toca. (b) se suma después sin tocar los datos |
| D13 | Categorías archivadas o borradas | **Crear** un presupuesto exige una categoría de gasto activa. Si después la **archivás**, el presupuesto sigue, cuenta igual y se ve al final con "(archivada)". Se puede borrar. **Borrar una categoría con presupuesto** no se puede: da `in-use`, como con las reglas de F5. Si un presupuesto apunta a una categoría que no existe (un backup armado a mano), se ve como "Categoría borrada", con 0 gastado, y solo se puede borrar | (b) Borrar la categoría borra su presupuesto | Hoy la app no tiene pantalla para borrar categorías: solo `VaultStore.deleteCategory`, que ya bloquea con `in-use` si hay movimientos o reglas. Sumar los presupuestos a ese chequeo es una línea y sigue la misma regla. Un presupuesto sin categoría no rompe nada: no suma y se borra |
| D14 | Modo consulta (F8b) | **Presupuestos no aparece en el visor.** `ViewerScreen` es una lista blanca de Historial, Resumen y Tarjetas, como hizo Objetivos. Un backup v9 abierto en consulta migra solo en memoria, con `budgets: []` y sin escribir | (b) Sumar Presupuestos al visor, de solo lectura | El visor sirve para mirar un backup viejo en la PC. Los presupuestos son una herramienta del día a día. Sumarlo después es pasar `store={null}`, como en Tarjetas |

---

## 1. Modelo

### `Budget` (`src/domain/budget.ts`, nuevo; colección `budgets`)
```ts
/** Montos guardados por presupuesto: uno por mes durante 100 años. */
export const MAX_BUDGET_LIMITS = 1200;

export type BudgetScope =
  | { readonly kind: 'category'; readonly categoryId: string }
  | { readonly kind: 'total' };                 // D3

export interface BudgetLimit {
  readonly from: YearMonth;                     // desde este mes
  readonly amountMinor: number;                 // > 0 y ≤ MAX_AMOUNT_MINOR
}

export interface Budget {
  readonly id: string;
  readonly scope: BudgetScope;
  readonly currency: Currency;                  // D4: no cambia
  /** Por `from` ascendente, sin repetir, entre 1 y MAX_BUDGET_LIMITS (D2). */
  readonly limits: readonly BudgetLimit[];
}

export interface BudgetInput {
  readonly scope: BudgetScope;
  readonly currency: Currency;
  readonly amountMinor: number;
}
```
- **Único por `(scope, currency)`:** no puede haber dos topes de Supermercado en pesos, ni dos totales en pesos (`duplicate-budget`).
- **`parseBudget`** valida la forma (scope, moneda, `limits` ordenados, sin repetir, con meses válidos y montos en rango) y **conserva las claves desconocidas** del presupuesto, del `scope` y de cada monto, como los demás parsers. No revisa que la categoría exista (D13).

### Reglas de negocio (puras, en `budget.ts`)
- `createBudget(id, input, budgets, categories, today)`:
  - con `scope.kind === 'category'`, la categoría tiene que existir y ser de gasto (`invalid-budget`) y no estar archivada (`archived-category`);
  - el monto, entero entre 1 y `MAX_AMOUNT_MINOR` (`invalid-amount`);
  - si ya hay uno con el mismo `scope` y moneda: `duplicate-budget`;
  - un solo monto, `{ from: monthOf(today), amountMinor }`.
- `setBudgetAmount(budget, amountMinor, today)`: el monto pasa a valer **desde el mes de hoy** (D2).
  - Si el último `from` es este mes, se reemplaza.
  - Si es anterior, se agrega uno nuevo. Si es igual al monto vigente, no cambia nada.
  - Si el último `from` es posterior a hoy, el reloj del teléfono retrocedió: el monto se reemplaza y se descartan los montos futuros. Así la lista queda ordenada.
  - Con más de 1.200 montos: `budget-full`.
- `deleteBudget`: borra el registro entero, con su historia (§8, riesgo 2).
- `assertCanDeleteCategory(id, transactions, rules, budgets = [])`: suma el chequeo de presupuestos (`in-use`, D13). El parámetro nuevo va al final y es opcional: las llamadas de hoy no cambian.
- **Códigos nuevos**, al final de la unión de `errors.ts`, con su mensaje en `error-messages.ts`:
  - `invalid-budget`: "Elegí una categoría de gasto.";
  - `duplicate-budget`: "Esa categoría ya tiene tope en esa moneda.";
  - `budget-full`: "Ese presupuesto ya no admite más cambios de monto."

---

## 2. Cálculos (puros, en `budget.ts`)

```ts
export type BudgetLevel = 'ok' | 'near' | 'reached';   // D7

export interface BudgetLine {
  readonly budget: Budget;
  readonly limitMinor: number;          // el tope vigente en el mes
  readonly spentMinor: number;          // D5: lo mismo que el Resumen en flujo
  readonly installmentsMinor: number;   // D6: la parte que son cuotas (compras en más de un pago)
  readonly remainingMinor: number;      // limit − spent; negativo = te pasaste
  readonly percent: number;             // entero, hacia abajo; solo para mostrar
  readonly level: BudgetLevel;
  readonly otherCurrencyMinor: number;  // D4: lo gastado en la otra moneda, solo con scope 'category'
}

/** El tope vigente en `month`: el último monto con `from ≤ month`, o null si el presupuesto empieza después. */
export function limitFor(budget: Budget, month: YearMonth): number | null;

/**
 * Los presupuestos con tope en `month`, en el orden de la pantalla. No lee el reloj.
 * Puede lanzar RangeError si una suma se sale de los enteros seguros.
 */
export function budgetLines(
  month: YearMonth,
  budgets: readonly Budget[],
  transactions: readonly Transaction[],
  cards: readonly Card[],
  categories: readonly Category[],
): BudgetLine[];

/** Para el aviso de Cargar (D9): las líneas de la categoría y del total que tocan un movimiento recién guardado. */
export function budgetAlert(
  tx: Transaction,
  budgets: readonly Budget[],
  transactions: readonly Transaction[],
  cards: readonly Card[],
  categories: readonly Category[],
): { readonly month: YearMonth; readonly lines: readonly BudgetLine[]; readonly crossed: boolean } | null;
```

### Reglas
- **Lo gastado sale de `monthSummary(month, …, 'flow')`**, de `src/domain/summary.ts`, que no cambia:
  - categoría: `byCurrency[currency].byCategory`, la fila con ese `categoryId`, o 0;
  - total: `byCurrency[currency].expense`.

  Así, por construcción, es el número del Resumen en vista Flujo (D5), y un test lo exige.
- **Las cuotas (D6):** la suma de los cargos con `count > 1` de `chargesInPeriod(cards, transactions, month)` de la categoría y la moneda (`src/domain/charges.ts`, que no cambia). En el total, de todas las categorías de gasto.
- **Los niveles, comparando centavos** (D7), sin multiplicar montos grandes:
  - `reached` si `spent ≥ limit`;
  - `near` si `spent ≥ limit − ⌊limit / 5⌋`. Es lo mismo que `spent × 5 ≥ limit × 4`, pero sin salirse de los enteros seguros;
  - `ok` en cualquier otro caso.
- **El %:** `⌊spent × 100 / limit⌋`, solo para mostrar. Si `spent × 100` se saliera de los enteros seguros, se calcula con división común. La barra llega como mucho al 100.
- **`budgetAlert`** busca el mes en que cuenta el movimiento:
  - con cuenta, `monthOf(tx.date)`;
  - con tarjeta, el período de su **primer cargo** (`chargesOf`). Si no tiene resumen (después de 2100), `null`.

  `crossed` es verdadero si, sin ese movimiento, alguna línea estaba en un nivel más bajo. Se calcula dos veces con `budgetLines`, con y sin el movimiento: es barato.
- **"Hoy"** sale de `todayIn(new Date())`, en hora de Buenos Aires, siempre en la pantalla. Las funciones reciben el mes y no leen el reloj. Nada usa `new Date('YYYY-MM-DD')`.
- **Orden de la pantalla:**
  1. el total (pesos y después dólares);
  2. las categorías, de mayor a menor %, y a igual % por nombre;
  3. al final, las de categorías archivadas o borradas (D13).

### Ejemplos (hoy, 21/12/2026; montos y nombres inventados)
"Visa Ejemplo" cierra el 26 de cada mes.
1. **Normal.** Supermercado, tope de $ 400.000 desde diciembre. En diciembre hay $ 250.000 con cuenta y $ 90.000 en el resumen de diciembre de la Visa Ejemplo: **$ 340.000, 85 %, cerca**. Quedan $ 60.000.
2. **Después del cierre.** El 28/12 cargás $ 30.000 de súper con la Visa Ejemplo. Cae en el resumen de **enero 2027**, así que diciembre sigue en $ 340.000. El aviso dice "Supermercado: $ 30.000 de $ 400.000 (7 %) en enero 2027".
3. **Cuotas.** Ropa, tope de $ 50.000. El 10/08/2026 compraste $ 240.000 en 12 cuotas con la Visa Ejemplo: son $ 20.000 por mes, de agosto 2026 a julio 2027. Diciembre arranca en **$ 20.000, 40 %**, con "Incluye $ 20.000 de cuotas". En la vista *consumo* (la alternativa b de D5), agosto habría tenido $ 240.000 (480 %) y los demás meses, 0.
4. **Umbrales exactos.** Con un tope de $ 100.000:

   | Gastado | Estado | Se lee |
   |---|---|---|
   | $ 79.999,99 | bien | 79 % |
   | $ 80.000,00 | cerca | 80 % |
   | $ 99.999,50 | cerca | 99 % |
   | $ 100.000,00 | llegaste | "Llegaste al tope" |
   | $ 100.000,01 | llegaste | "Te pasaste por $ 0,01" |
5. **Cambio de monto.** El 21/12 subís Supermercado de $ 400.000 a $ 450.000: como el monto ya era desde diciembre, se reemplaza. El 5/01/2027 lo pasás a $ 500.000: se agrega `{ desde: 2027-01 }`, y diciembre sigue mostrando $ 450.000.
6. **Dólares.** Suscripciones, tope de $ 30.000 en pesos. Un servicio de US$ 20 no cuenta, y debajo dice "Además, US$ 20,00 en dólares, sin tope".
7. **Total.** Total del mes de $ 1.500.000 en pesos. En diciembre, en *flujo*, los gastos en pesos de todas las categorías suman $ 1.200.000, el mismo número que "Gastos" en el Resumen: **80 %, cerca**.
8. **Cambio de mes.** El 31/12/2026 a las 23:59 de Buenos Aires (`2027-01-01T02:59:00Z`) la pantalla abre en diciembre. A las 00:00 del 1/01 (`2027-01-01T03:00:00Z`), en enero.
9. **Presupuesto nuevo, mes anterior.** Un tope creado en diciembre no existe en noviembre: mirar noviembre dice "Sin tope en noviembre 2026".

### Casos borde (con test)
1. Una categoría con tope y sin gastos en el mes: 0, 0 % y bien.
2. Un gasto de una categoría de ingreso nunca suma, aunque alguien arme un presupuesto con esa categoría en un backup a mano.
3. Una compra con una tarjeta que no existe suma por su fecha, igual que en el Resumen.
4. Un movimiento con una categoría que no existe no suma ni en la categoría ni en el total, igual que el Resumen.
5. Montos cerca de `MAX_AMOUNT_MINOR`: los niveles no desbordan, y una suma que se sale de los enteros seguros da `RangeError`. La pantalla muestra "No disponible" y el resto sigue.
6. `limitFor` con varios montos: antes del primero da `null`; en el mes de un cambio, el nuevo; entre cambios, el anterior.
7. `setBudgetAmount` con el reloj atrasado (último `from` posterior a hoy): la lista queda ordenada.
8. Con 1.200 montos, `budget-full`.
9. `budgetAlert`:
   - una compra en 3 cuotas después del cierre cuenta en el mes siguiente con su primera cuota;
   - un ingreso da `null`;
   - un gasto en dólares sin presupuesto en dólares da `null`;
   - `crossed` al pasar del 79 % al 80 % y del 99 % al 100 %.

---

## 3. `dataVersion` 10

Sigue el patrón de F6 (`PLAN-F6.md` §3):
- `DATA_VERSION = 10` en `src/app/vault-store.ts`, con la línea del comentario: "10: presupuestos, `budgets` (F10)". La migración de `load()` es la genérica.
- **Invariante en `load()`**, después de la de R4b: si hay `budgets` con `settings.dataVersion < 10`, `CorruptDataError('budgets')`.
- `VaultSnapshot.budgets` (el nombre tiene que ser el de la colección, lo exige `backup.test.ts`), `VaultExport.budgets`, `EMPTY`, el repo y su línea en el constructor (`domain.parseBudget`), `exportData()` y `EMPTY_SNAPSHOT` (`src/app/use-vault.ts`).
- **Backup:**
  - `'budgets'` al final de `BACKUP_COLLECTIONS` y `budgets: 10` en `REQUIRED_SINCE` (`src/backup/format.ts`);
  - el caso `'budgets'` en `collectionOf` (`src/app/backup.ts`); el `switch` exhaustivo hace que el compilador lo exija;
  - el **formato 2** sigue siendo el del archivo, y el **formato 1** se sigue aceptando al restaurar. Los dos llevan el mismo payload, así que `budgets` viaja igual en los dos. El resumen previo a restaurar no cambia, como con reglas y objetivos.
- **Cifrado:** un `EncryptedRepo` más, con la DEK. Nada propio.
- **Siembra:** no cambia. Una bóveda nueva sigue con 19 registros y `budgets: []`.
- **Modo consulta (D14):** `load()` en solo lectura migra en memoria y no escribe nada. Un backup v9 queda con `budgets: []`.

### Métodos nuevos de `VaultStore`
`createBudget(input, now)`, `setBudgetAmount(id, amountMinor, now)` y `deleteBudget(id)`.
- Van juntos, después de los de objetivos y antes de los privados.
- Cada uno pasa por `enqueue` y `commit`, cifra fuera de la transacción y escribe **un solo registro**. Así, el rechazo de solo lectura de F8b los cubre solo (`commit` y `enqueue` ya rechazan con `ReadOnlyVaultError`).
- `src/app/read-only.test.ts` recorre todos los métodos del prototipo: los tres nuevos tienen que rechazar con los argumentos por defecto o con una entrada en `special`.
- `deleteCategory` le pasa `this.snapshot.budgets` a `assertCanDeleteCategory` (D13).
- `now` fija "hoy" con `todayIn`, como en F5 y F6.

---

## 4. La pantalla (`src/ui/BudgetsScreen.tsx`, nueva)

Se abre desde Cargar y vuelve con **‹ Cargar**, como Objetivos. De arriba abajo, a 375px:
1. El título **Presupuestos**, y ‹ mes › con "Ir a diciembre 2026" cuando estás en otro mes, como el Resumen. Abre en el mes actual, o en el mes del aviso si se abrió desde ahí.
2. Si es el mes actual: "diciembre va hasta hoy". Y siempre, en chico: "Cuenta como el Resumen: las compras con tarjeta, en el mes de su resumen."
3. **Total del mes**, si existe (D3), con la misma tarjeta que una categoría.
4. Una **tarjeta por presupuesto** con tope en ese mes (§2, orden):
   - el ícono y el nombre de la categoría, y "$ 340.000 de $ 400.000 · 85 %";
   - la barra, en SVG con atributos, como las del Resumen (nada de `style=`, por la CSP). Usa el color del nivel (D8);
   - la línea del estado: "Quedan $ 60.000", "Cerca del tope · quedan $ 60.000", "Llegaste al tope" o "Te pasaste por $ 12.500";
   - si hay cuotas: "Incluye $ 20.000 de cuotas" (D6). Si hay gastos en la otra moneda: "Además, US$ 20,00 en dólares, sin tope" (D4);
   - el botón **Cambiar tope**, que abre un formulario corto adentro de la tarjeta: monto y "Vale desde diciembre 2026". Y **Quitar**, en dos pasos: "Se borra el tope y su historia." Solo en el mes actual y en los futuros; en un mes pasado, la tarjeta es de solo lectura.
5. Si los topes por categoría de una moneda suman más que su total: "Los topes por categoría suman $ X, más que el total" (D3).
6. **Poner un tope:** un `<select>` con las categorías de gasto activas que no tienen tope en la moneda elegida, más "Total del mes"; la moneda (Pesos | Dólares, como en la carga) y el monto. Abajo, "Vale desde diciembre 2026".
7. Sin presupuestos: "Todavía no tenés presupuestos. Poné cuánto querés gastar por mes en una categoría y te aviso cuando te acerques."
8. Un mes sin topes vigentes (antes del primero): "Sin topes en noviembre 2026."

`budgetLines` va en un `useMemo` con `try/catch`. Si desborda, la pantalla dice "No disponible" y nada que se ejecute al pintar puede lanzar. Los errores de escritura se muestran con `error-messages.ts`. Los botones tienen al menos 44px de alto, sin desborde horizontal a 375px ni a 320px.

### Cargar (`HomeScreen.tsx` y `QuickEntry.tsx`)
- **El botón** "Presupuestos" va en la fila de `.home-extras`, con Recurrentes y Objetivos.
  - Si a 320px los tres no entran en una fila, la fila pasa a dos columnas (`flex-wrap`), y Presupuestos baja.
  - Se oculta con `staged`, como los otros.
- **El aviso de arriba** (D9.3), debajo del de "Para confirmar":
  - aparece solo si en el mes actual hay alguna línea `near` o `reached`;
  - es un `role="status"`, con "Presupuestos de diciembre: 1 pasado y 2 cerca del tope" y el botón **Ver**;
  - se oculta con `staged`.
- **El mensaje después de guardar** (D9.2): `QuickEntry` llama a `budgetAlert` con el movimiento guardado y el snapshot de después.
  - Si da líneas, suma una línea al `status` que ya existe ("Guardado: …"), por ejemplo "Supermercado: $ 340.000 de $ 400.000 (85 %) en diciembre".
  - Si `crossed`, la línea empieza con "Ojo:".
  - Con el total también afectado, son dos líneas como mucho: la categoría y el total.
  - Solo al **crear** en Cargar. Editar en el Historial y los importadores no avisan (§9).

### Textos (`src/ui/budget-text.ts`, nuevo)
Los textos de cada estado, el resumen del aviso de arriba y la línea de después de guardar, puros, para testearlos sin componentes, como `goal-text.ts`.

---

## 5. Archivos

| Archivo | Cambio |
|---|---|
| `src/domain/budget.ts` y `budget.test.ts` (nuevos) | Tipos, `parseBudget`, reglas, `limitFor`, `budgetLines` y `budgetAlert` |
| `src/domain/category.ts` | `assertCanDeleteCategory` con `budgets` (opcional, al final) |
| `src/domain/errors.ts` | `invalid-budget`, `duplicate-budget` y `budget-full`, al final de la unión |
| `src/domain/index.ts` | Exports, al final |
| `src/app/vault-store.ts` | §3 |
| `src/app/use-vault.ts` | `budgets: []` en `EMPTY_SNAPSHOT` |
| `src/backup/format.ts`, `src/app/backup.ts` | §3 |
| `src/ui/BudgetsScreen.tsx`, `budget-text.ts` y `budget-text.test.ts` (nuevos) | §4 |
| `src/ui/HomeScreen.tsx` | `'budgets'` en `Module`, el botón, el aviso y `{module === 'budgets' && …}` |
| `src/ui/QuickEntry.tsx` | La línea del presupuesto en el mensaje de guardado |
| `src/ui/error-messages.ts` y su test | Los tres mensajes |
| `src/styles.css` | Un bloque "F10: presupuestos" al final, solo con clases nuevas (`.budget-*`), y `flex-wrap` en `.home-extras` si hace falta |
| Tests: `vault-store.test.ts`, `backup.test.ts`, `read-only.test.ts`, `budgets-store.test.ts` (nuevo) | §6 |

**No se tocan:** `summary.ts`, `charges.ts`, `queries.ts`, `stats.ts`, `SummaryScreen.tsx`, `ViewerScreen.tsx`, `CardsScreen.tsx`, `GoalsScreen.tsx`, `session.tsx`, `src/storage/` ni `src/crypto/`. Sin dependencias nuevas, y con la CSP igual.

---

## 6. Plan de pruebas

### Tests (Vitest)
Datos inventados: ids que empiezan con 9 (`99999999-0000-4000-8000-000000000001`…), "Visa Ejemplo" con cierre el 26, montos redondos ($ 400.000, $ 50.000, US$ 20) y "hoy" fijo con `todayIn(new Date('2026-12-21T15:00:00Z'))`.

1. **`budget.test.ts`, cálculos:**
   - los 9 ejemplos y los 9 casos borde del §2;
   - **coherencia con el Resumen:** con un dataset que mezcla cuentas, tarjetas, cuotas, dólares y una categoría inexistente, para cada categoría y moneda, `spentMinor` es la fila de `monthSummary(…, 'flow')`, y el total es `expense`;
   - pesos y dólares nunca se mezclan;
   - los niveles se calculan con centavos, nunca con el % redondeado.
2. **`budget.test.ts`, reglas:**
   - crear con cada código de error: categoría de ingreso, archivada o inexistente, duplicado y monto fuera de rango;
   - `setBudgetAmount` en el mismo mes, en un mes nuevo, con el mismo monto y con el reloj atrasado;
   - `parseBudget` conserva las claves desconocidas y rechaza formas inválidas (`limits` vacío, desordenado o repetido, y `scope` raro) con `InvalidEntityError`;
   - `assertCanDeleteCategory` con un presupuesto da `in-use`.
3. **`budgets-store.test.ts` (nuevo):**
   - ida y vuelta de cada método con un `VaultStore` nuevo sobre la misma base;
   - atomicidad: si el adapter falla, el snapshot no cambia;
   - `deleteCategory` con presupuesto da `in-use`;
   - nada en claro en el disco (ni el monto ni el id de la categoría).
4. **Versiones (`vault-store.test.ts`):**
   - una bóveda v9 migra a la 10, conserva sus claves desconocidas y queda con `budgets: []`;
   - una bóveda v9 con presupuestos da `CorruptDataError('budgets')`;
   - **cambian** los dos `toBe(9)` de "una bóveda nueva siembra la versión actual (9)…" (`vault-store.test.ts:380-390`), que pasan a 10. La siembra sigue en 19 registros.
5. **Backup (`backup.test.ts`):**
   - un payload **v9** armado a mano, sin `budgets`, se restaura con `budgets: []` en los **formatos 1 y 2** (un `for`, como el de la v8, `backup.test.ts:1080`);
   - un payload v9 con `budgets` y uno v10 sin `budgets` dan `CorruptBackupError`;
   - un payload v10 con un presupuesto se restaura igual, y la ida y vuelta completa conserva un presupuesto con dos montos;
   - **cambian:**
     - "v10 → UnsupportedDataVersionError" (`:706`) pasa a ser **v11**, con `budgets: []`;
     - los `expect(DATA_VERSION).toBe(9)` de `:1076` y `:1110` pasan a 10, o mejor, a comparar contra `DATA_VERSION` sin el número;
   - "todas las colecciones del store están en el backup" pasa sin cambios, porque `budgets` está en las dos listas.
6. **Solo lectura (`read-only.test.ts`):**
   - los tres métodos nuevos rechazan con `ReadOnlyVaultError` y no escriben;
   - un backup v9 abierto en consulta queda con `budgets: []` y el adapter igual.
7. **`budget-text.test.ts` y `error-messages.test.ts`:** los textos de cada estado ("Cerca del tope", "Llegaste al tope", "Te pasaste por $ 0,01", "Incluye … de cuotas", "Además, US$ … sin tope"), el aviso de arriba ("1 pasado y 2 cerca del tope", en singular y en plural), la línea de guardado con "Ojo:" y los mensajes de los códigos nuevos.

### Chequeos automáticos, en verde
`npx tsc -b`, `npx eslint .`, `npx vitest run` y `npm run build`. Sin `any`, sin `style=` ni `style={{}}`, sin dependencias nuevas y con la CSP igual en `dist/index.html`.

### Navegador, a 375×812 y a 320px
Con **una bóveda propia de prueba**, en dev con `VITE_ALLOW_BROWSER=true`, en un puerto libre y sin datos (no el 5173):
1. crear una tarjeta "Visa Ejemplo" con cierre el 26 y cargar gastos inventados con cuenta, con tarjeta antes y después del cierre, y en cuotas;
2. poner topes a Supermercado (pesos), a Suscripciones (dólares) y al total;
3. cargar un gasto que pase el 80 % y ver el "Ojo:" con el mes correcto. Uno después del cierre tiene que decir el mes que viene;
4. ver el aviso arriba de Cargar, tocar **Ver** y llegar al mes del aviso;
5. cambiar un tope y quitar otro; navegar a un mes anterior (solo lectura, con su tope viejo) y a uno futuro (con las cuotas);
6. comparar cada categoría con el Resumen en vista Flujo: tiene que dar lo mismo;
7. bloquear y desbloquear: todo sigue igual. Exportar un backup y restaurarlo en otra bóveda de prueba;
8. sin desborde horizontal, botones de 44px, y sin errores ni violaciones de CSP en la consola.

### Usuario, en el iPhone
1. Poné un tope a una categoría que uses seguido y cargá un gasto: fijate que el aviso diga el mes en que cuenta.
2. Compará el número con el Resumen del mes.
3. Decí si los colores ámbar y rojo te ayudan o te molestan (D8).

---

## 7. Criterios de aceptación
1. Se puede poner, cambiar y quitar un tope mensual a cualquier categoría de gasto activa, en pesos o en dólares, y un tope total por moneda.
2. Lo gastado en cada categoría y en el total es **igual** al del Resumen en vista Flujo, para cualquier mes (test de coherencia).
3. Pesos y dólares nunca se suman ni se convierten.
4. Cambiar un tope no cambia cómo se ven los meses anteriores.
5. Los niveles cambian exactamente al 80 % y al 100 %, comparando centavos.
6. Al guardar un gasto con tope, el mensaje dice cuánto lleva la categoría y **en qué mes cuenta**. Si cruzó un umbral, empieza con "Ojo:".
7. Arriba de Cargar aparece el aviso solo si en el mes actual hay algo cerca o pasado.
8. `DATA_VERSION` es 10. Una bóveda v9 migra sola, y un backup v9 se restaura en los formatos 1 y 2 con `budgets: []`. Las inconsistencias dan `CorruptDataError` o `CorruptBackupError`.
9. En modo consulta no se escribe nada y Presupuestos no aparece.
10. Los cuatro chequeos, en verde, y la verificación en el navegador hecha, con lo que no se pudo verificar anotado.

---

## 8. Riesgos
1. **El mes de una compra con tarjeta sorprende** (D5): un gasto del 28 que no aparece en el presupuesto de este mes. Lo mitigan el aviso con el mes y la nota de la pantalla. Si en el iPhone igual confunde, la alternativa es la vista *consumo*, y cambiarla es una línea en `budgetLines`, sin tocar los datos.
2. **Quitar un tope borra su historia:** si quitás Supermercado en diciembre, noviembre ya no muestra su tope. La alternativa sería un monto "sin tope desde diciembre", que se puede agregar después con un `amountMinor: null` en una versión nueva.
3. **El cierre de una tarjeta es aproximado** hasta que se corrige con el resumen (R4). Una compra cerca del cierre puede cambiar de mes al corregir las fechas, y con ella el presupuesto. Es lo mismo que ya pasa en el Resumen.
4. **Tres botones en `.home-extras` a 320px:** puede hacer falta que la fila pase a dos columnas (§4).
5. **El aviso de arriba de Cargar puede cansar** si estás pasado todo el mes. Se puede sumar un "Ocultar hasta mañana" sin tocar los datos, si hace falta.

---

## 9. Fuera de alcance
- Topes de un mes puntual o excepciones (D1, alternativa c).
- Arrastrar lo que sobra o lo que falta al mes siguiente (D10).
- Umbrales configurables (D7).
- Convertir entre monedas (D4).
- Mostrar los topes en el Resumen (D12) y Presupuestos en el visor (D14).
- Avisos al editar en el Historial o al importar: solo en Cargar (D9).
- Notificaciones fuera de la app.
- Presupuestos por cuenta o por tarjeta, o de ingresos.
- Gráficos de varios meses: el historial de topes se puede usar después para eso.

---

## 10. Orden y trabajo en paralelo

| Tramo | Archivos propios | Puede ir en paralelo con |
|---|---|---|
| **A. Dominio** | `budget.ts` y su test, `category.ts`, `errors.ts` e `index.ts` | — (va primero: los otros usan sus tipos) |
| **B. Store v10 y backup** | `vault-store.ts`, `use-vault.ts`, `format.ts`, `backup.ts`, y los tests de store, backup y solo lectura | C |
| **C. Pantalla y avisos** | `BudgetsScreen.tsx`, `budget-text.ts`, `HomeScreen.tsx`, `QuickEntry.tsx`, `error-messages.ts` y `styles.css` | B, con las firmas del §3 fijas |

B y C no comparten archivos: después de A pueden ir en dos sesiones a la vez, cada una en su rama. C usa los métodos del store con las firmas del §3 y se integra al final. Como F10 es chica (unas 1.000 líneas con tests), también la puede hacer entera una sola sesión, en orden A → B → C. Lo decide la sesión líder.

---

## 11. Implementación (21/12): desvíos y verificación

### Desvíos
1. **Funciones puras de más en `budget.ts`:**
   - `budgetLevel` y `budgetPercent`: los niveles y el %;
   - `flowMonthOf`: el mes en que cuenta un movimiento;
   - `categoryLimitsSum`: la suma de los topes por categoría, para el aviso de D3.
2. **El aviso de arriba de Cargar** es un componente propio, `src/ui/BudgetBanner.tsx`. Dice "Presupuestos de diciembre: 1 llegó al tope y 2 están cerca", y no "1 pasado", porque llegar justo al tope también cuenta.
3. **"Ojo:"** va solo en la primera línea del aviso después de guardar, aunque el total también cruce un umbral.
4. **Colores:** la barra en "bien" usa el verde de los ingresos; en "cerca", el ámbar de los avisos (`--warning`); y en "llegaste", el rojo de los errores (`--error`). El ícono es un triángulo nuevo, `triangle-alert`, en `icons.tsx`.
5. **`.home-extras` pasa a `flex-wrap`:** a 375px y a 320px, Recurrentes y Objetivos quedan en una fila, y Presupuestos abajo, a lo ancho.
6. **Cambiar el tope desde un mes futuro** también vale desde el mes actual, y el formulario lo dice: "Vale desde diciembre 2026".
7. **`budgetErrorMessage`** en `error-messages.ts`, con "Ese presupuesto ya no existe." para `not-found`.
8. **Tests:** 813 en 51 archivos, en verde. Los nuevos:
   - `src/domain/budget.test.ts`, `src/app/budgets-store.test.ts` y `src/ui/budget-text.test.ts`;
   - los mensajes en `error-messages.test.ts`;
   - en `backup.test.ts`: v9 en los formatos 1 y 2, v9 con presupuestos, v10 sin `budgets`, v10 con uno, v11, y la ida y vuelta con dos montos;
   - en `read-only.test.ts`: un backup v9 abierto en consulta.
9. **`pdf-text.test.ts` necesita `node_modules` en el worktree.** Sin eso falla, porque el worker de pdf.js se busca en otra carpeta. Con `npm ci` en el worktree pasa. No es de F10.

### Verificado en el navegador
En dev, en el puerto 5191, con una bóveda de prueba nueva y datos inventados, a 375×812 y a 320×700:
- **crear topes:** Supermercado y el total en pesos, y Suscripciones en dólares. Aparece el aviso "los topes por categoría suman más que el total";
- **un gasto de $ 85.000 en efectivo:**
  - dice "Ojo: Supermercado … (85 %) en diciembre 2026", y el total queda al 170 %;
  - arriba de Cargar aparece el aviso con **Ver**, que abre la pantalla;
- **una compra de $ 30.000 en 3 cuotas** con la tarjeta "Visa Ejemplo" (cierre el 26):
  - cuenta $ 10.000 en diciembre, con "Incluye $ 10.000,00 de cuotas";
  - enero arranca con esos $ 10.000;
- **cambiar y quitar:** cambiar un tope, y quitar otro en dos pasos;
- **un mes pasado:** noviembre dice "Sin topes" y es de solo lectura;
- **el Resumen** de diciembre, en Flujo, da los mismos $ 95.000 en Supermercado y en Gastos;
- **bloquear y desbloquear:** todo queda igual;
- **sin problemas de pantalla:** sin desborde horizontal, con botones de al menos 44px y sin errores en la consola.

### Sin verificar
- **En el navegador**, sin probar a mano:
  - una compra después del cierre: el reloj del navegador está en hoy, 21/12, antes del cierre;
  - un gasto en dólares en una categoría con tope en pesos;
  - el "No disponible" por desborde.

  Los cubren `budget.test.ts` y `budget-text.test.ts`.
- **Exportar y restaurar** un backup con presupuestos: lo cubre `backup.test.ts`.
- **El modo consulta** en el navegador: lo cubre `read-only.test.ts`.
- **Todo en el iPhone.**
- **Bóveda de prueba:** quedó una, con datos inventados, en el IndexedDB del panel del navegador (origen localhost:5191).
