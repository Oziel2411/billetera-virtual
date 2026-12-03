# Plan de implementación — F2 (Dominio núcleo)

> Producto: `docs/PLAN.md`. Base técnica: `docs/PLAN-F0-F1.md` (ya implementada).
> Alcance: `Money`, fechas, cuentas, categorías (con las por defecto) y transacciones; carga a memoria al desbloquear; *error boundary*.
> **Fuera de alcance:** UI de carga (F3), tarjetas y el origen `card` (F4), `installmentPlanId` y el reparto en cuotas (F4), `recurringRuleId` (F5), estadísticas (F7).

---

## 1. Decisiones de modelo

| Tema | Decisión | Por qué |
|---|---|---|
| Signo del movimiento | `amountMinor` siempre **> 0**. Si es gasto o ingreso lo define `Category.kind`, que es **inmutable** después de crear la categoría | Respeta el modelo de `PLAN.md`. Si `kind` se pudiera editar, cambiar una categoría de gasto a ingreso daría vuelta todo el historial sin avisar |
| Archivado | `Category` gana `archived: boolean` (como `Account`). Borrar una cuenta o categoría **referenciada** está prohibido (error `in-use`): se archiva. Sin referencias, se puede borrar | Borrar algo referenciado deja movimientos huérfanos |
| Archivados y movimientos | Lo archivado no se puede elegir para movimientos nuevos ni al cambiar la referencia de uno existente. Un movimiento que ya lo referencia se puede editar sin cambiar esa referencia | |
| Moneda | `transaction.currency === account.currency`, si no → error `currency-mismatch`. Una cuenta ARS solo registra ARS | Regla de oro: ARS y USD nunca se mezclan |
| Ids | El dominio **no genera ids**: los recibe. Los genera `app/` con `newId()` | `domain/` es puro: sin Web Crypto ni storage |
| Evolución del formato | Los parsers **preservan las claves desconocidas** (no las borran). Además, un registro `settings` cifrado guarda `dataVersion: 1`; si el valor guardado es mayor que el que soporta la app → no desbloquea y pide actualizar | F4/F5 agregan campos. Si una versión vieja descartara claves y volviera a guardar, se perderían datos sin aviso |
| Registro dañado al desbloquear | **Falla cerrada**: si un registro no descifra o no valida, el desbloqueo falla con "datos dañados" y no se borra nada | Cargar "lo que se pueda" habilita que un backup (F8) exporte datos incompletos sin darse cuenta. Se revisa cuando exista la restauración |
| Cuentas por defecto | **Efectivo** (`cash`, ARS), **Mercado Pago** (`wallet`, ARS) y **Banco** (`bank`, ARS). Elegidas por el usuario el 03/12 | `PLAN.md` solo habla de categorías por defecto |

### Categorías por defecto (ids UUID fijos, hardcodeados; lista confirmada por el usuario el 03/12)
- **Gastos:** 🛒 Supermercado · 🍔 Comida afuera y delivery · 🚌 Transporte · 💡 Servicios · 🏠 Alquiler y expensas · 💊 Salud · 📚 Educación · 🎉 Salidas · 👕 Ropa · 📺 Suscripciones · 🎁 Regalos · 📦 Otros gastos
- **Ingresos:** 💼 Sueldo · 🛠️ Trabajos extra · 💰 Otros ingresos

---

## 2. `src/domain/` (puro: sin React, Dexie, Web Crypto ni `crypto.randomUUID`)

| Archivo | Contenido |
|---|---|
| `money.ts` | `type Currency = 'ARS' \| 'USD'`, `CURRENCIES`, `interface Money { amountMinor; currency }`. `money(amountMinor, currency)` valida `Number.isSafeInteger`. `add`/`subtract`: misma moneda o `CurrencyMismatchError`; si el resultado no es entero seguro → `RangeError`. `totalsByCurrency(items): Record<Currency, number>`: suma **por moneda**, nunca entre monedas. `MAX_AMOUNT_MINOR = 9_999_999_999_999` (≈ $ 99.999 millones) |
| `amount-format.ts` | `parseAmountInput(input: string): number` → `amountMinor`. Detalle abajo. `formatMoney(m: Money): string` exacto (ver abajo) |
| `dates.ts` | `type LocalDate = string & { __brand }` (`'YYYY-MM-DD'`), `type YearMonth` (`'YYYY-MM'`). `parseLocalDate(s)` → valida formato y fecha real (bisiestos; año 2000–2100) o `InvalidDateError`. `todayIn(now: Date, timeZone = 'America/Argentina/Buenos_Aires'): LocalDate` con `Intl.DateTimeFormat('en-CA', { timeZone, year, month, day }).formatToParts`. `monthOf(d): YearMonth`. Comparación por string (ISO con ceros) |
| `validation.ts` | Helpers chicos para parsear `unknown` sin `any`: `isRecord`, `readString`, `readSafeInt`, `readBoolean`, `readOneOf`. `InvalidEntityError` (tipado, con `entity` y `field`) |
| `errors.ts` | `ValidationError` con `code: 'name-required' \| 'name-too-long' \| 'duplicate-name' \| 'currency-mismatch' \| 'archived-account' \| 'archived-category' \| 'unknown-account' \| 'unknown-category' \| 'invalid-amount' \| 'invalid-date' \| 'note-too-long' \| 'in-use' \| 'not-found'`. `CurrencyMismatchError` |
| `account.ts` | `interface Account { id; name; type: 'cash' \| 'bank' \| 'wallet'; currency; archived }`. `parseAccount(u): Account` (preserva claves extra). `createAccount(id, input, existing)`, `renameAccount`, `archiveAccount`, `assertCanDeleteAccount(id, transactions)` |
| `category.ts` | `interface Category { id; name; icon; kind: 'expense' \| 'income'; archived }`. Igual que cuentas. **No hay operación para cambiar `kind`** |
| `transaction.ts` | `interface Transaction { id; date: LocalDate; amountMinor; currency; categoryId; note; source: { kind: 'account'; accountId } }`. `parseTransaction`. `createTransaction(id, input, ctx: { accounts, categories })` y `updateTransaction(prev, input, ctx)`: validan monto (`1..MAX_AMOUNT_MINOR`, entero), fecha, nota (trim, ≤ 200 code points), cuenta/categoría existentes, archivados (regla de la tabla) y moneda == moneda de la cuenta |
| `defaults.ts` | Categorías y cuentas por defecto con **UUID fijos** (generados una vez y hardcodeados; tienen que pasar `isUuid`: versión 4, variante 8/9/a/b) |
| `queries.ts` | `transactionsOfMonth(txs, ym)` ordenadas por fecha desc. Si la fecha es igual, desempata por id para que el orden sea estable |
| `index.ts` | Reexporta |

Nombres: `trim()` + NFC; obligatorios; ≤ 40 code points. Únicos entre los **no archivados** (cuentas: por nombre; categorías: por nombre + `kind`), comparando con `toLocaleLowerCase('es-AR')`. Ícono: string no vacío de hasta 16 unidades UTF-16.

### `parseAmountInput` (sin `parseFloat` ni `Number(str)` sobre decimales)
- `trim`. Solo dígitos, `.` y `,`. La **coma es el decimal** (máximo 2 dígitos después). El **punto es solo separador de miles** y solo es válido en grupos exactos de 3 (`1.234.567,89`).
- Válidos: `1234` → 123400 · `1234,5` → 123450 · `1.234,56` → 123456 · `0,01` → 1 · `0,5` → 50.
- Inválidos (`AmountParseError` con `reason`; **no se adivina ni se redondea**): `''`, `abc`, `-5`, `1e5`, `12.5` (ambiguo), `1,234` (3 decimales), `1.23.4`, `1.2345`, `,5`, `5,`, `$ 100`, `1 234`, y más de `MAX_AMOUNT_MINOR`.
- Se construye `amountMinor` con aritmética de dígitos (`entero * 100 + centavos`) y se verifica `Number.isSafeInteger`.

### `formatMoney` (exacto, sin pasar por float)
- No hace `amountMinor / 100`. Formatea la parte entera (`Math.trunc(abs / 100)` es un entero seguro) con `Intl.NumberFormat('es-AR', { style: 'currency', currency, minimumFractionDigits: 0, maximumFractionDigits: 0 }).formatToParts`, y arma la salida insertando el separador decimal del locale (sacado de `formatToParts(1.1)`) y los 2 dígitos de `abs % 100`. Signo `-` si es negativo.
- **No** usar `format("1234.56")` con string: los tipos de `lib: ES2022` no lo aceptan y no está garantizado en todos los Safari.
- Tests: normalizar ` ` a espacio antes de comparar. ARS → `$ 1.234,56`; USD → `US$ 1.234,56`. Si el ICU de Node da otro símbolo para USD, el test chequea la parte numérica y que el símbolo de USD **difiere** del de ARS.

---

## 3. `src/app/` (integración con storage)

### `vault-store.ts` (no React; testeable con fake-indexeddb)
```ts
export const DATA_VERSION = 1;
export interface VaultSnapshot {
  readonly accounts: readonly Account[];
  readonly categories: readonly Category[];
  readonly transactions: readonly Transaction[];
}
export class VaultStore {
  constructor(adapter: StorageAdapter, key: CryptoKey);  // las cuentas y categorías por defecto salen de domain/defaults.ts
  load(): Promise<void>;                       // siembra si falta el marcador + descifra todo a memoria
  getSnapshot(): VaultSnapshot;                // inmutable: cada cambio crea un snapshot nuevo
  subscribe(listener: () => void): () => void; // para useSyncExternalStore
  createAccount(input), renameAccount(id, name), archiveAccount(id), deleteAccount(id);
  createCategory(input), renameCategory(id, name), archiveCategory(id), deleteCategory(id);
  createTransaction(input), updateTransaction(id, input), deleteTransaction(id);
}
```
- Colecciones: `accounts`, `categories`, `transactions`, `settings`. Un `EncryptedRepo` por colección, con el parser del dominio.
- **Siembra:** si no existe el registro `settings` (id UUID fijo) → **una sola** `adapter.transaction` con las categorías por defecto, las cuentas por defecto y `settings = { id, dataVersion: 1 }`. Como los ids son fijos, sembrar dos veces (StrictMode, dos pestañas) sobrescribe con lo mismo: **no duplica**. No se puede hacer atómico con `initMeta` (`meta` está fuera de `transaction`), por eso la siembra se decide por el marcador, no por "acabo de crear la bóveda".
- **Carga:** después de sembrar, `getAll()` de cada colección. Cualquier fallo (`DecryptionError`, `IntegrityError`, `InvalidEntityError`) → `CorruptDataError` (con el nombre de la colección; sin datos). Si `settings.dataVersion > DATA_VERSION` → `UnsupportedDataVersionError`.
- **Escrituras:** 1) validar con el dominio contra el snapshot actual, 2) `preparePut` (cifrar **fuera** de la transacción), 3) `adapter.transaction`, 4) **recién ahí** se actualiza el snapshot y se notifica. Si falla el paso 3, el snapshot no cambia.
- Los ids nuevos se generan acá con `newId()`.

### `session.tsx` (cambios)
- `open(key)`: crea el `VaultStore`, `await store.load()` y **recién después** pasa a `unlocked`. Si `load` falla: `keyRef = null`, store descartado, estado `locked`, y el error sube a la pantalla.
- `setup`: si `createVault` anduvo pero `load` falla, la bóveda **ya existe**: el estado tiene que quedar en `locked` (no `setup`) y mostrar el error.
- `lock()`: además de la clave, descarta el `VaultStore` y el snapshot (nada descifrado queda accesible desde el contexto).
- Expone `useVault(): { snapshot, store }`, solo válido en `unlocked` (si no, lanza). El snapshot se consume con `useSyncExternalStore`.

### Errores nuevos y mensajes (`ui/error-messages.ts`)
- `CorruptDataError` → el mensaje existente de "datos dañados, no se borró nada".
- `UnsupportedDataVersionError` → "Estos datos son de una versión más nueva de la app. Actualizala antes de abrirlos."
- Un error de un parser **nunca** puede terminar en el genérico "Probá de nuevo".

---

## 4. `src/ui/`
- `ErrorBoundary.tsx`: componente de clase, montado **por fuera** de `SessionProvider` en `App.tsx`. Ante un error de render muestra un texto fijo ("Algo salió mal. La app se bloqueó por seguridad.") y un botón "Reiniciar" que hace `window.location.reload()`. Nunca muestra `error.message`. **No atrapa errores async** (handlers, promesas); eso queda documentado en el JSDoc, sin pretender lo contrario.
- `HomeScreen.tsx`: además de lo actual, una línea con los conteos (`N cuentas · N categorías · N movimientos`) para poder observar la carga. Sin UI de carga de gastos (eso es F3).

## 5. Lint
`eslint.config.js`: `no-restricted-syntax` contra `NewExpression[callee.name='Date'][arguments.length>0]` y `Date.parse`, en todo `src` **salvo** `src/domain/dates.ts` y los `*.test.ts`. `new Date()` sin argumentos ("ahora") sigue permitido para inyectar el reloj.

## 6. Tests
**Dominio (puro):**
- `money`: suma de la misma moneda; ARS + USD → `CurrencyMismatchError`; `money(1.5)`, `NaN`, `Infinity` y `> MAX_SAFE` → error; `totalsByCurrency` separa; `0,1 + 0,2` en centavos da exactamente 30.
- `parseAmountInput`: tabla completa de válidos e inválidos de la sección 2.
- `formatMoney`: ARS y USD; `0` → `$ 0,00`; `5` → `$ 0,05`; negativo; `9_007_199_254_740_991` formateado sin error de float.
- `dates`: `todayIn(2026-12-01T02:30:00Z)` → `'2026-11-30'` (en UTC ya es día 1); `2026-02-29` inválida; `2028-02-29` válida; `2026-13-01`, `2026-1-5` y `2026-04-31` inválidas; `monthOf`.
- Parsers: válidos; campo faltante o de tipo incorrecto → `InvalidEntityError`; moneda desconocida; monto no entero; **claves desconocidas se preservan**.
- Validación de transacciones: cada `code` de `ValidationError` tiene un test que lo provoca.
- `defaults`: todos los ids pasan `isUuid`, no hay repetidos y no hay nombres duplicados por `kind`.

**`vault-store` (fake-indexeddb, `dbName` único):**
1. Primer `load` siembra; un segundo `VaultStore` sobre la misma base hace `load` y los conteos **no cambian**.
2. Dos `load` en paralelo sobre una base vacía → sin duplicados.
3. Crear un movimiento lo persiste (otro `VaultStore` lo lee) y aparece en el snapshot.
4. Escritura que falla en el adapter (adapter de prueba cuyo `transaction` rechaza) → el snapshot **no** cambia.
5. Un registro adulterado (1 byte) en `transactions` → `load` lanza `CorruptDataError` y la base sigue con la misma cantidad de registros.
6. `settings.dataVersion = 2` → `UnsupportedDataVersionError`.
7. Borrar una categoría usada → `ValidationError('in-use')`; archivarla funciona y queda fuera de las opciones para movimientos nuevos.
8. En la base cruda no aparece en claro ningún nombre de categoría (por ejemplo, `Supermercado`).

## 7. Criterio de terminado
- `typecheck`, `lint`, `test` y `build` en verde, sin `any`.
- (Lo verifica el líder en el navegador) Bóveda nueva → siembra una sola vez; recargar + desbloquear no duplica; los conteos se ven en Home; tras bloquear no queda nada accesible; un registro adulterado a mano da "datos dañados" y no borra nada.
