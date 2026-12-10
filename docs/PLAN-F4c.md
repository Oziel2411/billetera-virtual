# Plan de implementación — F4c (Pagos de resumen)

> Producto: `docs/PLAN.md:51-53` (`CardPayment`) y `:67` ("pago parcial de resumen" y "pago en ARS de deuda en USD"). Base técnica: `docs/PLAN-F4.md` (resúmenes derivados) y `docs/PLAN-F4b.md` (cuotas, `dataVersion` 3).
> Alcance: registrar uno o más pagos por resumen y por moneda de deuda; pago en pesos de una deuda en dólares con cotización y tipo de dólar; saldo de cada resumen; un resumen con pagos queda fijo; `dataVersion` 4.
> **Fuera de alcance:** desde qué cuenta se pagó (decisión 3), editar pagos (se borran y se cargan de nuevo), intereses, saldos de cuentas y estadísticas (F7).
> **Orden:** se implementa **después** de que F8a (backup) esté en `main`, porque los dos tocan `vault-store.ts`, `CardsScreen.tsx` y `error-messages.ts`, y el backup tiene que incluir la colección nueva.

---

## 0. Decisiones (tomadas por el usuario el 10/12)

> El usuario aprobó el plan completo el 10/12. Se implementa cuando F8a esté en `main`.

| # | Tema | Decisión | Por qué |
|---|---|---|---|
| 1 | Resumen ya pagado | **Queda fijo.** Si un resumen tiene pagos, la app no deja corregir sus fechas ni las del resumen anterior, ni cambiar los días de la tarjeta si eso lo movería. Para cambiarlas, primero se borra el pago | Elección del usuario. Responde la pregunta abierta de F4a: lo pagado no se mueve |
| 2 | Pago en pesos de deuda en USD | Se cargan los **pesos pagados y la cotización**. La app calcula los dólares cancelados y guarda el tipo de dólar | Elección del usuario |
| 3 | Cuenta de origen | **No se registra.** El pago solo marca el resumen | Elección del usuario. Se aparta de `PLAN.md:52` (`fromAccountId`) |
| 4 | Lista del mes | Los pagos **no** suman como gasto | Las compras ya sumaron como cargos de tarjeta (F4b). Contar el pago sería contar dos veces |

---

## 1. Modelo

### `CardPayment` (`src/domain/payment.ts`, nuevo; colección `cardPayments`)
```ts
export const DOLLAR_TYPES = ['oficial', 'mep', 'blue', 'tarjeta', 'cripto', 'otro'] as const;
export type DollarType = (typeof DOLLAR_TYPES)[number];

export interface CardPayment {
  readonly id: string;
  readonly cardId: string;
  readonly statement: YearMonth;   // el período del resumen (mismo que F4a/F4b)
  readonly date: LocalDate;        // cuándo se pagó
  readonly debtCurrency: Currency; // qué deuda cancela
  readonly appliedMinor: number;   // cuánto cancela, en la moneda de la deuda (> 0)
  readonly conversion?: {          // solo si se pagó en pesos una deuda en USD
    readonly paidArsMinor: number; // pesos pagados (> 0)
    readonly rateMinor: number;    // centavos de peso por 1 USD (> 0): $ 1.234,50 → 123450
    readonly dollarType: DollarType;
  };
}
```
- **Una deuda en ARS** pagada en pesos: `appliedMinor` = los pesos, sin `conversion`.
- **Una deuda en USD** pagada en dólares: `appliedMinor` = los dólares, sin `conversion`.
- **Una deuda en USD** pagada en pesos: `appliedMinor = usdFromArs(paidArsMinor, rateMinor)`, con `conversion`.
- `usdFromArs(ars, rate)`: centavos de USD = `ars × 100 / rate`, **redondeado al más cercano, con la mitad hacia arriba**, en aritmética entera: `Math.floor((ars * 200 + rate) / (2 * rate))`. Hay que verificar que `ars * 200` siga siendo un entero seguro; si no, `invalid-payment`. Por ejemplo, $ 123.450,00 a $ 1.234,50 da US$ 100,00.
- La cotización se escribe como un monto (`1.234,50`) y se parsea con `parseAmountInput`, que es el mismo parser y no usa float.
- `parsePayment`: la falla es cerrada, como el resto. Si `conversion` está, tiene que estar completa y `debtCurrency` tiene que ser `'USD'`. Las claves desconocidas se conservan.

### Saldo de un resumen (`src/domain/statement.ts`)
```ts
export interface StatementBalance {
  readonly debt: Record<Currency, number>;   // statementTotals (cargos, con cuotas)
  readonly paid: Record<Currency, number>;   // suma de appliedMinor por debtCurrency
  readonly balance: Record<Currency, number>; // debt − paid; negativo = saldo a favor
}
export function statementBalance(card, transactions, payments, period): StatementBalance;
export function isStatementLocked(payments, cardId, period): boolean; // hay algún pago de ese resumen
```
`statementBalance` puede lanzar `RangeError` por desborde: la UI lo envuelve en `try/catch`, como hasta ahora.

### Regla "lo pagado queda fijo" (decisión 1)
- `setStatementDates(card, P, …)` y `clearStatementDates(card, P)` dan `ValidationError('statement-paid')` si `P` **o** `P+1` tienen pagos. Mover el cierre de `P` cambia lo que entra en `P+1`.
- `setCardDays` da `statement-paid` si algún período con pagos es igual o posterior al resumen abierto. Los períodos cerrados ya quedan fijados por la regla de F4a.
- Por eso el dominio de la tarjeta recibe los pagos: las firmas pasan a `setStatementDates(card, period, closing, due, payments)` y el resto en el mismo sentido.
- Comprar o borrar movimientos dentro de un resumen pagado **sí se permite**: es información real, y el resumen muestra la diferencia como saldo pendiente o a favor.
- `assertCanDeleteCard`: una tarjeta con pagos da `in-use`. Archivarla se permite.

### Validaciones (`createPayment`)
- Tarjeta existente (`unknown-card`). Puede estar archivada: una tarjeta archivada todavía puede tener deuda.
- `appliedMinor`, `paidArsMinor` y `rateMinor` tienen que ser enteros mayores a 0 y como mucho `MAX_AMOUNT_MINOR`.
- Fecha válida.
- `conversion` solo si `debtCurrency` es `'USD'`.
- `dollarType` en `DOLLAR_TYPES`.
- Si algo falla: `ValidationError('invalid-payment')`, un código nuevo.
- No se exige que el pago sea menor o igual a la deuda: se permite pagar de más, y queda a favor.

---

## 2. `dataVersion` 4
- `DATA_VERSION = 4`. La migración de `load()` ya es genérica.
- **Invariante:** no puede haber un registro de `cardPayments` mientras `settings.dataVersion` sea menor que 4.
- **Backup (F8a), contrato confirmado por esa sesión el 10/12:**
  - Las colecciones salen de `BACKUP_COLLECTIONS`, en `src/backup/format.ts`. F4c agrega ahí `'cardPayments'`, y `cardPayments: 4` en `REQUIRED_SINCE` (la `dataVersion` desde la que la colección es obligatoria). Un payload v3 sin `cardPayments` se sigue aceptando.
  - `sealBackup` (`src/app/backup.ts`) tiene un `switch` exhaustivo sobre `BackupCollection`: el compilador obliga a tomar `cardPayments` de `VaultStore.exportData()`.
  - La importación es genérica y valida con el mismo `load()`, así que no hay que tocarla.
  - `backup.test.ts` exige que los campos de `VaultSnapshot` (sin `lastBackupOn`) más `settings` coincidan con `BACKUP_COLLECTIONS`. Por eso **el campo del snapshot se llama `cardPayments`**, igual que la colección.
  - En el test de versiones del backup hay que agregar un payload v3 armado a mano que, al importarse, quede en v4 con `cardPayments: []`.
  - F8a agrega `VaultSnapshot.lastBackupOn` y `settings.lastBackupOn`. No sube `DATA_VERSION`.

---

## 3. Archivos

| Archivo | Cambio |
|---|---|
| `src/domain/payment.ts` (nuevo) | Tipos, `DOLLAR_TYPES`, `parsePayment`, `createPayment` y `usdFromArs` |
| `src/domain/statement.ts` | `StatementBalance`, `statementBalance` e `isStatementLocked` |
| `src/domain/card.ts` | La regla `statement-paid` en `setStatementDates`, `clearStatementDates` y `setCardDays`, y `in-use` en `assertCanDeleteCard`. Las firmas reciben los pagos |
| `src/domain/errors.ts`, `index.ts` | Los códigos `invalid-payment` y `statement-paid`, y los exports |
| `src/app/vault-store.ts` | Repo `cardPayments`; `VaultSnapshot.cardPayments`; `load()` lo carga; `exportData()` lo incluye; `createPayment(input)` y `deletePayment(id)`; `DATA_VERSION = 4`. Los métodos de tarjeta pasan `snapshot.cardPayments` al dominio |
| `src/backup/format.ts`, `src/app/backup.ts` | `'cardPayments'` en `BACKUP_COLLECTIONS`, `cardPayments: 4` en `REQUIRED_SINCE`, y el caso nuevo del `switch` de `sealBackup` |
| `src/app/use-vault.ts` | `EMPTY_SNAPSHOT` con `cardPayments: []` |
| `src/ui/CardsScreen.tsx` | En cada `StatementBlock`, por moneda con deuda o pagos: "Debés $ X · Pagado $ Y · **Saldo $ Z**" (o "**A favor** $ Z" si es negativo, o "**Pagado**" si es 0). Botón **"Registrar pago"**, que abre un formulario (ver abajo). Debajo, la lista de pagos (fecha, monto, y la conversión si la hay) con **Borrar** en dos pasos. Con pagos, el resumen muestra "🔒 Fechas fijas: tiene pagos", y "Corregir fechas" queda deshabilitado con ese motivo |
| `src/ui/error-messages.ts` | `invalid-payment`: "Revisá el pago: montos y cotización mayores a 0." `statement-paid`: "Ese resumen tiene pagos: borralos antes de cambiar las fechas." |
| `src/styles.css` | Clases nuevas. Sin estilos inline. Sin desborde a 375px |

### Formulario "Registrar pago"
1. **Deuda:** ARS | USD. Por defecto, la moneda con saldo pendiente; si hay de las dos, ARS.
2. **Con deuda en USD:** "Pagué en" **USD** | **Pesos**.
3. **Monto:** `inputMode="decimal"`, en la moneda en que se pagó.
4. **Si se pagó en pesos una deuda en USD:**
   - **Cotización**, con `inputMode="decimal"`;
   - **Tipo de dólar**, con botones: oficial, MEP, blue, tarjeta, cripto, otro;
   - la vista previa "= US$ 100,00 cancelados", con `usdFromArs`, que nunca lanza en el render (devuelve `null` si los datos son inválidos).
5. **Fecha:** hoy por defecto, resuelta al guardar, igual que en la carga rápida.
6. **Guardar,** con la guardia `useRef` más `busy` y `try/catch/finally`.

---

## 4. Tests
1. `usdFromArs`:
   - 12.345.000 centavos de ARS a 123.450 da 10.000 centavos de USD;
   - el redondeo al más cercano, con la mitad hacia arriba;
   - el límite de entero seguro da error;
   - nunca usa float: los casos tienen que dar exacto.
2. `parsePayment`: válido, sin `conversion`, `conversion` incompleta, `conversion` con deuda en ARS, `dollarType` inválido y montos en 0. Las claves desconocidas se conservan.
3. `createPayment`: cada caso de `invalid-payment`, `unknown-card`, y que con una tarjeta archivada se permite.
4. `statementBalance`: un pago parcial, uno total, uno de más (a favor), pagos en ARS y USD separados, y que no mezcla tarjetas ni períodos.
5. Regla "fijo":
   - `setStatementDates` y `clearStatementDates` de `P` con pagos en `P` o en `P+1` dan `statement-paid`;
   - sin pagos, funcionan;
   - `setCardDays` con un pago en el resumen abierto da `statement-paid`, y con pagos solo en períodos cerrados funciona.
6. `assertCanDeleteCard` con pagos da `in-use`.
7. `vault-store`:
   - **ida y vuelta** de `createPayment` (ARS, USD, y USD pagado en pesos) y de `deletePayment`;
   - **una bóveda v3** sin `cardPayments` carga y migra a 4, conservando las claves;
   - el nombre de la tarjeta y los montos no quedan en claro en el disco.
8. Backup (`src/app/backup.test.ts`):
   - ida y vuelta de un backup con pagos;
   - el test de F8a que compara los campos de `VaultSnapshot` con `BACKUP_COLLECTIONS` sigue pasando;
   - un payload v3 armado a mano importa a v4 con `cardPayments: []`.
9. `error-messages`: los dos códigos nuevos.

---

## 5. Verificación
1. **Implementer:** `typecheck`, `lint`, `test` y `build` en verde.
2. **Líder, en el navegador a 375×812:**
   - un pago parcial en ARS, y el saldo;
   - un pago en pesos de una deuda en USD, con cotización y tipo, y la vista previa de lo cancelado;
   - que "Corregir fechas" quede bloqueado con el motivo;
   - borrar el pago y volver a corregir;
   - un pago de más, que se ve "A favor";
   - que no haya desborde ni errores en consola.
3. **Usuario, en el iPhone:**
   1. Registrá el pago de un resumen real y comprobá que el saldo coincide con el del banco.
   2. Probá un pago en pesos de una deuda en dólares con la cotización del resumen.
   3. Comprobá que el resumen pagado no deja corregir sus fechas.

---

## 6. Riesgos
1. **Redondeo de la conversión:** el banco puede redondear distinto. Si "lo cancelado" no coincide con el resumen por 1 centavo, se acepta: el pago queda con el monto real en pesos y la cotización cargada.
2. **Bloqueo de fechas:** con pagos, las correcciones de fechas exigen borrar el pago. Es lo que se eligió, a cambio de que lo pagado no se mueva.
3. **Coordinación con F8a:** si el backup no incluye `cardPayments`, un restore perdería los pagos. Lo cubren el test 8 y la invariante del §2.
