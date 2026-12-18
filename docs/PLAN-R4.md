# Plan de implementación — R4 (Importar el resumen en PDF de la Visa de Galicia)

> Producto: `docs/PLAN-R.md` §1, R4 ("Importar resúmenes de tarjeta en PDF"). El usuario aprobó sumar pdf.js y empezar por la Visa de Banco Galicia.
> Base técnica:
> - `docs/PLAN-F9.md`: el importador de Mercado Pago, `importRows`, la conciliación y la falla cerrada;
> - `docs/PLAN-F4.md`, `docs/PLAN-F4b.md` y `docs/PLAN-F4c.md`: resúmenes derivados, cuotas y pagos de resumen;
> - `docs/PLAN-F8.md`: el backup y la regla de cambio de formato.
>
> Alcance:
> - leer en el iPhone el PDF del resumen de la Visa de Galicia;
> - mostrar los consumos que todavía no están cargados, y resolverlos con una categoría, con "Ya lo cargué" o con "Ignorar";
> - reconocer las cuotas de compras que ya están en la app;
> - cargar intereses, IVA y percepciones como gastos;
> - actualizar las fechas de cierre y vencimiento de la tarjeta;
> - recordar lo procesado.
>
> `dataVersion` 8.
>
> **Fuera de alcance:**
> - otros bancos y otras tarjetas de Galicia (Mastercard, AMEX): cada uno tiene su parser, cuando haya un ejemplo;
> - el cuadro "Cuotas a vencer";
> - PDFs escaneados (sin texto), u OCR;
> - importar varios resúmenes de una vez;
> - registrar pagos de resumen desde el PDF: se cargan a mano en Tarjetas, como hoy (F4c).
>
> Estado al 17/12/2026:
> - **Base:** `main` en `043de5d` (F0 a F9, R1 y R2), con `DATA_VERSION` 7.
> - **Decisiones:** las 14, **aprobadas por el usuario** el 17/12, tal como están (§1).
> - **Verificaciones:** contestadas V3, V4, V5, V8, V9 y V11. Sin contestar: V1, V2, V6, V7 y V10 (§13).
> - **Implementado** el 17/12 en la rama `claude/r4-pdf-galicia-1ef5cf`. Los desvíos están en el §13.

---

## 0. Qué trae el resumen (y qué falta saber)

El formato se describe de memoria, a partir de un resumen real que **no está en el repo ni va a estar**: tiene tu nombre, tu dirección y tu número de cuenta. Todos los ejemplos de este plan son inventados.

**Página 1, de arriba hacia abajo:**
1. **Cabecera:** el cierre actual, el vencimiento actual, y el próximo cierre y el próximo vencimiento. También están tus datos personales: el parser **no los lee**.
2. **CONSOLIDADO:**
   - el saldo anterior;
   - "SU PAGO EN PESOS";
   - "TRANSFERENCIA DEUDA … TC1450,000": la deuda en dólares del resumen anterior, pasada a pesos con esa cotización.
3. **DETALLE DEL CONSUMO.** Columnas:

   | Columna | Forma | Ejemplo inventado |
   |---|---|---|
   | FECHA | `dd-mm-aa` | `05-11-26` |
   | (marca) | `*` o `K` | `K` |
   | REFERENCIA | texto | `SUPERMERCADO EJEMPLO` |
   | CUOTA | `NN/MM`, opcional | `03/06` |
   | COMPROBANTE | dígitos | `012345` |
   | PESOS | `33.333,33` | |
   | DÓLARES | `20,00` | |

   Una compra en dólares repite el monto al final de la referencia, por ejemplo `SERVICIO WEB* ab12CdEfGUSD 20,00`.

**El detalle sigue en la página 2,** y después vienen:
4. "TARJETA NNNN Total Consumos de …", el total de cada tarjeta;
5. los cargos: "INTERESES FINANCIACION", "DB IVA $ 21%" y "DB.RG 5617 30% (base)";
6. el TOTAL A PAGAR;
7. el cuadro "Cuotas a vencer".

**Montos:** con punto de miles y coma decimal (`33.333,33`).

### Lo que mostró pdf.js (prueba del 17/12, con un PDF inventado)
- Cada texto llega con su página, su `x`, su `y` y su ancho. Una fila de la tabla se arma juntando los textos con la misma `y`.
- **Un texto no es una celda.** pdf.js junta los textos que están muy cerca: en la prueba, la marca `K` y la referencia llegaron como un solo texto (`K SERVICIO WEB* …`), y el `*` de la otra fila llegó separado. También agrega textos de solo un espacio entre columnas.
- Conclusión: el parser no puede contar celdas. Ubica cada dato por su posición en `x` y por su forma (§3).

### Verificaciones para vos (mirando tu resumen, sin copiar nada)
| # | Pregunta | Qué decide |
|---|---|---|
| V1 | En una línea de cuota (por ejemplo `03/06`), ¿la FECHA es **la de la compra original**, igual que en el resumen del mes anterior? | Cómo se reconoce la misma compra mes a mes (decisión 6) |
| V2 | En esa línea, ¿el **COMPROBANTE es el mismo** que en el resumen del mes anterior? | Ídem. Si cambia, la clave de la compra usa solo la fecha, la referencia y la cantidad de cuotas |
| V3 | Una devolución, una bonificación o tu pago: ¿cómo aparece el monto? ¿`-1.234,56`, `1.234,56-` o de otra forma? | Cómo se leen los montos negativos (§3) y los créditos (decisión 8) |
| V4 | ¿Tenés **tarjetas adicionales**? Si las tenés, ¿cada una tiene su propio "TARJETA NNNN Total Consumos"? | Decisión 4 |
| V5 | En el visor de PDF del iPhone, ¿podés **seleccionar y copiar** un texto del resumen? | Si no se puede, el PDF es una imagen y pdf.js no lee nada |
| V6 | Una compra hecha **el mismo día del cierre**: ¿aparece en ese resumen o en el siguiente? | La regla `inStatement` quedó "a confirmar" en F4 (decisión 3 de `PLAN-F4.md`) |
| V7 | ¿Qué versión de iOS tiene tu iPhone? (Ajustes → General → Información) | Decisión 1: qué versión de pdf.js |
| V8 | En la cabecera, ¿qué dicen **exactamente** las etiquetas de las cuatro fechas (por ejemplo, "CIERRE ACTUAL") y cómo está escrita cada fecha (`27-11-26`, `27 Nov 26`…)? Solo las etiquetas y la forma, no las fechas | Cómo se leen (§3) |
| V9 | ¿El PDF **pide una contraseña** al abrirlo? | Si la pide, hace falta un paso para escribirla (riesgo 6) |
| V10 | ¿Cómo llega el PDF al iPhone? ¿Desde la app de Galicia, desde un mail o desde la web en la PC? | El primer paso de la checklist (§9) |
| V11 | Con una calculadora: saldo anterior + pagos + transferencia de deuda + total de consumos + intereses, IVA y percepción, ¿da el TOTAL A PAGAR? En pesos y, aparte, en dólares. Contestá solo sí o no | La segunda suma de la decisión 3. Si no da, **todos** los PDFs se rechazarían: hay que saber qué falta en la cuenta antes de implementarla |

---

## 1. Decisiones (para aprobar)

| # | Tema | Propuesta | Alternativas | Por qué |
|---|---|---|---|---|
| 1 | Cómo se lee el PDF | **pdf.js (`pdfjs-dist` 6.5.438, versión fija), en su versión *legacy*.** Se carga con un `import()` recién cuando abrís un PDF.<br>El worker es un archivo de la propia app. No usa `eval`, no carga fuentes y no hace pedidos de red (§2).<br>**La CSP no cambia.** | (b) La versión moderna de pdf.js: unos 110 KB menos. (c) Leer el PDF a mano, sin pdf.js | La versión moderna usa funciones de JavaScript muy nuevas sin polyfill, como `Map.prototype.getOrInsertComputed` y `Math.sumPrecise`. No verifiqué desde qué versión de Safari existen, y un iPhone sin actualizar fallaría al abrir el PDF. La *legacy* trae los polyfills de core-js: se confirmó que su worker define `getOrInsertComputed` y `sumPrecise`. Con V7 se puede pasar a (b) más adelante. (c) obliga a descomprimir y decodificar fuentes: es reescribir pdf.js |
| 2 | Funciona sin conexión | **pdf.js entra al precache del service worker.** Hay que sumar `mjs` a `globPatterns`: el worker sale como `.mjs`, y **hoy quedaría afuera**. Sin ese cambio, importar sin conexión falla. El precache pasa de **603 KiB a 2.387 KiB** (§2) | (b) No precachearlo: se guarda la primera vez que se usa (*runtime cache*). (c) Precachear solo el código y no el worker | La app es *offline first*, y el PDF lo vas a abrir cuando quieras, con o sin señal. Los archivos llevan un hash en el nombre: los ~545 KB comprimidos se bajan una vez, y de nuevo solo cuando cambie la versión de pdf.js. Con (b), el primer PDF sin conexión falla. (c) no sirve: sin el worker no se lee nada |
| 3 | Qué resúmenes acepta | **Solo el de la Visa de Galicia,** reconocido por sus títulos y por el encabezado de la tabla. **Falla cerrada con dos sumas:**<br>- los consumos de cada tarjeta suman su "Total Consumos";<br>- todo lo leído, desde el CONSOLIDADO, suma el TOTAL A PAGAR, en pesos y en dólares por separado.<br>Si una suma no da, se rechaza el PDF entero | (b) Leer lo que se pueda y avisar. (c) Un lector genérico de PDFs de bancos | Un PDF no tiene columnas de verdad (§0): un cambio de diseño puede correr un monto de columna sin que nada falle. Las dos sumas lo detectan: si se perdió, se duplicó o se cambió de moneda una línea, la cuenta no cierra. Con (b) podrías cargar un resumen al que le falta una compra sin enterarte. (c) es lo que descartó la decisión 7 de F9 |
| 4 | A qué tarjeta va | **Elegís una tarjeta de la app por PDF.** Por defecto, la única activa. Si hay varias, la que elegiste la última vez. Las adicionales (V4) van a la misma tarjeta, y la pantalla muestra los últimos 4 números de cada bloque | (b) Una tarjeta de la app por cada adicional | En la app, el resumen es uno, lo paga el titular y tiene un solo vencimiento. Partirlo por adicional no cambia lo que debés. Si algún día querés separar quién gastó, es otra fase |
| 5 | Consumos | Cada consumo pendiente se resuelve como en F9:<br>- una **categoría** (`<select>`, desvío 2 de F9);<br>- **"Ya lo cargué"**;<br>- **"Ignorar"**.<br>Se crea una compra con la tarjeta, en la moneda de la columna (PESOS → ARS, DÓLARES → USD). La **nota es la referencia**.<br>**Categoría sugerida:** si ya hay un movimiento con esa misma nota, se preselecciona su categoría, y la ves antes de guardar | (b) Sin categoría sugerida | A diferencia del CSV de Mercado Pago, el PDF trae el comercio. Lo de todos los meses (el súper, Netflix) sale con un toque. La sugerencia nunca guarda sola: Guardar cuenta solo las filas que tienen una decisión, y la preselección está a la vista |
| 6 | Cuotas (`NN/MM`) | Las cuotas de una misma compra comparten una **clave de compra**: tarjeta (últimos 4), FECHA, COMPROBANTE y MM (V1 y V2).<br>- **`01/MM` pendiente:** se crea la compra **completa**, con la fecha real, MM cuotas y un total de cuota × MM. Es la carga de F4b.<br>- **Cuota de una compra que ya importaste** (`02/06` cuando la `01/06` ya se importó o se vinculó): **se marca sola** como esa compra, sin crear nada. Antes se comprueba que la compra siga existiendo y que tenga una cuota en este resumen, con el monto dentro de la tolerancia (decisión 7). Si no, queda pendiente con la pista.<br>- **`NN/MM` con NN > 1, de una compra que la app no tiene** (por ejemplo, de antes de empezar a usarla): se crea **"lo que falta"**: una compra de MM − NN + 1 cuotas, con una fecha que `statementFor` ponga en este resumen (el cierre, mientras `inStatement` sea `<=`, V6), total de cuota × (MM − NN + 1) y la nota "Cuotas 3 a 6 de 6 · {referencia}".<br>- **Una compra se crea una sola vez:** si la clave de compra ya tiene una marca con un movimiento que existe, la línea **nunca** se puede crear. Solo se marca como esa compra o se ignora, con la pista "Ya está cargada como {nota}". Lo controla también `importCardStatement`. Si no, abrir el PDF del mes anterior después del de este mes crearía la compra dos veces | Para NN > 1: (b) la compra completa con la fecha original. (c) Ignorarla | Con (b) aparecen las cuotas 1 y 2 en resúmenes que ya pasaron. Si esos resúmenes tienen pagos cargados en la app (F4c), muestran una deuda que no existe, y los meses anteriores del Resumen y de las estadísticas cambian.<br>Con "lo que falta", lo comprometido a futuro y el resumen de este mes quedan bien, y los meses cerrados no se tocan. El costo es que la fecha y el "cuota 1 de 4" del Historial no son los del banco, y por eso la nota lo explica. (c) deja afuera deuda real.<br>Marcarse sola es seguro porque es la **misma** compra (misma fecha, comprobante y plan), no una coincidencia de monto como en la decisión 5 de F9 |
| 7 | Lo que ya cargaste a mano | La app **sugiere** y **vos confirmás** "Ya lo cargué", como en F9. Es candidata una compra que cumple todo esto:<br>- es **de esa tarjeta** y está en la moneda de la línea;<br>- su fecha está a ±1 día de la FECHA;<br>- no está vinculada a otra línea, salvo a cuotas de la misma compra.<br>En una línea en un pago, la compra es en 1 pago y tiene el mismo monto.<br>En una cuota `NN/MM`, la compra es en MM cuotas y su total difiere de cuota × MM en menos de MM centavos | Comparar la cuota exacta | La app reparte el total y le pone el resto a la primera cuota (F4b, `installmentAmounts`), y el banco puede redondear distinto. La tolerancia cubre ese redondeo, y nada más que eso |
| 8 | Créditos (devoluciones y bonificaciones, V3) | Quedan **pendientes**. Si hay una compra de esa tarjeta con el mismo monto y la misma moneda, de este resumen o del anterior, se ofrece **"Anular la compra"**, que la borra (como la decisión 3 de F9). Si no, **"Ignorar"** | (b) Cargarlos como ingreso con la tarjeta | **(b) rompe la deuda:** `chargesOf` suma como cargo todo movimiento con tarjeta, sin mirar si la categoría es de ingreso. Un ingreso con tarjeta **aumentaría** lo que debés. Una devolución parcial se ignora, y queda anotada como riesgo 4 |
| 9 | Intereses, IVA, percepción y otros cargos | **Cada uno es un gasto en pesos con la tarjeta**, con una fecha que caiga en este resumen (el cierre, con la regla actual de `inStatement`, V6) y la descripción del banco como nota. Van agrupados al final, con una categoría que podés cambiar. Por defecto, **"Cargos de tarjeta"**. Si no existe, un botón la crea (🏦, gasto). Cada uno se puede **ignorar**.<br>Un cargo que el parser no conoce (por ejemplo, un sellado) también entra, con su texto | (b) Dejarlos afuera. (c) Un solo gasto con todo sumado. (d) Sumar "Cargos de tarjeta" a las categorías por defecto | Es plata que pagás. Sin ellos, el total de la tarjeta en la app no coincide con el TOTAL A PAGAR. Uno por línea deja ver cuánto es interés y cuánto impuesto.<br>La percepción RG 5617 es un pago a cuenta de impuestos: si la recuperás, podés ignorarla. (d) solo llega a las bóvedas nuevas: las categorías por defecto no se vuelven a sembrar |
| 10 | Pagos y transferencia de deuda | **No se importan.** La app los maneja como pagos de resumen (F4c). Se muestran como información:<br>- "El banco registró pagos por $ X. En la app, el resumen de {mes} tiene pagos por $ Y";<br>- si hay transferencia de deuda: "Pasó US$ X a pesos a $ 1.570,00. Si la pagaste en pesos, cargala en Tarjetas como pago en pesos con esa cotización" | (b) Crear el pago de resumen solo | El pago pertenece al resumen **anterior**, y puede estar cargado o no, y con otro monto. Crearlo solo puede duplicarlo. La comparación te avisa si te falta uno |
| 11 | Fechas de cierre y vencimiento | **Se usan**, con un interruptor encendido: "Actualizar las fechas de la tarjeta con las del resumen". Se guardan como **correcciones** (`setStatementDates`) del resumen actual y del próximo, **en el mismo lote** que los consumos.<br>Si un resumen tiene pagos (`statement-paid`) o la fecha no cumple las reglas de F4, no se toca, y se avisa. Cómo se elige el período: §4 | (b) No usarlas. (c) Cambiar el día aproximado de la tarjeta (`closingDay`) | El cierre real se corre según feriados y fines de semana, y es lo que decide en qué resumen cae cada compra. Con las fechas del banco, la cuenta de la app coincide con el PDF. Hacerlo en el mismo lote evita un estado intermedio en el que las compras recién creadas caigan en otro resumen. (c) afectaría todos los meses |
| 12 | Cómo se recuerda y se guarda | **Se reusa `importRows`**, con un proveedor nuevo, `galicia-visa`, y claves con el prefijo `galicia-visa\|` (§5). **Un método nuevo, `importCardStatement`**, al lado de `importBatch` y con sus mismas reglas (todo o nada, cifrar fuera de la transacción). **Sube `DATA_VERSION` a 8** | (b) Generalizar `importBatch`. (c) Una colección nueva | `importBatch` asume una cuenta en ARS, filas de Mercado Pago y que cada movimiento se vincula a una sola fila. Con cuotas, varias líneas apuntan a la misma compra. Un método aparte deja intacto lo de F9 y sus tests.<br>**La versión sube** porque una app v7 valida `provider` contra una lista cerrada (`readOneOf`, en `parseImportRow`). Una marca `galicia-visa` le parecería un dato corrupto, en lugar de pedirte que actualices. (c) suma una colección sin ganar nada |
| 13 | Dónde está | En la **misma pestaña Importar**. El selector de archivo acepta CSV y PDF, y la app reconoce el PDF por sus primeros bytes (`%PDF-`), no por el nombre | (b) Un botón aparte, "Importar resumen de tarjeta" | Un solo lugar para importar. El menú no cambia (decisión 8 de F9) |
| 14 | Tests | **El parser es puro y recibe textos con posición** (`{ page, x, y, width, str }`), así que los tests no necesitan pdf.js. Los datos son inventados: se arman con un generador que imita el diseño del resumen (§8).<br>Además, **un test de integración** arma en memoria un PDF chico, inventado, y lo lee con pdf.js en Node | Solo tests del parser | El test de integración cubre lo que el parser no ve: que pdf.js entregue las posiciones y los textos como se espera, y que no use la red. Si pdf.js en Node complica el test (por ejemplo, porque pide `@napi-rs/canvas`), se cae solo ese test y queda la verificación en el navegador (§9) |

---

## 2. pdf.js: cómo se carga, qué pesa y cómo encaja con la CSP

### Medición (17/12, `pdfjs-dist` 6.5.438, `npm run build` de `main` con un módulo de prueba que no se commiteó)
| | Minificado | gzip |
|---|---|---|
| Chunk de la app hoy (`index-*.js`) | 534 KB | 159 KB |
| pdf.js *legacy* (chunk diferido) | 499 KB | 150 KB |
| Worker *legacy* (`pdf.worker.min-*.mjs`) | 1.328 KB | 395 KB |
| pdf.js moderno (chunk diferido) | 443 KB | 131 KB |
| Worker moderno | 1.272 KB | 378 KB |

**Precache del service worker:**
- hoy: 17 entradas, **603 KiB**;
- con la *legacy* y `mjs` en `globPatterns`: 19 entradas, **2.387 KiB** (+1.784 KiB);
- con la moderna: 2.278 KiB.

El chunk principal no cambia: pdf.js queda fuera de él gracias al `import()`.

El worker más grande pesa 1,33 MB, por debajo del tope de 2 MiB por archivo de Workbox (`maximumFileSizeToCacheInBytes`). Si una versión futura lo pasa, Workbox lo saltea con una advertencia. **El build tiene que fallar** en ese caso: un test o un chequeo del build verifica que el worker esté en `dist/sw.js`.

### Cómo se carga (`src/app/pdf-text.ts`, nuevo)
```ts
export interface PdfTextItem { page: number; x: number; y: number; width: number; height: number; str: string }
export async function extractPdfText(bytes: Uint8Array): Promise<PdfTextItem[]>
```
- `const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')`, y el worker con `import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'` en `GlobalWorkerOptions.workerSrc`. Los dos van en el mismo módulo diferido.
- Opciones de `getDocument`:
  - `isEvalSupported: false`;
  - `disableFontFace: true`;
  - `useSystemFonts: false`;
  - `enableXfa: false`;
  - `stopAtErrors: true`;
  - **sin** `cMapUrl`, `standardFontDataUrl` ni `wasmUrl`.

  Sin esas URLs, pdf.js no pide nada: para extraer texto no le hacen falta. Lo único que puede pasar es una advertencia en la consola si el PDF usa una fuente estándar sin incrustar. La prueba la mostró, y el texto salió igual.
- **Teardown:** `loadingTask.destroy()` en un `finally`, que termina el worker. En 6.5 el documento no tiene `destroy()` (la prueba falló al llamarlo). Según los tipos (`types/src/display/api.d.ts`), lo tiene la tarea de carga: "Abort all network requests and destroy the worker". Si la pantalla se desmonta mientras lee (por el auto-bloqueo), también se llama a `destroy()`. Los textos quedan solo en memoria, y nada se escribe en disco ni en `console`.
- **Límites:** hasta 10 MiB (`file.size`, antes de leer), hasta 20 páginas y hasta 20.000 textos. Si se pasa, `ImportFormatError('too-large')`.
- **Errores de pdf.js:**
  - `PasswordException` da `pdf-password` (V9);
  - `InvalidPDFException` da `not-pdf`;
  - un PDF sin texto da `no-text` (V5): "Este PDF no tiene texto. ¿Es una foto o un escaneo?".

### La CSP (`cspPlugin`, `vite.config.ts`): no cambia
- **Worker:** no hay `worker-src`, así que vale `script-src 'self'`. El worker es un archivo de la app, del mismo origen.
- **Sin `unsafe-eval`:** `isEvalSupported: false` evita el `new Function` de pdf.js (las fuentes en canvas). Además, sin eval se cierra el ataque de CVE-2024-4367, una fuente maliciosa que ejecuta código.
- **Sin pedidos de red:** `connect-src 'self'`, y no hace falta más.
- **Prueba:** en el build (`preview`), con la CSP inyectada, el único pedido al leer un PDF inventado fue el worker, del mismo origen. Tardó 0,4 s y la consola no mostró violaciones de CSP.
- **A verificar en GitHub Pages:** que sirva `.mjs` como JavaScript. Un *module worker* con otro MIME no carga. Si no lo hace, el plan B es crear el worker con `new Worker(new URL('…pdf.worker.min.mjs', import.meta.url), { type: 'module' })` y pasarlo en `GlobalWorkerOptions.workerPort`: Vite lo empaqueta como `.js`.

### Dependencia
- `"pdfjs-dist": "6.5.438"`, versión fija como el resto. Licencia Apache-2.0.
- Trae una dependencia **opcional nativa**, `@napi-rs/canvas`. Se instala en la PC y en CI, pero no entra al build: es para usar pdf.js en Node con canvas. Va a aparecer en `package-lock.json`.
- CI usa Node 26 (`.nvmrc`), y pdf.js pide 22.13 o más: no hay problema.

---

## 3. Leer el resumen (falla cerrada)

`parseGaliciaVisa(items: readonly PdfTextItem[]): GaliciaStatement`, puro, en `src/domain/galicia-visa.ts`. No sabe nada de pdf.js.

### 3.1 De textos a filas
1. Se descartan los textos que son solo espacios.
2. **Filas:** por página, de arriba hacia abajo (`y` decreciente). Dos textos van en la misma fila si sus `y` difieren en menos de la mitad del alto del texto (unos 2 pt con letra de 9 pt). Dentro de la fila se ordenan por `x`.
3. **Columnas:** en cada página, la fila que tiene FECHA, REFERENCIA, CUOTA, COMPROBANTE, PESOS y DÓLARES (sin importar mayúsculas ni tildes) da la `x` de cada columna.
   - La fecha, la marca, la cuota y el comprobante se ubican por el **borde izquierdo** del texto.
   - Los montos están alineados a la derecha, así que se ubican por el **borde derecho** (`x + width`). **Un texto con forma de monto es un monto solo si su borde derecho está a menos de 6 pt del borde derecho de PESOS o de DÓLARES.** Si no, es parte de la descripción. Así no se confunden con montos el `USD 20,00` de la referencia (si pdf.js lo deja suelto) ni la base de `DB.RG 5617 30% (base)`.
4. **Si una página cambia de formato:** cada página que tenga consumos tiene que tener su propio encabezado de tabla. Si no lo tiene, o le falta una columna, se rechaza con `layout-changed` y el número de página. Además, las sumas de la decisión 3 detectan una columna corrida aunque el encabezado esté.

### 3.2 Una línea de consumo
Una fila es un consumo si arranca con una fecha `^\d{2}-\d{2}-\d{2}$` en la columna FECHA y termina con un monto. Después:
- **Marca:** un texto `*` o `K` en la columna de la marca, o el principio del texto de la referencia si pdf.js los juntó (`K SERVICIO WEB…`). Se guarda cruda y no se usa: no se sabe qué significa, y para importar no hace falta.
- **Referencia:** el texto entre la marca y la cuota (o el comprobante). Se normalizan los espacios.
- **Cuota:** `^\d{2}/\d{2}$`, en la columna CUOTA. Tiene que cumplir 1 ≤ NN ≤ MM ≤ 72 (`MAX_INSTALLMENTS`).
- **Comprobante:** solo dígitos, en la columna COMPROBANTE. Puede faltar.
- **Monto:** `^\d{1,3}(\.\d{3})*,\d{2}$`, con el signo de crédito que diga V3. Se pasa a centavos con aritmética de dígitos, sin `parseFloat`, como `parseAmountInput`. Tiene que haber **un solo monto**, en PESOS o en DÓLARES.
- **Dólares en la referencia:** si la referencia termina en `USD n,nn`, ese monto tiene que ser igual al de la columna DÓLARES. Si no, se rechaza (`usd-mismatch`).
- **Fecha:** `parseShortDate('05-11-26')` en `dates.ts` da `2026-11-05`, siempre 20aa. Una fecha imposible (`31-02-26`) se rechaza.

### 3.3 Bloques y sumas
- **CONSOLIDADO:** cada fila con monto se clasifica por su texto:
  - "SALDO ANTERIOR";
  - "SU PAGO" (pago);
  - "TRANSFERENCIA DEUDA", con la cotización que sigue a `TC`. La cotización tiene su propia forma (`^\d+,\d{3}$`, como `1450,000`: tres decimales y sin punto de miles) y se guarda en milésimos, solo para mostrarla.

  **Una fila con monto que no se reconoce, se rechaza** (`unknown-line`, con página y número de fila).
- **"TARJETA NNNN Total Consumos de …":** cierra el bloque de esa tarjeta. Los consumos desde el bloque anterior tienen que sumar ese total, en cada moneda. Si no: `totals-mismatch`.
- **Cargos:** cualquier fila con monto entre el último "Total Consumos" y el TOTAL A PAGAR. Un cargo conocido (interés, IVA, RG 5617) lleva su nombre. Uno desconocido lleva el texto del banco y **no** rechaza el PDF: la suma total igual lo controla.
- **TOTAL A PAGAR:** saldo anterior + pagos + transferencias + consumos + cargos, en cada moneda, tiene que dar el total. Si no: `total-mismatch`. El error muestra cuánto suma y cuánto dice el total. Lo ves solo vos, y te sirve para avisar qué pasó sin mandar el PDF.
- Lo que viene después del TOTAL A PAGAR (el cuadro "Cuotas a vencer") **no se lee**.
- **Cabecera:** las cuatro fechas se buscan por sus etiquetas (V8). Si falta alguna, se rechaza (`missing-dates`). El resto de la cabecera, con tus datos, no se lee.

### 3.4 Clave de cada línea
- **Consumo:** `galicia-visa|{últimos 4}|{fecha}|{comprobante}|{MM o 1}|{NN o 1}|{moneda}|{monto}|{n}`. `n` cuenta las líneas iguales dentro del PDF (1, 2…): dos cafés iguales el mismo día son dos consumos.
- **Cargo:** `galicia-visa|cargo|{cierre}|{texto normalizado}|{moneda}|{monto}|{n}`, con el mismo contador.
- **Clave de compra** (decisión 6): `galicia-visa|{últimos 4}|{fecha}|{comprobante}|{MM}`. Es un **prefijo** de la clave de cada cuota: por eso MM va antes que NN.
- Si el banco te cambia la tarjeta (otros últimos 4) a mitad de un plan, la clave de compra cambia, y esas cuotas aparecen pendientes con "¿Es esta?" (decisión 7) en lugar de marcarse solas (riesgo 10).

### 3.5 Errores
Llevan la **página y el número de fila, nunca el texto** ("La fila 14 de la página 2 no tiene el formato esperado"). `ImportFormatError` suma los códigos:
- `not-galicia-visa`;
- `layout-changed`;
- `unknown-line`;
- `totals-mismatch`;
- `total-mismatch`;
- `missing-dates`;
- `usd-mismatch`;
- `pdf-password`;
- `not-pdf`;
- `no-text`.

---

## 4. Conciliar (`src/domain/card-reconcile.ts`, puro)

### Período del resumen
Se busca el período P de la tarjeta al que corresponde el cierre del PDF:
- los candidatos son el mes del cierre y el mes anterior;
- se elige el que tenga hoy en la app el `closingOf(card, P)` más cercano.

Así, un cierre del 2 de enero que la app tiene en el período de diciembre sigue siendo diciembre. Si ninguno de los dos está a menos de 20 días, se avisa: "La app esperaba este resumen el {fecha}. ¿Elegiste la tarjeta correcta?".

Con el interruptor de la decisión 11 encendido, la conciliación usa **la tarjeta ya corregida** (en memoria) con las fechas del PDF para P y P+1. El orden importa: si no, una compra cerca del cierre caería en el resumen equivocado.

### Clasificación de cada consumo, en este orden
1. **Ya procesado** (su clave está en `importRows`): no se muestra. Se cuenta, y "Ver procesadas" funciona igual que en F9.
2. **Cuota de una compra ya importada o vinculada** (decisión 6): hay una marca `galicia-visa` con la misma clave de compra, y su movimiento existe, es de esta tarjeta y tiene un cargo en P con el monto dentro de la tolerancia. Va al grupo "Cuotas de compras que ya tenés: N, se marcan solas".
   - Si el movimiento existe pero **no** cumple lo demás (por ejemplo, abriste el PDF del mes anterior, o el período quedó corrido), la línea queda pendiente **sin la opción de crear**: solo "Es esta compra" o "Ignorar", con la pista.
3. **Crédito:** pendiente, con "Anular la compra" si hay candidata (decisión 8).
4. **Pendiente**, con:
   - los candidatos de "Ya lo cargué" (decisión 7, `matchCardCandidates`);
   - la categoría sugerida (decisión 5);
   - si es `NN/MM` con NN > 1 y sin compra, la pista "Se carga lo que falta: cuotas 3 a 6".

Los cargos van aparte, todos pendientes, con la categoría de la decisión 9.

**Aviso de período:** si al crear la compra su cargo no cae en P (en un pago, la fecha queda antes del cierre anterior), la fila lo dice: "La app la pone en el resumen de {mes}". Igual se puede guardar.

### Pantalla (`ImportScreen.tsx`, la rama del PDF)
1. **Elegir el archivo** (`accept=".csv,text/csv,.pdf,application/pdf"`). Mientras lee: "Leyendo el resumen…".
2. **Tarjeta** (decisión 4). Si no hay ninguna activa: "Primero creá la tarjeta en Tarjetas".
3. **Resumen**, con datos de ejemplo: "Visa · cierra jue 27 nov · vence mar 9 dic · 23 consumos, 3 cargos. 4 cuotas de compras que ya tenés. 9 ya procesados."
4. **Fechas** (decisión 11): el interruptor, y lo que va a cambiar ("Cierre: 26 nov → 27 nov"), o por qué no se cambia.
5. **Pendientes, agrupados por día**, de lo más nuevo a lo más viejo. Cada fila muestra:
   - la referencia, la cuota y el monto (con `US$` si es en dólares);
   - "¿Es esta? …" con **Ya lo cargué**, si hay candidato;
   - la categoría;
   - **Ignorar**.
6. **Cargos**, con su categoría y "Crear «Cargos de tarjeta»" si hace falta.
7. **Información** (decisión 10): pagos y transferencia de deuda.
8. **Guardar (N):** guarda las filas con decisión, las cuotas que se marcan solas y las fechas, en un lote atómico. Acepta lotes parciales, como F9.
9. Al terminar: "Listo. Borrá el PDF de Archivos: no está cifrado."

---

## 5. Modelo y guardado

### `ImportRow` (`src/domain/import-row.ts`)
- `IMPORT_PROVIDERS = ['mercadopago', 'galicia-visa']`. La interfaz no cambia.
- Una compra con cuotas puede tener **varias marcas** `matched` o `imported` con el mismo `transactionId`, una por cuota. Para Mercado Pago sigue la regla de una marca por movimiento.
- `keyParts` (la clave de Mercado Pago) y la búsqueda de reintegros de `classifyRows` pasan a filtrar `provider === 'mercadopago'`. Hoy no hay colisión, porque los `SOURCE_ID` son solo dígitos, pero así no depende de eso.

### `VaultStore` (`DATA_VERSION = 8`)
- **Por qué la 8:** `main` está en la 7 (F6). **No hay colección nueva**, así que `BACKUP_COLLECTIONS`, `REQUIRED_SINCE` y `collectionOf` no cambian. La migración de `settings` es la genérica.
- **Invariante en `load()`:** si `settings.dataVersion < 8` y hay alguna `importRow` con `provider !== 'mercadopago'`, `CorruptDataError('importRows')`. Es como las invariantes de F4c, F9, F5 y F6.
- `importCardStatement(input)`:
  ```ts
  interface CardStatementBatchInput {
    readonly cardId: string;
    readonly dates: readonly { period: YearMonth; closing: LocalDate; due: LocalDate }[]; // vacío si el interruptor está apagado
    readonly decisions: readonly CardStatementDecision[];
  }
  type CardStatementDecision =
    | { kind: 'create'; line: StatementLine; categoryId: string }   // compra, cuotas o "lo que falta"
    | { kind: 'charge'; line: StatementCharge; categoryId: string } // interés, IVA, percepción…
    | { kind: 'match'; line: StatementLine; transactionId: string } // "Ya lo cargué" y las cuotas que se marcan solas
    | { kind: 'ignore'; line: StatementLine | StatementCharge }
    | { kind: 'cancel-purchase'; line: StatementLine; transactionId: string };
  ```
  1. Aplica las fechas a la tarjeta en memoria (`domain.setStatementDates`, P y después P+1). Si una lanza `statement-paid` o `invalid-statement-dates`, falla todo el lote. Por eso la pantalla ya las sacó (decisión 11).
  2. Valida cada decisión contra el snapshot y la tarjeta corregida:
     - la clave no está usada;
     - la tarjeta existe y no está archivada;
     - la categoría es de gasto;
     - en un `match`, el movimiento es de la tarjeta y no está vinculado a otra compra;
     - en un `create`, la clave de compra no tiene una marca con un movimiento que exista, ni en disco ni en el lote (decisión 6). Si la tiene: `already-imported`.

     Las compras se arman con `domain.createTransaction`, con las mismas reglas que la carga rápida. Un `cancel-purchase` exige el mismo monto, como el desvío 4 de F9.
  3. Cifra todo **fuera** de la transacción, y hace **una sola** `adapter.transaction` con la tarjeta, las compras nuevas, las borradas y las marcas.
  4. Si algo falla, `ImportBatchError` con la línea ("Consumo del mié 5 nov, SUPERMERCADO EJEMPLO: esa categoría está archivada") y no se guarda nada.
- `deleteTransaction` ya borra todas las marcas vinculadas. Con una compra en cuotas, **vuelven a pendientes todas sus cuotas**, y es lo que corresponde.
- `unmarkImportRow` no cambia.
- `exportData()` y el backup no cambian: las marcas nuevas viajan en `importRows`.

---

## 6. Seguridad y privacidad
- **Sin conexión:** el PDF se lee en el teléfono (`file.arrayBuffer()`). pdf.js corre en un worker de la propia app, sin eval y sin pedidos (§2). La CSP no cambia.
- **El PDF tiene tus datos personales.** El parser lee solo la tabla, los totales y las cuatro fechas. El nombre, la dirección y el número de cuenta no salen de la memoria de pdf.js, y los errores nunca muestran texto del PDF. Se guardan, cifrados como todo, la referencia (en la nota) y los últimos 4 de la tarjeta (en la clave de `importRows`).
- **El PDF no está cifrado** en Archivos. La app no lo puede borrar: al terminar, te recuerda que lo borres.
- **pdf.js es un parser de archivos ajenos:** versión fija, *legacy*, sin eval (§2), sin XFA, sin scripting (`pdf.sandbox` no se carga) y sin dibujar nada. Una actualización de pdf.js es un cambio de dependencia, con su revisión.
- **Repo público:** los tests y el fixture son inventados. Ningún PDF real entra al repo: `Reportes/` sigue ignorado, y se agrega `*.pdf` al `.gitignore` como red de seguridad.

---

## 7. Archivos

| Archivo | Cambio |
|---|---|
| `package.json`, `package-lock.json` | `pdfjs-dist` 6.5.438 |
| `vite.config.ts` | `mjs` en `globPatterns`. La CSP no cambia |
| `src/app/pdf-text.ts` (nuevo) | `extractPdfText`, con el `import()` diferido (§2) |
| `src/domain/galicia-visa.ts` (nuevo) | `parseGaliciaVisa`, `GaliciaStatement`, `StatementLine` y `StatementCharge`. Puro |
| `src/domain/galicia-visa.fixture.ts` (nuevo) | El generador de textos con posición, con datos inventados |
| `src/domain/card-reconcile.ts` (nuevo) | El período, `classifyStatement` y `matchCardCandidates`. Puro |
| `src/domain/dates.ts` | `parseShortDate` |
| `src/domain/import-row.ts` | `galicia-visa` en `IMPORT_PROVIDERS` |
| `src/domain/reconcile.ts` | El filtro por proveedor (§5) |
| `src/domain/errors.ts`, `index.ts` | Códigos y exports |
| `src/app/vault-store.ts` | `DATA_VERSION = 8`, la invariante e `importCardStatement` |
| `src/ui/ImportScreen.tsx` | La rama del PDF. Si pasa de unas 800 líneas, la rama va a `CardStatementImport.tsx` |
| `src/ui/import-text.ts`, `src/ui/error-messages.ts` | Textos y mensajes |
| `src/styles.css` | Clases nuevas, sin estilos inline |
| `.gitignore` | `*.pdf` |
| Tests | §8 |

---

## 8. Tests

Todos con datos inventados. **Ningún dato real, y ningún PDF real.**

**`galicia-visa.test.ts`** (con el generador del fixture):
1. Un resumen válido de dos páginas da:
   - los consumos, con fecha, marca, referencia, cuota, comprobante, moneda y centavos;
   - los cargos;
   - los pagos y la transferencia (con la cotización);
   - las cuatro fechas;
   - los últimos 4 de cada bloque.
2. **Posiciones reales de pdf.js:**
   - la marca pegada a la referencia (`K SERVICIO WEB…`) y separada;
   - textos de un solo espacio;
   - `y` con ±1 pt de diferencia en la misma fila;
   - textos desordenados dentro de la fila;
   - un monto en DÓLARES que se distingue de uno en PESOS por el borde derecho;
   - `USD 20,00` suelto dentro de la referencia, y la base de `DB.RG 5617 30% (20,00)`: son descripción, no montos;
   - la cotización `TC1450,000`.
3. Rechazos, cada uno con la página y la fila:
   - sin encabezado de tabla;
   - la página 2 sin encabezado;
   - una columna corrida (el monto en la columna equivocada hace fallar la suma);
   - "Total Consumos" que no da;
   - TOTAL A PAGAR que no da;
   - una fila desconocida en el CONSOLIDADO;
   - `USD 20,00` en la referencia con otro monto en DÓLARES;
   - montos `1.234,5`, `1,234.50` y `12.34,56`;
   - la fecha `31-02-26`;
   - la cuota `07/06` o `00/06`;
   - faltan las fechas de la cabecera.
4. Un cargo desconocido entra con su texto y no rechaza el PDF.
5. Las claves: dos líneas iguales dan `…|1` y `…|2`. La clave de compra es igual para `01/06` y `02/06` de la misma compra.
6. Los errores nunca incluyen texto del PDF.

**`dates.test.ts`:** `parseShortDate`, con fechas válidas, imposibles, y cambio de año y de siglo.

**`card-reconcile.test.ts`:**

7. El período, con un cierre a mitad de mes, un cierre del día 2 del mes siguiente y una tarjeta equivocada (el aviso).
8. Las fechas del PDF se aplican antes de clasificar: una compra del día del cierre del PDF cae en P.
9. **Cuotas:**
   - `01/06` sin compra da `create` con 6 cuotas y un total de cuota × 6;
   - `03/06` sin compra da "lo que falta": 4 cuotas, fechadas en el cierre;
   - `02/06` con la `01/06` ya importada se marca sola;
   - si esa compra se borró, queda pendiente y se puede crear;
   - si existe pero tiene otro monto, o no tiene cargo en P (el PDF del mes anterior, abierto después), queda pendiente **sin** crear;
   - `importCardStatement` rechaza un `create` de una compra que ya existe (`already-imported`), en disco o en el mismo lote.
10. **"Ya lo cargué":**
    - en un pago, con ±1 día sí y a 2 días no;
    - otra tarjeta, otra moneda o una compra ya vinculada no son candidatas;
    - en cuotas, la tolerancia de menos de MM centavos (en el borde, sí y no).
11. Un crédito con compra del mismo monto ofrece anular, y sin compra, no.

**`vault-store.test.ts` (compartido):**

12. Ida y vuelta de `importCardStatement` (compra, cuotas, "lo que falta", cargo, match, ignorar, anular y fechas): un `VaultStore` nuevo hace `load()` y el snapshot es igual.
13. **Atomicidad:**
    - una decisión inválida no guarda nada, ni las fechas;
    - con `statement-paid` no se guarda nada;
    - con una falla del adapter, el snapshot no cambia;
    - la referencia y la clave no aparecen en claro en la base cruda.
14. Borrar una compra en cuotas devuelve a pendientes todas sus cuotas.
15. **v7 → v8:**
    - una bóveda v7 migra y conserva las claves desconocidas;
    - una bóveda v7 con una marca `galicia-visa` da `CorruptDataError('importRows')`;
    - las marcas de Mercado Pago siguen funcionando igual (los tests de F9 pasan sin cambios).

**`backup.test.ts` (compartido, regla de F8):**

16. Backup:
    - un payload v7, en formato 1 y en formato 2, se restaura;
    - un payload v7 con una marca `galicia-visa` se rechaza;
    - la ida y vuelta v8 incluye las marcas nuevas;
    - el test que compara los campos del snapshot con `BACKUP_COLLECTIONS` sigue pasando;
    - los datos dorados de R2c siguen igual.

**`pdf-text.test.ts`** (integración, decisión 14):

17. Un PDF de una página armado en el test, con Helvetica y textos en posiciones conocidas, da los `PdfTextItem` esperados, sin red.
18. Un PDF con contraseña da `pdf-password`, y bytes que no son un PDF dan `not-pdf`.

**`error-messages.test.ts`:**

19. Cada código nuevo tiene su mensaje, sin datos.

**Chequeo del build:**

20. Un test, o un paso de verificación, confirma que el worker de pdf.js está en la lista de precache de `dist/sw.js`.

---

## 9. Verificación

1. **Implementer:**
   - en verde: `npx tsc -b`, `npx eslint .`, `npx vitest run` y `npm run build`;
   - sin `any` y sin `style=`;
   - la CSP de `dist/index.html` igual a la de hoy;
   - en `dist/sw.js`, el chunk de pdf.js y el worker.
2. **Líder,** en `preview` a 375×812, con un PDF inventado (el del test 17, o uno más completo hecho con el generador):
   - el único pedido de red al leer es el worker, del mismo origen;
   - la consola no muestra violaciones de CSP;
   - con la red desconectada en DevTools, después de cargar una vez, el PDF se lee igual (el precache);
   - el resumen, las cuotas que se marcan solas, "Ya lo cargué", los cargos, las fechas, guardar un lote parcial y volver a abrir el PDF;
   - **después de publicar**, que GitHub Pages sirva el `.mjs` como JavaScript (§2).
3. **Usuario, en el iPhone:**
   1. **Primero, el riesgo grande:** abrí Importar y elegí tu resumen. Si sale "Leyendo el resumen…" y después el resumen, pdf.js anda en tu Safari. Si queda colgado o da error, anotá el mensaje.
   2. El resumen coincide con el PDF: la cantidad de consumos, los cargos y las fechas.
   3. Las cuotas de compras que ya cargaste aparecen como "se marcan solas" o con "¿Es esta?".
   4. Guardá todo y andá a Tarjetas: lo que la app dice que debés de este resumen coincide con los consumos más los cargos del PDF (el TOTAL A PAGAR sin el saldo anterior, los pagos ni la transferencia).
   5. Volvé a abrir el mismo PDF: no queda nada pendiente.
   6. El mes que viene, con el resumen nuevo, las cuotas `02/MM` se marcan solas.
   7. Probá en modo avión (después de haber importado una vez con conexión).
   8. **Borrá el PDF de Archivos.**

   Si el PDF se rechaza, anotá **solo el mensaje** (por ejemplo, "la suma da $ X y el total dice $ Y"). No mandes el PDF.

---

## 10. Riesgos

1. **Safari y pdf.js:** solo se probó en Chromium. La versión *legacy* trae polyfills, pero el worker como módulo, el MIME de `.mjs` en GitHub Pages y la memoria del iPhone se ven recién en tu teléfono (paso 1 de la checklist).
2. **El formato está descripto de memoria.** El generador del fixture imita lo que se sabe, y V1 a V11 cubren lo que no. Si el diseño real difiere (por ejemplo, la marca en otra columna, o los títulos con otro texto), las sumas rechazan el PDF sin cargar nada, y se ajusta el parser con el mensaje que veas.
3. **El banco cambia el diseño:** pasa lo mismo que en el riesgo 2. Las dos sumas convierten cualquier cambio en un rechazo, nunca en una carga a medias.
4. **Créditos parciales:** una devolución parcial de una compra solo se puede ignorar, y el total de la app queda arriba del banco por esa diferencia. Si pasa seguido, una fase puede sumar "ajustes" de tarjeta.
5. **"Lo que falta" en cuotas viejas:** la fecha y el número de cuota que muestra el Historial no son los del banco. La nota lo aclara.
6. **PDF con contraseña (V9):** si lo tiene, hace falta un paso para escribirla (`onPassword` de pdf.js). Es un cambio chico, pero no está en este plan hasta saberlo.
7. **Peso:** el precache casi cuadruplica (603 → 2.387 KiB). Es una vez por versión de pdf.js, pero en datos móviles se nota la primera vez. La alternativa (b) de la decisión 2 queda disponible.
8. **`@napi-rs/canvas`:** una dependencia nativa opcional en el lockfile, que no entra al build. Si molesta en CI, se instala con `--omit=optional`.
9. **Cambio de versión:** con la v8 en disco, una app anterior pide actualizar. Antes de publicar, hacé un backup, como con cada versión.
10. **Tarjeta reemplazada a mitad de un plan:** si cambian los últimos 4, las cuotas siguientes no se marcan solas. Aparecen con "¿Es esta?" y se resuelven con un toque. No se duplican, porque la compra sí se encuentra por fecha, tarjeta de la app y monto (decisión 7).

---

## 11. Orden y trabajo en paralelo

Una vez aprobadas las decisiones y contestadas V1 a V11 (V9 puede sumar el paso de la contraseña):

| Tramo | Archivos propios | Puede ir en paralelo con |
|---|---|---|
| **A. Parser** | `galicia-visa.ts`, su fixture y sus tests, y `parseShortDate` | B |
| **B. pdf.js** | `package*.json`, `vite.config.ts`, `pdf-text.ts` y su test, y `.gitignore` | A |
| **C. Store v8 y conciliación** | `import-row.ts`, `reconcile.ts`, `card-reconcile.ts`, `vault-store.ts`, y los tests de store y backup | Después de A (usa sus tipos) |
| **D. Pantalla** | `ImportScreen.tsx`, textos, mensajes y CSS | Después de B y C |

A y B no comparten archivos: pueden ir en dos sesiones a la vez. C y D, en orden.

---

## 12. Lo que este plan no resuelve
- **No hay un resumen de muestra en el repo** (y no lo va a haber). El fixture se arma de memoria y con V1 a V11.
- **No se probó pdf.js en Safari ni en el iPhone:** solo en Chromium, con la CSP del build.
- **No se sabe qué significan las marcas `*` y `K`:** se guardan crudas y no se usan.
- **No se sabe si los créditos traen signo, ni dónde** (V3): el parser tiene que esperar esa respuesta.
- **No se verificó el MIME de `.mjs` en GitHub Pages:** queda para después de publicar, con plan B (§2).
- **No se sabe si la cuenta del TOTAL A PAGAR cierra** con los conceptos conocidos (V11). La segunda suma de la decisión 3 depende de eso.

---

## 13. Implementación (17/12): respuestas y desvíos

### Lo que se supo del resumen real (solo el formato)
- **V3:** el signo va adelante (`-123.456,78`). En el CONSOLIDADO, la transferencia lleva `-20,00` en DÓLARES. En ese resumen no hay devoluciones.
- **V4:** un solo bloque "TARJETA NNNN Total Consumos", sin adicionales.
- **V5:** el texto se puede extraer.
- **V8:** la cabecera tiene **seis** fechas, cada una con su etiqueta debajo: "Cierre anterior", "Vencimiento anterior", "Cierre actual", "Vencimiento actual", "Próximo cierre" y "Próximo vencimiento". Van como `dd-Mmm-aa`, con el mes en español (`04-Dic-26`). En el detalle, `dd-mm-aa`.
- **V9:** el PDF no pide contraseña.
- **V11:** la cuenta da justo, en pesos y en dólares.
- **Otros detalles:**
  - hay cuotas con fecha de meses anteriores (`06-09-26 * … 03/03`);
  - el IVA y la RG 5617 traen la base en el medio de la línea, y el monto es el último número;
  - "Cuotas a vencer" ocupa dos renglones.
- **Sin contestar:**
  - **V1 y V2:** la clave de compra no usa el comprobante (desvío 3);
  - **V6:** queda la regla actual de `inStatement`;
  - **V7:** se usa la versión *legacy*, como estaba decidido;
  - **V10:** no afecta el código.

### Desvíos
1. **pdf.js 6.5 ya no usa eval:** no tiene ningún `new Function`, y la opción `isEvalSupported` ya no existe. No se pasa. Se suma `useWorkerFetch: false`, para que el worker no intente bajar fuentes ni cMaps.
2. **Montos, sin la tolerancia de 6 pt** del §3.1. Los títulos de las columnas pueden estar centrados, y su borde derecho no coincide con el de los montos. La regla que quedó:
   - se lee desde la derecha;
   - cada palabra con forma de monto, con el borde derecho pasando el de COMPROBANTE, va a la columna (PESOS o DÓLARES) con el borde derecho más cercano;
   - va como mucho una por columna, y la primera que no cumple corta: lo demás es descripción.

   Así, la base del IVA, el `USD 20,00` de una referencia y el `20,00` de "TRANSFERENCIA DEUDA" quedan como texto.
3. **Clave de compra:** `galicia-visa|{últimos 4}|{fecha}|{referencia}|{MM}|`, sin el comprobante, porque V1 y V2 siguen sin respuesta. El comprobante desempata si hay varias compras con la misma clave.
   - Clave de una línea: `…|{MM}|{NN}|{comprobante}|{moneda}|{monto}|{n}`.
   - En un pago, dos compras iguales el mismo día son dos compras: la clave de compra se usa solo con cuotas (MM > 1).
   - **Riesgo:** si el banco cambia la referencia de una cuota a otra, esa cuota no se marca sola. Aparece con "¿Es esta?".
4. **Filas en un bloque:** cada fila con monto (que no sea del CONSOLIDADO) entra en un bloque. Un "Total Consumos" cierra el bloque como consumos de esa tarjeta, y el TOTAL A PAGAR, como cargos. Funciona igual con varias tarjetas.
5. **Un cargo en 0,00 no se importa.**
6. **Tarjeta por defecto:** la de la última compra importada desde un resumen, si sigue activa. Si no hay, la primera (por nombre). No se guarda aparte "la que elegiste".
7. **Los cargos** se preseleccionan en "Cargos de tarjeta" cuando existe la categoría. Si no existe, quedan sin elegir hasta que la crees o elijas otra.
8. **Guardar también aplica solo las fechas,** aunque no haya líneas resueltas.
9. **El precache** quedó en 2.421 KiB (19 entradas). El chunk principal pasó de 534 a 567 KB (de 159 a 168 KB con gzip), por el parser, la conciliación y la pantalla. pdf.js sigue fuera de él.
10. **El PDF inventado** de los tests sale de `src/app/pdf-fixture.ts`: Helvetica sin incrustar, armado a partir del fixture.

### Verificado
- `npx tsc -b`, `npx eslint .`, `npx vitest run` y `npm run build`, en verde. La CSP de `dist/index.html` no cambió.
- **pdf.js real en Node** (`pdf-text.test.ts`): el PDF inventado da las mismas claves, fechas, cargos y totales que el fixture. Un PDF con contraseña da `pdf-password`.
- **En `dev`, a 375×812, con una bóveda de prueba nueva:**
  - el resumen, la información de pagos y de transferencia, y los pendientes;
  - crear "Cargos de tarjeta";
  - guardar un lote parcial, y la categoría sugerida para el segundo café;
  - en Tarjetas, el resumen de noviembre da $ 66.804,18 y US$ 20,00 (consumos más cargos, igual que el PDF), con las fechas corregidas;
  - la consola, sin errores.
- **En `preview`, con la CSP:**
  - el chunk diferido y el worker cargan desde el mismo origen, y no hay otros pedidos;
  - no hay violaciones de CSP;
  - los dos archivos están en el precache del service worker.

### No verificado
- **Safari en el iPhone,** y con el resumen real: es el paso 1 de la checklist (§9).
- **Que GitHub Pages sirva `.mjs` como JavaScript:** se ve después de publicar.
- **Sin conexión:** no lo probé con la red cortada. Solo verifiqué que el worker está en el precache.

---

## 14. R4b (18/12): el cierre anterior y el pago mínimo

### Qué pasó
Con su resumen real, en el iPhone, el usuario vio en Tarjetas que el total de noviembre era menor que lo que cobra el banco. La diferencia tiene tres partes:
- **Un error:** tres compras del 30 y el 31 de octubre que quedaron en el resumen de octubre. El banco cerró octubre el 29, pero R4 corregía solo el resumen del PDF y el siguiente. Con el día habitual de la tarjeta (~31), esas compras caían en octubre.
- **Los cargos,** que el usuario no categorizó. Está bien.
- **La transferencia de deuda,** que no se importa a propósito. Está bien.

El usuario pidió además que la app reconozca el pago mínimo que informa el resumen.

### Cambios
1. **El resumen anterior también se corrige.** `planStatementDates` aplica, en este orden:
   - el resumen anterior (`period` − 1), con "Cierre anterior" y "Vencimiento anterior", si el PDF los trae;
   - el resumen del PDF, con su pago mínimo;
   - el siguiente.

   El orden mantiene los cierres crecientes. Un resumen con pagos se saltea (`statement-paid`) y se informa, como antes.
   - **Al volver a abrir el mismo PDF,** solo quedan las fechas que faltan. Las líneas ya importadas no se repiten, y el botón dice "Guardar las fechas".
   - **Con el resumen real:** las tres compras pasan de octubre a noviembre. Lo verifiqué con un test temporal que no se commiteó.
2. **El pago mínimo:**
   - **Lectura:** se lee "PAGO MINIMO" de la cabecera por posición: "En pesos" debajo y el monto debajo de eso. "En dólares" va a la misma altura que "En pesos", a la derecha. Si no está, es `null` y el PDF no se rechaza.
   - **Guardado:** va en la corrección del resumen del PDF, como `minimumPaymentMinor` y, si hay, `minimumPaymentUsdMinor`, en centavos, enteros y ≥ 0. Si las fechas de ese resumen no se pueden corregir (tiene pagos), el mínimo tampoco se guarda, y se avisa.
   - **Dónde se ve:** en Tarjetas, en el bloque del resumen ("Pago mínimo: $ 12.345,00"), y en Importar, junto a las fechas.
3. **`DATA_VERSION` 9:**
   - una app v8 conservaría el campo sin entenderlo;
   - no hay colección nueva;
   - invariante en `load()`: si `dataVersion < 9` y hay un pago mínimo, `CorruptDataError('cards')`;
   - tests de backup: un payload v8 en los formatos 1 y 2 se restaura y migra; un v8 con mínimo se rechaza; un v9 con mínimo se restaura igual; un mínimo negativo o con decimales se rechaza.

### Con el resumen real (test temporal, borrado antes de commitear)
- 27 consumos, 4 en cuotas, 1 en dólares y 3 cargos.
- Las seis fechas y el pago mínimo.
- Las tres compras del 30 y el 31 de octubre: antes caían en octubre, ahora en noviembre.

### Sin verificar
- **En el iPhone,** con la bóveda real: que, al volver a abrir el PDF y tocar "Guardar las fechas", el total de noviembre sume las tres compras de fin de octubre.
- **Si el usuario ya cargó en la app un pago del resumen de octubre,** la corrección de octubre se saltea (`statement-paid`) y esas compras siguen en octubre. En ese caso hay que borrar ese pago, corregir y volver a cargarlo.
