# Plan de implementación — F7 (Estadísticas)

> Producto: `docs/PLAN.md` §2, "Estadísticas (sin gráficos)", y la regla de oro: **ARS y USD nunca se suman**. Base técnica: `docs/PLAN-R1.md` §1.5 (el Resumen del mes, en vista *flujo*), `docs/PLAN-F4b.md` (cargos, cuotas y `pendingAfter`) y `docs/PLAN-F4c.md` (pagos de resumen).
> Alcance: completar el Resumen con lo que falta del §2:
> - la **comparación con el mes anterior**;
> - las **dos vistas de cuotas**, *flujo* (por resumen, la de hoy) y *consumo* (por fecha de compra);
> - la **deuda futura en tarjetas, por mes y por moneda**.
>
> La **tasa de ahorro** ya está: la hizo R1 (`savingsRate` en `src/domain/summary.ts`). F7 solo le suma la comparación y la muestra también en *consumo* (decisión 8).
> **Fuera de alcance:**
> - el avance de objetivos (`PLAN.md` §2, último punto), que depende de F6, que todavía no existe;
> - gráficos de cualquier tipo (salvo que los pidas): solo números y las barras finas que ya usa R1;
> - estadísticas de varios meses (promedios, tendencias de un año);
> - guardar preferencias de la pantalla.
>
> **Sin cambios de formato:** no hay entidades ni colecciones nuevas, y `DATA_VERSION` sigue en 5 (F5 se queda con la 6). El backup no cambia. No se tocan `src/app/vault-store.ts` ni `src/backup/`.
> Estado al 14/12/2026: **las 8 decisiones, aprobadas por el usuario tal como están** (§0). **Implementado** el 14/12 en la rama `claude/dreamy-dubinsky-51bfe7`, sobre `main` en `32cd1f1` (F0–F4c, F8a, R1, R2 y F9). Los desvíos están en el §7.

---

## 0. Decisiones (aprobadas el 14/12)

Cada una trae una propuesta, alternativas y el porqué. Las que tocan lo que se ve están pensadas para el iPhone, a 375px de ancho.

| # | Tema | Propuesta | Alternativas | Por qué |
|---|---|---|---|---|
| 1 | Qué se ve primero a 375px | De arriba abajo:<br>1. ‹ mes ›;<br>2. el selector **Flujo \| Consumo**;<br>3. por moneda, la tarjeta de R1 (pesos primero; dólares solo si hay): **Ingresos, Gastos, Ahorro y Tasa**, cada uno con su comparación debajo, y después **Por categoría** (también con comparación) y **Por medio de pago**;<br>4. al final, el bloque **"Ya comprometido en tarjetas"** (decisión 6) | (b) Primero los totales de las dos monedas juntos, y después las listas de cada una. (c) La deuda futura arriba de todo | (a) cambia lo mínimo respecto de R1: lo que ya conocés queda en su lugar, con una línea más. Con (b), los dólares se ven sin bajar, pero las listas de pesos quedan lejos de sus totales. (c) pone arriba algo que no cambia con el mes que estás mirando |
| 2 | Cómo se elige el mes | **‹ mes ›, como hoy**, y un botón **"Ir a {mes actual}"** debajo del título cuando estás en otro mes. Al abrir el Resumen, arranca en el mes actual | (b) Tocar el nombre del mes abre el selector nativo de mes (`<input type="month">`, que en el iPhone es una rueda de mes y año). (c) Solo las flechas, como hoy | Las flechas ya son las mismas del Historial. El atajo de vuelta evita tocar 8 veces para volver de abril. (b) sirve para saltar lejos, pero suma un control que en la PC con Firefox se ve como un campo de texto. Se puede agregar después sin cambiar nada más |
| 3 | La vista *consumo* | **Un selector arriba, "Flujo \| Consumo"**, de dos botones con `aria-pressed` (como Gasto \| Ingreso en la carga). Cambia todo el mes: totales, categorías, medios y comparación. Arranca en **Flujo**, y la elección vive solo mientras está abierta la pantalla: **no se guarda** | (b) Las dos cifras lado a lado en cada fila. (c) Un bloque aparte, "Compras del mes", solo con lo que compraste | (b) no entra a 375px con monto, porcentaje y comparación. (c) duplica la pantalla. Guardar la elección tocaría `vault-store.ts` y la forma de `settings`, que F7 no debe cambiar. Flujo es lo que coincide con el Historial y con Tarjetas, por eso es el punto de partida |
| 4 | Qué cuenta como deuda futura | **Todo cargo de tarjeta que cae en un resumen futuro**: las cuotas que faltan y también las compras en un pago hechas después del cierre. Cada mes dice cuántas son cuotas ("3 cuotas y 1 compra") | (b) Solo las compras en más de una cuota | Es lo que ya vas a tener que pagar. F4b descartó el nombre "cuotas pendientes" en Tarjetas justamente porque la cifra incluye compras en un pago posteriores al cierre (`PLAN-F4b.md` §3). Con (b), una compra grande del 30/12 en un pago no aparecería en ningún lado como deuda |
| 5 | Desde cuándo es "futuro" | **Desde el mes que viene**: los resúmenes de los meses posteriores al de hoy. Cada fila es **bruta**: no descuenta pagos | (b) Por tarjeta, desde el resumen siguiente al abierto, como "En resúmenes siguientes" de Tarjetas. (c) Incluir también el mes actual | Cada tarjeta tiene su propio cierre, así que un cuadro por mes necesita un mismo punto de partida para todas. Con (a), la fila de enero es exactamente la parte de tarjetas que vas a ver en el Resumen de enero (vista *flujo*). Con (b), la misma compra podría estar en una tarjeta y no en otra según su cierre. El mes actual ya está en el Resumen de arriba. Los pagos van contra resúmenes cerrados; uno futuro normalmente no tiene pagos |
| 6 | Dónde va la deuda futura | **Un bloque al final del Resumen**, "Ya comprometido en tarjetas · desde enero 2027", que **no cambia con las flechas**: siempre se calcula desde hoy | (b) Un tercer botón en el selector ("Lo que viene"), que oculta el mes. (c) En la pantalla Tarjetas | Está a un scroll del resumen del mes, y el título dice desde cuándo cuenta, así no se confunde con el mes que estás mirando. (b) mezcla en el mismo selector una vista del mes con algo que no es del mes. (c) separaría de nuevo lo que el §2 pide en estadísticas, y Tarjetas ya es larga |
| 7 | La comparación con el mes anterior | **Contra el mes anterior completo, en la misma vista** (flujo contra flujo, consumo contra consumo).<br>- En los totales: debajo de cada cifra, "nov: $ 18.000 · +15 %".<br>- En cada categoría: una línea chica debajo de la barra, igual.<br>- **No en los medios de pago**, para que las filas no se alarguen.<br>- Si el mes anterior no tiene nada: "Sin movimientos en noviembre", una sola vez, sin comparaciones.<br>- Si una categoría tuvo gastos en noviembre y no en diciembre, aparece al final con $ 0.<br>- En el mes actual, una línea avisa "diciembre va hasta hoy". | (b) Contra el mes anterior **hasta el mismo día**. (c) Solo los totales, sin categorías | `PLAN.md` §2 pide la comparación por categoría. (b) no se puede hacer en *flujo*: un cargo de tarjeta no tiene día dentro del resumen. El aviso de "va hasta hoy" evita leer como ahorro lo que es un mes a medias. Los colores no juzgan: gastar más no se pinta de rojo (solo el ahorro negativo, como hoy) |
| 8 | Tasa de ahorro | **Ya existe (R1).** Se muestra **en las dos vistas**, con su comparación en **puntos** ("nov: 22 % · 3 puntos más"), no en porcentaje de porcentaje | (b) Solo en *flujo* | En *consumo* responde otra pregunta, también útil: "¿lo que compré este mes entra en lo que gané?". "+15 %" sobre una tasa del 20 % se leería como 35 %, que es falso; los puntos no se prestan a eso |

---

## 1. Diseño

### 1.1 Las dos vistas (`src/domain/summary.ts`)
```ts
export type SummaryView = 'flow' | 'consumption';
export function monthSummary(
  month: YearMonth,
  transactions: readonly Transaction[],
  cards: readonly Card[],
  categories: readonly Category[],
  view: SummaryView = 'flow',
): MonthSummary; // puede lanzar RangeError
```
- **`flow`** queda **exactamente** como hoy: se deriva de `monthView`, y los tests de R1 no cambian.
- **`consumption`**: cada movimiento suma **su total en el mes de su fecha**, sea con cuenta o con tarjeta, y en cualquier cantidad de cuotas. Es lo que ya hace `monthTotals(transactionsOfMonth(...))` de F3: los totales de *consumo* tienen que ser iguales a esa función, y un test lo exige (el mismo tipo de test de coherencia que R1 tiene con `monthView`).
- En *consumo*, `hasUsd` e `isEmpty` salen **solo de los movimientos con fecha en el mes**. Un mes que solo tiene cuotas de compras anteriores está **vacío en consumo** y no vacío en flujo, y la pantalla lo dice: "No hay compras con fecha en diciembre 2026.".
- La tarjeta inexistente, la categoría inexistente (`unclassified`) y el medio de pago se tratan igual en las dos vistas.
- **La nota al pie cambia con la vista:**
  - *flujo*: "Los gastos con tarjeta suman en el mes de su resumen." (la de hoy);
  - *consumo*: "Las compras con tarjeta suman completas en el mes de la compra, aunque sean en cuotas."

### 1.2 La comparación (`src/domain/stats.ts`, nuevo)
```ts
export interface Change {
  readonly previous: number;
  /** current − previous. */
  readonly delta: number;
  /** delta / previous × 100, sin redondear; null si previous es 0. */
  readonly percent: number | null;
}
export interface CategoryChange extends Change {
  readonly categoryId: string;
  readonly current: number;
}
export interface CurrencyComparison {
  readonly income: Change;
  readonly expense: Change;
  readonly savings: Change;
  /** Diferencia de la tasa de ahorro en puntos; null si alguna de las dos tasas es null. */
  readonly savingsRatePoints: number | null;
  /** Las categorías de gasto de los dos meses, en el orden de la lista de este mes; las que quedaron en 0, al final, por lo que se gastó antes. */
  readonly byCategory: readonly CategoryChange[];
}
export interface MonthComparison {
  readonly previousMonth: YearMonth;
  /** El mes anterior no tiene nada que sume en esta vista. */
  readonly previousEmpty: boolean;
  readonly byCurrency: Record<Currency, CurrencyComparison>;
}
/** null si no hay mes anterior (enero de 2000). Puede lanzar RangeError si una diferencia se sale de los enteros seguros. */
export function compareMonths(current: MonthSummary, previous: MonthSummary | null, previousMonth: YearMonth | null): MonthComparison | null;
```
- Es pura y no recalcula nada: recibe los dos `MonthSummary` **de la misma vista**.
- Las diferencias son enteros en centavos. Si alguna se sale de los enteros seguros (solo con montos cercanos a `MAX_AMOUNT_MINOR`), lanza `RangeError`, y la pantalla lo atrapa en el `useMemo`, como el resto del Resumen.
- Los porcentajes, con división común y solo para mostrar, como R1 (`percentOf`). Con el mes anterior en 0: `null`, que se muestra como la diferencia en plata con signo ("+$ 3.000,00", "−$ 5.000,00") si este mes hay algo, y nada si los dos están en 0. Antes decía "nuevo", que se leía raro cuando el ahorro pasaba de 0 a negativo.
- **Cómo se muestra** (`SummaryScreen.tsx`):
  - el monto anterior con el mes abreviado y la variación con signo y redondeada: "nov: $ 18.000,00 · +15 %", "nov: $ 0,00 · +$ 3.000,00", "nov: $ 18.000,00 · igual";
  - en la tasa de ahorro: "nov: 22 % · 3 puntos más", "· 3 puntos menos", o "nov: —" si en noviembre no hubo ingresos;
  - todo en el tamaño de los textos chicos (`.hint`), sin colores que juzguen (decisión 7).

### 1.3 La deuda futura (`src/domain/stats.ts`)
```ts
export interface CommittedMonth {
  readonly period: YearMonth;
  readonly byCurrency: Record<Currency, number>;
  /** Cuántos cargos son cuotas de compras en más de un pago, y cuántos compras en un pago. */
  readonly installments: number;
  readonly singles: number;
}
export interface Committed {
  readonly months: readonly CommittedMonth[]; // por período ascendente, solo los que tienen algo
  readonly total: Record<Currency, number>;
  readonly hasUsd: boolean;
}
/** Cargos de tarjeta con período posterior a `after`. Nunca lanza por datos raros; puede lanzar RangeError si los totales desbordan. */
export function committedAfter(cards: readonly Card[], transactions: readonly Transaction[], after: YearMonth): Committed;
```
- Usa `chargesOf` de F4b, sin tocar `charges.ts` ni `queries.ts`.
- `after` es el mes de **hoy** (`monthOf(todayIn(new Date()))`), que la pantalla le pasa; la función no lee el reloj, así se testea con una fecha fija.
- Cuenta **todos** los cargos de las tarjetas que existen con período posterior a `after` (decisión 4), de cualquier categoría: una deuda es deuda aunque la categoría esté mal. Salta:
  - las compras con una tarjeta inexistente (no tienen resumen);
  - los cargos con `period: null` (después de 2100-12).
- **No descuenta pagos** (decisión 5).
- **Coherencia, con tests:**
  - para cada tarjeta, la suma de sus meses es igual a `pendingAfter(card, txs, after)` de F4b;
  - la fila de un mes `P` es igual a lo que suman las tarjetas en `monthView(P)` (solo con categorías de gasto en el dataset del test).

**En la pantalla**, al final (decisión 6):
- título "Ya comprometido en tarjetas" y debajo "Desde enero 2027 · cuotas y compras después del cierre";
- una fila por mes: "ene 2027", el monto en pesos y, si hay dólares, el monto en dólares en una segunda línea (nunca sumados), y "3 cuotas y 1 compra" en chico;
- una fila **Total** por moneda;
- si hay más de 12 meses, se ven los primeros 12 y un botón "Ver los N meses";
- si no hay nada: "No hay cuotas ni compras para los meses que vienen.";
- si desborda: "No disponible", sin romper el resto del Resumen (un `try/catch` propio en su `useMemo`).

### 1.4 La pantalla (`src/ui/SummaryScreen.tsx`)
Estado: `month`, `view` (`'flow'` al abrir). Los dos se pierden al salir del módulo, como el mes del Historial (`PLAN-R1.md`, decisión 7).

1. ‹ mes › y, si no es el mes actual, "Ir a diciembre 2026" (decisión 2).
2. Selector **Flujo \| Consumo** (decisión 3): dos `<button>` con `aria-pressed`, en un grupo con `aria-label="Vista"`, de al menos 44px de alto.
3. Si el mes es el actual: "diciembre va hasta hoy" (decisión 7).
4. Por moneda, la tarjeta de R1 con la comparación (§1.2).
5. "Ya comprometido en tarjetas" (§1.3).
6. La nota al pie de la vista y, si hay, el aviso de movimientos sin categoría válida, como hoy.

Tres `useMemo`, cada uno con su `try/catch`: el resumen del mes, el del mes anterior más la comparación, y la deuda futura. Si falla la comparación, el resumen se ve igual, sin las líneas de comparación. Nada que se ejecute al pintar puede lanzar.

**Estilos:** solo clases nuevas al final de `styles.css` (`.summary-view`, `.summary-change`, `.summary-today`, `.committed-*`), sin estilos inline (la CSP es `style-src 'self'`). Las barras siguen siendo el SVG de R1.

---

## 2. Archivos

| Archivo | Cambio | ¿De F7? |
|---|---|---|
| `src/domain/summary.ts` y `summary.test.ts` | `SummaryView` y la vista *consumo* en `monthSummary` | Sí |
| `src/domain/stats.ts` y `stats.test.ts` (nuevos) | `compareMonths` y `committedAfter` | Sí |
| `src/domain/stats.fixture.ts` (nuevo) | El dataset fijo e inventado de los tests (§4) | Sí |
| `src/ui/SummaryScreen.tsx` | §1.4 | Sí |
| `src/styles.css` | Solo clases nuevas, en un bloque "F7" al final | Sí (clases nuevas) |
| `src/domain/index.ts` | Exports nuevos | **Fuera de la lista**, solo agregados al final |

No se tocan: `queries.ts`, `charges.ts`, `statement.ts` (se reusan tal cual), `vault-store.ts`, `src/backup/`, `HomeScreen.tsx`, `icons.tsx` ni `error-messages.ts`. Si F5 también agrega exports a `index.ts` o un bloque al final de `styles.css`, el conflicto es trivial: quedarse con los dos.

---

## 3. Casos borde

1. **Un mes con solo cuotas de compras anteriores:** no vacío en *flujo*, vacío en *consumo* ("No hay compras con fecha en…").
2. **Una compra en 12 cuotas:** en *consumo* suma entera en el mes de la compra; en *flujo*, una cuota por mes. Sumando todos los meses, las dos vistas dan lo mismo (test).
3. **Una compra con tarjeta posterior al cierre:** en *consumo* suma en su mes; en *flujo*, en el siguiente.
4. **Enero de 2000:** no hay mes anterior; no se muestra comparación.
5. **El mes anterior vacío:** "Sin movimientos en noviembre", sin comparaciones por fila.
6. **Ingresos en 0 este mes o el anterior:** la tasa es "—" y su comparación no se muestra.
7. **Una categoría que bajó a 0:** aparece al final de la lista con $ 0, "nov: $ X · −100 %".
8. **Una categoría nueva:** "nov: $ 0,00 · +$ 3.000,00".
9. **Solo dólares:** la tarjeta de pesos muestra ceros, como hoy. La deuda futura nunca suma pesos y dólares.
10. **Montos enormes:** el desborde de los totales, de las diferencias o de la deuda futura se atrapa en su `useMemo` y solo ese bloque dice "no disponible".
11. **Una tarjeta inexistente:** suma por fecha en las dos vistas (como hoy en *flujo*) y no entra en la deuda futura.
12. **Más de 12 meses comprometidos** (hasta 72 cuotas): se ven 12 y "Ver los N meses".
13. **Un pago adelantado a un resumen futuro:** la deuda futura sigue bruta (decisión 5).
14. **Cerca de medianoche o del cambio de mes:** el mes de hoy sale de `todayIn` en hora de Buenos Aires, como en todas las pantallas.
15. **375px:** el selector, las líneas de comparación y el cuadro de meses no desbordan.

---

## 4. Tests (Vitest, entorno node)

Un **dataset fijo e inventado** (`stats.fixture.ts`), con los valores esperados calculados a mano en el test: una cuenta en pesos, una tarjeta que cierra el 28, categorías de gasto e ingreso, y movimientos de octubre a diciembre de 2026 que incluyen:
- gastos e ingresos con cuenta;
- compras con tarjeta en un pago, antes y después del cierre;
- una compra en 3 cuotas con resto y otra en 12;
- una compra en dólares en 6 cuotas;
- una tarjeta inexistente y una categoría inexistente.

Ningún dato real.

1. **`monthSummary` en *consumo*:**
   - totales por moneda iguales a `monthTotals(transactionsOfMonth(...))`;
   - por categoría y por medio suman lo mismo que los gastos;
   - la compra en cuotas suma entera en el mes de la compra;
   - un mes con solo cuotas anteriores: `isEmpty` en *consumo* y no en *flujo*; `hasUsd` según la vista;
   - los tests de R1 en *flujo* siguen pasando sin cambios.
2. **Conservación:** sumando todos los meses del dataset, los gastos de *consumo* y de *flujo* son iguales, por moneda.
3. **`compareMonths`:**
   - diferencias y porcentajes de ingresos, gastos y ahorro;
   - el porcentaje `null` con el mes anterior en 0;
   - la tasa en puntos, y `null` si alguna tasa es `null`;
   - el orden de las categorías, con las que bajaron a 0 al final;
   - `previousEmpty`;
   - `null` sin mes anterior;
   - la diferencia que desborda lanza `RangeError`.
4. **`committedAfter`:**
   - meses ascendentes, solo los que tienen algo, por moneda;
   - cuenta cuotas y compras en un pago por separado;
   - salta la tarjeta inexistente y los cargos `period: null`;
   - por tarjeta, igual a `pendingAfter`;
   - la fila de un mes igual a la parte de tarjetas de `monthView` de ese mes;
   - pesos y dólares nunca se mezclan;
   - el desborde lanza `RangeError`.

No hay tests de componentes (Vitest corre en node): la lógica vive en estas funciones puras.

---

## 5. Verificación

1. **Automática**, en verde:
   - `npm run typecheck`;
   - `npx eslint . --ignore-pattern ".claude/**"`;
   - `npx vitest run --exclude ".claude/**" --exclude "**/node_modules/**"`;
   - `npm run build`.

   Sin `any`, sin `style={{}}`, sin dependencias nuevas y con la CSP igual.
2. **En el navegador, a 375×812**, con **una bóveda propia de prueba** en un puerto que no sea el 5173 y `VITE_ALLOW_BROWSER=true` en dev:
   - un mes con cuotas: cambiar entre Flujo y Consumo, y ver que los totales cambian como se espera;
   - la comparación con el mes anterior, uno con el mes anterior vacío, y el aviso "va hasta hoy";
   - "Ir a {mes actual}" desde otro mes;
   - el bloque de deuda futura, con pesos y dólares;
   - sin desborde horizontal y sin errores ni violaciones de CSP en la consola.
3. **Usuario, en el iPhone:**
   1. Mirá el Resumen de este mes en Flujo y en Consumo, y fijate si la diferencia es la que esperabas por tus cuotas.
   2. Compará las cifras de "nov: …" con el Resumen de noviembre.
   3. Compará "Ya comprometido en tarjetas" con lo que dicen los resúmenes de tus tarjetas para los meses que vienen.

---

## 6. Riesgos

1. **Dos cifras distintas para "lo que viene":** Tarjetas ("En resúmenes siguientes", desde el resumen siguiente al abierto de cada tarjeta) y el Resumen ("desde el mes que viene") pueden diferir cuando hoy es posterior al cierre de una tarjeta. Los dos títulos dicen desde cuándo cuentan, y la decisión 5 explica por qué. Si confunde, se alinean.
2. **Comparar un mes a medias:** lo mitiga el aviso "va hasta hoy" (decisión 7).
3. **Largo de la pantalla:** con la comparación, cada categoría suma una línea. Si se hace largo, la comparación por categoría puede pasar a un botón "Ver comparación".
4. **Rendimiento:** el Resumen pasa a calcular dos meses y la deuda futura. Son recorridos de todos los movimientos con hasta 72 cargos por compra; con miles de movimientos sigue siendo instantáneo, y cada cálculo va en su `useMemo`.
5. **Coordinación:** `src/domain/index.ts` y el final de `styles.css` también los puede tocar F5. Solo agregados, sin conflictos de fondo.

---

## 7. Desvíos de la implementación (14/12)
1. **Los tests de la vista *consumo* están en `stats.test.ts`**, no en `summary.test.ts`, porque usan el dataset fijo de `stats.fixture.ts`. Los tests de R1 en `summary.test.ts` no cambiaron y siguen pasando.
2. **El selector Flujo | Consumo reusa la clase `.kind-toggle`** de Gasto | Ingreso, más una clase nueva (`.summary-view`) para el margen.
3. **En el cuadro de deuda futura, un mes sin pesos muestra "—"** en la columna de pesos, para que los dólares queden siempre en la misma línea.
4. **Lo que ya venía de R1 y F9 y no se cambió**, porque está fuera de los archivos de F7:
   - a 375px, la etiqueta "Resumen" del menú queda cortada ("Resum…"): necesita 53,8px y la pestaña tiene 53,5px (`.module-nav .module-tab`, `font-size: 0.72rem`);
   - en las filas del Resumen, un nombre largo de categoría como "Supermercado" se corta en medio de la palabra (`.summary-name` usa `overflow-wrap: anywhere`).

