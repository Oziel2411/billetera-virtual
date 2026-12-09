# Plan de implementación — F4a (Tarjetas: compras en un pago y resúmenes)

> Producto: `docs/PLAN.md:94` (F4). El usuario decidió el 09/12 hacer F4 en dos partes: **F4a** (este plan) y **F4b** (cuotas y pagos de resumen con conversión). Base técnica: `docs/PLAN-F2.md` y `docs/PLAN-F3.md` (ya implementadas).
> Alcance: la entidad `Card` y su gestión (crear, renombrar, cambiar días, archivar, borrar si no tiene compras); compras con tarjeta en un pago, en ARS o USD; en qué resumen cae cada compra; corrección a mano de las fechas de cierre y vencimiento de cada resumen; pantalla **Tarjetas** con los totales del resumen actual y del siguiente; `dataVersion` 2.
> **Fuera de alcance (F4b o más adelante):** cuotas (`InstallmentPlan`), pagos de resumen (`CardPayment`), conversión y tipo de dólar, saldo deudor acumulado, intereses, vista *flujo* (F7), editar movimientos, desarchivar, UI de cuentas (crear una cuenta en USD).

---

## 0. Decisiones a confirmar (antes de implementar)

> Estado al 09/12/2026: el usuario confirmó la 1 (F4a después de la prueba de F3 en el iPhone), la 2 (F4a antes de F8, con los tests de ida y vuelta) y la 4. La 3 quedó confirmada con reserva: hay que verificarla con un resumen real. La 5 entra en el alcance elegido ("compras en ARS o USD").

| # | Tema | Propuesta | Alternativa | Por qué |
|---|---|---|---|---|
| 1 | Orden | Primero la prueba de F3 en el iPhone (checklist de `PLAN-F3.md` §6.4) y la reinstalación con el ícono nuevo. **Después** F4a | Empezar F4a ya | F4a cambia el mismo formulario de carga. Si la prueba de F3 encuentra algo, conviene corregirlo antes de construir encima |
| 2 | Riesgo sin backup | Hacer F4a **antes** de F8 (backup), con las mitigaciones del §6: test de ida y vuelta (escribir, reabrir, `load()`) en cada escritura nueva, y un test de que una bóveda v1 con movimientos de F3 carga igual | Adelantar F8 (backup) antes de F4a | F4a es el primer cambio en la forma de los datos guardados. El desbloqueo falla cerrado y todavía no hay forma de restaurar: un registro que el parser nuevo rechace deja la bóveda inaccesible. Mientras la bóveda tenga solo datos de prueba, el riesgo es bajo |
| 3 | Compra el día del cierre | **Entra en el resumen que cierra ese día** (`fecha <= cierre`). **A confirmar** con un resumen real | Pasa al siguiente | Respuesta del usuario del 09/12 ("entra en el actual, a confirmar"). Es una sola comparación con nombre y tests de los dos lados: cambiarla es trivial |
| 4 | Fechas que cambian cada mes | Cada tarjeta tiene un **día de cierre y de vencimiento aproximados**, y cada resumen puede **corregirse a mano** con sus fechas reales | Día fijo sin correcciones | El usuario confirmó el 09/12 que el cierre cambia cada mes |
| 5 | Moneda de la compra con tarjeta | Selector **ARS \| USD** que aparece solo al elegir una tarjeta, con ARS por defecto | Sin USD en F4a | La deuda de la tarjeta va por moneda (`PLAN.md:44`). El selector no suma toques al camino por defecto |

---

## 1. Modelo

### Tipos (`src/domain/card.ts`)
```ts
export interface StatementDates {
  readonly period: YearMonth;   // identifica el resumen (ver abajo)
  readonly closing: LocalDate;
  readonly due: LocalDate;
}
export interface Card {
  readonly id: string;
  readonly name: string;
  readonly closingDay: number;  // 1..31, aproximado
  readonly dueDay: number;      // 1..31, aproximado
  readonly archived: boolean;
  readonly overrides: readonly StatementDates[]; // correcciones a mano, una por período como máximo
}
export interface CardInput { readonly name: string; readonly closingDay: number; readonly dueDay: number }
```
Las correcciones viven **dentro del registro de la tarjeta**: hay una sola colección nueva (`cards`) y corregir un mes es reescribir un registro.

### Cómo se identifica un resumen
- **Período** = `YearMonth` del mes en que cierra el resumen según el día aproximado. Es la clave que va a usar F4b (`CardPayment.statement: 'YYYY-MM'`, `PLAN.md:51`).
- `closingOf(card, P)` = la corrección de `P` si existe; si no, `clampDay(P, card.closingDay)`, que lleva el 31 a 30, 29 o 28 según el mes, con bisiestos.
- `dueOf(card, P)` = la corrección de `P` si existe; si no, la primera fecha **posterior** al cierre cuyo día sea `dueDay` (también ajustado al largo del mes). Por ejemplo, cierre 28/12 y día 8 dan 8/1; cierre 5/12 y día 15 dan 15/12.
- **Ventana de una corrección:** el cierre corregido de `P` puede caer en `P` o en los días 1 a 10 de `P+1`. Así se cubre un banco que cierra el resumen "de diciembre" el 2 de enero. Además los cierres tienen que quedar **estrictamente crecientes**: `cierre(P-1) < cierre(P) < cierre(P+1)`, con los vecinos calculados. El vencimiento corregido va después del cierre y, como mucho, 31 días después.
- **La regla de cierres crecientes se valida en toda operación que cambie fechas:** `setStatementDates`, `clearStatementDates` y `setCardDays`. Se calcula el resultado y se revisa cada período corregido junto con sus dos vecinos. Si se rompe la regla, la operación se rechaza con `invalid-statement-dates` y no se guarda nada. Por ejemplo, quitar la corrección de un mes cuyo vecino anterior cierra el 5, cuando el día aproximado es el 3. `statementFor` igual tiene que tolerar datos no crecientes sin lanzar, porque puede leer datos viejos o importados.

### En qué resumen cae una compra (derivado, no guardado)
- `statementFor(card, date): YearMonth | null`: de los períodos `M-1`, `M` y `M+1` (con `M = monthOf(date)`), toma **el primero** con `inStatement(date, closingOf(card, P))`. Gracias a la ventana y al orden creciente, alcanza con esos tres.
- `inStatement(date, closing) = date <= closing`. Es la regla del día de cierre (decisión 3, **a confirmar**), con nombre propio y comentario.
- Se **deriva** en cada render: no se guarda en el movimiento. Corregir las fechas de un mes mueve sus compras sin tener que editar cada una (en F4a no hay edición de movimientos).
- Límites: en `2000-01`, `M-1` no existe y se saltea. Una compra posterior al cierre de `2100-12` no tiene resumen: la función devuelve `null` y la UI muestra "sin resumen". **Nunca lanza.**

### Cambiar el día aproximado no reescribe el pasado
`setCardDays(card, input, transactions, today)`: antes de cambiar los días, **fija como corrección** las fechas actuales de **todos** los períodos cerrados `P` sin corrección, desde el mes anterior al de la primera compra con esa tarjeta hasta el anterior al resumen abierto: `shiftMonth(monthOf(primeraCompra), -1) <= P < statementFor(card, today)`, todo calculado con los días viejos. Así los resúmenes ya cerrados no cambian de fecha. El abierto y los futuros toman los días nuevos.
- No alcanza con fijar los períodos que tienen compras. El resumen de una compra depende de los cierres de `M-1`, `M` y `M+1`, así que dejar sin fijar un vecino vacío puede mover la compra. Ejemplo encontrado en la implementación: cierre el día 5, una compra el 20/10 (resumen de noviembre) y el día cambiado a 28. Si octubre no se fija, la compra pasa al resumen de octubre.

### Movimientos
```ts
export type TransactionSource =
  | { readonly kind: 'account'; readonly accountId: string }
  | { readonly kind: 'card'; readonly cardId: string };
// Transaction.source: TransactionSource
// TransactionInput: se reemplaza `accountId` por `source: TransactionSource`
// TransactionContext: + cards
```
- `parseTransaction` acepta `kind: 'card'` con `cardId`. Sigue rechazando un `kind` desconocido y un `card` sin `cardId`. Se conservan las claves desconocidas, como hoy.
- `check`:
  - Con cuenta, nada cambia (`unknown-account`, `archived-account`, `currency-mismatch`).
  - Con tarjeta: `unknown-card` si no existe; `archived-card` si está archivada y el movimiento es nuevo o cambió de tarjeta. Cualquier moneda de `CURRENCIES` vale.
- `updateTransaction` (hoy fuerza `kind: 'account'` en `transaction.ts:144`, y eso hay que **corregirlo**):
  - Si el `kind` no cambia, usa `{ ...prev.source, ...input.source }`, que conserva las claves desconocidas.
  - Si cambia, usa **solo** `input.source`: nunca arrastra un `accountId` a una tarjeta ni al revés.
- Regla `in-use`: `assertCanDeleteAccount` mira solo las compras con cuenta. `assertCanDeleteCard` mira solo las compras con tarjeta.
- **En F4a las tarjetas son solo para gastos.** Un ingreso con tarjeta sería un reintegro (F4b). La UI no ofrece tarjetas cuando el tipo es Ingreso, y `sourceForKind` cambia la tarjeta por la cuenta sugerida al pasar a Ingreso. El dominio no lo prohíbe.

### Códigos nuevos de `ValidationError`
`unknown-card`, `archived-card`, `invalid-day` (día de cierre o vencimiento fuera de 1..31, o no entero) e `invalid-statement-dates` (fuera de la ventana, cierres no crecientes o vencimiento fuera de rango). Los nombres de tarjeta usan las reglas de las cuentas: `normalizeName`, `nameKey`, `duplicate-name` entre tarjetas no archivadas, 40 *code points*.

---

## 2. `dataVersion` 2 (migración)

**Invariante:** en disco nunca puede haber un registro que solo entienda la v2 (una tarjeta o una compra con tarjeta) mientras `settings.dataVersion` sea 1. Así una app vieja muestra "Estos datos son de una versión más nueva…" (`UnsupportedDataVersionError`) en lugar de "datos dañados".

- `DATA_VERSION = 2`. La siembra de una bóveda nueva ya escribe 2.
- `load()`: **después** de cargar y validar todo, si `settings.dataVersion < DATA_VERSION`, escribe `{ ...settings, dataVersion: DATA_VERSION }` en una transacción propia. `parseSettings` hace `...value`, así que se conservan las claves desconocidas. Recién después `load()` emite y la sesión pasa a `unlocked`, así que ninguna escritura v2 puede ocurrir antes.
- Si esa escritura falla, `load()` lanza y la sesión queda bloqueada (comportamiento de F2). No se escribió nada v2.

---

## 3. Archivos

| Archivo | Cambio |
|---|---|
| `src/domain/dates.ts` | `lastDayOfMonth(ym)`, `clampDay(ym, day)`, `dateIn(ym, day)` y `addDays(date, n)` (acá por la regla de lint de `new Date(x)`), y `compareDates`. `addDays` devuelve `LocalDate \| null` fuera de rango |
| `src/domain/card.ts` (nuevo) | Tipos, `parseCard`, `createCard`, `renameCard`, `setCardDays`, `archiveCard`, `assertCanDeleteCard`, `setStatementDates` y `clearStatementDates` |
| `src/domain/statement.ts` (nuevo) | `closingOf` y `dueOf` (devuelven `LocalDate \| null`), `inStatement`, `statementFor` y `statementTotals(card, transactions, period)` (por moneda, con `totalsByCurrency`; necesita la tarjeta para calcular el período de cada compra) |
| `src/domain/transaction.ts` | `TransactionSource`, parse, `check` y `updateTransaction` según el §1 |
| `src/domain/account.ts` | `assertCanDeleteAccount` filtra por `kind === 'account'` |
| `src/domain/errors.ts` | Los 4 códigos nuevos |
| `src/domain/index.ts` | Exports |
| `src/app/vault-store.ts` | Repo `cards`; `VaultSnapshot.cards`; `load()` carga `cards` y migra `settings`; `DATA_VERSION = 2`; métodos `createCard`, `renameCard`, `setCardDays(id, input, now)`, `archiveCard`, `deleteCard`, `setStatementDates(cardId, period, closing, due)` y `clearStatementDates(cardId, period)`. La siembra **no** crea tarjetas |
| `src/app/use-vault.ts`, `src/app/index.ts` | `EMPTY_SNAPSHOT` incluye `cards: []`; exports nuevos |
| `src/app/quick-entry.ts` | `Draft.accountId` pasa a `source: TransactionSource \| null`, más `currency: Currency`. `sourceForKind` reemplaza la tarjeta por la cuenta sugerida al pasar a Ingreso. `suggestSource` reemplaza a `suggestAccountId` y cuenta las dos clases de medio de pago en los últimos 20. El empate se resuelve por el orden de las cuentas y después el de las tarjetas (`orderCards`: por nombre). Si no hay candidato, va la primera cuenta. `buildTransactionInput`: con cuenta, la moneda es la de la cuenta; con tarjeta, la moneda del borrador. El error de campo `account` pasa a `source` |
| `src/ui/QuickEntry.tsx` | Los botones "Cuenta" pasan a **"Medio de pago"**: primero las cuentas y después las tarjetas (`💳 Nombre`). Con una tarjeta elegida aparece el selector **ARS \| USD** (`aria-pressed`). La vista previa usa esa moneda. Al guardar una compra con tarjeta, la línea de estado agrega "· resumen {mes}" |
| `src/ui/MonthList.tsx` | La fila muestra el medio de pago, y para las tarjetas "· resumen {mes}" (o "sin resumen"). Una tarjeta inexistente muestra "Tarjeta desconocida". Las compras con tarjeta suman a Gastos por la fecha de compra (vista *consumo*) |
| `src/ui/HomeScreen.tsx` | Botón **Tarjetas** en el encabezado, con estado `view: 'home' \| 'cards'`. Sigue llamando a `useVault()` una sola vez |
| `src/ui/CardsScreen.tsx` (nuevo) | Ver §4 |
| `src/ui/error-messages.ts` | Mensajes de los códigos nuevos, en `VALIDATION_MESSAGES` (es un `Record`, así que es exhaustivo) y en `validationMessage`. `cardErrorMessage` para la pantalla de tarjetas: "Tiene compras: archivala" en `in-use` y los mensajes de nombre; en el resto delega en `transactionErrorMessage` |
| `src/styles.css` | Clases para la pantalla de tarjetas. Sin estilos inline |

---

## 4. Pantalla Tarjetas (`CardsScreen.tsx`)
- **Encabezado:** "‹ Volver" y el título "Tarjetas".
- **Por cada tarjeta activa:**
  - El nombre, "cierra ~día X · vence ~día Y".
  - El **resumen abierto** (`statementFor(card, hoy)`), el **siguiente** y el **último cerrado** (`shiftMonth(abierto, -1)`), en ese orden. El último cerrado es necesario por dos razones: el resumen real llega después del cierre y ahí es cuando se corrige, y si una corrección deja cerrado el resumen abierto, todavía se puede quitar. Cada uno con:
    - el período (`formatMonthLabel`);
    - el cierre y el vencimiento (`formatDayLabel`, con la marca "corregido" si vienen de una corrección);
    - los totales en ARS y en USD (la línea de USD solo si hay compras en USD).
- **"Corregir fechas"** en cada uno de esos tres resúmenes: muestra dos `<input type="date">` (cierre y vencimiento), con **Guardar** y **Quitar corrección**. Los errores salen con `transactionErrorMessage`.
- **Editar:** nombre, día de cierre y día de vencimiento, con `type="text" inputMode="numeric"`. Si cambian los días, se avisa: "Los resúmenes ya cerrados conservan sus fechas".
- **Archivar** y **Borrar**. Borrar una tarjeta con compras da `in-use`, con el mensaje "Tiene compras: archivala".
- **Nueva tarjeta:** nombre, día de cierre y día de vencimiento.
- **Reglas de F3 que siguen valiendo:**
  - guardia de `useRef` más `busy` en cada escritura, con `try/catch/finally`;
  - nada que se ejecute al renderizar puede lanzar por datos;
  - una referencia rota se muestra con un texto genérico;
  - inputs de 16px y botones de 44px.

---

## 5. Tests

**Dominio:**
1. `dates`: `lastDayOfMonth` (febrero común y bisiesto, mes de 30 días), `clampDay`, `addDays` (cambio de mes y de año, `null` fuera de rango).
2. `statement`:
   - día 31 en meses cortos;
   - vencimiento el mismo mes y el mes siguiente;
   - **regla del día de cierre a los dos lados:** la compra del día del cierre va al período `P`, y la del día siguiente va a `P+1`;
   - una corrección dentro de `P`;
   - **una corrección el 2 del mes siguiente:** el resumen de diciembre cierra el 2/1, así que una compra del 1/1 va a diciembre y una del 3/1 a enero;
   - una compra posterior al cierre de `2100-12` da `null`, sin lanzar;
   - `2000-01`;
   - `statementTotals` por moneda.
3. `card`:
   - parse válido;
   - día inválido (0, 32 o no entero);
   - `overrides` con forma inválida, que dan `InvalidEntityError`;
   - `duplicate-name` entre tarjetas;
   - `setStatementDates` fuera de la ventana, con cierres no crecientes, con vencimiento antes del cierre y con vencimiento más de 31 días después;
   - **`setCardDays` fija todos los períodos cerrados desde el mes anterior a la primera compra**, sin tocar los que ya tienen corrección. Incluye el caso del 20/10 con el cierre que pasa del 5 al 28;
   - `setCardDays` y `clearStatementDates` que romperían los cierres crecientes dan `invalid-statement-dates` y no cambian la tarjeta;
   - `statementFor` con correcciones no crecientes (datos viejos) no lanza;
   - `assertCanDeleteCard` con `in-use`.
4. `entities.test.ts`:
   - **se invierte** el test que hoy afirma que `kind: 'card'` se rechaza (`entities.test.ts:81`): ahora `card` con `cardId` se acepta, y `card` sin `cardId` o un `kind` desconocido se rechazan;
   - `check` con tarjeta (`unknown-card`, `archived-card`, USD permitido);
   - `updateTransaction` conserva el `kind` y no arrastra el id al cambiar de clase;
   - el `in-use` de una cuenta ignora las compras con tarjeta.

**`vault-store` (fake-indexeddb):**

5. **Ida y vuelta en cada escritura nueva:** `createCard`, `renameCard`, `setCardDays`, `archiveCard`, `deleteCard`, `setStatementDates`, `clearStatementDates` y `createTransaction` con tarjeta (ARS y USD). Después de cada una, se crea un `VaultStore` **nuevo** sobre la misma base, se hace `load()` y el snapshot tiene que ser igual.
6. **Compatibilidad con v1:**
   - una bóveda con `settings.dataVersion = 1`, una clave desconocida en `settings` y movimientos con la forma de F3 carga sin cambios;
   - después de `load()`, el `settings` en disco tiene `dataVersion: 2` y conserva la clave desconocida.
7. Una bóveda nueva siembra `dataVersion: 2`, y los 19 registros de la siembra no cambian.
8. "Nada en claro": se agrega el nombre de una tarjeta de prueba a la lista de textos prohibidos en disco.

**App y UI:**

9. `quick-entry`:
   - `suggestSource` con cuentas y tarjetas, empates y archivadas;
   - `buildTransactionInput`: con cuenta usa la moneda de la cuenta; con tarjeta usa la del borrador; sin medio de pago, error `source`.
10. `error-messages`: cada código nuevo tiene un mensaje no genérico.

---

## 6. Verificación
1. **Implementer:** `typecheck`, `lint`, `test` y `build` en verde. Sin `any`, sin `style={{}}` y sin dependencias nuevas.
2. **Líder:**
   - revisión del diff contra este plan, con foco en el §2 (invariante) y en que nada que se ejecute al renderizar pueda lanzar;
   - en el navegador (`dev`, 375×812):
     - crear una tarjeta y cargar una compra en ARS y otra en USD;
     - comprobar la fila "resumen" y las pantallas de tarjetas con sus totales;
     - corregir fechas y ver que la compra cambia de resumen;
     - cambiar el día de cierre y ver que el pasado no se mueve;
     - comprobar el `in-use` al borrar;
     - comprobar que la consola no muestra errores.
3. **Usuario, en el iPhone:**
   1. Una compra con tarjeta en ARS sigue llevando **3 toques**, cuando la tarjeta es el medio sugerido.
   2. Una compra en USD se ve como `US$ …`, y los totales muestran la línea de USD.
   3. Corregí las fechas del resumen abierto con las del resumen real, y comprobá que las compras quedan en el resumen correcto.
   4. **Confirmá la regla del día de cierre** con un resumen real (decisión 3).

---

## 7. Riesgos
1. **Bloqueo sin backup:** está en la decisión 2. Lo mitigan los tests 5 y 6.
2. **App vieja con datos v2:** lo cubre el invariante del §2.
3. **La derivación cambia si se corrige un mes:** es lo buscado, pero un error al corregir mueve compras. Por eso la UI muestra el resumen de cada compra y "Quitar corrección" deshace.
4. **Rendimiento:** `statementFor` se calcula en cada fila. Son 3 períodos y la búsqueda de correcciones de una tarjeta, despreciable para miles de movimientos. Igual, se memoiza un `Map` de correcciones por tarjeta.
5. **Ventana de 10 días:** si un banco cerrara más allá del día 10 del mes siguiente, la corrección se rechaza. En ese caso se amplía la ventana; no se adivina.
