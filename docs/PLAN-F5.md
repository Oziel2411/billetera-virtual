# Plan de implementación — F5 (Gastos e ingresos recurrentes)

> Producto: `docs/PLAN.md` §2 (`RecurringRule`, el día 31 y la generación idempotente con la clave `ruleId + período`) y §4 (F5: reglas y generación al abrir, con tests de los días 29 a 31 y de doble apertura). Base técnica: `docs/PLAN-F9.md` (`dataVersion` 5, `importRows` y conciliación) y `docs/PLAN-F8.md` (colecciones del backup por versión).
> Alcance: reglas de gastos e ingresos que se repiten, propuestas cuando vence cada período, confirmación con un toque, y `dataVersion` 6 con la colección `recurringRules`.
> **Fuera de alcance:** compras en cuotas (ya las cubre F4b), estadísticas (F7: este plan no toca `src/domain/summary.ts` ni `src/ui/SummaryScreen.tsx`) y avisos fuera de la app (una PWA en el iPhone no puede avisar sola sin un servidor).
> Estado al 15/12/2026:
> - **Base:** `main` en `32cd1f1` (F0–F4c, F8a, R1, R2 y F9).
> - **Decisiones:** las 8, aprobadas por el usuario el 14/12, tal como están.
> - **Implementado** en la rama `claude/f5-recurrentes-15fd6b`. Los desvíos están en el §7.

---

## 0. Decisiones (aprobadas el 14/12)

| # | Tema | Propuesta | Alternativas | Por qué |
|---|---|---|---|---|
| 1 | Frecuencias | **Mensual** (día 1 a 31) y **anual** (día y mes) | (b) Además semanal, como dice `PLAN.md`. (c) Solo mensual | Alquiler, expensas, servicios, sueldo y suscripciones son mensuales. Seguros y patentes, a veces anuales. Lo semanal (colectivo, café) casi nunca tiene un monto fijo: va mejor con la carga rápida |
| 2 | ¿Se carga solo? | **Te lo propone y lo confirmás.** Cuando vence, aparece arriba en Cargar, en "Para confirmar", con **Confirmar**, **Otro monto** y **Saltear** | (b) Se carga solo al abrir la app. (c) Cada regla elige | Con inflación, casi ningún monto se repite igual: la luz, el gas y hasta el alquiler cambian. Si se cargara solo, tendrías que corregirlo en el Historial, y un mes que no pagaste quedaría como gasto. Además, nada se escribe al abrir: abrir dos veces no puede duplicar nada |
| 3 | Monto que cambia | Si confirmás **con otro monto**, la regla se queda con ese monto para la próxima vez | (b) La regla nunca cambia sola | El monto de este mes es la mejor estimación del mes que viene |
| 4 | Meses atrasados | Si no abriste la app en semanas, se propone **cada período vencido**, del más viejo al más nuevo, con un botón **"Saltear los atrasados"**. La fecha "Desde" de una regla nueva puede ser como mucho 12 meses atrás | (b) Solo el último período. (c) Sin tope en "Desde" | Así no se te escapa ningún mes, y un toque los descarta si ya los cargaste a mano. El tope evita que una regla nueva proponga años enteros |
| 5 | Medio de pago | **Una cuenta o una tarjeta en un pago**, en ARS o USD (una suscripción en dólares con la tarjeta). Los ingresos, solo con cuenta, como en Cargar. **Cuotas, no** | (b) Solo cuentas | Las suscripciones con tarjeta son de los recurrentes más comunes. Las cuotas ya se repiten solas (F4b) |
| 6 | Editar, pausar y borrar | **Editar** cambia solo lo que viene; lo ya cargado no se toca. **Pausar** deja de proponer; al **reanudar**, no se proponen los meses pausados. **Borrar** la regla deja sus movimientos como movimientos comunes. **Borrar un movimiento** de una regla no hace volver la propuesta | (b) Al borrar el movimiento, el período se vuelve a proponer, como en F9 | En F9 la fila vuelve porque sigue en el archivo. Acá, si borraste el movimiento, es porque ese mes no correspondía. Que vuelva solo sería el error de "lo borro y reaparece" |
| 7 | Dónde va | **En Cargar**: arriba, el bloque "Para confirmar (N)" (solo si hay algo vencido), y abajo un botón **Recurrentes** que abre la lista de reglas y el formulario. **Sin pestaña nueva** | (b) Dentro de Ajustes (engranaje). (c) Dentro de Historial. (d) Una séptima pestaña | Cargar es donde entrás todos los días. A 375px no entra una séptima pestaña (`PLAN-F9.md`, decisión 8). Ajustes es para la seguridad |
| 8 | Con el CSV de Mercado Pago (F9) | (a) En "¿Es este?", un movimiento de una regla se sugiere hasta **±3 días** (no ±1) y dice "Recurrente". (b) Al confirmar una propuesta, si ya hay un movimiento de la **misma categoría y moneda a ±3 días** (por ejemplo, importado del CSV), la propuesta avisa "Parece que ya está cargado" y sugiere Saltear. Es solo un aviso | (c) No hacer nada y aceptar el riesgo de duplicar | Un débito automático no siempre cae el día exacto de la regla. En el otro orden (primero el CSV, después la regla), hoy nada avisa del duplicado |

---

## 1. Modelo

### `RecurringRule` (`src/domain/recurring.ts`, nuevo; colección `recurringRules`)
```ts
export const RECURRING_FREQUENCIES = ['monthly', 'yearly'] as const;

export interface RecurringRule {
  readonly id: string;
  readonly template: {             // lo que se carga: como TransactionInput, sin fecha
    readonly amountMinor: number;
    readonly currency: Currency;
    readonly categoryId: string;
    readonly note: string;         // también es el nombre de la regla ("Alquiler")
    readonly source: TransactionSource; // con tarjeta, installments = 1
  };
  readonly frequency: RecurringFrequency;
  readonly day: number;            // 1..31; se ajusta al largo del mes
  readonly month?: number;         // 1..12, solo con 'yearly'
  readonly startDate: LocalDate;   // "Desde"
  readonly nextPeriod: string;     // el primer período sin resolver: 'YYYY-MM' o 'YYYY'
  readonly paused: boolean;
}
```
**Desvíos de `PLAN.md` §2:** `dayOfPeriod` pasa a `day` y `month`; no hay `endDate` (se pausa o se borra); se agregan `nextPeriod` y `paused`; no hay `weekly` (decisión 1).

### La clave `ruleId + período` y por qué no se duplica
- El período es **nominal** (`2027-02`, no la fecha ajustada): cambiar el día a mitad de mes no genera dos veces.
- `nextPeriod` es el cursor. Confirmar o saltear **exige** que el período sea `nextPeriod`, y escribe en **una sola transacción** el movimiento y la regla con el cursor avanzado. Si no coincide (otra pestaña, doble toque): `ValidationError('recurring-stale')`, y no se escribe nada.
- Lo vencido se **calcula**, no se guarda: `dueOccurrences(rules, today)` es pura. Abrir la app dos veces da la misma lista. Nada se escribe al abrir, y **`load()` no genera nada**: `load()` también valida backups (`stageBackupWithKey`), y generar ahí ensuciaría la copia.
- Como el cursor queda en la regla, borrar el movimiento no resucita el período (decisión 6).

### Fechas (`src/domain/dates.ts`, siempre en Buenos Aires)
- Mensual: `dateIn(month, day)`, que ya lleva el 31 al último día (30, 29 o 28).
- Anual: `yearlyDate(year, month, day)`, nuevo: el 29 de febrero es el 28 en años no bisiestos.
- `nextPeriodOf(frequency, period)` y `firstPeriodFrom(rule, date)`: el primer período cuya fecha es ≥ una fecha. Lo usan crear ("Desde") y reanudar ("hoy").
- Vence cuando su fecha es ≤ `todayIn(now)`. `dueOccurrences` corta en 24 por regla, como guardia de bucle: no se pierde nada, el resto aparece al resolver los primeros.

### `Transaction.recurringRuleId?` (como `PLAN.md` §2)
- Opcional. `parseTransaction` lo valida si está; `updateTransaction` lo conserva (ya copia `prev`).
- Lo usan la etiqueta "Recurrente" del Historial y la ventana de ±3 días de F9 (decisión 8a).

### Reglas de negocio
- Crear y editar validan la plantilla con las mismas reglas que `createTransaction` (cuenta en su moneda, tarjeta solo con gasto, nada archivado). Cambiar la frecuencia no se permite: se borra y se crea otra.
- **Archivar** una cuenta, tarjeta o categoría usada por una regla: se permite. La propuesta queda con "Editá la regla: la cuenta está archivada", sin Confirmar y con Saltear.
- **Borrar** una cuenta, tarjeta o categoría usada por una regla: `in-use` (`assertCanDelete*` reciben las reglas).
- Una propuesta con tarjeta y fecha atrasada puede caer en un resumen cerrado o pagado. Se permite, como en F4c: el resumen muestra la diferencia.
- Códigos nuevos: `invalid-recurring` (día, mes, "Desde" o frecuencia inválidos) y `recurring-stale`.

---

## 2. `dataVersion` 6
- `DATA_VERSION = 6`. La migración de `load()` es la genérica.
- **Invariante en `load()`:** si hay `recurringRules` con `settings.dataVersion < 6`, `CorruptDataError('recurringRules')`, como `cardPayments` e `importRows`.
- `VaultSnapshot.recurringRules` (el nombre tiene que ser el de la colección: lo exige el test de F8a), `VaultExport.recurringRules`, `EMPTY` y `EMPTY_SNAPSHOT` (`use-vault.ts`).
- **Backup:** `'recurringRules'` en `BACKUP_COLLECTIONS` y `recurringRules: 6` en `REQUIRED_SINCE` (`src/backup/format.ts`); el caso nuevo de `collectionOf` (`src/app/backup.ts`). El formato del backup sigue siendo el 2.
- **Cifrado (R2c):** un `EncryptedRepo` más, con la DEK. Nada propio.

### Métodos nuevos de `VaultStore`
`createRule`, `updateRule`, `pauseRule`, `resumeRule(id, now)`, `deleteRule`, `confirmOccurrence(ruleId, period, { amountMinor, date, note })`, `skipOccurrence(ruleId, period)` y `skipOverdue(ruleId, now)`. Cifran fuera de la transacción y hacen una sola `adapter.transaction`, como `importBatch`.

---

## 3. Archivos

| Archivo | Cambio |
|---|---|
| `src/domain/recurring.ts` (nuevo) | Tipos, `parseRule`, `createRule`, `updateRule`, `dueOccurrences`, `occurrenceDate` |
| `src/domain/dates.ts` | `yearlyDate`, `nextPeriodOf`, `firstPeriodFrom` |
| `src/domain/transaction.ts` | `recurringRuleId?` |
| `src/domain/account.ts`, `card.ts`, `category.ts` | `in-use` si una regla los usa |
| `src/domain/reconcile.ts` | ±3 días para movimientos de una regla (decisión 8a) |
| `src/domain/errors.ts`, `index.ts` | Códigos y exports |
| `src/app/vault-store.ts`, `use-vault.ts`, `backup.ts`, `src/backup/format.ts` | §2 |
| `src/ui/RecurringScreen.tsx` (nuevo) | Lista de reglas (próxima fecha, Pausada, Editar, Pausar/Reanudar, Borrar en dos pasos) y el formulario |
| `src/ui/RecurringDue.tsx` (nuevo) | El bloque "Para confirmar" de Cargar |
| `src/ui/HomeScreen.tsx` | El bloque y el botón Recurrentes en Cargar; `'recurring'` como módulo fuera de `MODULES`, como Ajustes. Oculto con un backup abierto para restaurar (`staged`) |
| `src/ui/MonthList.tsx` | La etiqueta "Recurrente" |
| `src/ui/error-messages.ts`, `src/styles.css` | Mensajes y clases, sin estilos inline ni desborde a 375px |

---

## 4. Tests
1. **Días 29 a 31:** el 31 en febrero (bisiesto y no), abril y junio; el 29 y el 30 en febrero; anual del 29 de febrero.
2. **Doble apertura:** `dueOccurrences` da lo mismo dos veces; confirmar dos veces el mismo período da `recurring-stale` y un solo movimiento.
3. Vencimiento: el mismo día vence, el día anterior no; "Desde"; pausada; tope de 24; atrasados en orden.
4. Store: ida y vuelta de todas las operaciones con un `VaultStore` nuevo; atomicidad (falla del adapter, el snapshot no cambia); el monto confirmado actualiza la regla; borrar el movimiento no resucita; reanudar no rellena; archivado bloquea Confirmar y no Saltear; `in-use` al borrar; nada en claro en el disco.
5. Versiones: una bóveda v5 migra a la 6 y conserva claves desconocidas; v5 con reglas da `CorruptDataError`.
6. **Backup:** ida y vuelta con reglas; un payload **v5** (con `importRows`, sin `recurringRules`) se restaura con `[]` en los **formatos 1 y 2**; v6 sin la colección y v5 con reglas dan `CorruptBackupError`; los datos dorados siguen pasando.
7. F9: un movimiento de una regla es candidato a ±3 días y uno común no.
8. `error-messages`: los códigos nuevos.

---

## 5. Verificación
1. `npm run typecheck`, `npx eslint . --ignore-pattern ".claude/**"`, `npx vitest run --exclude ".claude/**" --exclude "**/node_modules/**"` y `npm run build`, en verde.
2. Navegador a 375×812, con una bóveda propia en otro puerto (`VITE_ALLOW_BROWSER=true`): crear una regla con "Desde" atrasado, confirmar con otro monto, saltear, saltear los atrasados, pausar y reanudar, el aviso de F9 y la consola sin errores.
3. **iPhone:** creá el alquiler y una suscripción en dólares con la tarjeta; confirmá con otro monto; comprobá que al día siguiente no se repite y que el resumen de la tarjeta lo muestra.

## 6. Riesgos
1. **Dos pestañas a la vez** pueden confirmar el mismo período, porque cada una tiene su memoria. En el iPhone instalado hay una sola instancia, como en la siembra (`HANDOFF.md` §6, riesgo de F2).
2. **Sin aviso fuera de la app:** una propuesta solo se ve al abrirla.
3. **Duplicados con F9:** la decisión 8 los avisa, pero no los impide.

---

## 7. Desvíos de la implementación (15/12)
1. **"Para confirmar" muestra un período por regla** (cambia cómo se ve la decisión 4, no qué hace; el usuario lo aprobó el 15/12): el más viejo, con "Hay N períodos atrasados más" y "Saltear los atrasados". El contador del título cuenta reglas. Como se resuelven en orden, mostrar todos a la vez solo agregaba botones que no se podían usar.
2. **El nombre de la regla es su nota** (`template.note`), con el campo "Nombre (opcional)". Sin nombre, se muestra la categoría. La nota pasa al movimiento confirmado.
3. **La categoría se elige con un `<select>`**, como en Importar (`PLAN-F9.md` §10, desvío 2), para que el formulario no sea interminable a 375px.
4. **La etiqueta del Historial es texto** ("Efectivo · Recurrente"), en la línea del medio de pago, sin un ícono nuevo.
5. **Editar con un "Desde" anterior no mueve el cursor hacia atrás:** lo ya resuelto no vuelve a proponerse. Uno posterior sí lo adelanta.
6. **`similarTransactions` no cuenta los movimientos cargados por ninguna regla**: dos suscripciones de la misma categoría a principio de mes se avisarían una a la otra todos los meses. Además, `matchCandidates` usa `daysBetween` (nuevo en `dates.ts`, junto con `yearlyDate`).
7. **Los `assertCanDelete*` reciben las reglas como un parámetro opcional** (`[]` por defecto), para no tocar los tests anteriores. El store siempre las pasa.
8. **Una regla borrada deja `recurringRuleId` en sus movimientos:** siguen diciendo "Recurrente" en el Historial y en Importar, y conservan el margen de ±3 días de F9. Para todo lo demás son movimientos comunes, como dice la decisión 6.
9. **En Importar**, el candidato de una regla dice "· Recurrente" (decisión 8a).
10. **Tests:** 558 en 34 archivos (46 nuevos): `src/domain/recurring.test.ts`, `src/app/recurring-store.test.ts`, `src/ui/recurring-text.test.ts`, los mensajes nuevos en `error-messages.test.ts` y los casos nuevos de `backup.test.ts` (v5 en los formatos 1 y 2, v5 con reglas, v6 sin la colección, v6 con una regla, v7 y la ida y vuelta completa con una regla confirmada).
