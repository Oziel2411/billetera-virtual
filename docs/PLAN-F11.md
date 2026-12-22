# Plan de implementación — F11 (Avisos de vencimiento y créditos)

> Producto: el usuario pidió dos cosas juntas. Por un lado, avisos dentro de la app cuando faltan pocos días para un vencimiento. Por otro, cito: "añadí la opcion de créditos, suelo comprar con mercado credito y las fechas a veces no están muy claras".
> Base técnica:
> - `docs/PLAN-F4.md`, `docs/PLAN-F4b.md` y `docs/PLAN-F4c.md`: resúmenes derivados, cuotas con tarjeta y pagos de resumen (`CardPayment`);
> - `docs/PLAN-R4.md`: las correcciones de fechas por resumen y el pago mínimo;
> - `docs/PLAN-F5.md`: las reglas recurrentes y "Para confirmar";
> - `docs/PLAN-F9.md`: el import de Mercado Pago, con "Ya lo cargué" y las marcas `importRows`;
> - `docs/PLAN-F10.md`: Presupuestos, que cuenta exactamente lo mismo que el Resumen en vista *flujo*;
> - `docs/PLAN-F8.md` y `docs/PLAN-F8b.md`: el backup por versión y el modo consulta.
>
> Alcance:
> - **Avisos de vencimiento:** una lista "Próximos vencimientos" (resúmenes de tarjeta, cuotas de créditos y recurrentes) y un aviso arriba de Cargar cuando algo vence pronto o ya venció;
> - **Créditos:** registrar una compra en cuotas sin tarjeta (Mercado Crédito u otro), con el cronograma de cuotas a la vista, cada fecha y monto corregibles, y marcar cada cuota como pagada.
>
> Si se aprueba tal como está, la fase arranca con **el formato nuevo del CSV de MP (D17)**, en un commit propio, y sigue con **F11a** (avisos, sin cambio de datos) y **F11b** (créditos, `dataVersion` 11). Ver §9.
>
> **Fuera de alcance:** ver §8.
>
> Estado al 21/12/2026:
> - **Base:** `main` en `984c76f` (F0 a F10, R1 a R4 y la pantalla de Tarjetas), con `DATA_VERSION` 10.
> - **Decisiones:** las 17, **aprobadas por el usuario** el 22/12 ("Sí, las apruebo"), tal como están (§1).
> - **Implementado** en la rama `claude/f11-vencimientos-creditos-2d8f25`: D17, B1, B2 y B3 (F11a, los avisos, la hizo otra sesión). Los desvíos están en el §10.
> - **Verificaciones:** contestadas el 21/12 V1 y V3 a V8. El 22/12 se contestaron V9 y V10 (la compra con Mercado Crédito aparece en el CSV como una entrada `consumer_credits`, y son compras del usuario), V2 en parte, y se abrió V11 (§0). Con las respuestas cambiaron D1, D3, D4, D6, D9, D10, D12, D13, D14 y D15, y se sumó D17 (ver los "Cambios" al final del §0).

---

## 0. Lo que ya existe y lo que falta saber

### Lo que el código ya resuelve (no hace falta decidirlo)
- **Las cuentas no tienen saldo.** Una cuenta es solo de dónde salió un movimiento (`src/domain/account.ts`). "Desde qué cuenta pagaste una cuota" es entonces la cuenta del movimiento que se crea, y nada más.
- **Pagos de tarjeta:** un `CardPayment` es un registro aparte, no un movimiento. La compra con tarjeta cuenta una vez, cuota por cuota en el mes de su resumen, y el pago nunca cuenta.
- **El estado de un resumen** (Próximo, En curso, A pagar, Vencido, Pagado, Sin cargos) se calcula en `src/ui/card-overview.ts` con `statementBalance` y `dueOf` (`src/domain/statement.ts`). Nada se guarda.
- **Recurrentes:** lo vencido se calcula (`dueOccurrences`, solo fechas ≤ hoy) y se muestra en "Para confirmar" (`RecurringDue.tsx`). La próxima fecha, aunque sea futura, sale de `nextOccurrenceDate`.
- **El Resumen y Presupuestos** cuentan lo mismo (`monthSummary(…, 'flow')`), y un test de F10 lo exige.
- **Preferencias sin subir la versión:** `settings.lastBackupOn` es opcional y una app anterior la conserva sin entenderla (`VaultSettings`, `src/app/vault-store.ts`). Es el precedente para guardar los días de anticipación (D11).
- **El reporte de Mercado Pago (F9)** es de *dinero en cuenta*: trae salidas y entradas de plata, sin descripción ni comercio. Una compra con Mercado Crédito **no mueve plata de la cuenta al comprar**, así que es muy probable que no aparezca (V1). El pago de una cuota con saldo de Mercado Pago, en cambio, muy probablemente aparece como una salida (V2).

### Verificaciones para vos (contestadas el 21/12)
Lo que no salió de tus respuestas sigue **sin verificar**: la búsqueda solo dio información de otros países y notas periodísticas. Por eso el diseño deja corregir a mano la fecha y el monto de cada cuota (D3).

| # | Pregunta | Respuesta | Qué decide |
|---|---|---|---|
| V1 | En el reporte CSV de Mercado Pago (el de F9), ¿aparece **la compra** hecha con Mercado Crédito? | **Sí** | El import tiene que sugerir "Ignorar" para esa fila, o se contaría dos veces (D9) |
| V2 | ¿Y aparece **el pago de una cuota**? Si aparece, ¿qué dice la columna `PAYMENT_METHOD_TYPE` en esa fila? (solo esa palabra) | **Parcial (22/12, un CSV real):** todas las salidas dicen `available_money`. Si el pago de una cuota aparece, no se distingue por esa columna: se ve igual que una transferencia | Si se puede reconocer, una mejora futura propone "Es una cuota" sola (§8). Mientras tanto alcanza con "Ya lo cargué" (D9) |
| V3 | En la sección Créditos de la app de MP, ¿**todas tus cuotas vencen el mismo día del mes**, o cada compra tiene su día? | "90% que vencen el mismo día" | Las cuotas siguientes se proponen el mismo día de cada mes (D3) |
| V4 | Para una compra de hoy, ¿en qué fecha vence **la primera cuota**? | "Se ajusta en cada mes"; además, "la fecha en la que se paga se ingresa a la hora de cargar la compra, no siempre tienen una fecha fija" | La fecha de la primera cuota es un **dato obligatorio** al crear el crédito, sin valor por defecto calculado (D3). Cada cuota se puede corregir |
| V5 | ¿Las cuotas son **todas del mismo monto**? | **Sí** | Se carga el monto de la cuota; el total es una opción (D3) |
| V6 | Si **adelantás** cuotas o cancelás todo, ¿MP te descuenta intereses? | "Sí, descuenta en algunas, no siempre" | El monto pagado puede ser menor que la suma de las cuotas (D6, sin cambios) |
| V7 | Si pagás **tarde**, ¿MP suma un recargo o punitorio a la cuota? | "No, directamente te saca la plata de la cuenta" | MP **debita solo** al vencer: no hay recargo, y una cuota vencida se propone como pagada, para confirmar (D6, D12 y D13) |
| V8 | ¿Qué versión de iOS tiene tu iPhone? | iOS 26.6.1, con la 27.2.1 pendiente | La Badging API está disponible (llegó con iOS 16.4), pero D14 no cambia |
| V9 | En el CSV, la fila de la compra con Mercado Crédito: ¿qué dice en `PAYMENT_METHOD_TYPE` y en `SUB_UNIT`? ¿Es una salida o una entrada? | **Contestada (22/12, un CSV real del formato nuevo):** la compra aparece como una **entrada** (monto positivo) con `PAYMENT_METHOD_TYPE=digital_currency` y `PAYMENT_METHOD=consumer_credits`, con `BUSINESS_UNIT` y `SUB_UNIT` vacíos, sin otra fila con su `SOURCE_ID` y sin una salida que la compense. Hay 3 casos en un solo archivo | La fila se reconoce por `consumer_credits`, no por el monto, y nunca se propone como ingreso (D9). Con 3 casos es una marca fuerte para **sugerir**, no para guardar sola |
| V10 | ¿Qué son esas entradas con `consumer_credits`? ¿Compras tuyas, plata de un préstamo o cobros de otra persona? | **Contestada (22/12): compras tuyas** con Mercado Crédito, chicas y del día a día (una recarga, una entrada, una salida) | D9: "Cargar como crédito" desde el import. D1 no tiene que cubrir préstamos en F11. Y cargar un crédito de 1 cuota tiene que ser rápido (D1, D3 y D10) |
| V11 | **Nueva (22/12).** El monto de esa fila del CSV, ¿es el precio de contado (sin intereses) o el total que vas a pagar? Mirá una compra en cuotas con interés y compará con lo que dice MP | Sin contestar | Qué campo se completa con el monto de la fila (D9). Mientras tanto va como precio de contado y queda editable |

### Cambios del 21/12, con las respuestas
- **D3:** la fecha de la primera cuota se **ingresa siempre** al cargar el crédito (campo obligatorio y vacío), y no se deduce de la fecha de compra. Se carga el monto de la cuota, porque son todas iguales.
- **D6:** sin "Recargo", porque MP debita solo. Queda "Ahorraste $ X" para cuando adelantás.
- **D9:** la fila de la compra en el CSV se reconoce y se sugiere **Ignorar**.
- **D12 y D13:** una cuota de crédito vencida no aparece como "Vencida", sino como **"Para confirmar: ¿se debitó?"**, propuesta como pagada desde la cuenta Mercado Pago (D4) el día del vencimiento. Nunca se marca sola.
- **D14:** con iOS 26 la Badging API está, pero la recomendación no cambia.

### Cambios del 22/12 (comentarios del usuario y un CSV real)
- **D1 y D4:** sale la "cuenta de débito" ("generalmente se paga con el dinero de MP"). La cuota se propone pagada desde la cuenta **Mercado Pago**, como el import de F9, y al confirmar se puede cambiar.
- **D6:** la casilla **"Me cobraron menos"** reemplaza al monto libre.
- **D9:** la compra no se reconoce como una salida: las filas de Mercado Crédito del CSV real son entradas, y no se sabe qué son (V10). Queda abierto, con lo que cambia en cada caso.
- **D17 (nueva):** el import acepta el formato nuevo del CSV de MP (`settlement_v2`, 15 columnas).

### Cambios del 22/12, segunda tanda (V9 y V10 contestadas)
- **D9:** la compra con Mercado Crédito es una **entrada** con `consumer_credits`. Se reconoce por esa marca, nunca se propone como ingreso, y se carga como crédito desde el import con la fecha y el monto ya puestos. Si el crédito ya existe, se vincula.
- **D1, D3 y D10:** son compras chicas del día a día, así que un crédito de **1 cuota** pide solo monto, categoría y fecha de la primera cuota. Además se puede cargar desde **Cargar**, eligiendo Mercado Crédito en "Pagado con".
- **D15:** `importRows` suma la decisión `credit`, con `creditId`.
- **V11 (nueva):** si el monto de esa fila es el precio de contado o el total.

---

## 1. Decisiones (para aprobar)

Cada una trae una propuesta, alternativas y el porqué. Lo que se ve está pensado para el iPhone, a 375px (y sin desborde a 320px).

### Créditos

| # | Tema | Propuesta | Alternativas | Por qué |
|---|---|---|---|---|
| D1 | Qué es un crédito (cambió el 22/12) | **Una compra financiada, de cualquier proveedor**, con:<br>- el proveedor, texto libre con sugerencia ("Mercado Crédito" por defecto);<br>- qué compraste (descripción) y la categoría del gasto;<br>- la moneda (pesos por defecto);<br>- la fecha de la compra;<br>- el **cronograma**: una lista de cuotas, cada una con su fecha de vencimiento y su monto (D3);<br>- opcional, el **precio de contado**, para mostrar el costo financiero (D7).<br>Frecuencia: **mensual**, de 1 a 72 cuotas (como `MAX_INSTALLMENTS`).<br>**Lo obligatorio es poco** (V10: compras chicas): monto, categoría, cuotas y fecha de la primera cuota. El proveedor arranca en "Mercado Crédito", la moneda en pesos, la fecha de compra en hoy, y la descripción y el precio de contado son opcionales. Sin descripción, el crédito se muestra con el nombre de la categoría | (b) Solo Mercado Crédito, con sus reglas fijas. (c) También préstamos de dinero en efectivo | (b) ata la app a reglas de MP que no conocemos bien (§0) y que cambian. Con el proveedor como texto, sirve igual para cuotas sin tarjeta de otras billeteras. (c) es otra cosa: en un préstamo de plata, la cuota no es un gasto (el gasto fue lo que compraste con esa plata), y contarla duplicaría. Igual se puede seguir un préstamo con "Marcar sin movimiento" (D5), pero no es el caso que se diseña. **Si V10 resulta (b)** (las entradas de Mercado Crédito son préstamos en efectivo), (c) pasa a ser un caso real, y D1 suma un tipo "Préstamo" en una fase aparte: la entrada no es un ingreso, la cuota no es un gasto, y solo el interés (lo devuelto menos lo recibido) podría contarse como gasto (§8) |
| D2 | **Cuándo cuenta el gasto (la más importante)** | **Cuota por cuota, cuando la pagás.** La compra en sí **no crea ningún movimiento**. Cada cuota pagada crea un **gasto común** con cuenta, de la categoría del crédito y por el monto que pagaste. Ese movimiento lleva la marca del crédito (D4).<br>Así el Resumen, el Historial, las estadísticas y Presupuestos **no cambian**: ven un gasto más, y nada se cuenta dos veces | (b) Como la tarjeta: la compra es un movimiento con fuente "crédito" y sus cuotas se reparten en el mes de cada vencimiento, con un pago aparte que no cuenta (como `CardPayment`). (c) Todo el gasto en el día de la compra | (a) no toca `summary.ts`, `queries.ts`, `charges.ts`, `budget.ts` ni `stats.ts`: el test de F10 "Presupuestos = Resumen en flujo" sigue valiendo por construcción. El interés queda adentro del monto pagado, sin cuentas aparte. Y el pago con saldo de MP que trae el CSV se concilia con "Ya lo cargué" (D9).<br>(b) es lo más parecido a la tarjeta, pero obliga a enseñarles a `monthView`, `chargesOf`, el Historial y las estadísticas un tipo de fuente nuevo, y deja abierto si el gasto es el precio o la suma de cuotas. Además, el pago con saldo de MP del CSV habría que ignorarlo siempre, o se contaría dos veces.<br>(c) se come el presupuesto de un mes con una compra que pagás en doce.<br>**El costo de (a):**<br>- en la vista *consumo* del Resumen, la compra aparece repartida en los meses de pago, no entera en el mes en que compraste;<br>- una cuota vencida y sin pagar todavía no cuenta en ningún mes;<br>- Presupuestos no muestra lo comprometido en cuotas futuras. Créditos lo muestra ("Te quedan $ X en N cuotas", §4), y sumarlo a Presupuestos queda para después (§8) |
| D3 | El cronograma (cambió el 21/12 y el 22/12) | **Con 1 cuota** (el caso más común, V10), se carga **el monto y la fecha de vencimiento**, y nada más: no hay cronograma que mostrar. **Con más de 1**, se carga **cantidad de cuotas, monto de cada cuota y la fecha de vencimiento de la primera**, tal como la muestra MP. **La fecha de la primera cuota es obligatoria y arranca vacía:** no se calcula desde la fecha de compra (V4: "no siempre tienen una fecha fija").<br>La app propone las siguientes **el mismo día de cada mes** que la primera (V3: "90 % vencen el mismo día"; el 31 se ajusta al largo del mes, con `dateIn`), y antes de guardar muestra la lista completa. Después **cada cuota se puede corregir**, fecha y monto, mientras no esté pagada.<br>Las cuotas son todas iguales (V5): se carga el monto de la cuota. Un interruptor deja cargar el total en su lugar, y entonces se reparte con el resto en la primera, como `installmentAmounts` | (b) Calcular la primera cuota desde la fecha de compra, con una regla fija. (c) Solo cantidad y total, con fechas calculadas sin poder corregirlas | El problema del usuario son las fechas que no le quedan claras, y V4 confirma que MP no sigue una regla fija. Si la app inventa la primera fecha, empeora el problema: **la fuente de verdad es lo que dice MP**, y el campo vacío obliga a copiarlo. Las siguientes sí se pueden proponer, porque casi siempre caen el mismo día. Corregir una cuota cuesta poco porque cada cuota es un elemento del registro, sin reglas de cierre como la tarjeta |
| D4 | Cómo se marca una cuota pagada (cambió el 22/12) | Botón **Pagar** en la cuota. Abre un formulario corto con:<br>- la **fecha** del pago (el vencimiento si ya pasó, que es cuando MP debita; si no, hoy);<br>- la **cuenta**, que **no se pregunta al crear el crédito**. Se propone en este orden:<br>&nbsp;&nbsp;1. la que usaste la última vez en ese crédito (`lastAccountId`), si sigue activa y es de su moneda;<br>&nbsp;&nbsp;2. la cuenta **Mercado Pago** de las cuentas por defecto (la misma que usa el import de F9: `MP_ACCOUNT_ID`, por id, así que renombrarla no la pierde), si está activa y es de la moneda;<br>&nbsp;&nbsp;3. la primera cuenta activa de la moneda, en el orden de siempre (`orderAccounts`);<br>&nbsp;&nbsp;4. si no hay ninguna: "Necesitás una cuenta en pesos para registrar el pago", y **Confirmar** queda deshabilitado ("Marcar sin movimiento" sigue andando).<br>Se ve como "desde Mercado Pago · Cambiar": **Cambiar** abre el `<select>`;<br>- el **monto**: el de la cuota, salvo con "Me cobraron menos" (D6).<br>Para una cuota vencida, el mismo formulario se abre desde "¿Se debitó?" (D12).<br>Guardar crea el gasto y marca la cuota, **en una sola escritura** (todo o nada).<br>El movimiento guarda `creditId` y el número de cuota, como `recurringRuleId` en F5, y su nota es "Cuota 3 de 12 · {descripción}". Se ve y se edita en el Historial como cualquier otro | (b) Un registro aparte, sin movimiento, como `CardPayment`. (c) Que la cuota pagada sea solo una marca, y el gasto lo cargues vos. (d) Preguntar la cuenta de débito al crear el crédito | (b) es la alternativa (b) de D2. (c) es fácil de olvidar: marcás la cuota y el gasto nunca aparece en el Resumen. Con (a), pagar es un solo paso y no hay forma de que el gasto y la marca queden desparejos. (d) se descartó el 22/12: el usuario no lo entendía y casi siempre paga con el dinero de MP. Proponer Mercado Pago, como el import, acierta casi siempre y se cambia con un toque |
| D5 | Otras formas de marcar | El mismo formulario ofrece dos salidas más:<br>- **"Ya está cargado"**: vincula la cuota a un gasto que ya existe (por ejemplo, importado del CSV). Sugiere los gastos de la misma moneda, con monto igual al de la cuota y a ±3 días del vencimiento (`SIMILAR_DAYS`), que no estén vinculados a otra cuota. Nunca vincula solo;<br>- **"Marcar sin movimiento"**: la cuota queda pagada y no se crea nada. Para préstamos de dinero (D1) o cuotas pagadas antes de usar la app | Solo "Pagar" | Importar primero y marcar después es el orden más común con el CSV de F9 (D9). Sin "Ya está cargado" la cuota se contaría dos veces. La sugerencia sigue la regla de F9: dos gastos iguales en días seguidos son comunes, así que confirmás vos |
| D6 | Adelantos, cancelación y débito al vencer (cambió el 21/12 y el 22/12) | - **Adelantar:** cualquier cuota sin pagar se puede pagar, no solo la más vieja. El gasto cuenta en la fecha en que pagás (D8).<br>- **Cancelar todo:** "Pagar varias" elige un grupo de cuotas y crea **un solo gasto** por el monto que pagaste, que puede ser **menor** que la suma si MP descuenta intereses (V6: "en algunas, no siempre"). Las cuotas quedan vinculadas al mismo movimiento, y la pantalla dice "Ahorraste $ X por adelantar".<br>- **Al vencer:** MP debita solo de la cuenta (V7), así que no hay "atraso" ni recargo. Una cuota con vencimiento ≤ hoy y sin pagar pasa a **"¿Se debitó?"** (D12): un toque abre el pago ya completo (fecha del vencimiento, la cuenta de D4, monto de la cuota) y **Confirmar** lo guarda. Nunca se guarda solo, porque el débito puede fallar (por ejemplo, sin saldo) y la app no lo sabe.<br>- **"Me cobraron menos" (cambió el 22/12):** el monto **no** es un campo libre. Sin tildar la casilla, se usa lo anotado (la cuota, o la suma del grupo). Al tildarla aparece "Monto cobrado", que tiene que ser **mayor que $ 0 y menor que lo anotado**; si no, "Tiene que ser menor que $ 58.000" y no se guarda. Debajo se ve "Ahorraste $ X". Sirve para el descuento por adelantar (V6) y para cualquier cobro menor.<br>- **Una cuota que salió más cara** no va por la casilla: antes de pagar, se usa **Corregir** en la cuota (D3), y después se paga lo corregido. Si ya estaba pagada, **Deshacer el pago**, Corregir y volver a pagar; o, más corto, editar el monto del gasto en el Historial (la cuota sigue pagada y la pantalla muestra lo pagado, sin nombre de "recargo").<br>- **Deshacer:** borrar el movimiento en el Historial devuelve la cuota (o el grupo) a sin pagar, en la misma escritura, como con las marcas de F9. Desde la cuota, **Deshacer el pago** hace lo mismo. Con "Marcar sin movimiento", solo quita la marca | (b) El monto pagado igual al de la cuota, siempre. (c) Cancelar todo crea un gasto por cuota. (d) Al vencer, marcar la cuota pagada sola, sin confirmar. (e) Un campo de monto libre, que acepte más o menos | El gasto tiene que ser lo que de verdad salió de tu bolsillo: con (b), un descuento por adelantar inflaría el Resumen. (c) obliga a repartir un descuento entre cuotas a mano, y el CSV de MP trae una sola salida, que no se podría conciliar. (d) escribiría al abrir la app, cosa que la app nunca hace (F5, decisión 2), y daría por pagada una cuota cuyo débito pudo fallar. Proponerla completa deja la confirmación en un toque. (e) era la versión del 21/12: el usuario pidió la casilla, que deja el caso común (cobraron lo anotado) sin tocar nada y evita escribir un monto mayor por error |
| D7 | Interés o costo financiero | **Solo informativo**, si cargaste el precio de contado: "Costo financiero: $ 40.000 (16,6 % sobre el precio de contado)". Se calcula con centavos enteros, el % con división común. El gasto es lo que pagás, con el interés adentro, en la categoría de la compra | (b) Separar el interés en otra categoría ("Intereses"), con un gasto aparte por cuota. (c) Calcular el CFT o la TNA | (b) duplica los movimientos y obliga a repartir cada cuota. Ver el costo como un número alcanza para decidir si conviene. (c) necesita el plazo exacto y la fórmula del banco: es otro tema |
| D8 | En qué fecha cuenta una cuota pagada | **La fecha en que la pagaste** (la del movimiento). Con el débito automático (V7), casi siempre es el día del vencimiento, que es lo que propone "¿Se debitó?". Si adelantás la cuota de enero el 28 de diciembre, cuenta en diciembre | (b) La fecha de vencimiento de la cuota, aunque la pagues antes o después | Es un movimiento con cuenta, y en la app esos cuentan en su fecha. Así coincide con la salida del CSV de MP, que es lo que permite conciliar (D9). Con (b), el CSV mostraría una salida el 28/12 y la app un gasto el 10/01: "Ya lo cargué" no lo encontraría. Igual, la fecha se puede cambiar en el formulario y en el Historial |
| D9 | El import de Mercado Pago (F9) (cambió el 21/12 y dos veces el 22/12) | **La compra se reconoce por `consumer_credits` y se carga como crédito desde el import.**<br>**La fila de la compra** (V9 y V10: una entrada con `PAYMENT_METHOD=consumer_credits`, sin salida que la compense):<br>- **nunca se propone como ingreso**: el `<select>` de categoría no aparece en esa fila;<br>- la pista dice "Compra con Mercado Crédito: las cuotas se cuentan cuando las pagás";<br>- **si ya hay un crédito** con fecha de compra a ±1 día y el monto de la fila como precio de contado o como total, se nombra ("Parece «Recarga»") y se recomienda **Ya está cargado como crédito**;<br>- si no, se recomienda **Cargar como crédito**: abre adentro de la fila el formulario corto de crédito (D3) con la **fecha de compra** y el **monto** de la fila ya puestos, el monto como **precio de contado y editable** (V11 sin contestar), y "Mercado Crédito" como proveedor. **Faltan** la categoría (de gasto), las cuotas y la fecha de la primera cuota. Con 1 cuota, el total arranca igual al monto de la fila. **Guardar** crea el crédito y la marca de la fila en una sola escritura, y la fila sale de pendientes;<br>- **Ignorar** sigue disponible.<br>Nada de esto se guarda solo: `consumer_credits` aparece en 3 casos de un solo archivo, alcanza para sugerir y no para decidir.<br>**En el formato viejo** (12 columnas, sin `PAYMENT_METHOD`) la única pista posible es una entrada con `PAYMENT_METHOD_TYPE=digital_currency`, y no hay ningún ejemplo. Ahí se muestra "¿Es una compra con Mercado Crédito?" y se suma **Cargar como crédito** a las opciones, pero **no** se saca el ingreso ni se recomienda nada.<br>**Al crear un crédito a mano,** si ya hay un gasto con el total o el precio de contado a ±1 día de la compra, avisa: "Ya tenés un gasto de $ X del 15/12. Si es esta compra, borralo: si no, se cuenta dos veces". No lo borra solo.<br>**La cuota (V2):** las salidas dicen todas `available_money`, así que el pago de una cuota no se reconoce por columnas. Los dos órdenes funcionan sin contar doble:<br>- **confirmás la cuota en Créditos y después importás:** la salida del CSV se sugiere como "Ya lo cargué" con el gasto de la cuota (mismo monto, ±1 día);<br>- **importás primero:** cargás la salida con su categoría y después, en Créditos, usás "Ya está cargado" (D5).<br>La pantalla de Créditos lo explica en una línea | (b) Solo una pista y **Ignorar**: el crédito se carga aparte, en Tarjetas. (c) Guardar el crédito sola con una categoría genérica y 1 cuota. (d) Una decisión "Es una cuota" para la salida del pago. (e) Seguir reconociendo la compra por el monto de una salida (la versión del 21/12) | (b) obliga a cargar de cero algo que la fila ya trae (fecha y monto), y una compra chica no lo vale: es justo donde se cae la carga. Completar ahí solo lo que falta (categoría, cuotas y primera fecha) son tres toques. (c) es lo que descartó la decisión 1 de F9: llena la app de cosas sin clasificar, y la fecha de la primera cuota no se puede inventar (D3). (d) con V2 no se puede: la cuota sale igual que una transferencia. (e) quedó descartada por el CSV real: la compra no es una salida |
| D10 | Dónde vive Créditos (cambió el 22/12) | **Se administra en la pestaña Tarjetas, debajo de las tarjetas**, con el título "Créditos" y un botón **Nuevo crédito**. El encabezado de la pantalla pasa a **"Tarjetas y créditos"**, y la pestaña del menú sigue diciendo "Tarjetas".<br>**Se carga desde tres lugares,** porque las compras son chicas y del día a día (V10):<br>1. **Cargar:** en "Pagado con", una opción más, **Mercado Crédito**, al final de las tarjetas. Con esa opción, el formulario de siempre (monto, categoría, nota, fecha) suma solo dos cosas: **cuotas** (1 por defecto) y **fecha de la primera cuota** (obligatoria, vacía). Guardar crea un **crédito**, no un gasto, y el mensaje dice "Guardado como crédito: 1 cuota de $ X, vence el 10/01";<br>2. **el import** (D9), con la fila ya completa;<br>3. **Nuevo crédito** en Tarjetas, con todos los campos (D3) | (b) Solo en Tarjetas. (c) Un módulo que se abre desde Cargar, como Recurrentes, Objetivos y Presupuestos. (d) Una pestaña nueva | Tarjetas ya es "lo que debés y cuándo vence": es donde se paga. Pero una recarga de celular se carga en el momento, desde Cargar: si ahí no está la opción, se carga como gasto común, y al confirmar la cuota se cuenta **dos veces**. Por eso (b) no alcanza. La opción en "Pagado con" no agrega pantallas: reusa el formulario y solo pide lo que hace falta para el aviso. (c) pone un cuarto botón en `.home-extras`, que a 320px ya está en dos filas. (d) no entra (decisión 8 de F9). Tarjetas ya está en el modo consulta, así que Créditos queda ahí de solo lectura sin trabajo extra (D16) |

### Avisos de vencimiento

| # | Tema | Propuesta | Alternativas | Por qué |
|---|---|---|---|---|
| D11 | Qué vence y con cuánta anticipación | Tres tipos:<br>1. **Resumen de tarjeta**: un resumen ya cerrado, con saldo, cuyo vencimiento cae dentro de la ventana o ya pasó. Monto: el saldo de cada moneda, y el pago mínimo si se conoce (R4b);<br>2. **Cuota de un crédito** sin pagar;<br>3. **Recurrente**: la próxima fecha de una regla no pausada (`nextOccurrenceDate`).<br>La ventana es **5 días por defecto**, y en Ajustes se elige entre 3, 5, 7 y 10. Se guarda en `settings.dueNoticeDays`, opcional, sin subir la versión, como `lastBackupOn` | (b) Fija, sin configurar. (c) Por tipo (tarjetas 7, recurrentes 2…) | El vencimiento de la tarjeta suele estar entre 5 y 10 días después del cierre: con 5 días, el aviso aparece cuando el resumen ya está disponible. Una sola opción es fácil de entender. (c) suma tres ajustes que casi nadie toca |
| D12 | Cómo se ve lo vencido (cambió el 21/12) | Cada vencimiento tiene uno de cinco estados, por la fecha de Buenos Aires:<br>- **Vencido** (rojo, "venció hace 2 días"): solo resúmenes de tarjeta, que se pagan a mano;<br>- **¿Se debitó?** (ámbar): una cuota de crédito con vencimiento ≤ hoy y sin pagar. MP la debita sola (V7), así que no se muestra como deuda atrasada sino como algo **para confirmar**, con el botón **Confirmar** (D6);<br>- **Vence hoy** (ámbar);<br>- **Pronto** (ámbar, "vence en 3 días", dentro de la ventana);<br>- **Más adelante** (neutro, solo en la lista completa).<br>Siempre con texto y un ícono, nunca solo el color. Una cuota o un resumen pagado no aparece. Un recurrente vencido **no** aparece acá: sigue en "Para confirmar", que es donde se resuelve | (b) Sin colores, como el Resumen. (c) La cuota vencida, en rojo como "Vencida" | Igual que en F10 (D8): un vencimiento no es una opinión, es una fecha que se pasa o no. Con el débito automático, (c) alarmaría todos los meses por algo que casi seguro ya se pagó: lo que falta es anotarlo. Recurrentes ya tiene su lugar para lo vencido; repetirlo en dos avisos sería ruido |
| D13 | Dónde se muestra | **Dos lugares, dentro de la app:**<br>1. **Un aviso arriba de Cargar**, solo si hay algo vencido, para confirmar o dentro de la ventana: "Vencimientos: 1 vencido, 1 cuota para confirmar y 2 en los próximos 5 días", con **Ver**. Va **antes** que el de Presupuestos y se oculta con `staged`, como los otros;<br>2. **La lista "Próximos vencimientos"**, que se abre con **Ver**, arriba de todo en Tarjetas y créditos: los vencidos primero y después por fecha, de hoy a 30 días. Tocar uno lleva a su tarjeta, a su crédito o a Recurrentes | (b) Solo la lista. (c) Un módulo nuevo desde Cargar | Un aviso que hay que ir a buscar no avisa. Pero arriba de Cargar ya pueden aparecer "Para confirmar" y Presupuestos, así que el aviso es **una sola línea**, sin detalle: el detalle está en la lista. Tarjetas y créditos ya es la pantalla de lo que debés |
| D14 | Fuera de la app (Badging API y notificaciones) | **Nada en F11.** Sin servidor, ninguna PWA puede avisar con la app cerrada. Lo que ofrece el iPhone:<br>- **Badging API** (`navigator.setAppBadge`): el número rojo sobre el ícono. En iOS es solo para apps agregadas a la pantalla de inicio y, según la documentación de WebKit, desde iOS 16.4 y **con el permiso de notificaciones dado**. Con iOS 26.6.1 (V8) está disponible, así que la limitación no es la versión: el número **solo se actualiza mientras la app está abierta**. Si al cerrar había 2 vencimientos, el ícono sigue diciendo 2 aunque pasen los días o MP debite la cuota. *Lo del permiso y la actualización, a verificar en tu iPhone.*<br>- **Notificaciones locales**: en iOS, una web app solo puede mostrar notificaciones que lleguen por Web Push, desde un servidor. Mostrar una al abrir la app no aporta: la app ya está en pantalla. *A verificar.*<br>- **Sincronización en segundo plano** (Periodic Background Sync): Safari no la tiene | (b) Badging API como opción en Ajustes, con su permiso. (c) Web Push con un servidor | (b) avisa con un número que puede estar viejo, y pide un permiso de notificaciones que nunca se usa para notificar: confunde más de lo que ayuda. Con iOS 26 (V8) estaría disponible, pero el problema del número viejo sigue: se puede sumar después si lo querés igual (§8). (c) rompe la regla de la app: local, sin servidor y sin que tus datos salgan del teléfono (`PLAN.md`) |

### Datos e import

| # | Tema | Propuesta | Alternativas | Por qué |
|---|---|---|---|---|
| D15 | Datos y versión (cambió el 22/12) | **`DATA_VERSION` 11**, con una colección nueva, **`credits`**. Las cuotas y sus marcas de pago viven **dentro** del registro del crédito (como mucho 72). El movimiento de una cuota lleva `creditId` y `creditInstallment`, opcionales. **`importRows` suma la decisión `credit`**, con `creditId` obligatorio (y sin `transactionId`), para "Cargar como crédito" y "Ya está cargado como crédito" (D9). Una app v10 la rechazaría como dato corrupto (`readOneOf`), que es otra razón para subir la versión, como en R4.<br>La versión sube porque una app v10 no conoce `credits` y no la pondría en el backup: se perdería al restaurar (la regla de F9, decisión 6). F11a **no** cambia datos | (b) Una colección aparte para los pagos de cuotas, como `cardPayments`. (c) Solo el enlace en el crédito, sin marca en el movimiento | (b) suma una colección y un invariante más sin ganar nada: los pagos de un crédito siempre se leen junto con él. Un crédito con 72 cuotas sigue siendo un registro chico. Con (c), el Historial no puede mostrar "Cuota 3 de 12 · Mercado Crédito" sin recorrer todos los créditos, y borrar un movimiento tendría que buscar en todos |
| D16 | Modo consulta (F8b) | **Créditos y la lista de vencimientos se ven en el visor, de solo lectura**, porque viven en Tarjetas, que ya está ahí con `store={null}`. Sin botones de pagar, corregir ni borrar. El aviso de Cargar no aparece: el visor no tiene Cargar. Un backup v10 abierto en consulta migra solo en memoria, con `credits: []` | (b) Ocultarlos en el visor | Mirar en la PC qué cuotas te quedan es justamente un uso del visor. Cuesta lo mismo que Tarjetas: pasar `store={null}` |
| D17 | El formato nuevo del CSV de MP (nueva, 22/12) | **Aceptar los dos formatos**, el de F9 (12 columnas) y el nuevo (`settlement_v2`, 15 columnas en otro orden: `TRANSACTION_DATE;SETTLEMENT_DATE;MONEY_RELEASE_DATE;SOURCE_ID;PAYMENT_METHOD_TYPE;TRANSACTION_TYPE;TRANSACTION_AMOUNT;FEE_AMOUNT;REAL_AMOUNT;TAXES_AMOUNT;BUSINESS_UNIT;SUB_UNIT;PAYMENT_METHOD;TRANSACTION_CURRENCY;SETTLEMENT_NET_AMOUNT`).<br>- El encabezado tiene que ser **exactamente uno de los dos**, en su orden; cualquier otro, `not-mp-report` como hoy (falla cerrada).<br>- Las columnas se leen **por nombre**, con el índice que sale del encabezado reconocido. Cada fila tiene que tener la cantidad de campos de su formato.<br>- **La clave de fila no cambia:** `SOURCE_ID\|TRANSACTION_TYPE\|TRANSACTION_DATE\|TRANSACTION_AMOUNT`, con los textos crudos. La sesión líder comparó un archivo de cada formato: las filas del viejo aparecen en el nuevo con la misma clave, así que nada se duplica ni vuelve a pendientes.<br>- `PAYMENT_METHOD` se guarda en `MpRow` como pista (`paymentMethodDetail`, hasta 80 caracteres; vacío en el formato viejo). Es lo que usa D9. `SETTLEMENT_NET_AMOUNT` se ignora, como `FEE_AMOUNT` y `REAL_AMOUNT`.<br>- **`TRANSACTION_CURRENCY` distinta de `ARS`** (incluida vacía): se rechaza **el archivo entero**, con un motivo nuevo, `unsupported-currency`, y el número de línea: "La línea 12 está en otra moneda (USD). Por ahora solo se importa el saldo en pesos."<br>- No cambia la versión de datos: `MpRow` no se guarda | (b) Solo el formato nuevo. (c) Leer cualquier encabezado que tenga las columnas que hacen falta. (d) Con otra moneda, saltear esas filas e importar el resto. (e) Con otra moneda, importarlas en una cuenta en dólares | (b) rompe a quien tenga guardado un archivo viejo, y los tests de F9 usan ese formato. (c) es el "acepto cualquier CSV" que descartó la decisión 7 de F9: un archivo con columnas de más o de menos tiene que fallar, no adivinarse. (d) importa un archivo a medias sin que se note, que es lo que la falla cerrada evita. (e) suma conciliación en dólares, que F9 dejó afuera, para un caso que todavía no apareció. **Va primero y en un commit propio**: hoy el import rechaza los archivos nuevos, así que no depende del resto de F11 y se puede publicar solo |

---

## 2. Modelo

### `Credit` (`src/domain/credit.ts`, nuevo; colección `credits`)
```ts
export const MAX_CREDIT_INSTALLMENTS = MAX_INSTALLMENTS; // 72

export type InstallmentPayment =
  | { readonly kind: 'transaction'; readonly date: LocalDate; readonly transactionId: string } // D4 y D5
  | { readonly kind: 'none'; readonly date: LocalDate };                                         // "Marcar sin movimiento"

export interface CreditInstallment {
  readonly number: number;           // 1..n, en orden
  readonly due: LocalDate;           // D3: corregible mientras no esté pagada
  readonly amountMinor: number;      // > 0 y ≤ MAX_AMOUNT_MINOR
  readonly payment?: InstallmentPayment;
}

export interface Credit {
  readonly id: string;
  readonly provider: string;         // "Mercado Crédito"; normalizado como un nombre
  readonly description: string;      // qué compraste; hasta MAX_NOTE_CODEPOINTS
  readonly categoryId: string;       // de gasto
  readonly currency: Currency;
  readonly purchaseDate: LocalDate;
  readonly cashPriceMinor?: number;  // D7
  /** Entre 1 y 72, numeradas 1..n, con vencimientos estrictamente crecientes. */
  readonly installments: readonly CreditInstallment[];
  readonly lastAccountId?: string;   // D4: la última cuenta usada; es una preferencia, no se valida que exista
}

export interface CreditInput {
  readonly provider: string;
  readonly description: string;
  readonly categoryId: string;
  readonly currency: Currency;
  readonly purchaseDate: string;
  readonly cashPriceMinor?: number;
  readonly count: number;
  readonly installmentMinor: number; // o el total, en la pantalla se elige uno de los dos
  readonly firstDue: string;         // D3: obligatoria, la que muestra MP
}
```
- **Movimiento:** `Transaction` suma dos claves opcionales, `creditId?: string` y `creditInstallment?: number` (el número de la primera cuota del grupo). `parseTransaction` las valida si están, como `recurringRuleId`.
- **`parseCredit`** valida la forma y **conserva las claves desconocidas** del crédito, de cada cuota y de cada pago, como los demás parsers. No revisa que la categoría o el movimiento existan (eso lo hace `load()`, §3).

### Reglas de negocio (puras, en `credit.ts`)
- `createCredit(id, input, categories, today)`:
  - categoría existente, de gasto y no archivada (`invalid-credit`, `archived-category`);
  - de 1 a 72 cuotas, monto de cuota entre 1 y `MAX_AMOUNT_MINOR`, y el total sin salirse de los enteros seguros (`invalid-amount`);
  - `firstDue` obligatoria y no anterior a `purchaseDate` (`invalid-credit`); `purchaseDate` hasta 10 años atrás;
  - el cronograma con `scheduleFrom(firstDue, count)`: el mismo día de cada mes, ajustado con `dateIn`.
- `editInstallment(credit, number, { due, amountMinor })`: solo una cuota sin pagar (`installment-paid`). El vencimiento tiene que quedar entre el de la anterior y el de la siguiente (`invalid-credit`).
- `editCredit(credit, { provider, description, categoryId, cashPriceMinor })`: no cambia el cronograma. Cambiar la categoría **no** cambia los gastos ya creados (se editan en el Historial).
- `payInstallments(credit, numbers, payment)`: todas sin pagar (`installment-paid`); un grupo, siempre consecutivo (D6). `payment` trae la fecha, la cuenta y, solo con "Me cobraron menos", `chargedMinor`: entero, mayor que 0 y **menor** que la suma de las cuotas del grupo (si no, `invalid-amount`). Sin `chargedMinor`, el gasto es la suma. Devuelve el crédito con las marcas y `lastAccountId` actualizado.
- `unpay(credit, transactionId)` y `unpayNone(credit, number)`: D6, "Deshacer".
- `deleteCredit`: solo si **ninguna** cuota tiene un pago con movimiento (`credit-has-payments`). Para borrar uno con pagos, primero se deshacen. Así no quedan gastos con un `creditId` que no existe.
- `assertCanDeleteCategory(…, credits = [])`: un crédito usa su categoría (`in-use`), como hizo F10. El parámetro nuevo va al final y es opcional. La cuenta **no** bloquea: `lastAccountId` es solo una preferencia, y si la cuenta ya no existe se pasa a la siguiente opción de D4.
- `defaultPaymentAccount(credit, accounts)`: el orden de D4, puro. `MP_ACCOUNT_ID` pasa al dominio (`defaults.ts`) para que lo usen el import y los créditos.
- **Códigos nuevos**, al final de la unión de `errors.ts`, con su mensaje en `error-messages.ts`:
  - `invalid-credit`: "Revisá las fechas y la cantidad de cuotas.";
  - `installment-paid`: "Esa cuota ya está pagada.";
  - `credit-has-payments`: "Primero deshacé los pagos de este crédito."

### Cálculos (puros, en `credit.ts`)
- `creditStatus(credit, today)`: cuotas pagadas y pendientes, lo que falta (suma de las pendientes), la próxima cuota y si hay vencidas.
- `financialCost(credit)`: D7. `null` sin precio de contado; puede dar negativo (sin interés y con descuento), y entonces dice "Sin costo financiero".
- `paidDifference(credit, transactionId, transactions)`: el ahorro de D6: la suma de las cuotas del grupo menos lo pagado, si es positiva; si no, `null` ("Recargo" salió el 21/12).

### Ejemplos (hoy, 21/12/2026; montos y nombres inventados)
1. **Compra normal.** El 15/12 comprás una heladera de $ 600.000 de contado en 12 cuotas de $ 58.000 con "Mercado Crédito". La primera vence el 15/01/2027. Total: $ 696.000; costo financiero: $ 96.000 (16 %). En diciembre, el Resumen y Presupuestos no cambian.
2. **Pagar.** El 14/01 pagás la cuota 1 con la cuenta "Mercado Pago": un gasto de $ 58.000, de "Hogar", el 14/01, con la nota "Cuota 1 de 12 · Heladera". Cuenta en enero, en el Resumen y en el presupuesto de Hogar.
3. **Fecha corregida.** MP dice que la cuota 3 vence el 16/03 (era 15/03, un domingo): la corregís y queda así.
4. **Importar después.** El CSV de enero trae una salida de $ 58.000 el 14/01: se sugiere "Ya lo cargué" con el gasto de la cuota 1.
5. **Importar antes.** Si cargaste esa salida en el import como "Hogar", en Créditos usás "Ya está cargado" y elegís ese gasto: no se crea nada más.
6. **Cancelación.** En junio te quedan 7 cuotas ($ 406.000) y MP te cobra $ 370.000 por cancelar: "Pagar varias", las 7, $ 370.000. Un solo gasto; "Ahorraste $ 36.000 por adelantar".
7. **Débito al vencer.** La cuota 4 vence el 15/04. Ese día aparece "¿Se debitó? · $ 58.000 desde Mercado Pago" (la cuenta de D4) arriba de Cargar y en la lista. **Confirmar** crea el gasto del 15/04. Si no confirmás, sigue ahí: no se marca sola.
8. **Deshacer.** Borrás en el Historial el gasto de la cuota 2: la cuota vuelve a "sin pagar" y reaparece en los vencimientos.

### Casos borde (con test)
1. El 31 en febrero se ajusta al 28 o al 29, y marzo vuelve al 31.
2. Un vencimiento corregido que pasa al de la siguiente cuota da `invalid-credit`.
3. Corregir, pagar dos veces o vincular a un gasto ya vinculado a otra cuota: `installment-paid`.
4. "Ya está cargado" no sugiere gastos de otra moneda, ni de ingreso, ni ya vinculados.
5. Borrar un movimiento vinculado a un grupo de 7 cuotas las desmarca a las 7.
6. Totales cerca de `MAX_AMOUNT_MINOR` × 72: `RangeError` y la pantalla muestra "No disponible".
7. Un crédito con una cuota cuyo `transactionId` no existe (un backup armado a mano): `load()` lo rechaza (§3).

---

## 3. `dataVersion` 11 (F11b)

Sigue el patrón de F10 (`PLAN-F10.md` §3):
- `DATA_VERSION = 11` en `src/app/vault-store.ts`, con la línea del comentario: "11: créditos, `credits`, y `creditId` en movimientos (F11)".
- **Invariantes en `load()`**, después de la de F10:
  - si hay `credits` con `settings.dataVersion < 11`: `CorruptDataError('credits')`;
  - si algún movimiento tiene `creditId` con `dataVersion < 11`: `CorruptDataError('transactions')`;
  - si alguna marca de `importRows` tiene `decision: 'credit'` con `dataVersion < 11`: `CorruptDataError('importRows')`; y con la 11, su `creditId` tiene que existir;
  - **los enlaces, en los dos sentidos:** cada pago `kind: 'transaction'` apunta a un movimiento que existe y que tiene ese `creditId`; y cada movimiento con `creditId` apunta a un crédito que existe y que lo tiene en alguna cuota. Si no: `CorruptDataError('credits')`.
- `VaultSnapshot.credits`, `VaultExport.credits`, `EMPTY`, el repo (`domain.parseCredit`), `exportData()` y `EMPTY_SNAPSHOT` (`src/app/use-vault.ts`).
- **Backup:**
  - `'credits'` al final de `BACKUP_COLLECTIONS` y `credits: 11` en `REQUIRED_SINCE` (`src/backup/format.ts`);
  - el caso `'credits'` en `collectionOf` (`src/app/backup.ts`), que el `switch` exhaustivo exige;
  - el **formato 2** sigue siendo el del archivo y el **formato 1** se sigue aceptando al restaurar: los dos llevan el mismo payload, así que `credits` viaja igual;
  - el restore corre `load()`, así que los invariantes de los enlaces también cubren un backup.
- **Cifrado:** un `EncryptedRepo` más. Nada propio.
- **Siembra:** no cambia (19 registros, `credits: []`).
- **Modo consulta (D16):** migra en memoria, sin escribir.

### Métodos nuevos de `VaultStore`
`createCredit(input, now)`, `editCredit(id, input)`, `editInstallment(id, number, input)`, `payInstallments(id, numbers, input, now)`, `linkInstallment(id, number, transactionId)`, `markInstallmentPaid(id, number, date)`, `unpayInstallment(id, number)` y `deleteCredit(id)`.
- Cada uno pasa por `enqueue` y `commit` y cifra fuera de la transacción, así el rechazo de solo lectura de F8b los cubre solo.
- **`payInstallments` escribe el movimiento y el crédito en un solo `commit`** (D4). `unpayInstallment` con movimiento lo borra en el mismo `commit`.
- **`deleteTransaction`** suma: si el movimiento tiene `creditId`, desmarca sus cuotas en la misma escritura, como ya hace con las marcas de `importRows`. `updateTransaction` conserva `creditId` (las claves extra del movimiento ya se conservan).
- `deleteCategory` le pasa `this.snapshot.credits` a `assertCanDeleteCategory`.
- `importBatch` no cambia: "Ya lo cargué" vincula una fila del CSV con el gasto de la cuota como con cualquier otro movimiento. "Cargar como crédito" y "Ya está cargado como crédito" (D9) **no** van por `importBatch`: se guardan en el momento, fila por fila, con `createCredit(input, now, { importKey })` y `linkImportToCredit(key, creditId)`, que escriben el crédito (si es nuevo) y la marca en un solo `commit`.
- `deleteCredit` borra en el mismo `commit` las marcas `credit` que apuntan a él: la fila vuelve a pendientes, como al borrar un movimiento importado.

---

## 4. Pantallas

### F11a: avisos (`src/domain/dues.ts`, nuevo, puro)
```ts
export type DueKind = 'card' | 'credit' | 'recurring';
export type DueState = 'overdue' | 'confirm' | 'today' | 'soon' | 'later';   // D12: 'confirm' solo para cuotas de crédito

export interface DueItem {
  readonly kind: DueKind;
  readonly id: string;               // tarjeta, crédito o regla
  readonly ref: string;              // período, número de cuota o período de la regla
  readonly date: LocalDate;
  readonly amounts: Record<Currency, number>;
  readonly minimum?: StatementMinimum;
  readonly label: string;            // "Visa Ejemplo · resumen de diciembre", "Heladera · cuota 3 de 12"
  readonly state: DueState;
  readonly days: number;             // negativo = vencido
}

export function upcomingDues(input: DuesInput, today: LocalDate, windowDays: number, horizonDays = 30): DueItem[];
export function duesBanner(items: readonly DueItem[]): { readonly overdue: number; readonly soon: number } | null;
```
- **Tarjetas:** para cada tarjeta activa, los resúmenes cerrados de los últimos 3 meses (el abierto, `statementFor(card, today)`, no) con saldo positivo en alguna moneda, por `statementBalance`. La lógica de `owes` y del estado se mueve de `src/ui/card-overview.ts` al dominio, y `card-overview.ts` la importa: la pantalla de Tarjetas no cambia de comportamiento.
- **Créditos (F11b):** cada cuota sin pagar con vencimiento ≤ hoy + 30. Si el vencimiento ya llegó (≤ hoy), el estado es `confirm` ("¿Se debitó?", D12), no `overdue`.
- **Recurrentes:** `nextOccurrenceDate` de cada regla no pausada, solo si es **posterior** a hoy (lo vencido es de "Para confirmar", D12).
- **Orden:** vencidos primero (el más viejo arriba), después por fecha y, a igual fecha, tarjetas, créditos y recurrentes.
- "Hoy" sale de `todayIn(new Date())` en la pantalla; nada lee el reloj en el dominio ni usa `new Date('YYYY-MM-DD')`. Los días se cuentan con `daysBetween`.
- `upcomingDues` corre en un `useMemo` con `try/catch`: un desborde muestra "No disponible" y el resto sigue.

**`src/ui/DuesBanner.tsx` (nuevo):** el aviso de una línea de D13, `role="status"`, con **Ver**, que abre Tarjetas en la lista. En `HomeScreen.tsx`, entre `RecurringDue` y `BudgetBanner`, oculto con `staged`.

**`src/ui/DuesList.tsx` (nuevo):** arriba de Tarjetas y créditos, la lista con cada vencimiento: el ícono del tipo, el nombre, el monto, la fecha y el estado ("Venció hace 2 días", "Vence hoy", "Vence en 3 días", "Vence el 10/01"). Sin vencimientos: "No tenés vencimientos en los próximos 30 días." Tocar un ítem baja a su tarjeta o crédito (con `id` en el elemento y `scrollIntoView`) o abre Recurrentes.

**Ajustes:** "Avisarme de los vencimientos con" 3 · 5 · 7 · 10 días antes. Un `setDueNoticeDays(days)` en `VaultStore` que reescribe `settings` como `markBackupDone` (sin subir la versión).

**Textos:** `src/ui/dues-text.ts` (nuevo, puro), con el aviso en singular y plural y el texto de cada estado.

### F11b: créditos (`src/ui/CreditsSection.tsx`, nuevo)
Debajo de las tarjetas, en la misma pantalla. A 375px, de arriba abajo:
1. El título **Créditos** y una línea: "Las compras en cuotas sin tarjeta. Cada cuota cuenta como gasto cuando la pagás."
2. **Un bloque por crédito**, los que tienen cuotas pendientes primero (por próximo vencimiento) y los terminados al final, plegados:
   - el proveedor y la descripción, la categoría y "Cuota 3 de 12 · te quedan $ 522.000";
   - la **próxima cuota**: fecha, monto y estado (D12), con el botón **Pagar**;
   - si cargaste el precio de contado: el costo financiero (D7);
   - **Ver cuotas** abre la lista completa: cada cuota con fecha, monto y estado (Pagada el 14/01 · Vencida · Pendiente). Las pendientes tienen **Corregir** (fecha y monto) y **Pagar**; las pagadas, **Deshacer el pago**;
   - **Pagar varias** (D6) y, en "Opciones", **Editar** y **Borrar** (dos pasos; con pagos, el mensaje de `credit-has-payments`).
3. **El formulario de pago** (D4 y D5), adentro del bloque: fecha, "desde Mercado Pago · Cambiar" (D4), la casilla **Me cobraron menos** con su campo (D6), y los botones **Pagar**, **Ya está cargado** (con la lista de sugerencias) y **Marcar sin movimiento**. Después de pagar: "Guardado: cuota 1 de 12, $ 58.000 desde Mercado Pago". Si la categoría tiene presupuesto, suma la línea de F10 (`budgetAlert`).
4. **Nuevo crédito**, pensado para 1 cuota primero (D3). Arriba, lo obligatorio: **monto**, **categoría**, **cuotas** (1, 3, 6, 12 u otra; 1 por defecto) y **fecha de vencimiento de la primera cuota** (vacía, con la ayuda "Copiala de Mercado Pago"). Con 1 cuota no hay más campos ni cronograma. Con más de 1, el monto pasa a ser "Monto de cada cuota" (o el total, con un interruptor) y se ve el cronograma: "12 cuotas de $ 58.000, del 15/01/2027 al 15/12/2027". En **Más datos**, plegado: descripción (si queda vacía, el crédito se llama como la categoría), proveedor ("Mercado Crédito", con `<datalist>` de los usados), moneda (pesos), fecha de compra (hoy) y precio de contado. Si ya hay un gasto con el monto de la compra a ±1 día, el aviso de D9.
5. Sin créditos: "Todavía no tenés créditos. Si comprás en cuotas sin tarjeta, cargalo acá y te aviso antes de cada vencimiento."
6. Una línea fija: "Si importás el reporte de Mercado Pago, el pago de una cuota se concilia con «Ya lo cargué»."

**Historial:** un gasto con `creditId` muestra debajo "Cuota 3 de 12 · Mercado Crédito". Borrarlo pide confirmar con "La cuota vuelve a quedar sin pagar."

Nada usa `style=`: barras y colores con clases. Botones de al menos 44px, sin desborde horizontal a 375px ni a 320px.

---

## 5. Archivos

| Archivo | Tramo | Cambio |
|---|---|---|
| `src/domain/dues.ts` y su test (nuevos) | F11a | `upcomingDues`, `duesBanner` y el estado de un resumen movido desde `card-overview.ts` |
| `src/ui/card-overview.ts` | F11a | Importa `owes` y el estado del dominio; sin cambio de comportamiento |
| `src/ui/DuesBanner.tsx`, `DuesList.tsx`, `dues-text.ts` y su test (nuevos) | F11a | §4 |
| `src/ui/HomeScreen.tsx` | F11a | El aviso y abrir Tarjetas en la lista |
| `src/ui/CardsScreen.tsx` | F11a y F11b | La lista arriba (F11a); el título y `CreditsSection` abajo (F11b) |
| `src/ui/SettingsScreen.tsx`, `src/app/vault-store.ts` (`dueNoticeDays`) | F11a | El ajuste, sin subir la versión |
| `src/domain/credit.ts` y su test (nuevos) | F11b | Tipos, `parseCredit`, reglas y cálculos (§2) |
| `src/domain/transaction.ts` | F11b | `creditId` y `creditInstallment` opcionales en `parseTransaction` |
| `src/domain/category.ts`, `errors.ts`, `index.ts` | F11b | `in-use`, los tres códigos y los exports |
| `src/domain/dues.ts` | F11b | Suma las cuotas de los créditos |
| `src/app/vault-store.ts`, `use-vault.ts`, `src/backup/format.ts`, `src/app/backup.ts` | F11b | §3 |
| `src/ui/CreditsSection.tsx`, `credit-text.ts` y su test (nuevos) | F11b | §4 |
| `src/ui/HistoryScreen.tsx` / `MonthList.tsx` | F11b | La línea "Cuota 3 de 12 · …" y la confirmación al borrar |
| `src/ui/error-messages.ts` y su test | F11b | Los tres mensajes |
| `src/domain/reconcile.ts` (o un `credit-hints.ts` nuevo) e `ImportScreen.tsx` | F11b | La pista "Parece la compra con crédito" y **Ignorar** recomendado (D9). Sin cambios en `importBatch` ni en `importRows` |
| `src/domain/import-row.ts` | F11b | La decisión `credit` con `creditId` en `IMPORT_DECISIONS` y en `parseImportRow` (D15) |
| `src/domain/reconcile.ts`, `ImportScreen.tsx` | F11b | D9: `consumer_credits` sin ingreso, "Cargar como crédito" con el formulario corto, y "Ya está cargado como crédito" |
| `src/ui/QuickEntry.tsx` | F11b | Mercado Crédito en "Pagado con", con cuotas y fecha de la primera (D10) |
| `src/domain/defaults.ts` e `ImportScreen.tsx` | F11b | `MP_ACCOUNT_ID` exportado desde el dominio; el import lo importa de ahí, sin cambio de comportamiento |
| `src/domain/mp-report.ts`, `mp-report.fixture.ts`, `mp-report.test.ts`, `import-text.ts` y `error-messages.ts` | D17 (primero) | Los dos formatos, `paymentMethodDetail` y la moneda (D17) |
| `src/styles.css` | F11a y F11b | Un bloque "F11: vencimientos" (`.due-*`) y otro "F11: créditos" (`.credit-*`), al final, solo con clases nuevas |

**No se tocan:** `summary.ts`, `queries.ts`, `charges.ts`, `statement.ts`, `budget.ts`, `stats.ts`, `SummaryScreen.tsx`, `src/storage/` ni `src/crypto/`. Sin dependencias nuevas, con la CSP igual y sin pedir permisos del navegador.

---

## 6. Plan de pruebas

### Tests (Vitest)
Datos inventados: ids que empiezan con 9, "Visa Ejemplo" con cierre el 26 y vencimiento el 5, "Mercado Crédito" con una "Heladera" en 12 cuotas de $ 58.000, y "hoy" fijo con `todayIn(new Date('2026-12-21T15:00:00Z'))`.

1. **`dues.test.ts` (F11a):**
   - un resumen cerrado con saldo que vence en 3 días: `soon`; el mismo con la ventana en 3, `soon`, y en 2, `later`; pagado del todo, no aparece; con saldo solo en dólares, aparece con su monto en dólares;
   - el resumen abierto nunca aparece; uno de hace 2 meses sin pagar, `overdue` con los días correctos;
   - un recurrente con fecha mañana aparece; uno vencido, no (está en "Para confirmar"); uno pausado, no;
   - el orden: vencidos primero, después por fecha y por tipo;
   - el cambio de día a las 00:00 de Buenos Aires (`2026-12-22T03:00:00Z`) y no a las 21:00 de UTC;
   - `card-overview.test.ts` pasa sin cambios;
   - (F11b) una cuota que vence hoy o ayer, sin pagar: `confirm`, nunca `overdue`; pagada, no aparece.
2. **`credit.test.ts` (F11b):** los 8 ejemplos y los 7 casos borde del §2; `parseCredit` conserva claves desconocidas y rechaza formas inválidas (cuotas desordenadas, números repetidos, pago con `kind` raro); `assertCanDeleteCategory` con un crédito da `in-use`.
3. **`credits-store.test.ts` (nuevo, F11b):**
   - ida y vuelta de cada método con un `VaultStore` nuevo sobre la misma base;
   - `payInstallments` escribe el movimiento y el crédito juntos: si el adapter falla, no queda ninguno de los dos;
   - `deleteTransaction` de un gasto de cuota desmarca la cuota (y el grupo) en la misma escritura;
   - `deleteCredit` con pagos da `credit-has-payments`;
   - crear sin `firstDue`, con una cuenta archivada o de otra moneda: el error correspondiente, sin escribir;
   - `defaultPaymentAccount`: la última usada; si se archivó, Mercado Pago; si no existe o es de otra moneda, la primera activa; sin cuentas de la moneda, `null`;
   - "Me cobraron menos": $ 0, igual a lo anotado o mayor dan `invalid-amount`; menor crea el gasto por ese monto y el ahorro es la diferencia;
   - la pista de D9: una salida del CSV igual al total o al precio de contado, a ±1 día de la compra, la marca; a 2 días, o con otro monto, no; una fila ya resuelta, no;
   - **coherencia:** pagar una cuota sube en su monto la categoría en `monthSummary(…, 'flow')` del mes del pago y en `budgetLines`, y nada más;
   - nada en claro en el disco (ni la descripción, ni el proveedor, ni los montos).
4. **Versiones (`vault-store.test.ts`):** una bóveda v10 migra a la 11 con `credits: []`; una v10 con créditos o con un movimiento con `creditId` da `CorruptDataError`; un enlace roto en cualquiera de los dos sentidos da `CorruptDataError('credits')`.
5. **Backup (`backup.test.ts`):** un payload v10 sin `credits` se restaura con `credits: []` en los **formatos 1 y 2**; v10 con `credits` y v11 sin `credits` dan `CorruptBackupError`; v11 con un crédito con dos cuotas pagadas (una con movimiento y otra sin) hace la ida y vuelta completa; "v11 → UnsupportedDataVersionError" pasa a ser **v12**.
6. **Los `toBe(10)` que cambian** (o, mejor, pasan a comparar con `DATA_VERSION`): `backup.test.ts:1112`, `:1146` y `:1180`, `budgets-store.test.ts:168`, `card-statement-store.test.ts:387`, `goals-store.test.ts:186` y `vault-store.test.ts:390-391`.
7. **Solo lectura (`read-only.test.ts`):** los métodos nuevos (los de créditos y `setDueNoticeDays`) rechazan con `ReadOnlyVaultError` y no escriben; un backup v10 abierto en consulta queda con `credits: []`.
8. **Textos:** `dues-text.test.ts` y `credit-text.test.ts` ("Venció hace 1 día", "Vence hoy", "Vence en 3 días", "1 vencido y 2 en los próximos 5 días", "Cuota 3 de 12", "Ahorraste $ 36.000 por adelantar", "¿Se debitó?", "1 cuota para confirmar", "Sin costo financiero", "Parece la compra con crédito «Heladera»") y los mensajes nuevos en `error-messages.test.ts`.

9. **`mp-report.test.ts` (D17), con datos inventados:** el mismo reporte escrito en los dos formatos da las **mismas filas y las mismas claves**; un encabezado con una columna de más, de menos o en otro orden da `not-mp-report`; una fila del formato nuevo con 12 campos da `bad-line`; `TRANSACTION_CURRENCY` `USD` o vacía da `unsupported-currency` con su línea; `PAYMENT_METHOD` llega a `paymentMethodDetail`, y uno de más de 80 caracteres da `bad-line`. Los tests de F9 con el formato viejo pasan sin cambios. **Ningún dato del CSV real** (filas, montos, fechas ni ids) entra a los tests ni al fixture.
10. **D9 en el import:** una entrada con `consumer_credits` **no** ofrece categorías de ingreso y recomienda "Cargar como crédito"; con un crédito existente (misma fecha ±1 día y ese monto como contado o total), recomienda "Ya está cargado como crédito"; guardar crea el crédito y la marca `credit` juntos, y si el adapter falla no queda ninguno; borrar el crédito devuelve la fila a pendientes; una entrada del formato viejo con `digital_currency` muestra la pregunta y conserva el ingreso; ninguna se guarda sin tocar Guardar.
11. **Cargar con Mercado Crédito (D10):** con 1 cuota y la fecha de la primera, crea un crédito y **ningún** movimiento; sin la fecha no deja guardar; el Resumen del mes no cambia hasta confirmar la cuota.

### Chequeos automáticos, en verde
`npx tsc -b`, `npx eslint .`, `npx vitest run` y `npm run build`. Sin `any`, sin `style=`, sin dependencias nuevas y con la CSP igual en `dist/index.html`. En el worktree hace falta `npm ci` para `pdf-text.test.ts` (desvío 9 de F10).

### Navegador, a 375×812 y a 320px
Con una bóveda propia de prueba, en dev con `VITE_ALLOW_BROWSER=true`, en un puerto libre (no el 5173):
1. una tarjeta "Visa Ejemplo" con un resumen cerrado con saldo que vence dentro de 5 días: el aviso arriba de Cargar, **Ver** y la lista;
2. una regla recurrente para mañana: aparece en la lista; una vencida: solo en "Para confirmar";
3. cambiar la ventana en Ajustes a 3 días y ver que el aviso cambia;
4. (F11b) crear la "Heladera" en 12 cuotas, corregir la fecha de la cuota 3, pagar la 1, ver el gasto en el Historial y en el Resumen del mes del pago, y el mensaje de Presupuestos si Hogar tiene tope;
5. una cuota con vencimiento hoy: "¿Se debitó?" arriba de Cargar, **Confirmar**, y el gasto con la fecha del vencimiento y la cuenta Mercado Pago. Tildar "Me cobraron menos" con un monto igual a la cuota: no deja guardar. Importar un CSV inventado con una salida igual al total del crédito: la pista y **Ignorar** recomendado. "Ya está cargado" con un gasto cargado a mano; "Pagar varias" con un monto menor; deshacer un pago; borrar el gasto en el Historial y ver la cuota otra vez pendiente;
6. bloquear y desbloquear; exportar un backup y restaurarlo en otra bóveda de prueba; abrirlo en el modo consulta y ver Créditos sin botones;
7. sin desborde horizontal, botones de 44px y sin errores ni violaciones de CSP en la consola.

### Usuario, en el iPhone
1. Contestá V1 a V8 (§0).
2. Cargá una compra real de Mercado Crédito con montos inventados y compará las fechas con las de MP: ¿las tuviste que corregir?
3. Mirá si el aviso de Cargar te sirve o molesta con 5 días.

---

## 7. Criterios de aceptación
1. Arriba de Cargar aparece un aviso de una línea solo si hay algo vencido o dentro de la ventana, y **Ver** lleva a la lista.
2. La lista muestra los resúmenes con saldo, las cuotas sin pagar y los próximos recurrentes, con su estado, y nunca algo ya pagado.
3. La ventana se cambia en Ajustes (3, 5, 7 o 10 días) sin subir la versión.
4. (F11b) Se puede crear un crédito, corregir la fecha y el monto de cada cuota pendiente, pagar una o varias, vincular a un gasto existente, marcar sin movimiento y deshacer.
4b. (F11b) Un crédito de 1 cuota se carga con monto, categoría y fecha de vencimiento, desde Cargar (Mercado Crédito en "Pagado con"), desde Tarjetas o desde una fila `consumer_credits` del import, que nunca se propone como ingreso.
5. **Nada se cuenta dos veces:** la compra no crea un gasto, cada cuota pagada crea uno solo (o se vincula a uno), y el Resumen y Presupuestos siguen coincidiendo (el test de F10 pasa sin cambios).
6. Borrar el gasto de una cuota la deja sin pagar, en la misma escritura.
7. `DATA_VERSION` es 11. Una bóveda v10 migra sola, y un backup v10 se restaura en los formatos 1 y 2 con `credits: []`. Los enlaces rotos dan `CorruptDataError` o `CorruptBackupError`.
8. En el modo consulta no se escribe nada, y Créditos y la lista se ven sin botones.
9. Los cuatro chequeos, en verde, y la verificación en el navegador hecha, con lo que no se pudo verificar anotado.

---

## 8. Riesgos y fuera de alcance

### Riesgos
1. **El gasto de un crédito cuenta cuando pagás, no cuando comprás** (D2). La vista *consumo* del Resumen no muestra la compra entera en su mes, y una cuota impaga no cuenta en ningún lado. Lo mitigan la lista de vencimientos y "te quedan $ X" en Créditos. Si molesta, la alternativa (b) de D2 (como la tarjeta) cambia `charges.ts` y `queries.ts`, y es una fase propia.
2. **Las reglas de Mercado Crédito no están verificadas** (§0). Si la primera cuota por defecto sale mal, hay que corregirla a mano en cada crédito hasta ajustar el valor por defecto con V3 y V4.
3. **Un recurrente usado para las cuotas:** si hoy tenés una regla recurrente para una cuota de MP, al cargar el crédito se contaría dos veces. La pantalla de crédito nuevo avisa si hay una regla con la misma categoría y un monto parecido ("¿La pausás?"), sin tocarla sola.
4. **El aviso de Cargar puede cansar**, sumado a "Para confirmar" y Presupuestos. Es una sola línea; si igual cansa, se puede agregar "Ocultar hasta mañana" sin tocar datos.
5. **El aviso de tarjeta depende del cierre y del vencimiento aproximados** hasta que se corrigen con el PDF (R4). Un vencimiento que cae en feriado puede avisar un día antes o después.
6. **El débito de MP puede fallar** (por ejemplo, sin saldo): la app no lo sabe. Por eso "¿Se debitó?" nunca se confirma solo, y si no se debitó dejás la cuota sin confirmar hasta que la pagues.
7. **`consumer_credits` sale de 3 casos de un solo archivo** (V9): si MP marca otras cosas igual (por ejemplo, un préstamo en efectivo), la pista sugeriría Cargar como crédito por error. Por eso nunca decide sola y siempre se puede Ignorar. En el formato viejo no hay ejemplos y la pista es más débil.
8. **El monto de la fila puede no ser el precio de contado** (V11): si resulta ser el total con intereses, el formulario lo puso en el campo equivocado. Es editable, y con 1 cuota da lo mismo.
9. **El formato del CSV puede volver a cambiar** (D17): un tercer encabezado se rechaza entero, como hoy. Es lo que se quiere (falla cerrada), pero hasta que se agregue, ese archivo no se importa.
10. **`deleteTransaction` y `load()` crecen** con los enlaces de créditos. Los tests de enlaces rotos en los dos sentidos son obligatorios.

### Fuera de alcance
- Préstamos de dinero como tipo propio (D1); hoy solo con "Marcar sin movimiento". Con V10 contestada (eran compras), no hacen falta en F11.
- Frecuencias que no sean mensuales (quincenal, semanal).
- Una decisión "Es una cuota" en el import de MP (D9). Reconocer las cuotas solas no es posible: salen como `available_money` (V2).
- Importar el saldo en dólares de MP (D17).
- Separar el interés en otra categoría, el CFT o la TNA (D7).
- Mostrar lo comprometido en cuotas de créditos dentro de Presupuestos.
- Badging API, notificaciones y Web Push (D14).
- Créditos en dólares con pago en pesos y cotización (el pago es siempre en la moneda del crédito).
- Avisos de vencimiento por mail o calendario, o exportar un `.ics`.

---

## 9. Orden y trabajo en paralelo

**Propuesta: un commit de D17 y después la fase partida en dos.**
- **D17, el formato nuevo del CSV:** primero y en un commit propio, sin cambio de datos. No toca nada del resto de F11, así que se puede publicar solo.
- **F11a, avisos** (resúmenes de tarjeta y recurrentes): sin cambio de datos ni de versión. Es chica (unas 600 líneas con tests) y responde ya al pedido "1".
- **F11b, créditos** (`dataVersion` 11): suma las cuotas a la misma lista con una función más en `dues.ts`.

| Tramo | Archivos propios | Puede ir en paralelo con |
|---|---|---|
| **0. CSV de MP (D17)** | `mp-report.ts`, su fixture y su test, `import-text.ts` y el mensaje de `unsupported-currency` | A y B1 (no comparten archivos) |
| **A. Avisos (F11a)** | `dues.ts` y su test, `card-overview.ts`, `DuesBanner.tsx`, `DuesList.tsx`, `dues-text.ts`, `SettingsScreen.tsx`, `dueNoticeDays` en `vault-store.ts` | B1 |
| **B1. Dominio de créditos** | `credit.ts` y su test, `transaction.ts`, `import-row.ts` (decisión `credit`), `category.ts`, `errors.ts`, `index.ts` | A |
| **B2. Store v11 y backup** | `vault-store.ts`, `use-vault.ts`, `format.ts`, `backup.ts` y sus tests | B3, después de A (los dos tocan `vault-store.ts`) |
| **B3. Pantalla de créditos** | `CreditsSection.tsx`, `credit-text.ts`, `HistoryScreen.tsx`/`MonthList.tsx`, `QuickEntry.tsx` (Mercado Crédito en "Pagado con"), `ImportScreen.tsx` y `reconcile.ts` (D9), `error-messages.ts` | B2, con las firmas del §3 fijas |

**Archivos compartidos:** `HomeScreen.tsx` (solo A), `CardsScreen.tsx` (A pone la lista arriba, B3 la sección abajo), `dues.ts` (A lo crea, B3 suma los créditos), `vault-store.ts` (A agrega una preferencia, B2 la versión) y `styles.css` (un bloque por tramo, al final). Por eso:
- A y B1 pueden ir **a la vez**, en dos sesiones, cada una en su rama: no comparten archivos;
- B2 y B3 van después de que A esté integrada, y entre sí en paralelo con las firmas fijas.

Como el total es mediano (unas 2.000 líneas con tests), también la puede hacer entera una sola sesión, en orden A → B1 → B2 → B3, publicando F11a antes de seguir. Lo decide la sesión líder.

---

## 10. Implementación: desvíos y verificación

### D17 (commit propio)
- `MpRow` suma `paymentMethodDetail`, y el fixture suma `mpLineV2` y `mpReportTextV2`.
- La moneda se revisa **antes** de descartar las filas en 0: una fila en 0 con otra moneda también rechaza el archivo.
- `ARS` tiene que estar en mayúsculas.
- El mensaje de `unsupported-currency` no muestra la moneda leída, porque el error nunca lleva el contenido de la línea.
- **Comprobado en local contra los dos CSV reales de `Reportes/`, sin commitear nada:** el viejo da 44 filas y el nuevo 96, de las cuales 3 son entradas `consumer_credits`. Las 44 claves del viejo están en el nuevo.

### B1 (dominio de créditos)
1. **`error-messages.ts` e `import-text.ts` se tocan en B1:** los dos tienen `Record`s exhaustivos de `ValidationCode` y de `ImportDecision`, y sin las entradas nuevas no compila. Son tres mensajes y la etiqueta "Cargada como crédito", al final de cada lista.
2. **`MP_ACCOUNT_ID` vive en `credit.ts`**, no en `defaults.ts`. El import (F9) sigue con su propia constante hasta B3, que lo pasa a usar la del dominio.
3. **El pago guarda `linked: true`** cuando la cuota se vinculó a un gasto que ya existía ("Ya está cargado"). Al deshacer el pago:
   - si la app creó el gasto, se borra;
   - si estaba vinculado, solo se le quita la marca del crédito y queda como gasto común.
   El plan decía "se borra" para los dos casos, y borrar un gasto importado perdería un dato del usuario.
4. **`linkInstallment` devuelve el gasto con `creditId`.** B2 tiene que escribir en el mismo `commit` el crédito y el movimiento.
5. **`payInstallments` arma el gasto en el dominio** (`createTransaction`, con la nota "Cuota 3 de 12 · …"). Si la categoría del crédito se archivó después, el gasto igual se crea con ella.
6. **`CreditInput.amount`** es `{ kind: 'installment' | 'total', amountMinor }`, en lugar de dos campos.
7. **La fecha de compra** puede ser de hasta 10 años atrás, contados por mes. El total de un crédito no puede pasar de `MAX_AMOUNT_MINOR`.
8. **`IMPORT_DECISIONS` ya acepta `credit`,** pero el invariante de `load()` para versiones viejas es de B2. **B1 no se publica sin B2.**
9. Nada de B1 toca `vault-store.ts`.

### B2 (store v11 y backup)
1. **Auxiliares privados en `vault-store.ts`:** `creditMark`, `deleteTransactionOps`, `withoutTransaction` y `creditsUnpaidBy` no escriben nada: solo calculan o arman operaciones. Están en la lista `READS` de `read-only.test.ts`.
2. **`unmarkImportRow` también acepta la decisión `credit`:** el crédito queda, igual que el gasto con "Ya lo cargué".
3. **El control de `consumer_credits` en `importBatch`:** las decisiones `create` y `match` de esas filas dan `ImportBatchError` con `invalid-credit`.
4. **`createCredit(input, now, importKey?)` y `linkImportToCredit(key, creditId)`** guardan la marca `credit` del import fuera de `importBatch`, en el momento.

### B3 (pantallas)
1. **Avisos:**
   - `DuesInput.credits` es opcional;
   - `DuesCount` suma `confirm`;
   - el aviso dice, por ejemplo, "1 vencido, 1 cuota para confirmar y 2 en los próximos 5 días".
2. **Cargar:** con **Mercado Crédito** en "Pagado con", el monto es el **total** y se reparte en las cuotas, como con la tarjeta. La nota pasa a ser la descripción. No se puede editar un gasto para pasarlo a crédito.
3. **Import:** la pista de `consumer_credits` pasa a "Cargala como crédito o ignorala". El formulario de "Cargar como crédito" es el mismo `CreditForm` de Tarjetas.
4. **Historial:** la fila dice "· Cuota de un crédito". Al borrarla, dice "La cuota vuelve a quedar sin pagar".
5. **"Pagar varias" elige "Hasta la cuota",** siempre desde la próxima sin pagar y de forma consecutiva.
6. **Un crédito en dólares** se paga con una cuenta en dólares. Si no hay ninguna, "Confirmar" queda deshabilitado.
7. **No hay aviso de "Ojo:" del presupuesto en Cargar** al guardar un crédito, porque la compra no es un gasto. Sí aparece al confirmar una cuota.

### Verificado en el navegador (22/12, datos inventados, 375×812 y 320×700)
- **Cargar con Mercado Crédito, 1 cuota:**
  - sin la fecha de la primera cuota, no guarda;
  - con una primera cuota anterior a la compra, da `invalid-credit`;
  - con una fecha válida, guarda: "Guardado como crédito: 1 cuota de $ 3.000,00, vence el 10/01/2027".
- **Crédito de 3 cuotas en Tarjetas,** con la primera vencida:
  - la lista y el aviso de Cargar dicen "¿Se debitó?" y "1 cuota para confirmar";
  - "Confirmar" propone la fecha del vencimiento y "Desde Mercado Pago";
  - después de confirmar, la cuota sale de los avisos.
- **"Pagar varias" con "Me cobraron menos":** rechaza un monto igual a lo anotado, muestra "Ahorraste $ 16.000,00" y crea un solo gasto.
- **"Deshacer el pago" del grupo:** las dos cuotas vuelven a pendientes y el gasto desaparece del Historial.
- **Import de un CSV inventado del formato nuevo:**
  - "Ya está cargado como crédito" con un crédito existente;
  - "Cargar como crédito", con la fecha y el monto ya puestos;
  - "Ya lo cargué" para la salida del pago de una cuota;
  - después de guardar, no queda nada pendiente.
- Sin desborde horizontal, sin botones de menos de 44 px y sin errores en la consola.

### Sin verificar
- **Exportar y restaurar un backup en el navegador:** descargaría un archivo en la computadora, y no lo hice sin el OK del usuario. Lo cubren los tests de `backup.test.ts`:
  - v10 en los formatos 1 y 2;
  - v11 con un crédito con dos cuotas pagadas;
  - un enlace roto.
- **El modo consulta en el navegador:** lo cubre `read-only.test.ts`.
- **Todo en el iPhone.**
- **Bóveda de prueba:** quedó una, con datos inventados, en el IndexedDB del panel del navegador (origen `localhost:5198`).
