# Plan de implementación — F4b (Cuotas)

> Producto: `docs/PLAN.md:63`, `:72` y `:73`. Base técnica: `docs/PLAN-F4.md` (F4a: tarjetas y resúmenes derivados, ya implementada y probada en el iPhone).
> Alcance: compras con tarjeta en cuotas; reparto en centavos; en qué resumen cae cada cuota; la lista del mes suma los cargos de tarjeta **por resumen** (vista *flujo*); detalle de cada resumen; cuotas pendientes por tarjeta; `dataVersion` 3.
> **Fuera de alcance:** pagos de resumen con conversión y tipo de dólar (`CardPayment`, `PLAN.md:51`), que van en otra tanda porque primero hay que decidir qué pasa con un resumen ya pagado si se corrigen sus fechas. También quedan afuera: intereses calculados por la app, editar movimientos, adelantar o cancelar cuotas, y la vista *consumo* (F7).

---

## 0. Decisiones (tomadas por el usuario el 09/12)

| # | Tema | Decisión | Por qué |
|---|---|---|---|
| 1 | Monto al cargar | Se escribe el **total** de la compra y la app muestra el valor de cada cuota. Con interés, el total es lo que cobra el banco | Elección del usuario |
| 2 | Lista del mes | Suma **una cuota por mes** (vista *flujo*) | Elección del usuario. Cierra la pregunta abierta de `HANDOFF.md` §8 sobre las dos vistas: en la lista va *flujo*; *consumo* queda para F7 |
| 3 | Mes de cada cargo | **El mes del resumen** donde cae, para todo cargo de tarjeta, sea una compra en un pago o una cuota. Una compra del 30/12, posterior al cierre del 28/12, suma en enero | Elección del usuario. Es el mismo período que muestra la pantalla Tarjetas |
| 4 | Pagos de resumen | En otra tanda | Elección del usuario |
| 5 | Riesgo sin backup | **F4b antes de F8.** El usuario confirmó el 10/12 que la bóveda del iPhone tiene solo datos de prueba | F4a se aprobó antes de F8 porque la bóveda tenía solo datos de prueba. F4b vuelve a cambiar los movimientos guardados: si una versión no pudiera leer un registro, la bóveda quedaría inaccesible, y todavía no hay forma de restaurarla. Lo mitigan los tests 7 y 8 del §4 |

**Cambio respecto de F4a:** hasta ahora una compra con tarjeta en un pago sumaba en el mes de la compra. Desde F4b suma en el mes de su resumen. Solo cambia algo para las compras hechas entre el cierre y fin de mes.

---

## 1. Modelo

### Cuotas dentro de la fuente, sin entidad nueva
```ts
export type TransactionSource =
  | { readonly kind: 'account'; readonly accountId: string }
  | { readonly kind: 'card'; readonly cardId: string; readonly installments: number }; // 1 = un pago
export const MAX_INSTALLMENTS = 72;
```
- **Se aparta de `PLAN.md:49`** (`InstallmentPlan` como entidad aparte). En F4a, el resumen de una compra se **deriva** de su fecha y de las fechas de la tarjeta. Con las cuotas pasa lo mismo: la cuota `k` (contando desde 0) cae en `shiftMonth(statementFor(card, fecha), k)`. Una entidad con `firstStatement` guardado se desincronizaría al corregir un cierre. Así, alcanza con un número en la compra: corregir fechas mueve la compra y sus cuotas juntas, y borrar la compra borra sus cuotas.
- `parseTransaction`: si una fuente `card` no trae `installments`, vale **1**, porque es un registro de F4a. Si viene, tiene que ser un entero entre 1 y `MAX_INSTALLMENTS`; si no, `InvalidEntityError` (falla cerrada, como el resto).
- `check`: con tarjeta, `installments` tiene que ser un entero entre 1 y 72, y `amountMinor >= installments`, para que cada cuota sea de al menos 1 centavo. Si no, `ValidationError('invalid-installments')`, que es un código nuevo. Con cuenta no hay cuotas.
- `mergeSource` de F4a se mantiene: si el `kind` no cambia, se combinan las dos fuentes y `installments` viene de la nueva.

### Reparto en centavos (`PLAN.md:63`)
`installmentAmounts(totalMinor, count): number[]`: `base = Math.floor(total / count)` y `resto = total - base * count`. **La primera cuota se lleva el resto.** Por ejemplo, 10.000.000 centavos en 3 cuotas dan `[3.333.334, 3.333.333, 3.333.333]`. Todo con enteros, y la suma siempre da el total.

### Cargos (`src/domain/charges.ts`, nuevo)
```ts
export interface Charge {
  readonly transaction: Transaction;
  readonly number: number;         // 1..count
  readonly count: number;
  readonly amountMinor: number;
  readonly period: YearMonth | null; // null = sin resumen (después de 2100-12)
}
export function chargesOf(card: Card, tx: Transaction): Charge[];               // compra con tarjeta → sus cargos
export function chargesInPeriod(cards: readonly Card[], txs: readonly Transaction[], period: YearMonth): Charge[];
export function pendingAfter(card: Card, txs: readonly Transaction[], period: YearMonth): Record<Currency, number>;
```
- `chargesOf`: si `statementFor` da `null`, todos los cargos quedan con `period: null`. Si `shiftMonth` da `null` para una cuota, esa cuota queda con `period: null`. **Nunca lanza.**
- `pendingAfter(card, txs, P)`: suma por moneda los cargos con período posterior a `P`. En la pantalla Tarjetas se usa con `P` = resumen abierto, y es la "deuda futura en cuotas" de `PLAN.md:73`.
- `statementTotals(card, txs, period)` de F4a pasa a sumar los **cargos** del período, así que ahora incluye cuotas. Se mantiene la firma.

### Lista del mes (vista *flujo*) (`src/domain/queries.ts`)
```ts
export interface MonthRow {
  readonly transaction: Transaction;
  readonly charges: readonly Charge[];   // todos los cargos de la compra; vacío con cuenta o tarjeta inexistente
  readonly thisMonth: readonly Charge[]; // los que suman en ESTE mes (la UI no recalcula nada)
}
export interface DayRows {
  readonly date: LocalDate;
  readonly rows: readonly MonthRow[];
}
export interface MonthView {
  readonly days: readonly DayRows[];            // compras y movimientos con FECHA en el mes (mismo orden que hoy)
  readonly otherCharges: readonly Charge[];     // cargos del período del mes de compras con fecha en otro mes
  readonly totals: MonthTotals;                 // ver regla abajo
  readonly hasUsd: boolean;                     // hay algo en USD en los días o en otherCharges
  readonly isEmpty: boolean;                    // no hay días ni otherCharges
}
export function monthView(
  month: YearMonth,
  transactions: readonly Transaction[],
  cards: readonly Card[],
  categories: readonly Category[],
): MonthView;
```
- **Regla de los totales del mes `M`:**
  - Un movimiento con cuenta suma en el mes de su fecha.
  - Un cargo de tarjeta (un pago o una cuota) suma en `M` si su período es `M`.
  - Una compra con una tarjeta inexistente suma una sola vez en el mes de su fecha, para que nada desaparezca.
  - Gasto o ingreso, según `Category.kind`; las categorías inexistentes van a `unclassified`, como hoy. Todo se suma por moneda con `totalsByCurrency`.
- `monthTotals` de F3 sigue existiendo (sus tests no cambian), pero la UI pasa a `monthView`.
- La línea de USD y el mensaje de mes vacío salen de `hasUsd` e `isEmpty`, no solo de los días. Un mes con una única cuota en USD de una compra anterior no puede decir "No hay movimientos" ni ocultar su total en USD.
- Las cifras de cada fila (cuánto suma este mes y en qué mes suma) salen de `MonthRow`. Así quedan en una función pura con tests, y no recalculadas en el componente.
- `monthView` puede lanzar `RangeError` por desborde: la UI lo envuelve en un `try/catch`, como hoy.

---

## 2. `dataVersion` 3

- `DATA_VERSION = 3`. La migración de F4a en `load()` ya es genérica (`< DATA_VERSION`), así que no cambia.
- **Invariante:** no puede haber en disco un movimiento con `installments > 1` mientras `settings.dataVersion` sea menor que 3. Una app F4a (v2) conserva esa clave sin validarla y contaría la compra como un pago: totales mal **sin ningún aviso**. Con la v3 en disco, esa app pide actualizar.
- Tests que hoy esperan 2 y pasan a esperar 3: `vault-store.test.ts:368`, `:369` y `:477`.

---

## 3. Archivos

| Archivo | Cambio |
|---|---|
| `src/domain/transaction.ts` | `installments` en la fuente de tarjeta: tipo, parse (si falta, vale 1) y `check` (`invalid-installments`). `MAX_INSTALLMENTS` |
| `src/domain/charges.ts` (nuevo) | `installmentAmounts`, `Charge`, `chargesOf`, `chargesInPeriod` y `pendingAfter` |
| `src/domain/statement.ts` | `statementTotals` suma cargos |
| `src/domain/queries.ts` | `MonthView` y `monthView` |
| `src/domain/errors.ts`, `index.ts` | El código `invalid-installments` y los exports |
| `src/app/vault-store.ts` | `DATA_VERSION = 3` |
| `src/app/quick-entry.ts` | `Draft.installmentsText: string`, con `'1'` por defecto. Los botones escriben `'3'`, `'6'` o `'12'`, y "Otra" edita el mismo texto. `parseInstallments(text): number \| null` acepta un entero de 1 a 72. Con tarjeta, `buildTransactionInput` valida las cuotas después del monto y antes de la categoría, y devuelve el `DraftError` nuevo `{ field: 'installments' }` si el texto es inválido. `previewInstallments(amountText, installmentsText)` devuelve `null` si alguno de los dos es inválido; si no, los montos con `installmentAmounts`. Nunca lanza |
| `src/ui/QuickEntry.tsx` | Con una tarjeta elegida aparece **Cuotas**, debajo de ARS \| USD: botones "1 pago" (por defecto), 3, 6, 12 y "Otra", que abre un campo `type="text" inputMode="numeric"` de 2 a 72, todo con `aria-pressed`. La vista previa queda, por ejemplo, "$ 90.000,00 · 3 cuotas de $ 30.000,00"; con resto, "1 de $ 33.333,34 y 2 de $ 33.333,33". Al cambiar de medio o al guardar, las cuotas vuelven a 1. La línea de estado: "Guardado: $ 90.000,00 en 3 cuotas · Supermercado · desde resumen diciembre 2026" |
| `src/ui/MonthList.tsx` | Usa `monthView`. **Fila de una compra en cuotas**, en el día de la compra: el monto total y debajo "3 cuotas de $ 30.000 · resumen dic 2026 a feb 2027". Si el cargo de esa compra no cae en este mes (por ejemplo, una compra posterior al cierre), la fila dice "suma en {mes}". **Sección nueva "Cuotas y cargos de otros meses"**, después de los días: una fila por cargo de `otherCharges`, con "💳 Tarjeta · cuota 2/3 · 🛒 Categoría · compra del mar 9 dic" y el monto de la cuota. **Esas filas no tienen "Borrar":** una compra se borra solo desde su propia fila, en el día de la compra. Si no, un toque en febrero borraría también las cuotas de diciembre y enero. Al borrar una compra se borran todas sus cuotas, y la confirmación lo dice: "Se borran las 3 cuotas". La línea de USD y el mensaje de mes vacío usan `hasUsd` e `isEmpty` |
| `src/ui/CardsScreen.tsx` | En cada resumen (actual, siguiente y último cerrado), un botón **"Ver detalle"** con sus cargos: fecha de compra, categoría, "cuota k/n" si `n > 1` y el monto. En el panel de cada tarjeta, la línea "**En resúmenes siguientes:** $ X" por moneda (`pendingAfter`), solo si es distinto de 0, con la aclaración "Cuotas restantes y compras posteriores al cierre". El nombre "cuotas pendientes" se descartó en la prueba: la cifra también incluye compras en un pago que caen en el resumen siguiente |
| `src/ui/error-messages.ts` | Mensaje de `invalid-installments`: "Elegí entre 1 y 72 cuotas, y un monto de al menos 1 centavo por cuota." `draftErrorMessage` para `{ field: 'installments' }`: "Elegí una cantidad de cuotas entre 1 y 72." |
| `src/styles.css` | Clases nuevas. Sin estilos inline |

---

## 4. Tests

**Dominio:**
1. `installmentAmounts`:
   - 10.000.000 en 3 da `[3.333.334, 3.333.333, 3.333.333]`;
   - en 1 cuota, el total;
   - un monto divisible da cuotas iguales;
   - la suma siempre da el total (con varios casos);
   - con `MAX_AMOUNT_MINOR` en 72 cuotas no hay pérdida.
2. `transaction`:
   - una fuente de tarjeta sin `installments` parsea a 1;
   - 0, 73, 1,5 o un texto dan `InvalidEntityError`;
   - `check` da `invalid-installments` con 0, con 73 y con un monto menor a la cantidad de cuotas;
   - con cuenta, se ignora;
   - `updateTransaction` de 1 a 3 cuotas.
3. `chargesOf`:
   - las 3 cuotas caen en resúmenes consecutivos desde el resumen de la compra;
   - con una compra posterior al cierre, la primera cuota cae en el resumen siguiente;
   - una corrección de cierre mueve todas las cuotas;
   - cuotas que pasan de `2100-12` quedan con `period: null` y no lanzan.
4. `statementTotals` con cuotas de varias compras, en ARS y USD.
5. `pendingAfter`.
6. `monthView`:
   - una cuenta por fecha;
   - una tarjeta en un pago antes y después del cierre: la de después tiene `thisMonth` vacío y su cargo cae en el mes siguiente;
   - cuotas que se reparten en 3 meses, con `thisMonth` correcto en cada mes;
   - `otherCharges` solo con cargos de compras de otros meses;
   - **un mes con una sola cuota en USD de una compra anterior: `isEmpty` es falso, `hasUsd` es verdadero y el total en USD es correcto**;
   - una tarjeta inexistente suma por fecha;
   - una categoría inexistente va a `unclassified`;
   - ARS y USD nunca se mezclan.

**`vault-store`:**

7. **Ida y vuelta:** una compra en 3 y en 12 cuotas, en ARS y USD. Se reabre con un `VaultStore` nuevo, se hace `load()`, y el snapshot tiene que ser igual, con `installments` incluido.
8. **Compatibilidad con v2:** una bóveda con `dataVersion: 2` y compras con tarjeta **sin** `installments` (forma F4a) carga con `installments: 1`, y después de `load()` el disco tiene `dataVersion: 3`, con las claves desconocidas conservadas.

**App y UI:**

9. `quick-entry`:
   - con tarjeta, `buildTransactionInput` lleva `installments`;
   - un texto de cuotas vacío, `'0'`, `'73'` o `'abc'` da `{ field: 'installments' }`;
   - `parseInstallments`;
   - `previewInstallments` con resto, con un texto inválido (da `null`, sin lanzar) y con 1 pago;
   - con cuenta, se ignoran las cuotas.
10. `error-messages`: `invalid-installments` y `{ field: 'installments' }`.

---

## 5. Verificación
1. **Implementer:** `typecheck`, `lint`, `test` y `build` en verde. Sin `any`, sin `style={{}}` y sin dependencias nuevas.
2. **Líder:**
   - revisión del diff, con foco en que nada que se ejecute al renderizar pueda lanzar, en el invariante de v3 y en el reparto;
   - en el navegador, a 375×812 y con la bóveda local de prueba, que hoy es v2:
     - comprobar la migración a v3;
     - cargar una compra en 3 cuotas y ver la vista previa con resto;
     - ver las cuotas en los resúmenes y en "Ver detalle";
     - comprobar que diciembre, enero y febrero suman cada uno una cuota, y que aparecen en "de otros meses";
     - ver las cuotas pendientes;
     - borrar la compra y ver que se van todas las cuotas;
     - corregir un cierre y ver que se mueven todas;
     - comprobar que no hay desborde horizontal ni errores en consola.
3. **Usuario, en el iPhone:**
   1. Una compra con tarjeta en 1 pago sigue llevando 3 toques. En 3 cuotas lleva un toque más.
   2. La vista previa muestra el valor de cada cuota.
   3. En la lista, la compra aparece en su día con el total, y en los meses siguientes aparece cada cuota en "de otros meses".
   4. "Ver detalle" de un resumen coincide con el resumen real del banco.
   5. Una compra en 1 pago **posterior al cierre** dice "suma en {mes}" y no entra en el total de este mes.
   6. "Otra" abre el teclado numérico sin hacer zoom.
   7. Borrar una compra en cuotas pide confirmación ("Se borran las 3 cuotas") y las saca de todos los meses.

   La regla del día de cierre (`docs/PLAN-F4.md`, decisión 3) **sigue sin confirmar**, y ahora además mueve todas las cuotas de una compra hecha ese día. Vale la pena verificarla con un resumen real.

---

## 6. Riesgos
1. **Cambio de la regla de F4a** (decisión 3): las compras en un pago posteriores al cierre pasan a sumar en el mes siguiente. Es lo elegido, y se ve en la fila ("suma en {mes}").
2. **App vieja con cuotas en disco:** lo cubre el invariante v3 (§2).
3. **Cuotas con interés:** la app no calcula intereses. El total lo carga el usuario y el reparto es parejo con el resto en la primera cuota. Si el banco reparte distinto, puede haber 1 centavo de diferencia en alguna cuota. Se acepta; no se adivina.
4. **Rendimiento:** `monthView` recorre todos los movimientos y calcula los cargos de cada compra con tarjeta, como mucho 72 cargos por compra. Para miles de movimientos alcanza con `useMemo` por `snapshot` y mes.
