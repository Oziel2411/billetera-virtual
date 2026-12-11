# Plan de implementación — R1 (menú, Historial y Resumen)

> Producto: `docs/PLAN-R.md` §0 (decisiones 3, 5 y 6 del 11/12) y §1 R1. Base técnica: `docs/PLAN-F4b.md` (vista *flujo*, `monthView`) y `docs/PLAN-F4c.md` (pagos de resumen).
> Alcance: un menú arriba con los módulos Cargar, Historial, Resumen, Tarjetas y Backup, más Bloquear; el Historial con la lista del mes, búsqueda, filtros y edición de movimientos; el Resumen del mes por categoría, por medio de pago y con ingresos, gastos y ahorro.
> **Sin cambios de formato:** no hay entidades ni colecciones nuevas, y `DATA_VERSION` sigue en 4. El backup no cambia.
> **Fuera de alcance:** Importar (entra con F9, en R3), editar pagos de resumen, la vista *consumo* (F7), gráficos de varios meses, rutas en la URL.
> **En paralelo con R2** (acceso). R1 no toca `PassphraseInput.tsx`, `UnlockScreen.tsx`, `SetupScreen.tsx`, `src/crypto/`, `src/app/vault.ts` ni `src/backup/`.

---

## 0. Decisiones

Las tres primeras son del usuario (11/12). Las demás las propuso este plan y el usuario las aprobó el 11/12; la 6 la eligió él.

| # | Tema | Decisión | Por qué |
|---|---|---|---|
| 1 | Navegación | **Menú arriba** | Elección del usuario |
| 2 | Historial | Navegar por mes, **buscar** por nota o monto, **filtrar** por categoría o medio de pago y **editar** | Elección del usuario |
| 3 | Resumen | Por categoría, por medio de pago, e ingresos, gastos y ahorro. Por moneda y por mes, en vista *flujo* | Elección del usuario |
| 4 | Forma del menú | Arriba, el nombre de la app y **Bloquear**. Debajo, una fila de **5 pestañas con ícono y texto chico**: Cargar, Historial, Resumen, Tarjetas y Backup | Seis botones con texto no entran en una fila a 375px. Bloquear es una acción, no un módulo, así que va aparte. Con 5 pestañas quedan unos 70px por pestaña, y Importar se suma como sexta con F9 (ver riesgo 1) |
| 5 | Filtros y búsqueda | Los **filtros** (categoría, medio) se aplican **al mes** que estás mirando, con sus totales. La **búsqueda** recorre **todos los meses** y muestra los resultados agrupados por mes, sin totales | Filtrar el mes responde "¿cuánto se fue con la Visa en diciembre?" con los mismos totales *flujo* de siempre. Buscar es para encontrar un movimiento, y no tiene un mes |
| 6 | Buscar por monto | **Por el comienzo del número** (decisión del usuario del 11/12): `15` encuentra $ 15, $ 150, $ 1.500,50 y $ 15.200; `1500,5` encuentra $ 1.500,50. Se compara contra el **total** de la compra **y contra el valor de cada cuota**. Los puntos de miles y el `$` se ignoran. Además, siempre se busca en la nota | Elección del usuario: no tiene que hacer falta saber el monto exacto. Una cuota es lo que aparece en el resumen del banco |
| 7 | Cambiar de módulo | **Lo que estabas cargando se conserva**: Cargar queda montado y oculto. El mes y los filtros del Historial se pierden al salir de ese módulo | Pasar a Historial para fijarte algo y volver no debería borrar el monto a medio escribir |
| 8 | Avisos de backup y de almacenamiento | Solo en **Cargar**, como hoy | Es la pantalla de inicio. Repetirlos en cada módulo sería ruido |
| 9 | Restaurar un backup | Mientras hay un backup abierto para restaurar, **el menú se oculta**. Se sale con Cancelar, como hoy | Si el menú siguiera visible, salir del Backup dejaría el backup descifrado en memoria sin descartarlo |
| 10 | Editar | En el Historial, cada movimiento tiene **Editar** y **Borrar**. Editar abre el **mismo formulario de la carga**, con los datos del movimiento, "Guardar cambios" y "Cancelar" | Pedido del usuario: el mismo formulario |
| 11 | Barras del Resumen | Una barra fina por fila, dibujada con un **SVG** (`<rect width="…">`), sin estilos inline | La CSP es `style-src 'self'`: `style={{ width }}` no está permitido. Los atributos de SVG sí |

---

## 1. Diseño

### 1.1 El menú (`HomeScreen.tsx` pasa a ser el armazón)
```tsx
type Module = 'entry' | 'history' | 'summary' | 'cards' | 'backup';
```
- `HomeScreen` pinta un `<header className="app-header">` (fuera de `<main>`) con:
  - el nombre "Billetera" y el botón **Bloquear** en la misma fila;
  - `<nav aria-label="Módulos">` con 5 botones. El activo lleva `aria-current="page"`.
- Debajo, el módulo activo. Cada módulo conserva su propio `<main>` y su `<h1>`. En Cargar, el `<h1>` ("Cargar un movimiento") es solo para lectores de pantalla (`.visually-hidden`).
- **Cargar** se pinta siempre, con `hidden` cuando no es el activo (decisión 7). Hace falta `[hidden] { display: none !important; }`, porque `.entry` y `main` tienen su propio `display`.
- Al cambiar de módulo, la página vuelve arriba (`window.scrollTo(0, 0)` en el manejador del clic, no en un efecto).
- Con `useSession().staged` en `true` (hay un backup abierto para restaurar), el `<nav>` no se pinta (decisión 9). Bloquear sigue: bloquear ya descarta el backup abierto.
- `CardsScreen` y `BackupScreen`: `onBack` pasa a ser opcional. Sin `onBack` no pintan "Volver". Es el único cambio en esos dos archivos.
- No hay rutas en la URL: sigue siendo un `useState`, como hoy. Al desbloquear, el módulo es Cargar.

### 1.2 Cargar
`<main className="home">` con los avisos de almacenamiento y de backup (decisión 8) y `QuickEntry`. Se van `MonthList` y los totales. "Hacer backup" cambia al módulo Backup.

### 1.3 Historial (`HistoryScreen.tsx`, nuevo)
Estado: `month`, `query`, `categoryId | null`, `sourceKey | null` y `editingId | null`.

**Barra de búsqueda y filtros**, arriba:
- un campo de búsqueda (`type="search"`, `inputMode="search"`, 16px);
- dos `<select>`: **Categoría** (Todas, y grupos Gastos e Ingresos) y **Medio de pago** (Todos, y grupos Cuentas y Tarjetas). Las opciones **incluyen lo archivado** que tenga movimientos, marcado "(archivada)";
- **Limpiar**, solo si hay algo activo.

**Sin búsqueda** (con o sin filtros): la vista del mes, como la de hoy.
- `MonthList` recibe `month`, `onMonthChange` y la lista de movimientos **ya filtrada**, y llama a `monthView` con esa lista. Así las filas, las cuotas de otros meses y los totales siguen en vista *flujo* y son coherentes entre sí sin código nuevo.
- Con un filtro activo, sobre los totales aparece "Filtrado: Visa" (o la categoría).
- `MonthList` deja de guardar el mes: lo recibe del Historial, para que al volver de editar sigas en el mismo mes.

**Con búsqueda:** los resultados de todos los meses, también filtrados.
- Agrupados por mes (`h2` "diciembre 2026") y por día dentro del mes, con las mismas filas.
- Sin totales; arriba, "12 resultados".
- Si hay más de 200, se muestran los 200 más recientes con el aviso "Mostrando los 200 más recientes de 340. Afiná la búsqueda."
- Las filas de compras con tarjeta dicen en qué resumen suman, como hoy.

**Filas:** la fila se extrae a un componente `TxRow` (en `MonthList.tsx`) que usan las dos vistas.
- Acciones: **Editar** y **Borrar**. Borrar sigue en dos pasos.
- Mientras una fila espera la confirmación del borrado, Editar no se muestra en esa fila. Abrir el editor cancela cualquier confirmación pendiente.
- Las "cuotas y cargos de otros meses" siguen sin acciones: la compra está en su propio mes.

**Edición:** con `editingId`, el Historial reemplaza la lista por:
- el título "Editar movimiento";
- un aviso si corresponde (ver abajo);
- `<QuickEntry key={tx.id} mode={{ kind: 'edit', transaction: tx, onSaved }} … />`. **Cancelar** está en el encabezado del Historial, no en el formulario.

Al guardar, vuelve a la lista con un estado (`aria-live`) "Guardado: $ 1.500,00 · Comida · resumen enero 2027". Si el movimiento ya no está en el snapshot (lo borró un restore, por ejemplo), sale del editor y muestra "Ese movimiento ya no existe."

**Aviso de resumen pagado** (el caso borde que marcó el usuario): si algún cargo de la compra cae en un resumen con pagos (`isStatementLocked`), el formulario dice "Esta compra suma en un resumen con pagos (diciembre 2026). Si la cambiás, cambia el saldo de ese resumen." No bloquea nada: F4c permite cambiar compras de un resumen pagado, y Tarjetas muestra la diferencia como saldo pendiente o a favor.

### 1.4 `QuickEntry` en modo edición
```ts
type EntryMode =
  | { readonly kind: 'create' }
  | { readonly kind: 'edit'; readonly transaction: Transaction; readonly onSaved: (message: string) => void };
```
- **Borrador inicial:** `draftFromTransaction(tx, snapshot)` (pura, en `src/app/quick-entry.ts`):
  - `kind`: el de la categoría. Si la categoría no existe, `'expense'` y `categoryId: null`, y tenés que elegir una;
  - `amountText`: `formatAmountInput(tx.amountMinor)`, el texto que `parseAmountInput` acepta (`123456` da `"1234,56"`, `150000` da `"1500"` y `5` da `"0,05"`). `formatMoney` no sirve, porque su salida (`$ 1.234,56`) no se vuelve a parsear;
  - `source`: el del movimiento. Si la cuenta o la tarjeta ya no existe, `null`, y tenés que elegir uno;
  - `currency` e `installmentsText`: los del movimiento;
  - `date`: la del movimiento, nunca `null`. El selector de fecha arranca abierto;
  - `note`: la del movimiento.
- **Lo archivado:** `orderAccounts`, `orderCards` y `orderCategories` reciben un id opcional para **conservar** (`keepId`). En edición se pasan los del movimiento, así una categoría, una cuenta o una tarjeta archivadas siguen apareciendo elegidas. El dominio ya permite guardar sin cambiar esa referencia.
- **Guardar** dice "Guardar cambios". Hay un botón **Cancelar**.
- Se guarda con `buildTransactionInput` y `store.updateTransaction(id, input)`, con la misma guardia (`useRef` más `busy` y `try/catch/finally`). Los errores salen de `transactionErrorMessage`, que ya cubre `not-found` con "Ese movimiento ya no existe.".
- Al guardar no se limpia el borrador: se llama a `onSaved` con el mensaje.
- **La fecha:** en edición, si el selector queda vacío (el "Borrar" del selector de iOS), se conserva la fecha que tenía. En la carga, vacío sigue siendo hoy.
- **Las cuotas:** como en F4b, los cargos se derivan de la fecha, la tarjeta y la cantidad de cuotas. No hay nada guardado que mover: cambiar las cuotas o la fecha mueve los cargos solos, y el mensaje de guardado dice desde qué resumen suma.

### 1.5 Resumen (`src/domain/summary.ts` y `SummaryScreen.tsx`, nuevos)
```ts
export interface CategoryShare {
  readonly categoryId: string;
  readonly amountMinor: number;
  /** Porcentaje del gasto de esa moneda, de 0 a 100, sin redondear; null si el gasto es 0. */
  readonly percent: number | null;
}
export type SourceKey = `account:${string}` | `card:${string}`;
export interface SourceShare {
  readonly key: SourceKey;
  readonly amountMinor: number;
  readonly percent: number | null;
}
export interface CurrencySummary {
  readonly income: number;
  readonly expense: number;
  /** income − expense; puede ser negativo. */
  readonly savings: number;
  /** savings / income × 100; null si income es 0 (se muestra "—"). */
  readonly savingsRate: number | null;
  /** Solo gastos, de mayor a menor; empate por id. */
  readonly byCategory: readonly CategoryShare[];
  /** Solo gastos, por cuenta o tarjeta, de mayor a menor; empate por clave. */
  readonly bySource: readonly SourceShare[];
}
export interface MonthSummary {
  readonly byCurrency: Record<Currency, CurrencySummary>;
  readonly hasUsd: boolean;
  readonly isEmpty: boolean;
  /** Movimientos con categoría inexistente: no se suman (igual que en la lista). */
  readonly unclassified: number;
}
export function monthSummary(month, transactions, cards, categories): MonthSummary; // puede lanzar RangeError
```
- **Se deriva de `monthView`**, no de una copia de su lógica. Cada importe que suma en el mes es:
  - una fila sin cargos (una cuenta o una tarjeta inexistente), por su total;
  - cada cargo de `row.thisMonth`;
  - cada cargo de `otherCharges`.

  Es exactamente lo que suma `monthView`, y un test exige que los ingresos y gastos del resumen sean iguales a `monthView(...).totals`.
- **El medio de pago** sale de `tx.source`: `account:<id>` o `card:<id>`. Una tarjeta inexistente se muestra "Tarjeta desconocida", igual que en la lista.
- **ARS y USD nunca se suman:** todo es por moneda.
- **Porcentajes:** con división común, solo para mostrar (`amount / total * 100`). Nunca `amount * 100` en enteros, que cerca de `MAX_AMOUNT_MINOR` se sale de los enteros seguros. Si el total es 0, `null`, nunca `NaN`. En pantalla van redondeados al entero, con "<1 %" para lo que no llega a 0,5. Por el redondeo, la columna puede sumar 99 % o 101 %.
- **Las sumas** usan `totalsByCurrency`, que lanza `RangeError` si desborda. La pantalla lo envuelve en `try/catch` dentro del `useMemo`, como `MonthList`, y muestra "Resumen no disponible".

**`SummaryScreen.tsx`:**
- la navegación ‹ mes ›, la misma que el Historial;
- por cada moneda con movimientos (ARS siempre; USD solo si hay), una tarjeta con:
  - **Ingresos, Gastos, Ahorro** (en rojo si es negativo) y **Tasa de ahorro** ("—" si no hubo ingresos);
  - **Por categoría:** ícono, nombre, monto, porcentaje y una barra SVG;
  - **Por medio de pago:** cada cuenta y cada tarjeta, con monto, porcentaje y barra;
- una nota al pie: "Los gastos con tarjeta suman en el mes de su resumen.";
- si el mes está vacío: "No hay movimientos en diciembre 2026.".

### 1.6 Búsqueda y filtros (`src/domain/history.ts`, nuevo)
```ts
export interface HistoryFilter {
  readonly categoryId: string | null;
  readonly source: SourceKey | null;
}
export function sourceKeyOf(source: TransactionSource): SourceKey;
export function filterTransactions(txs, filter): Transaction[];
/** Normaliza para comparar: sin tildes (NFD sin marcas), en minúsculas (es-AR), sin espacios en los bordes. */
export function normalizeSearch(text: string): string;
/** El prefijo numérico de la búsqueda ("1500,5"), sin "$", "US$", espacios ni puntos de miles; null si no es un número. Nunca lanza. */
export function searchAmountPrefix(query: string): string | null;
/** El monto como texto para comparar: dígitos sin separador de miles, coma y siempre 2 decimales ("1500,50"). */
export function amountSearchText(amountMinor: number): string;
export interface HistorySearch { readonly text: string; readonly amountPrefix: string | null }
/** null si la búsqueda está vacía o es solo de espacios. */
export function createSearch(query: string): HistorySearch | null;
export function matchesSearch(tx, search: HistorySearch): boolean; // nota, o el comienzo del total o de una cuota
export interface SearchMonth { readonly month: YearMonth; readonly days: readonly DayRows[] }
export function searchHistory(txs, cards, search: HistorySearch, limit): { months; total; shown };
export function paidPeriodsOf(tx, cards, payments): YearMonth[]; // resúmenes con pagos donde suma la compra
```
- `searchHistory` ordena por fecha descendente, con empate por id (el mismo criterio que `monthView`), corta en `limit` y agrupa por mes y por día. Las filas son `MonthRow` (con `charges` y `thisMonth` vacío), así `TxRow` las pinta igual.
- Las cuotas para comparar el monto salen de `chargesOf`, que nunca lanza.
- Una búsqueda vacía (o solo de espacios) no es búsqueda: el Historial muestra el mes.

---

## 2. Archivos

| Archivo | Cambio | ¿De R1? |
|---|---|---|
| `src/ui/HomeScreen.tsx` | El armazón: encabezado, menú y módulos | Sí |
| `src/ui/App.tsx` | Nada, o solo el caso `unlocked` si hace falta | Sí |
| `src/ui/HistoryScreen.tsx` (nuevo) | Búsqueda, filtros, mes, resultados y edición | Sí |
| `src/ui/SummaryScreen.tsx` (nuevo) | El Resumen | Sí |
| `src/ui/MonthList.tsx` | Recibe el mes y los movimientos filtrados; extrae `TxRow` con Editar | Sí |
| `src/ui/QuickEntry.tsx` | El modo edición | Sí |
| `src/domain/summary.ts` y `summary.test.ts` (nuevos) | El Resumen | Sí |
| `src/domain/history.ts` y `history.test.ts` (nuevos) | Búsqueda, filtros y resúmenes pagados | Nuevo |
| `src/styles.css` | Clases nuevas (`.app-header`, `.module-nav`, `.history-filters`, `.summary-*`, `.visually-hidden`, `[hidden]`), una regla para `select` e `input[type='search']` de 16px y 44px, y el ajuste del grid de escritorio de `.home` | Sí (clases nuevas) |
| `src/app/quick-entry.ts` y su test | `draftFromTransaction`, `keepIdsOf` y `keepId` en los `order*` | **Fuera de la lista**; solo lo usa la carga |
| `src/domain/amount-format.ts` y su test | `formatAmountInput` (la inversa de `parseAmountInput`) | **Fuera de la lista**, agregado chico |
| `src/domain/index.ts`, `src/app/index.ts` | Exports nuevos | **Fuera de la lista**, solo agregados |
| `src/ui/icons.tsx` | Íconos nuevos para el menú (`plus`, `list`, `chart-pie`), después de `chevron-right` | **Fuera de la lista**. R2a puede sumar el ojo acá: los agrego en otro lugar del objeto para no chocar |
| `src/ui/CardsScreen.tsx`, `src/ui/BackupScreen.tsx` | `onBack` opcional: sin él no hay "Volver" | **Fuera de la lista**, cambio de una línea en cada uno |

No se tocan: `queries.ts` (se reusa `monthView` tal cual), `vault-store.ts`, `error-messages.ts` (los mensajes que hacen falta ya están), ni nada de R2.

---

## 3. Casos borde

1. **Editar una compra de un resumen pagado:** se permite y se avisa antes (§1.3). El saldo del resumen cambia; Tarjetas lo muestra.
2. **Editar las cuotas o la fecha de una compra con tarjeta:** los cargos se recalculan solos. Si la compra pasa a otro mes, al volver el Historial sigue en el mes que mirabas y la fila ya no está ahí. El mensaje de guardado dice dónde suma.
3. **Cambiar de cuenta a tarjeta, o al revés,** al editar: se permite. Con cuenta, la moneda es la de la cuenta.
4. **Pasar un gasto a ingreso:** se permite. Si el medio era una tarjeta, pasa a la cuenta sugerida, como en la carga.
5. **Categoría, cuenta o tarjeta archivadas:** siguen elegidas en el editor (`keepId`) y se puede guardar sin cambiarlas. Elegir otra archivada no se puede: no aparece.
6. **Referencias rotas** (solo con datos dañados, porque el dominio no deja borrar lo que está en uso): una categoría inexistente arranca sin categoría; un medio inexistente, sin medio. Ninguna lanza al pintar.
7. **El movimiento desaparece mientras lo editás** (un restore): el editor se cierra con "Ese movimiento ya no existe.". Si pasa justo al guardar, el store da `not-found` con el mismo mensaje.
8. **Doble toque en Guardar cambios o en Borrar:** la guardia `useRef` deja pasar uno solo.
9. **Montos enormes:** el desborde de los totales se atrapa en el `useMemo` (Historial y Resumen). Los porcentajes no usan enteros grandes.
10. **Ingresos en 0:** la tasa de ahorro es "—". Gastos en 0: no hay porcentajes, y las listas quedan vacías con "Sin gastos este mes.".
11. **Solo USD en un mes:** la tarjeta de ARS muestra ceros, la de USD los datos. Nunca se suman.
12. **Búsqueda con 0 resultados:** "No hay movimientos que coincidan.". Con un filtro y el mes vacío: "No hay movimientos de Visa en diciembre 2026.".
13. **Texto raro en la búsqueda** (emojis, `%`, `.*`): se compara como texto, sin expresiones regulares.
14. **Un backup abierto para restaurar:** el menú se oculta (decisión 9).
15. **375px:** las 5 pestañas, la fila de filtros (los dos `<select>` lado a lado, o uno debajo del otro si no entran) y las filas con dos botones no desbordan.

---

## 4. Tests (Vitest, entorno node)

1. `formatAmountInput`: `0,05`, `0,50`, `1`, `1234,56`, `1500` sin `,00`, `MAX_AMOUNT_MINOR`; y la **ida y vuelta** `parseAmountInput(formatAmountInput(x)) === x` en una tabla de valores.
2. `draftFromTransaction`:
   - un gasto con cuenta, un gasto con tarjeta en 6 cuotas en USD y un ingreso;
   - una categoría inexistente (queda `expense` y sin categoría);
   - un medio inexistente (queda sin medio);
   - la **ida y vuelta**: `buildTransactionInput(draftFromTransaction(tx))` da el mismo `TransactionInput` que el movimiento.
3. `orderCategories`, `orderAccounts` y `orderCards` con `keepId`: lo archivado con ese id aparece y lo archivado sin ese id no.
4. `history.ts`:
   - `normalizeSearch`: tildes, mayúsculas y espacios;
   - `searchAmountPrefix`: `15`, `1.500`, `1500,5`, `$ 1.500`, `US$ 20`, y que `comida`, `1,2,3` o `1500,505` dan `null`;
   - `amountSearchText`: `5` da `"0,05"` y `150050` da `"1500,50"`;
   - `matchesSearch` por nota (sin tildes), por el comienzo del total (`15` encuentra $ 1.500,50 y no $ 2.150) y por el comienzo de una cuota (con el resto en la primera);
   - `searchHistory`: el orden, el corte en `limit` con `total` real, y la agrupación por mes y día;
   - `filterTransactions` por categoría, por cuenta y por tarjeta;
   - `paidPeriodsOf`: una compra en 3 cuotas con un pago en la segunda da ese período.
5. `summary.ts`:
   - **coherencia con `monthView`:** con un fixture mixto (cuenta, tarjeta en un pago, cuotas, cargos de otros meses, una tarjeta inexistente y una categoría inexistente), ingresos y gastos por moneda iguales a `monthView(...).totals`, y `unclassified` igual;
   - por categoría: el orden, el empate por id, los porcentajes, y que no incluye ingresos;
   - por medio: una cuota de tarjeta suma en el mes del resumen y no en el de la compra; una tarjeta inexistente suma por fecha;
   - ARS y USD separados;
   - ahorro negativo; tasa `null` con ingresos en 0; porcentajes `null` con gasto en 0;
   - el desborde lanza `RangeError`.

No hay tests de componentes (Vitest corre en node): la lógica de las pantallas vive en estas funciones puras.

---

## 5. Verificación

1. **Automática:**
   - `npm run typecheck`;
   - `npx eslint . --ignore-pattern ".claude/**"`;
   - `npx vitest run --exclude ".claude/**" --exclude "**/node_modules/**"`;
   - `npm run build`.
2. **En el navegador, a 375×812** (el servidor `dev`):
   - el menú: cambiar de módulo, la pestaña activa, y que un monto a medio escribir en Cargar se conserve;
   - el Historial: cambiar de mes, filtrar por una tarjeta (los totales cambian), buscar por nota con y sin tildes, buscar por el monto de una cuota, Limpiar;
   - editar un gasto con cuenta (el monto y la nota), una compra en cuotas (de 3 a 6 cuotas) y la fecha a otro mes;
   - editar una compra de un resumen con un pago: el aviso, y que el saldo cambia en Tarjetas;
   - borrar en dos pasos;
   - el Resumen de un mes con ARS y USD, uno con ingresos en 0 ("—") y uno vacío;
   - restaurar un backup: el menú se oculta y vuelve con Cancelar;
   - sin desborde horizontal y sin errores en la consola.
3. **Usuario, en el iPhone:**
   1. Recorré los cinco módulos y fijate que el menú se lea bien y se toque cómodo.
   2. Editá un movimiento real y comprobá que el Historial y Tarjetas muestren el cambio.
   3. Mirá el Resumen del mes y comparalo con lo que esperabas por categoría y por tarjeta.

---

## 6. Riesgos

1. **Lugar en el menú:** con Importar (F9) quedan 6 pestañas, unos 58px cada una a 375px. Entran con íconos y texto de 0,7rem, pero quedan justas. Si no se leen bien, Backup pasa al lado de Bloquear, arriba.
2. **Editar mueve plata entre resúmenes:** el editor no impide nada; solo avisa. Es lo que permite F4c.
3. **Rendimiento:** la búsqueda recorre todos los movimientos en cada tecla. Con miles de movimientos sigue siendo instantáneo; si alguna vez no lo es, se agrega un `useDeferredValue`.
4. **Coordinación de archivos:** los de la tabla del §2 marcados "fuera de la lista" no son de R2, pero `icons.tsx` puede chocar con el ojo de R2a. Se avisa a la sesión líder antes del merge.
