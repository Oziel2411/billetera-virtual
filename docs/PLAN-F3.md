# Plan de implementación — F3 (Carga rápida)

> Producto: `docs/PLAN.md:93` ("Pantalla principal: monto → categoría → guardar en ≤ 3 toques; lista del mes"; criterio: prueba manual en el celular). Base técnica: `docs/PLAN-F0-F1.md` y `docs/PLAN-F2.md` (ya implementadas).
> Alcance: pantalla principal con la carga rápida y la lista del mes; borrar movimientos; funciones puras de fechas, agrupación, totales y armado del movimiento, con tests.
> **Fuera de alcance:** editar movimientos; crear, renombrar o archivar cuentas y categorías desde la UI; cuentas en USD (no hay ninguna por defecto ni UI para crearla); deshacer; búsqueda y filtros; tarjetas y cuotas (F4); recurrentes (F5); estadísticas y comparación entre meses (F7); backup (F8); cambios al auto-bloqueo; tests de componentes.

---

## 0. Decisiones a confirmar (antes de implementar)

| # | Tema | Propuesta | Alternativa descartada | Por qué |
|---|---|---|---|---|
| 1 | Qué es un toque | Tocar la pantalla fuera del teclado. Tipear el monto **no** cuenta. Un gasto desde Home desbloqueada: **(1)** campo de monto → tipear → **(2)** categoría → **(3)** Guardar. Cuenta, fecha y nota vienen precargadas. Desplazar la pantalla (scroll) no cuenta; un toque para cerrar el teclado, sí | Guardar al tocar la categoría (2 toques) | Un toque errado guardaría un movimiento equivocado, y en F3 no hay deshacer ni editar |
| 2 | Cuenta por defecto | **Se deriva de los datos:** la cuenta más usada entre los últimos 20 movimientos (por fecha), sin contar las archivadas. Si hay empate, gana la primera según el orden de cuentas (§1). Si no hay movimientos, la primera cuenta (Efectivo). Es aproximada: sin `createdAt`, el orden dentro de un mismo día es arbitrario | (a) Campo nuevo en `settings` cifrado: cambia el esquema, porque `parseSettings` valida solo `id` y `dataVersion` (el resto lo conserva sin validar). (b) Estado del componente: se pierde en cada bloqueo (1 min en segundo plano) y rompe los 3 toques. (c) `localStorage`: prohibido, porque son datos fuera de la bóveda | Sobrevive al bloqueo sin tocar el esquema ni guardar nada nuevo |
| 3 | Ingresos | Selector **Gasto \| Ingreso**, con Gasto por defecto. Un ingreso cuesta un toque más (4) | Solo gastos en F3 | Las 3 categorías de ingreso quedarían sin uso hasta otra fase |
| 4 | Borrar y editar | **Borrar** desde la fila, en dos pasos. **Editar** queda para una fase posterior: borrar y volver a cargar alcanza | Editar ya | Obliga a duplicar el formulario en modo edición y a resolver el caso de una categoría archivada |
| 5 | Meses | Navegación ‹ › entre meses | Solo el mes actual | El día 1 la lista queda vacía y no habría forma de ver el mes anterior hasta F7 |
| 6 | Escritura del monto | **Sin formatear mientras se escribe:** el campo muestra exactamente lo que se tipea y debajo hay una vista previa con `formatMoney` | Insertar los puntos de miles al tipear | Mueve el cursor y complica borrar. Además, el teclado decimal del iPhone (con coma, confirmado) no tiene tecla de punto |

---

## 1. Decisiones de diseño

| Tema | Decisión | Por qué |
|---|---|---|
| Navegación | Una sola pantalla: `HomeScreen` = carga rápida arriba y lista del mes abajo. Sin router y sin estados nuevos en `SessionStatus` | F3 no necesita más pantallas |
| Orden de cuentas y categorías | Primero las por defecto, en el orden de `DEFAULT_ACCOUNTS` / `DEFAULT_CATEGORIES`; después las demás, por nombre (`localeCompare` con `'es'`). Las archivadas no aparecen para elegir | El orden del snapshot no está garantizado ni pensado para mostrar. Un orden fijo ayuda a la memoria muscular: no se reordena por frecuencia |
| Moneda | La define la cuenta elegida (`currency-mismatch` si no coincide). En la práctica F3 carga solo ARS, pero **los totales siempre se calculan por moneda** | Regla de oro de `PLAN.md:60` |
| Fecha | `date: LocalDate \| null` en el borrador. `null` significa "hoy" y **se resuelve al guardar** con `todayIn(new Date())`, no al montar | Si la pantalla queda abierta de un día para otro, no se carga con la fecha de ayer |
| Render | **Nada que se ejecute al renderizar Home puede lanzar por datos.** Las referencias rotas se muestran con un texto genérico, y un total que desborda se muestra como "no disponible" | `load()` no valida referencias. El `ErrorBoundary` solo ofrece recargar, y recargar vuelve a la misma pantalla: quedarías trabado fuera de la app |
| Guardado | `try/catch` en el handler, guardia contra el doble toque con `useRef` (no solo con estado) y mensajes específicos | El `ErrorBoundary` no atrapa errores async. Dos toques en el mismo frame pasarían una guardia de estado |
| Auto-bloqueo | Sin cambios. Bloquear desmonta Home y **el borrador se pierde por diseño** | Nunca se persiste nada en claro |
| Dependencias | Ninguna nueva. Sin `style={{}}`, sin `innerHTML`; las notas se muestran como texto | `PLAN-F0-F1.md:25` y `:50`; `PLAN.md:38` |
| Textos | En español rioplatense, con voseo, como el resto de la UI | Consistencia |

---

## 2. `src/domain/` (puro)

### `dates.ts` (agregados)
Tienen que estar acá: el lint prohíbe `new Date(x)` con argumentos en todo `src/` salvo `dates.ts` y los tests.

```ts
/** Mes desplazado `delta` meses. `null` si sale de 2000-01..2100-12 o si `delta` no es entero. */
export function shiftMonth(month: YearMonth, delta: number): YearMonth | null;
/** 'mar 1 dic'. Nombres en español fijos en el código, sin Intl: no depende del ICU ni de la zona horaria del proceso. */
export function formatDayLabel(date: LocalDate): string;
/** 'diciembre 2026'. */
export function formatMonthLabel(month: YearMonth): string;
```
- Día de la semana: `new Date(Date.UTC(y, m - 1, d)).getUTCDay()`. Con UTC explícito no influye la zona horaria del proceso.
- Nombres: `['dom','lun','mar','mié','jue','vie','sáb']` y `['ene', …, 'dic']`; meses completos en minúscula para `formatMonthLabel`.

### `queries.ts` (agregados)
```ts
export interface DayGroup {
  readonly date: LocalDate;
  readonly transactions: readonly Transaction[];
}
/** Agrupa por fecha y conserva el orden de primera aparición (la entrada viene de `transactionsOfMonth`). */
export function groupByDay(transactions: readonly Transaction[]): DayGroup[];

export interface MonthTotals {
  readonly expense: Record<Currency, number>; // centavos, > 0
  readonly income: Record<Currency, number>;
  readonly unclassified: number; // movimientos cuya categoría no existe: no se suman
}
/** Separa por `Category.kind` y por moneda con `totalsByCurrency`. Puede lanzar RangeError si desborda (ver §4). */
export function monthTotals(
  transactions: readonly Transaction[],
  categories: readonly Category[],
): MonthTotals;
```
Exportar todo desde `domain/index.ts`.

---

## 3. `src/app/quick-entry.ts` (puro: sin React ni DOM)

```ts
export interface Draft {
  readonly kind: CategoryKind;          // 'expense' por defecto
  readonly amountText: string;          // tal cual se tipeó
  readonly categoryId: string | null;
  readonly accountId: string | null;
  readonly date: LocalDate | null;      // null = hoy, se resuelve al guardar
  readonly note: string;                // sin trim: lo hace el dominio
}

export type DraftError =
  | { readonly field: 'amount'; readonly reason: AmountParseReason | 'zero' }
  | { readonly field: 'category' }
  | { readonly field: 'account' };

export type DraftResult =
  | { readonly ok: true; readonly input: TransactionInput }
  | { readonly ok: false; readonly error: DraftError };

/** Centavos si el texto es un monto válido mayor a 0; `null` en cualquier otro caso. Nunca lanza: se usa en el render. */
export function previewAmount(amountText: string): number | null;
export function orderAccounts(accounts: readonly Account[]): Account[];
export function orderCategories(categories: readonly Category[], kind: CategoryKind): Category[];
export function suggestAccountId(
  transactions: readonly Transaction[],
  accounts: readonly Account[],
): string | null;
export function buildTransactionInput(
  draft: Draft,
  accounts: readonly Account[],
  now: Date,
): DraftResult;
```
- `orderAccounts` y `orderCategories` filtran las archivadas (y `orderCategories` también filtra por `kind`) y ordenan según §1.
- `suggestAccountId`: aplica la decisión 2. Toma los 20 movimientos de fecha más reciente (sin mutar el arreglo de entrada), cuenta por `source.accountId` solo las cuentas no archivadas, y desempata por `orderAccounts`. Si no queda ninguna candidata (no hay movimientos, o ninguno de los últimos 20 usa una cuenta no archivada), devuelve `orderAccounts(accounts)[0]?.id ?? null`.
- `buildTransactionInput` valida en el orden visual:
  1. El monto, con `parseAmountInput`. Si lanza `AmountParseError`, devuelve su `reason`. Si da `0`, devuelve `'zero'`, porque el parser acepta `"0"` y el store lo rechazaría como `invalid-amount`.
  2. La categoría: `null` es error.
  3. La cuenta: `null` o inexistente es error.

  Después arma el `TransactionInput`: `currency` sale de la cuenta, `date` es `draft.date ?? todayIn(now)` y `note` va sin tocar.
- Que la categoría sea del `kind` correcto lo garantiza la UI, que solo muestra las de ese `kind`. El dominio no lo valida porque el movimiento no tiene `kind`.

---

## 4. `src/ui/`

| Archivo | Cambio |
|---|---|
| `HomeScreen.tsx` | Encabezado con el título y el botón **Bloquear** (`secondary`). El aviso de persistencia queda como está. Llama a `useVault()` **una sola vez** y pasa `snapshot` y `store` como props a `<QuickEntry />` y `<MonthList />`: los hijos no llaman a `useVault`. Se saca la línea de conteos, que era la ayuda para verificar F2 |
| `QuickEntry.tsx` | Nuevo. Formulario de carga (ver abajo) |
| `MonthList.tsx` | Nuevo. Lista del mes, totales, navegación y borrado (ver abajo) |
| `error-messages.ts` | Se agregan `draftErrorMessage(error: DraftError)` (monto, categoría y cuenta) y `transactionErrorMessage(error: unknown)` (errores del store) (ver tabla) |
| `src/styles.css` | Clases nuevas (ver abajo) |

### `QuickEntry.tsx`
- **Disposición:** arriba, el selector Gasto|Ingreso. Debajo, en una fila, **el campo de monto y Guardar**. Después la vista previa, la grilla de categorías, las cuentas y por último la fecha y la nota. Guardar va arriba para que quede visible con el teclado abierto o cerrado, sin que haya que hacer scroll.
- **Monto:** `<input type="text" inputMode="decimal" autoComplete="off" autoCorrect="off" spellCheck={false}>` controlado y sin formateo. No usar `type="number"`, porque en iOS rompe con la coma y `value` devuelve `''` si el valor es inválido. Debajo va la vista previa: si `previewAmount` devuelve un número y hay una cuenta elegida, muestra `formatMoney` con la moneda de esa cuenta; si no, queda vacía. **No llamar a `parseAmountInput` en el render**: lanza con `""`, `"12,"` y cualquier texto a medio escribir. **No hay errores mientras se escribe**: aparecen recién al intentar guardar y se borran al editar.
- **Selector Gasto|Ingreso:** dos botones con `aria-pressed`. Cambiar de tipo limpia la categoría.
- **Categorías:** una grilla de botones con ícono y nombre, que se marcan con `aria-pressed`. Salen de `orderCategories(snapshot.categories, kind)`.
- **Cuentas:** botones tipo *chip*. El valor inicial sale de `suggestAccountId` al montar. Después de guardar se mantiene la elegida.
- **Fecha:** un botón que dice "Hoy" mientras `date === null`. Al tocarlo aparece `<input type="date">` con el valor `todayIn(new Date())`. Si queda vacío, se trata como `null`. Al lado, "Volver a hoy". Con una fecha elegida, el botón muestra `formatDayLabel(date)`.
- **Nota:** `<input type="text">` opcional, con el placeholder "Nota (opcional)". **Sin `maxLength`**, porque cuenta unidades UTF-16 y no *code points*: el límite lo valida el dominio.
- **Guardar:**
  - El `<form onSubmit>` hace `preventDefault()` (por `form-action 'none'`).
  - La guardia es `if (savingRef.current) return; savingRef.current = true` y además el estado `busy` deshabilita el botón.
  - Se llama a `buildTransactionInput(draft, snapshot.accounts, new Date())`. Si da error, se muestra el mensaje.
  - Si no, `try { await store.createTransaction(input) } catch (e) { mensaje = transactionErrorMessage(e) } finally { savingRef.current = false; setBusy(false) }`.
- **Después de guardar:** se limpian el monto, la categoría, la nota y la fecha. El tipo y la cuenta se mantienen. Aparece la línea `aria-live="polite"` "Guardado: $ 1.500,50 en Supermercado". **No se enfoca el campo programáticamente**, porque después de un `await` iOS no abre el teclado.

### `MonthList.tsx`
- **Estado:** `month: YearMonth`, que al montar vale `monthOf(todayIn(new Date()))`. La lista sale de `useMemo` con `transactionsOfMonth`, `groupByDay` y `monthTotals`.
- **Navegación:** ‹ `formatMonthLabel(month)` ›. Cada flecha se deshabilita si `shiftMonth` devuelve `null`.
- **Totales:** "Gastos $ X · Ingresos $ Y" en ARS siempre. La línea de USD aparece solo si el mes tiene movimientos en USD. Si `unclassified > 0`, se agrega "N movimientos sin categoría válida (no sumados)". El cálculo va dentro de un `try/catch`: un `RangeError` muestra "Total no disponible" y nunca lanza en el render.
- **Grupos:** un encabezado por día con `formatDayLabel`. Cada fila muestra el ícono, la categoría, la nota (una línea con elipsis), la cuenta y el monto. Los ingresos llevan `+` y la clase `income`.
- **Referencias rotas:** si la categoría no existe, la fila muestra "❔ Categoría desconocida"; si la cuenta no existe, "Cuenta desconocida". **Nunca lanzan.**
- **Borrar:**
  - Cada fila tiene un botón "Borrar" (`secondary`). Al tocarlo, esa fila pasa a "¿Borrar? **Sí** · No". Solo una fila puede estar confirmando a la vez.
  - **Sí** hace `try { await store.deleteTransaction(id) } catch (e) { transactionErrorMessage(e) }`, con la misma guardia contra el doble toque.
- **Vacío:** "No hay movimientos en diciembre 2026."
- La `key` de cada fila es `tx.id`.

### Mensajes (`error-messages.ts`)
Son **switches exhaustivos**, con `const _exhaustive: never` en el `default`: si mañana aparece un código nuevo, `tsc` falla. Ningún error de validación ni de parseo termina en el mensaje genérico.

| Entrada | Mensaje |
|---|---|
| `empty` | Ingresá un monto. |
| `invalid-chars` | Usá solo números y una coma para los centavos. |
| `malformed` | Revisá el monto: por ejemplo 1500 o 1500,50. |
| `ambiguous` | Usá la coma para los centavos: 12,50. |
| `bad-grouping` | Los puntos separan miles de a 3 dígitos: 1.500. |
| `too-many-decimals` | Hasta 2 decimales. |
| `too-large` | El monto es demasiado grande. |
| `zero` | El monto tiene que ser mayor a 0. |
| falta la categoría / la cuenta | Elegí una categoría. / Elegí una cuenta. |
| `invalid-amount` | El monto no es válido. |
| `invalid-date` | La fecha no es válida. |
| `note-too-long` | La nota puede tener hasta 200 caracteres. |
| `unknown-account` / `unknown-category` | Esa cuenta / categoría ya no existe. Elegí otra. |
| `archived-account` / `archived-category` | Esa cuenta / categoría está archivada. |
| `currency-mismatch` | La moneda no coincide con la de la cuenta. |
| `not-found` | Ese movimiento ya no existe. |
| otros códigos (`name-*`, `duplicate-name`, `invalid-icon`, `in-use`) | No se pudo guardar el movimiento. (No pueden salir de `createTransaction` ni de `deleteTransaction`; se cubren para que el switch sea exhaustivo) |
| error que no es `ValidationError` (IndexedDB, cuota) | No se pudo guardar. Probá de nuevo. |

Ningún mensaje incluye montos, notas ni `error.message`.

### `styles.css`
- `input[type='text'], input[type='date'] { font: inherit; font-size: max(1rem, 16px); }`. Con menos de 16px, iOS hace zoom al enfocar, y hoy solo `password` tiene `font: inherit`.
- El campo de monto va más grande (por ejemplo `1.75rem`).
- Botones de categoría, cuentas, Gasto|Ingreso y Borrar con un alto mínimo de 44px (área táctil en iOS).
- El estado elegido se marca con `[aria-pressed='true']`, no con clases dinámicas ni estilos inline.
- Clases nuevas: `.entry`, `.amount-row`, `.amount-input`, `.preview`, `.kind-toggle`, `.category-grid` (3 columnas), `.chip`, `.month-nav`, `.totals`, `.day`, `.tx-row`, `.tx-note` (elipsis), `.tx-amount.income`, `.status`.

---

## 5. Tests (Vitest, entorno node, sin dependencias nuevas)

**`src/domain/dates.test.ts` (agregados):**
1. `shiftMonth`: `2026-12` +1 → `2027-01`; `2026-01` −1 → `2025-12`; ±12; `2100-12` +1 → `null`; `2000-01` −1 → `null`; delta no entero → `null`.
2. `formatDayLabel`: `2026-12-01` → `mar 1 dic`; `2024-02-29` → `jue 29 feb`; `2000-01-01` → `sáb 1 ene`; `2100-12-31` → `vie 31 dic`. Los días de la semana ya se verificaron.
3. `formatMonthLabel('2026-12')` → `diciembre 2026`.

**`src/domain/queries.test.ts` (nuevo):**
4. `groupByDay` conserva el orden y agrupa aunque las fechas no vengan consecutivas.
5. `monthTotals`: gastos e ingresos van separados; ARS y USD nunca se mezclan; un mes vacío da ceros en las dos monedas; una categoría inexistente suma a `unclassified` y no al total.

**`src/app/quick-entry.test.ts` (nuevo):**
6. `previewAmount`: `""` → `null`; `"12,"` → `null`; `"0"` → `null`; `"12.5"` → `null`; `"1.500,50"` → `150050`. Ninguno lanza.
7. `orderAccounts` / `orderCategories`: primero las por defecto en su orden y después las demás por nombre. Las archivadas quedan afuera, y `orderCategories` filtra por `kind`.
8. `suggestAccountId`:
   - sin movimientos devuelve Efectivo;
   - gana la más frecuente entre los últimos 20;
   - el movimiento número 21 no cuenta;
   - en un empate gana el orden de `orderAccounts`;
   - ignora las cuentas archivadas;
   - si los últimos 20 usan solo cuentas archivadas, devuelve la primera de `orderAccounts`;
   - si todas están archivadas, devuelve `null`.
9. `buildTransactionInput`:
   - cada `AmountParseReason` llega como `reason`;
   - `"0"` da `zero`;
   - la falta de categoría y la de cuenta dan su error;
   - la cuenta inexistente da `account`;
   - `currency` sale de la cuenta;
   - con `date: null` usa la fecha de Buenos Aires: `now = 2026-12-10T02:30:00Z` → `2026-12-09`;
   - con `date` elegida, la respeta.

**`src/ui/error-messages.test.ts` (nuevo):**
10. Cada `DraftError` (cada `AmountParseReason`, `zero`, categoría y cuenta) y cada `ValidationCode` de transacciones devuelve un mensaje no vacío y distinto del genérico.
11. Un `Error` cualquiera devuelve el genérico.
12. Un `Error` cuyo `message` trae datos (por ejemplo `'falló con 123456'`) devuelve el genérico, sin esos datos.

Los componentes no tienen tests, porque el entorno es node y no hay testing-library. La lógica vive en los módulos puros de arriba, y la UI la verifican el líder y el usuario (§6).

---

## 6. Verificación

1. **Implementer:** `npm run typecheck`, `npm run lint`, `npm test` y `npm run build` en verde. Sin `any`, sin `style={{}}` y sin cambios en `package.json`.
2. **Líder: revisión del diff.** Que cumpla este plan, que nada de lo que se ejecuta al renderizar lance, que estén las guardias y los `try/catch`, y que no haya datos en `console.*`.
3. **Líder, en el navegador** (`dev` de `.claude/launch.json`, viewport de 375×812):
   - el flujo de 3 toques;
   - los mensajes de error de los montos inválidos y de la categoría faltante;
   - borrar;
   - ‹ ›;
   - los totales;
   - que bloquear descarte el borrador;
   - que la consola no muestre errores.

   Con `preview` (el build), que no haya violaciones de CSP.
4. **Usuario, en el iPhone** (después del deploy, que requiere commit y push a `main`):
   1. Desde Home desbloqueada, tocá el monto, escribí `1500,50`, tocá una categoría y tocá Guardar. Son **3 toques**, y el movimiento aparece arriba, en el día de hoy.
   2. Al tocar el campo de monto, la pantalla **no hace zoom** y aparece el teclado numérico **con la tecla de coma**.
   3. Con el teclado abierto, tocar una categoría la elige **al primer toque** (no solo cierra el teclado), y Guardar no se mueve debajo del dedo.
   4. Repetí el paso 1 eligiendo una categoría de la **última fila** (por ejemplo "Otros gastos"). Anotá si el teclado la tapa y si hizo falta un toque extra para cerrarlo: eso decide si los 3 toques se cumplen para todas las categorías.
   5. Pegá `12.50` y guardá: aparece "Usá la coma para los centavos: 12,50".
   6. Un doble toque rápido en Guardar crea **un solo** movimiento.
   7. Cargá un ingreso con el selector y fijate que los totales lo separen.
   8. Borrá un movimiento: tiene que pedir confirmación.
   9. ‹ › cambia de mes.
   10. Dejá un monto a medio cargar y andá a otra app por más de 1 minuto. Al volver, la app está bloqueada y el borrador se perdió. Eso es lo esperado.
   11. Nada queda tapado por el notch ni por la barra de inicio.

---

## 7. Riesgos y casos borde

1. **Medianoche:** la fecha se resuelve al guardar (§1).
2. **Doble toque:** la guardia con `useRef` evita el duplicado; `enqueue` serializa, pero no deduplica.
3. **Bloqueo mientras se guarda:** el `await` puede terminar con Home desmontada. El commit queda hecho o no, pero nunca a medias (atomicidad de F2). Un `setState` después de desmontar es inofensivo en React 19. El handler usa el `store` que capturó, no `useVault`.
4. **Categoría archivada entre el render y el guardado:** el store devuelve `archived-category` y se muestra su mensaje.
5. **Datos con referencias rotas:** se muestran con un texto genérico y no se suman (§1, §4).
6. **Desborde del total:** `totalsByCurrency` lanza si se pasa de `Number.MAX_SAFE_INTEGER`. Con el tope por movimiento harían falta más de 900 movimientos al máximo en un mes. Se captura y se muestra "Total no disponible".
7. **Teclado virtual y auto-bloqueo:** tipear cuenta como actividad solo si iOS dispara `keydown`. No se cambia en F3; si en el uso real se bloquea mientras se escribe, se revisa en otra fase.
8. **Mes que cambia con la app abierta:** la lista no salta sola de mes. ‹ › resuelve, y el bloqueo de 5 minutos remonta la pantalla seguido.
9. **Sin tecla de punto:** los miles no se tipean, y `1500` es válido. El punto solo llega pegado.

---

## 8. Criterio de terminado
- `typecheck`, `lint`, `test` y `build` en verde, sin `any`, con los tests del §5.
- (Lo verifica el líder en el navegador) Los puntos 2 y 3 del §6.
- (Lo prueba el usuario en el iPhone) La checklist del §6.4 completa. Esto cierra F3 según `PLAN.md:93`.
