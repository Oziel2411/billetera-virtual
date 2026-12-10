# Plan de implementación — F9 (Importar movimientos de Mercado Pago)

> Producto: `docs/PLAN.md:99` (F9) y `docs/PLAN.md` §3 (Mercado Pago: archivo, nunca la API). Base técnica: `docs/PLAN-F2.md` (movimientos y falla cerrada), `docs/PLAN-F4b.md` (`dataVersion` 3) y `docs/PLAN-F8.md` (backup, colecciones por versión).
> Alcance: leer el reporte CSV de dinero en cuenta de Mercado Pago en el iPhone; mostrar lo que todavía no está cargado; resolver cada fila con una categoría, con "ya lo cargué" o con "ignorar"; guardar en lotes atómicos; recordar lo procesado para no repetirlo; `dataVersion` 5 (la 4 es de F4c, `docs/PLAN-F4c.md`).
> **Fuera de alcance:** la API de Mercado Pago o de cualquier banco (`PLAN.md` §3), reportes de bancos (se suman cuando haya un archivo de ejemplo), transferencias entre cuentas propias como entidad, categorizar solo por comercio (este reporte no trae comercio), compras con tarjeta de crédito (van por el resumen de la tarjeta), USD.
> Estado al 10/12/2026: el usuario aprobó las nueve decisiones. **Se implementa cuando se cumplan dos cosas:** F8a y F4c en `main` (§6) y las verificaciones V1 a V4 del §0 hechas.

---

## 0. Qué trae el reporte (y qué no)

El formato se conoce por un archivo real del usuario, que **no está en el repo**: `Reportes/` está ignorado, y todos los ejemplos de este plan son inventados.

- **CSV separado por `;`**, con este encabezado exacto, en este orden:
  `SOURCE_ID;PAYMENT_METHOD_TYPE;TRANSACTION_TYPE;TRANSACTION_AMOUNT;TRANSACTION_DATE;FEE_AMOUNT;SETTLEMENT_DATE;REAL_AMOUNT;TAXES_AMOUNT;BUSINESS_UNIT;SUB_UNIT;MONEY_RELEASE_DATE`
- **Montos con punto decimal y siempre dos decimales.** Negativo = salió plata; positivo = entró. Ejemplo inventado: `-1234.50`.
- **Fechas ISO con offset**, por ejemplo `2026-12-06T23:30:00.000-04:00`. El offset del archivo es −04:00, y Buenos Aires está en −03:00.
- **`SOURCE_ID`** identifica la operación. Una compra y su reintegro comparten el mismo `SOURCE_ID` y se distinguen por `TRANSACTION_TYPE` (`SETTLEMENT` o `REFUND`).
- **Pistas:**
  - `PAYMENT_METHOD_TYPE`: por ejemplo, `available_money` o `bank_transfer`, y a veces vacío;
  - `SUB_UNIT`: por ejemplo, `QR`, `Checkouts` o `Wallet`, y en la mayoría de las filas vacío.
- **No trae descripción, comercio ni destinatario.** Es la limitación central: la app ve "salió tal monto a tal hora", pero no sabe en qué. Por eso F9 **concilia**, no categoriza solo (decisión 1).
- **El período del reporte va por fecha de acreditación**, no por fecha de la operación. Una fila de fines del mes anterior puede aparecer en el reporte de este mes, y dos reportes pueden pisarse. Por eso hay que recordar lo ya procesado (decisión 6).
- **No trae moneda:** se asume ARS, porque es el saldo en pesos de la cuenta.

### A verificar antes de implementar (lo hace el usuario)
| # | Qué | Cómo | Qué decide |
|---|---|---|---|
| V1 | ¿El offset es real? | Buscá en el archivo una fila entre las 23:00 y las 23:59, y mirá esa misma operación en Actividad de Mercado Pago. Si la app la muestra a la 1 de la mañana **del día siguiente**, el offset es real | Si es real, la fecha se convierte a hora de Buenos Aires con el offset (lo que propone este plan). Si la app muestra el mismo día y hora que el archivo, se toma la fecha tal cual, sin convertir |
| V2 | ¿Las entradas chicas de madrugada, sin medio de pago, son rendimientos? | Compará una con Actividad | Si lo son, se proponen agrupadas (decisión 2). Si no, se tratan como cualquier entrada |
| V3 | ¿Cómo llega el archivo al iPhone? | ¿El reporte se descarga desde la app de Mercado Pago en el iPhone, o solo desde la web en la PC? | El primer paso de la checklist (§8). La bóveda editable está en el iPhone, y la PC es solo consulta (`PLAN-F8.md`, decisión 3) |
| V4 | ¿Hay otra descarga con descripción? | Buscá en Actividad si hay otro archivo (aunque sea Excel) con una columna de detalle | Si existe, se le agrega un segundo parser en otra tanda, que podría proponer la categoría por comercio. No cambia este plan |

---

## 1. Decisiones (confirmadas)

> Aprobadas por el usuario el 10/12/2026, tal como están.

| # | Tema | Propuesta | Alternativas | Por qué |
|---|---|---|---|---|
| 1 | Qué hace importar | **Conciliación.** La app muestra solo lo que todavía no está cargado, y cada fila se resuelve con una categoría, con "Ya lo cargué" o con "Ignorar" | (b) Importar todo de una con una categoría genérica. (c) Solo listar lo que falta, sin guardar nada | Sin descripción, (b) llena la lista de movimientos "sin clasificar" que nunca se ordenan, e infla los totales con transferencias propias. (c) obliga a cargar todo a mano. La conciliación garantiza lo que pediste: que no se te escape nada |
| 2 | Filas que se resuelven solas | **Una compra y su reintegro dentro del mismo archivo** (mismo `SOURCE_ID` y montos opuestos) se descartan juntas, sin preguntar. **Las que parecen rendimientos** (entrada sin medio de pago ni `SUB_UNIT`) se proponen agrupadas en **un solo ingreso** por importación, con "Otros ingresos" por defecto. Ese ingreso **lo confirmás vos** | Rendimientos uno por fila. Ignorarlos | Una compra anulada no es un gasto. Los rendimientos son muchas filas chicas: una por día ensuciaría la lista. Como la regla que los detecta es una inferencia (V2), nunca se guardan sin tu confirmación |
| 3 | Reintegro de una compra **ya importada** en un archivo anterior | Se muestra como pendiente, con la pista "Reintegro de un gasto que ya cargaste". Si el monto es igual, se recomienda **"Anular el gasto"**, que borra ese movimiento. También se puede cargar como ingreso o ignorar | Cargarlo siempre como ingreso | El par de compra y reintegro puede quedar partido entre dos reportes. Anular deja los totales igual que si la compra nunca hubiera existido, que es lo que pasó |
| 4 | Transferencias entre tus cuentas | Botón **"Ignorar"**: no se crea ningún movimiento, y la fila queda recordada para no volver a mostrarse | Crear una entidad "transferencia entre cuentas" | La app no tiene ese concepto. Cargar una transferencia como gasto o ingreso inflaría los dos lados. Si hace falta, es una fase propia |
| 5 | Lo que ya cargaste a mano | La app **sugiere** el movimiento que coincide (mismo monto, ±1 día) y **vos confirmás** "Ya lo cargué". Nunca se vinculan solos | Vincular automáticamente si hay un solo candidato | Dos gastos del mismo monto en días seguidos son comunes (un café, un boleto). Un vínculo equivocado haría desaparecer un gasto real |
| 6 | Cómo se recuerda lo procesado | **Una colección nueva, `importRows`, y sube `DATA_VERSION`** (a 5: la 4 es de F4c). Borrar un movimiento importado borra también su marca, y la fila vuelve a pendientes | (b) Un campo en el movimiento. (c) Una lista en `settings` | (b) no cubre lo ignorado, que no tiene movimiento. (c) crece sin límite y se reescribe entera. La versión sube porque una app anterior exportaría backups sin la colección nueva (F8 solo exporta las que conoce), y al restaurarlos se perdería. Con la v5 en disco, esa app pide actualizar |
| 7 | Formatos | **Solo este reporte de Mercado Pago**, reconocido por su encabezado exacto. Los bancos se suman con un parser propio cada uno, cuando haya un archivo de ejemplo | Mapeo genérico de columnas, como dice `PLAN.md` §3 | Este plan se aparta de `PLAN.md` §3. El mapeo genérico no resuelve la falta de descripción, y aceptar "cualquier CSV" hace imposible fallar cerrado: un parser fijo sabe exactamente qué esperar y se testea contra eso |
| 8 | Navegación | El encabezado de Home pasa a tener **Tarjetas, Más y Bloquear**. **Más** abre una pantalla con **Backup** e **Importar de Mercado Pago** (y, a futuro, Estadísticas) | Un cuarto botón en el encabezado | Con cuatro botones, el encabezado no entra en 375 px. F8a hoy agrega "Backup" al encabezado: F9 lo mueve a Más (§6) |
| 9 | Orden | F9 **después de F8a**, y **antes de F5–F7** | Después de F7, como dice `PLAN.md` | Importar mete muchos movimientos de una vez y sube `dataVersion`: conviene tener backup antes. Adelantarla a F5–F7 responde a lo que más te cuesta hoy, que es seguirle el rastro a Mercado Pago |

---

## 2. Leer el archivo (falla cerrada)

`parseMpReport(text): MpReport`, puro, en `src/domain/mp-report.ts`:
- Tolera un BOM UTF-8 al principio, `\r\n` y una línea vacía al final.
- **Encabezado exacto** (las 12 columnas, en orden). Si no coincide: `ImportFormatError('not-mp-report')`.
- Cada fila tiene exactamente 12 campos. **Si aparece una comilla doble en cualquier lugar**, se rechaza: el formato visto no las usa, y aceptarlas obligaría a adivinar un dialecto de CSV.
- `TRANSACTION_AMOUNT` con la forma `^-?\d{1,13}\.\d{2}$`. Se convierte a centavos con aritmética de dígitos, como `parseAmountInput` (sin `parseFloat`). El signo da la dirección y `amountMinor` es el valor absoluto. Una fila en cero no se importa, y se informa cuántas hubo.
- `TRANSACTION_DATE` con la forma `^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}$`. Se convierte con `instantToLocal(text)`, que va en `dates.ts` porque el lint prohíbe `new Date(x)` fuera de ahí. Devuelve la fecha y la hora de Buenos Aires (`{ date: LocalDate; time: 'HH:MM' }`), o `null`. Si V1 dice que el offset no es real, `instantToLocal` se reemplaza por cortar los primeros 10 caracteres, y la hora sale del texto.
- `SOURCE_ID`: solo dígitos.
- `TRANSACTION_TYPE`, `PAYMENT_METHOD_TYPE` y `SUB_UNIT` se guardan **crudos**. Un valor desconocido no rechaza el archivo: esa fila queda pendiente con el valor crudo como pista, y nunca se resuelve sola.
- Clave de la fila: `SOURCE_ID|TRANSACTION_TYPE|TRANSACTION_DATE|TRANSACTION_AMOUNT`. Si se repite **dentro del archivo**, se rechaza el archivo: en un reporte sano no pasa.
- Tamaño máximo: 5 MiB, mirando `file.size` antes de leer. Se lee con `file.text()`, nunca con `fetch`.
- Los errores llevan **el número de línea**, nunca su contenido ("La línea 12 no tiene el formato esperado").
- **Falla cerrada:** cualquier error de forma rechaza el archivo entero. Importar no borra ni cambia nada, así que rechazar no cuesta nada, mientras que aceptar a medias escondería filas.

---

## 3. Conciliar

### Clasificación (`classifyRows(report, snapshot, importRows)`, pura)
Para cada fila, en este orden:
1. **Ya procesada** (su clave está en `importRows`): no se muestra. Hay un contador, y "Ver procesadas" las lista sin acciones.
2. **Par anulado dentro del archivo** (un `SETTLEMENT` y un `REFUND` con el mismo `SOURCE_ID` y montos opuestos): las dos se descartan solas (decisión 2) y se informan con un contador.
3. **Reintegro de una compra ya importada** (un `REFUND` cuyo `SOURCE_ID` tiene un `SETTLEMENT` en `importRows` con decisión `imported`): pendiente, con "Anular el gasto" (decisión 3).
4. **Parece rendimiento:** entrada, `SETTLEMENT`, sin `PAYMENT_METHOD_TYPE` y sin `SUB_UNIT`. Va al grupo de rendimientos (decisión 2).
5. **El resto:** pendiente, con su pista. Las pistas muestran el valor crudo y una traducción: `QR` → "pago con QR", `Checkouts` → "compra online", `bank_transfer` → "transferencia desde un banco". Un valor desconocido se muestra tal cual.

### Coincidencias (`matchCandidates`, pura)
Un movimiento existente es candidato para una fila si cumple todo esto:
- su fuente es **una cuenta** (no una tarjeta) y su moneda es ARS;
- su categoría es de gasto si la fila es una salida, y de ingreso si es una entrada;
- tiene el **mismo `amountMinor`**;
- su fecha está a **±1 día** de la fecha de la fila;
- **no está vinculado** a otra fila, ni en `importRows` ni en el lote en curso.

Se sugiere el de fecha más cercana. Si hay empate, se muestran todos. Vincular es siempre un toque tuyo (decisión 5). Cualquier cuenta sirve, no solo la de Mercado Pago, porque un gasto cargado a mano con la cuenta equivocada igual es el mismo gasto.

### Pantalla (`ImportScreen.tsx`)
1. **Más → Importar de Mercado Pago → elegir el archivo** (`<input type="file" accept=".csv,text/csv">`).
2. **Resumen** con datos de ejemplo: "Del 1 al 10 dic: 30 salidas y 20 entradas. 2 compras anuladas con su reintegro no se importan. 9 ya procesadas."
3. **Cuenta** donde se cargan los movimientos nuevos: por defecto, la cuenta por defecto "Mercado Pago" (`wallet`, ARS) si no está archivada; si no, la primera cuenta en ARS. Se puede cambiar. Tiene que ser en ARS.
4. **Pendientes, agrupados por día** (fecha de Buenos Aires), de lo más nuevo a lo más viejo. Cada fila muestra:
   - **la hora** (ayuda a recordar qué fue), el monto y la pista;
   - si hay candidato: "¿Es este? 🛒 Supermercado $ 1.234,50 · mar 9 dic", con **Ya lo cargué**;
   - las categorías del tipo que corresponde (gasto o ingreso), en el orden de la carga rápida;
   - **Ignorar**;
   - una nota opcional, plegada.
5. **Rendimientos:** una sola fila, por ejemplo "Parecen rendimientos: 8 acreditaciones, $ 350,12", con la categoría de ingreso (por defecto "Otros ingresos"), **Ver una por una** (los devuelve a pendientes) e **Ignorar**.
6. **Guardar (N):** guarda **solo las filas que tienen una decisión**, en un lote atómico. Las demás siguen pendientes.

### Lotes parciales y auto-bloqueo
Para saber qué fue cada monto vas a ir a la app de Mercado Pago, y a los 60 s en segundo plano la billetera se bloquea (`PLAN-F0-F1.md`, auto-bloqueo). La política de bloqueo no cambia. En cambio:
- **Guardar acepta lotes parciales**, cada uno atómico: guardá lo que ya resolviste antes de cambiar de app.
- **Volver a abrir el mismo archivo muestra solo lo que falta**, gracias a `importRows`.
- Las decisiones sin guardar se pierden al bloquear, igual que el borrador de la carga rápida. Es lo esperado: nada se guarda en claro.
- La pantalla lo avisa arriba: "Si vas a mirar Mercado Pago, guardá antes lo que ya resolviste."

---

## 4. Modelo y guardado

### `ImportRow` (`src/domain/import-row.ts`)
```ts
export interface ImportRow {
  readonly id: string;                    // UUID nuevo
  readonly provider: 'mercadopago';
  readonly key: string;                   // SOURCE_ID|TRANSACTION_TYPE|TRANSACTION_DATE|TRANSACTION_AMOUNT
  readonly decision: 'imported' | 'matched' | 'ignored' | 'refunded';
  readonly transactionId?: string;        // con 'imported' y 'matched'
}
```
- `parseImportRow` preserva las claves desconocidas, como el resto. `transactionId` es obligatorio con `imported` y `matched`, y no puede estar con `ignored` ni con `refunded`.
- `refunded` marca las dos filas de un par anulado y la fila del reintegro cuando se anuló el gasto.
- Va cifrado como cualquier registro. El `SOURCE_ID` nunca queda en claro en el disco (test 13).

### `VaultStore` (`DATA_VERSION = 5`)
- **Por qué la 5:** F4c (pagos de resumen) ya está aprobada, se implementa apenas F8a esté en `main`, y usa la 4 para `cardPayments`. F9 además espera las verificaciones V1 a V4. Si igual entrara antes que F4c, F9 toma la 4 y F4c pasa a la 5: la que entra segunda sube un número y agrega el fixture de la otra.
- La colección `importRows` se carga en `load()` y entra en `VaultSnapshot.importRows`. El nombre del campo tiene que ser igual al de la colección: lo exige un test de F8a, que compara los campos del snapshot con `BACKUP_COLLECTIONS`. La migración de `settings` a la v5 es la genérica de F4a, sin cambios.
- **Invariante:** no puede haber un registro `importRows` en disco mientras `settings.dataVersion` sea menor que 5. Se cumple porque `load()` migra antes de emitir, como en F4a y F4b.
- `importBatch(batch, accountId)`:
  1. Valida cada decisión contra el snapshot actual: la clave no está ya en `importRows`, el candidato de "Ya lo cargué" existe y no está vinculado, y la categoría existe y no está archivada. Los movimientos nuevos se arman con `domain.createTransaction`, con las mismas reglas que la carga rápida.
  2. "Anular el gasto" agrega un `delete` del movimiento vinculado.
  3. Cifra todo **fuera** de la transacción (`PLAN-F0-F1.md`, trampa 1).
  4. Hace **una sola** `adapter.transaction` con los movimientos nuevos, los borrados y las `importRows`.
  5. Recién ahí actualiza el snapshot y avisa.

  Si algo falla en la validación, no se guarda nada y el error dice qué fila ("Fila de las 23:30 del sáb 6 dic: esa categoría está archivada").
- `deleteTransaction(id)` borra también, en la misma transacción, las `importRows` vinculadas a ese movimiento: la fila vuelve a pendientes la próxima vez (decisión 6). Lo mismo con el ingreso agrupado de rendimientos, que devuelve todas sus filas.
- `exportData()` (F8) incluye `importRows`.

---

## 5. Seguridad
- **Sin conexión:** el archivo se lee en el teléfono con `File.text()`. La CSP no cambia (`connect-src 'self'`). No hay tokens ni API de Mercado Pago (`PLAN.md` §3).
- **El CSV no está cifrado.** Después de importar, queda en Archivos o en Descargas con tus movimientos en claro. La app no puede borrarlo. Al terminar, la pantalla lo recuerda: "Listo. Borrá el archivo de Descargas: no está cifrado."
- **Repo público:** los tests usan un CSV inventado con la misma forma. Ningún archivo real entra al repo: `Reportes/` está en `.gitignore`, y además en el `.git/info/exclude` local.
- **Parser estricto:** cualquier forma inesperada rechaza el archivo, y los errores llevan el número de línea, no el contenido. El texto de las filas se muestra con React, sin `innerHTML`.
- **Sin dependencias nuevas.**

---

## 6. Archivos

| Archivo | Cambio |
|---|---|
| `src/domain/mp-report.ts` (nuevo) | `parseMpReport`, `MpRow`, `MpReport` e `ImportFormatError`. Puro |
| `src/domain/reconcile.ts` (nuevo) | `classifyRows` y `matchCandidates`. Puro |
| `src/domain/import-row.ts` (nuevo) | `ImportRow` y `parseImportRow` |
| `src/domain/dates.ts` | `instantToLocal(text)` (o el corte de fecha, según V1) |
| `src/domain/errors.ts`, `index.ts` | Códigos y exports |
| `src/app/vault-store.ts` | **Compartido con F8a y F4c.** `DATA_VERSION = 5`, la colección `importRows`, `importBatch`, `deleteTransaction` con sus marcas y `exportData` con `importRows` |
| `src/app/use-vault.ts`, `src/app/index.ts` | `EMPTY_SNAPSHOT.importRows = []` y exports |
| `src/backup/format.ts`, `src/app/backup.ts` | **Compartidos con F8a y F4c.** `'importRows'` en `BACKUP_COLLECTIONS` e `importRows: 5` en `REQUIRED_SINCE` (obligatoria desde la v5). El `switch` exhaustivo de `sealBackup` obliga a tomarla de `exportData()` |
| `src/ui/MoreScreen.tsx` (nuevo) | Backup e Importar de Mercado Pago (decisión 8) |
| `src/ui/ImportScreen.tsx` (nuevo) | §3 |
| `src/ui/HomeScreen.tsx` | **Compartido con F8a.** El botón Backup pasa a **Más** |
| `src/ui/error-messages.ts` | **Compartido con F8a y F4c.** Mensajes de `ImportFormatError` y de `importBatch` |
| `src/styles.css` | **Compartido con F8a.** Clases nuevas, sin estilos inline |
| Tests | `mp-report.test.ts`, `reconcile.test.ts` e `import-row.test.ts` (nuevos), y los compartidos `vault-store.test.ts`, `backup.test.ts` y `error-messages.test.ts` |
| `src/domain/mp-report.fixture.ts` (nuevo) | El CSV inventado de los tests |

### Archivos compartidos con F8a y F4c
- **F8a** está terminada en su rama, sin mergear todavía. Toca `vault-store.ts`, `HomeScreen.tsx`, `error-messages.ts`, `styles.css`, `session.tsx` y los módulos de backup.
- **F4c** (pagos de resumen, `docs/PLAN-F4c.md`) está aprobada y se implementa después de F8a. Toca `vault-store.ts`, `CardsScreen.tsx`, `error-messages.ts` y los módulos de backup, y usa `dataVersion` 4.

**Regla:** F9 se implementa recién cuando F8a y F4c estén en `main`, y su rama parte de ese `main`. No hace falta pedirles nada a esas sesiones: el cambio del botón Backup a Más lo hace F9 (decisión 8). Además, por la regla de F8 (`PLAN-F8.md` §1, "Regla a futuro"), subir a la v5 agrega a `backup.test.ts` un payload de la v4 (con `cardPayments` y sin `importRows`), que tiene que restaurarse bien.

---

## 7. Tests

Todos con el CSV inventado. **Ningún dato real.**

**`mp-report.test.ts`:**
1. Un archivo válido da las filas esperadas: montos en centavos, dirección, fecha y hora de Buenos Aires, y pistas crudas.
2. BOM, `\r\n` y una línea vacía al final se aceptan.
3. Rechazos, con el número de línea correcto:
   - encabezado distinto, una columna de más, una de menos o en otro orden;
   - una comilla doble;
   - montos `1234.5`, `1,234.50`, `1e5`, `.50` y vacío;
   - fecha sin offset o con un formato distinto;
   - `SOURCE_ID` con letras;
   - una clave repetida;
   - un archivo de más de 5 MiB.
4. **Zona horaria:** `…T23:30:00.000-04:00` da el día siguiente a las 00:30. `…T22:59:00.000-04:00` da el mismo día a las 23:59. Hay casos con cambio de mes y de año.
5. Una fila en cero no se importa y se cuenta. Un `TRANSACTION_TYPE` desconocido queda como fila con la pista cruda, sin rechazar el archivo.
6. Los errores nunca incluyen el contenido de la línea.

**`reconcile.test.ts`:**

7. Un par anulado dentro del archivo se descarta. Un reintegro parcial (otro monto) no.
8. Un reintegro de una compra ya importada queda pendiente, con la opción de anular.
9. Rendimientos: se agrupan solo las entradas `SETTLEMENT` sin medio de pago y sin `SUB_UNIT`. Una salida con esas mismas características no.
10. Filas ya procesadas: no se muestran. **Un segundo archivo que pisa al primero muestra solo lo nuevo.**
11. Coincidencias:
    - mismo monto el mismo día, el día anterior y el siguiente; a 2 días, no;
    - un movimiento con tarjeta, uno en USD o uno con una categoría del otro tipo no son candidatos;
    - un candidato ya vinculado, en disco o en el lote, no se ofrece otra vez;
    - con dos candidatos, el más cercano va primero.

**`vault-store.test.ts` (compartido):**

12. **Ida y vuelta de `importBatch`** (categoría, "ya lo cargué", ignorar, anular y rendimientos agrupados): un `VaultStore` nuevo hace `load()` y el snapshot es igual, con `importRows` incluido.
13. **Atomicidad:**
    - una decisión inválida en el lote: no se guarda nada;
    - una falla del adapter: el snapshot no cambia.
    - **Nada en claro:** ni el `SOURCE_ID` ni la clave aparecen en la base cruda.
14. `deleteTransaction` de un movimiento importado borra su marca, y la fila vuelve a pendientes. Con el ingreso de rendimientos vuelven todas.
15. **Compatibilidad con la v4:** una bóveda v4 con claves desconocidas carga, migra a la v5 y las conserva. Una bóveda nueva siembra la v5.

**`backup.test.ts` (compartido con F8):**

16. La ida y vuelta del backup incluye `importRows`. Un payload v4 sin `importRows` se restaura con `importRows: []`. Un payload v5 sin `importRows` da `CorruptBackupError`. El test de F8a que compara los campos del snapshot con `BACKUP_COLLECTIONS` sigue pasando.

**`error-messages.test.ts`:**

17. Cada error de importación tiene su propio mensaje, sin datos.

---

## 8. Verificación

1. **Implementer:** `typecheck`, `lint`, `test` y `build` en verde. Sin `any`, sin `style={{}}`, sin dependencias nuevas y con la CSP igual.
2. **Líder:**
   - revisión del diff, con foco en el parser (falla cerrada), en el invariante de la v5 y en que nada que se ejecute al renderizar pueda lanzar;
   - en el navegador, con `preview` a 375×812 y el CSV inventado:
     - el resumen y los pendientes;
     - una coincidencia;
     - guardar un lote parcial y volver a abrir el archivo;
     - borrar un movimiento importado;
     - que la consola no muestre errores ni violaciones de CSP.
3. **Usuario, en el iPhone** (con datos de prueba y un reporte real):
   1. **Llevá el reporte a Archivos** (V3) y anotá cómo lo hiciste: es el paso que más puede trabar.
   2. Más → Importar de Mercado Pago → elegí el archivo. *Si aparece gris y no se puede elegir,* anotalo: se saca el filtro `accept`.
   3. El resumen coincide con lo que ves en Actividad.
   4. Una operación de cerca de la medianoche aparece en el día correcto (V1).
   5. Las compras anuladas no aparecen, y los rendimientos aparecen agrupados (V2).
   6. Un gasto que ya habías cargado a mano aparece sugerido con "¿Es este?".
   7. Resolvé algunas filas, tocá Guardar, andá a la app de Mercado Pago más de 1 minuto y volvé: la billetera está bloqueada. Desbloqueá, volvé a abrir el mismo archivo: aparece **solo lo que faltaba**.
   8. Borrá desde la lista un movimiento importado y volvé a abrir el archivo: esa fila vuelve a aparecer.
   9. **Borrá el CSV de Archivos** al terminar.

---

## 9. Riesgos

1. **Sin descripción, conciliar lleva trabajo:** cada fila pendiente necesita que recuerdes qué fue. La hora, la pista y las coincidencias ayudan, pero no lo resuelven. Si aparece un export con descripción (V4), un segundo parser puede proponer categorías.
2. **El auto-bloqueo durante la conciliación:** lo mitigan los lotes parciales y el reabrir sin repetir (§3).
3. **El formato puede cambiar:** Mercado Pago puede cambiar el reporte sin aviso. El encabezado exacto lo detecta, y el archivo se rechaza entero, sin importar nada a medias. Se actualiza el parser con un archivo nuevo.
4. **Inferencias sin confirmar:** el offset (V1) y los rendimientos (V2) se basan en una muestra. Por eso se verifican antes de implementar, y los rendimientos siempre los confirmás vos.
5. **Un vínculo equivocado** ("Ya lo cargué" con el movimiento que no era): se deshace borrando el movimiento, y la fila vuelve a pendientes. El movimiento manual se pierde, y hay que volver a cargarlo. Es el costo de no tener edición de movimientos.
6. **El CSV en claro en el teléfono:** depende de que lo borres (§5).
7. **Cambio de versión:** `DATA_VERSION` 5 sigue la regla de F4a y F4b (invariante del §4), con el fixture de la v4 que exige F8. Si el orden con F4c se invierte, se intercambian los números (§4).
