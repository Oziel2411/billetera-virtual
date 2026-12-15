# Plan de implementación — F8b (Modo consulta: ver un backup sin escribir nada)

> Producto: `docs/PLAN.md` (el iPhone es la única fuente de verdad) y `docs/PLAN-F8.md`, decisiones 3 y 5, más el §3, "Modo consulta (F8b)". Base técnica: `docs/PLAN-F8.md` §3 (el pipeline de `stageBackup` y el `MemoryAdapter`), `docs/PLAN-R2cd.md` (la DEK y Face ID) y `docs/PLAN-R1.md` (el menú de módulos).
> Alcance: abrir un backup en una pestaña común del navegador de la PC, o desde el acceso en el iPhone, y verlo en solo lectura. No se escribe nada en el disco, y al cerrar no queda nada.
> **Fuera de alcance:**
> - restaurar en la PC: la guardia de instalación lo sigue impidiendo (`PLAN-F8.md`, decisión 3);
> - abrir un backup desde la bóveda abierta (Home → Backup);
> - exportar o imprimir lo que se ve;
> - ver dos backups a la vez, o un backup al lado de la bóveda.
>
> **Sin cambios de formato:** no hay entidades nuevas y `DATA_VERSION` sigue en 6. El backup no cambia, y no se tocan `src/backup/`, `src/app/backup.ts` ni `src/storage/`.
> Estado al 15/12/2026:
> - **Base:** `main` en `bb42f56` (F0–F5, F7, F8a, F9, R1 y R2).
> - **Decisiones:** las 11, aprobadas por el usuario el 15/12, tal como están.
> - **Implementado** en la rama `claude/f8b-consulta-44b5c5`. Los desvíos están en el §8.
>
> **Qué cambia respecto del diseño aprobado el 10/12** (`PLAN-F8.md` §3, "Modo consulta (F8b)"), porque se escribió antes de R1, R2, F4c, F5, F7 y F9:
> - **Sin el paso del resumen** ni `viewStagedBackup`: el archivo y la frase, y entra directo (decisión 2).
> - **Una pantalla propia** (`ViewerScreen`) que no recibe el store, en lugar de una prop `readOnly` en Home (decisión 4). Home ya no es "la lista y la carga": desde R1 es el menú de seis módulos.
> - **El store en solo lectura no es el del staging:** ese `load()` escribe la migración. Se arma uno nuevo con los registros validados (§1.1).
> - **El estado va en un ref aparte** (`viewRef`), no en `storeRef`: varias funciones de R2 (frase y Face ID) escriben en la meta del dispositivo si ven un store (§1.2).
> - **El encabezado:** "Backup del mar 2 dic" con "Solo lectura · no se guarda nada en este dispositivo", en lugar de "Backup del mar 2 dic · solo lectura" (decisión 5).
> - **El botón se llama "Ver un backup"**, en lugar de "Abrir un backup en modo consulta" (decisiones 1 y 9).
> - **Una cuarta entrada**, desde "Almacenamiento no disponible" (decisión 1).
> - **Con la pestaña oculta, se cierra a los 5 minutos** y no al minuto (decisión 7).

---

## 0. Decisiones (aprobadas el 15/12)

Cada una trae una propuesta, alternativas y el porqué. Las que tocan lo que se ve están pensadas para 375px y para el ancho de una PC.

| # | Tema | Propuesta | Alternativas | Por qué |
|---|---|---|---|---|
| 1 | Desde dónde se entra | Un botón **"Ver un backup"** en cuatro pantallas:<br>- **Instalá la app** (la pestaña común de la PC);<br>- **Creá tu bóveda**;<br>- **Desbloqueo**;<br>- **Almacenamiento no disponible**.<br>**No desde Home** | (b) También desde Home → Backup, para probar el backup recién hecho. (c) Solo desde la pantalla de instalación | La consulta no necesita almacenamiento, así que funciona incluso donde no hay IndexedDB (una ventana privada). Desde el desbloqueo sirve para **probar un backup en el iPhone** sin tocar la bóveda. (b) obliga a cerrar la bóveda abierta para abrir otra cosa (la sesión tiene una sola clave a la vez), y probar el backup ya lo hace "Preparar backup", que lo verifica (`PLAN-F8.md` §2) |
| 2 | Qué pide | **El archivo y la frase, y entra directo.** Sin el paso del resumen ni el botón Restaurar: la fecha va en el encabezado | (b) El resumen de F8a ("Backup del mar 2 dic: 152 movimientos…") con dos botones, Ver y Restaurar | En la pestaña de la PC, Restaurar fallaría siempre con la guardia de instalación. En el iPhone, Restaurar ya tiene su propio botón al lado. Un paso menos, y el flujo de restaurar no cambia |
| 3 | Qué se ve | **Historial, Resumen y Tarjetas**, en ese orden, y abre en Historial.<br>**No se ven:** Cargar (con "Para confirmar" y el botón Recurrentes), Importar, Backup (con el recordatorio y el aviso de almacenamiento), Ajustes (frase y Face ID) | (b) Además, Recurrentes como lista, sin botones. (c) Todas las pestañas, con todo deshabilitado | Las tres son las únicas que solo muestran datos. Las otras existen para escribir, y una pestaña con todo gris confunde más de lo que muestra. (b) suma una pantalla para ver algo que casi no cambia. Se podría agregar después sin tocar nada más |
| 4 | Cómo se ocultan los controles de escritura | **Una pantalla propia, `ViewerScreen`, que no recibe ningún `VaultStore`.** Las pantallas que comparte con Home (`HistoryScreen`, `MonthList` y `CardsScreen`) pasan a recibir `store: VaultStore \| null`, y con `null` no dibujan ningún control que escriba. El detalle por pantalla está en el §1.3 | (b) Reusar `HomeScreen` con una prop `readOnly`. (c) Pasar el store y deshabilitar los botones | Sin store, un botón que escribe **no compila**: TypeScript obliga a resolver el `null` en cada lugar, y un olvido no llega a la UI. Con (b) o (c), un olvido deja un botón que lanza `ReadOnlyVaultError`. Además, una pantalla aparte es una **lista blanca**: lo que no se agregue a propósito (como la pantalla de F6) no se ve. Y no toca `HomeScreen.tsx`, que F6 también cambia (§4) |
| 5 | El encabezado | Arriba, en la barra:<br>**"Backup del mar 2 dic"**<br>y debajo, chico: **"Solo lectura · no se guarda nada en este dispositivo"**.<br>A la derecha, **Cerrar** (en lugar de Bloquear, y sin el engranaje de Ajustes) | (b) "Billetera" arriba y un aviso aparte, debajo del menú. (c) Solo "Backup del mar 2 dic" | Lo primero que ves dice qué estás mirando y de cuándo es, así no lo confundís con tu bóveda. La segunda línea responde la pregunta de la PC prestada ("¿esto queda acá?"). Cerrar y no Bloquear, porque no hay nada para desbloquear después |
| 6 | En qué mes abre | **Historial y Resumen abren en el mes del backup** (`exportedOn`). Todo lo demás usa el **hoy real**: las flechas, "Ir a {mes actual}", los resúmenes de Tarjetas y "Ya comprometido en tarjetas" | (b) Todo en el mes de hoy, como en la bóveda. (c) Todo "como si hoy fuera el día del backup" | Con un backup de octubre, (b) abre en diciembre con "No hay movimientos en diciembre 2026", y parece que **el backup está vacío**: justo lo que no querés ver al probar uno. (c) obliga a pasar un "hoy" falso por todas las pantallas y por el dominio. Con (a), el cambio es una prop `initialMonth` en dos pantallas. Los backups suelen ser de esta semana (el recordatorio es a los 7 días), y ahí (a) y (b) coinciden |
| 7 | Auto-bloqueo | **Se cierra solo, como la app:** a los **5 minutos sin uso**. Con la pestaña oculta, a los **5 minutos** (y no al minuto, como la bóveda). Al cerrarse, la pantalla a la que volvés dice **"Se cerró el backup después de 5 minutos sin uso."** | (b) Oculta, al minuto, igual que la bóveda. (c) Sin auto-bloqueo: es solo lectura | En la PC, el uso típico es comparar con otra pestaña (el home banking, un resumen en PDF). Al minuto, cada vuelta pide elegir el archivo y tipear la frase de nuevo. Los 5 minutos sin uso siguen valiendo, oculta o no. (c), no: hay datos descifrados en memoria, y la PC puede no ser solo tuya. El aviso explica por qué volviste a la pantalla de instalación |
| 8 | Face ID | **No aplica.** La consulta se abre solo con la frase del backup: el backup no trae la copia de Face ID (`PLAN-R2cd.md`, decisión 4). Abrir y cerrar un backup **no cambia** el Face ID del dispositivo, y Ajustes no se ve | (b) Ofrecer "Ver con Face ID" si la bóveda del dispositivo tiene la misma DEK | (b) mezclaría la bóveda del dispositivo con un archivo que puede ser de otra bóveda, o de otra frase. La frase del backup es la que lo abre en cualquier lado, y es lo que querés probar |
| 9 | La pantalla de instalación en la PC | **Queda igual para el iPhone**, y abajo se agrega una sección:<br>**"¿Estás en la compu?"**<br>"Podés ver un backup sin instalar nada. Se abre en solo lectura y no se guarda nada."<br>con el botón **Ver un backup**. Sin detectar si es una PC | (b) A partir de 768px de ancho, la sección va primero (solo con CSS). (c) Detectar la PC por el navegador y mostrar solo esa parte | No hay una forma confiable de saber si es una PC, y en el iPhone (en Safari, sin instalar) ver un backup tampoco escribe nada: no molesta. (b) es una mejora barata si te parece que en la PC tiene que estar arriba. (c) se equivoca con tablets y con navegadores que mienten el agente |
| 10 | Un backup de una versión más nueva que la app | **Se rechaza, como al restaurar** (falla cerrada). En una pestaña (`detectStandalone` da `false`), el mensaje dice qué hacer: **"Este backup es de una versión más nueva de la app. Tocá «Actualizar» en el aviso de versión nueva (si no aparece, recargá la página) y probá de nuevo."** En la app instalada, el mensaje de hoy: "…Actualizala y probá de nuevo." | (b) Mostrar lo que se entienda e ignorar lo nuevo. (c) Un solo mensaje para los dos casos | Un dato nuevo puede cambiar el sentido de uno viejo, y los parsers rechazan lo que no conocen. Es la regla de `dataVersion` de toda la app. **Recargar solo no alcanza:** el service worker se registra en modo `prompt` (`vite.config.ts`), así que la versión nueva espera hasta que tocás «Actualizar» en el aviso (`UpdatePrompt`). Recargar sirve para que el aviso aparezca. **Va a pasar de verdad apenas salga F6** (`dataVersion` 7), con la PC todavía en la versión anterior |
| 11 | Cerrar | **Cerrar descarta todo** (el store, la clave y los datos) y **vuelve a la pantalla que corresponde al dispositivo**, mirándolo de nuevo: Instalá la app, Creá tu bóveda o Desbloqueo. Recargar la página da lo mismo | (b) Volver a la pantalla desde la que entraste | Mirar el dispositivo de nuevo es lo seguro: si mientras mirabas el backup otra pestaña creó o restauró una bóveda, la pantalla vieja ya no sería la correcta. En la práctica es la misma pantalla de antes |

---

## 1. Diseño

### 1.1 El store en solo lectura (`src/app/vault-store.ts`)
`PLAN-F8.md` decía "el `VaultStore` del staging, creado con `{ readOnly: true }`". Eso ya no alcanza:
- el store del staging se crea **antes** de saber si se va a ver o a restaurar;
- su `load()` **escribe** en el `MemoryAdapter`: migra `settings` a la versión actual y, si faltara `settings`, siembra.

Por eso:

```ts
export interface VaultStoreOptions {
  /** Ninguna escritura llega al adapter: todas lanzan `ReadOnlyVaultError` (F8b). */
  readonly readOnly?: boolean;
}
constructor(adapter: StorageAdapter, key: CryptoKey, options: VaultStoreOptions = {})
```

- **Una sola puerta al adapter.** Toda escritura del store pasa por un método privado, `persist(ops)`: `commit`, la siembra y la migración de `load()`. Con `readOnly`, `persist` lanza `ReadOnlyVaultError` **antes** de llamar a `adapter.transaction`.
- **La guardia, al entrar.** `enqueue` (la cola de escrituras) también lanza `ReadOnlyVaultError` con `readOnly`, antes de validar o de cifrar. Las dos lecturas que usan la cola, `exportData` y `whenIdle`, pasan a una variante sin guardia (`enqueueRead`). Así, **todo método nuevo que use `enqueue` queda bloqueado por defecto**, incluidos los de F6. Una lectura nueva tiene que pasarse a `enqueueRead` a propósito, y el test del §5 lo exige.
- **`load()` en solo lectura:**
  - **no siembra:** sin `settings`, `CorruptDataError('settings')`;
  - **migra solo en memoria:** si `settings.dataVersion` es menor que `DATA_VERSION`, el registro en memoria queda en la versión actual y el adapter no se toca.

  En la práctica no pasa: el staging ya migró. Pero así un `load()` en solo lectura nunca escribe, venga de donde venga.
- Sin `readOnly`, nada cambia: los tests actuales siguen igual.

`ReadOnlyVaultError` va en `src/app/errors.ts`, sin datos en el mensaje.

### 1.2 La sesión (`src/app/session.tsx`)
- **Estado nuevo:** `'viewing'` en `SessionStatus`.
- **`openBackupForViewing(file, passphrase): Promise<void>`:**
  1. descarta cualquier staging;
  2. corre `stageBackup` (el pipeline entero de `PLAN-F8.md` §3, sin cambios), **sin** `describeDevice`: no hace falta saber qué hay en el dispositivo, y así funciona sin IndexedDB;
  3. arma el store de la consulta con `openViewer(staged)` (nuevo, en `src/app/viewer.ts`): un `MemoryAdapter` **nuevo**, con los registros validados del staging (`staged.records`), y un `VaultStore` con `{ readOnly: true }` que vuelve a cargarlos. **Lo que se ve es lo validado**, y el store de la consulta nunca tuvo una puerta abierta;
  4. guarda `{ store, exportedOn }` en un ref propio, `viewRef`, y pasa a `'viewing'`. El `StagedBackup` se suelta ahí: **nunca entra en `stagedRef`**. Así, el `discardStagedBackup` que corre cuando se desmonta `OpenBackupFlow` (al pasar a `'viewing'`) no toca la consulta, y Restaurar no tiene nada que escribir.
- **`viewRef` es aparte de `storeRef` y `keyRef`, que quedan en `null`.** Es la parte más importante de la sesión. Varias funciones miran `storeRef.current !== null` y después escriben en el `DexieAdapter`:
  - `changePassphrase`, `faceIdCreate`, `faceIdActivate` y `disableFaceId` (la meta del dispositivo);
  - `restoreStagedBackup` (la rama "desde la bóveda abierta");
  - `exportBackup`, `markBackupShared` y `describeDevice`.

  Con el store de la consulta en `storeRef`, ver un backup desde el desbloqueo podría cambiar la bóveda del dispositivo. Con `viewRef` aparte, todas siguen viendo "no hay bóveda". Tampoco se llama a `open()`, que pide persistencia (`requestPersistence`).
- **Guardia explícita:** mientras haya consulta, `setup`, `unlock`, `unlockWithFaceId`, `restoreStagedBackup`, `stageBackup`, `changePassphrase`, `exportBackup` y las de Face ID lanzan `ReadOnlyVaultError` sin hacer nada. La UI no las ofrece; es la segunda barrera.
- **`useViewedBackup()`** (nuevo, `src/app/use-viewer.ts`): devuelve `{ snapshot, exportedOn }` con `useSyncExternalStore`, **sin el store**. La UI de la consulta no tiene cómo llamar a una escritura. `useVault` y `getStore` no cambian: con `'viewing'`, `getStore` sigue dando `null`.
- **`closeViewing()`:** vacía `viewRef`, sube `lockEpochRef` y vuelve a mirar el dispositivo con la misma función del arranque, extraída como `checkDevice()`: meta → `'locked'`, sin meta → `'setup'` o `'install-required'`, error → `'storage-unavailable'` (decisión 11).
- **Auto-bloqueo:** `useAutoLock` corre también en `'viewing'`, con 5 minutos oculta (decisión 7: `AutoLockPolicy` ya acepta `backgroundMs`, y `useAutoLock` pasa a recibir las opciones). Al dispararse, `closeViewing()` y el aviso de la decisión 7.
- **`lock()`** no se usa en la consulta (el botón es Cerrar). Si algo lo llamara en `'viewing'`, hace `closeViewing()`: pasar a `'locked'` sin mirar dejaría un desbloqueo en un dispositivo sin bóveda.
- **Otra pestaña restauró** (`BroadcastChannel`): en `'viewing'`, el aviso no cierra la consulta, porque lo que se ve no depende del dispositivo. Cerrar vuelve a mirar el dispositivo igual. Hoy `onVaultReplaced` pasa a `'locked'` sin mirar: dejaría `viewRef` lleno y una pantalla equivocada.
- La pestaña de la consulta **no manda** ningún aviso por el canal.

### 1.3 La UI
**`ViewerScreen.tsx` (nuevo):** el armazón de la consulta. Encabezado (decisión 5), el menú con tres pestañas (decisión 3) y el módulo activo. Arranca en Historial. Usa las clases de `app-header` y `module-nav` que ya existen, más dos para la segunda línea del encabezado.

Qué cambia en cada pantalla con `store === null`:

| Pantalla | Se oculta | Se ve igual |
|---|---|---|
| Historial (`HistoryScreen`) | El editor (la carga en modo editar). En cada fila, **Editar** y **Borrar**, tanto en la lista del mes como en los resultados de búsqueda | Búsqueda, filtros, flechas de mes, totales, "Cuotas y cargos de otros meses" y "· Recurrente" |
| `MonthList` (`TxRow` y `DayBlock`) | `deleting` y `onEdit` pasan a ser opcionales (`null`). Sin ellos, la fila no lleva la clase `editable` ni la columna de botones | Todo lo demás |
| Resumen (`SummaryScreen`) | Nada: no escribe | Todo. Solo suma `initialMonth` (decisión 6) |
| Tarjetas (`CardsScreen`) | **Nueva tarjeta** (el formulario entero). En cada tarjeta: **Editar**, **Archivar** y **Borrar**. En cada resumen: **Corregir fechas** (con Guardar y Quitar corrección), **Registrar pago** y **Borrar** de cada pago | Los resúmenes (actual, siguiente y último cerrado), saldos, la lista de pagos, **Ver detalle** y "En resúmenes siguientes" |

`useRowDelete(store)` y `useGuardedRun` siguen llamándose siempre (reglas de hooks). Con `store === null` no se usan.

**Las entradas (decisión 1):**
- `OpenBackupFlow` suma `mode: 'restore' | 'view'`. Con `'view'`: el título es "Ver un backup", el botón dice **Abrir el backup**, y al validar entra directo (decisión 2). La frase se limpia siempre, salga bien o mal, como hoy.
- `InstallScreen`: la sección de la decisión 9, y el flujo en lugar del contenido cuando está abierto, como en Setup.
- `SetupScreen` y `UnlockScreen`: un segundo botón, **Ver un backup**, debajo de "Restaurar un backup".
- `App.tsx`: el caso `'viewing'` en el `switch` exhaustivo. "Almacenamiento no disponible" pasa a un componente propio (`StorageUnavailableScreen`), con el botón.

**Textos:**

| Dónde | Texto |
|---|---|
| Encabezado | "Backup del mar 2 dic" / "Solo lectura · no se guarda nada en este dispositivo" / **Cerrar** |
| Instalación | "¿Estás en la compu?" / "Podés ver un backup sin instalar nada. Se abre en solo lectura y no se guarda nada." / **Ver un backup** |
| Setup y desbloqueo | **Ver un backup** |
| Almacenamiento no disponible | "Igual podés ver un backup: no hace falta guardar nada." / **Ver un backup** |
| El flujo | Título "Ver un backup", "Archivo del backup", "Frase del backup", **Abrir el backup** / Cancelar |
| Auto-bloqueo | "Se cerró el backup después de 5 minutos sin uso." |
| Versión más nueva, en una pestaña | "Este backup es de una versión más nueva de la app. Tocá «Actualizar» en el aviso de versión nueva (si no aparece, recargá la página) y probá de nuevo." |
| `ReadOnlyVaultError` | "Estás viendo un backup: no se puede modificar." (no debería verse nunca) |

Las fechas, con `formatDayLabel` de `src/domain/dates.ts`. Sin `style=` inline.

---

## 2. Seguridad

### Nada llega a IndexedDB
| Barrera | Qué la cumple | Qué pasa si falla la anterior |
|---|---|---|
| 1. El adapter | La consulta vive sobre un `MemoryAdapter` nuevo. **Nunca recibe el `DexieAdapter`** | — |
| 2. El store | `readOnly`: `enqueue` y `persist` lanzan `ReadOnlyVaultError` **antes** del adapter. `load()` en solo lectura no siembra ni escribe la migración | Aunque el store estuviera sobre Dexie, no escribiría |
| 3. La sesión | `viewRef` aparte: `storeRef` y `keyRef` quedan en `null`, y las funciones que escriben en Dexie lanzan `ReadOnlyVaultError` mientras haya consulta | La UI no puede llegar a escribir en la bóveda del dispositivo ni en su meta |
| 4. La UI | `ViewerScreen` no tiene el store (`useViewedBackup`), y las pantallas compartidas reciben `store: null`: un control que escriba no compila | — |

**Qué significa "IndexedDB queda vacío".** Hoy, cualquier pestaña crea la base `billetera` vacía al arrancar: `new DexieAdapter()` y el `getMeta()` del primer chequeo la abren, con sus tablas `meta` y `records`. F8b no cambia eso. El criterio es:
- en un origen sin bóveda: `meta` y `records` con **0 filas**, antes, durante y después de la consulta;
- en un origen con bóveda: un volcado crudo de `meta` y `records` **idéntico** antes y después.

El service worker guarda en caché solo los archivos de la app. El backup se lee con `File.text()`, nunca con `fetch`, así que no pasa por el caché. **"Nada en disco" significa "ningún dato tuyo en disco"**. La app no usa `localStorage` ni `sessionStorage`.

### La CSP no cambia
El archivo se lee con `<input type="file">` y `File.text()`: no hay conexiones, ni `blob:` con `fetch`, ni `eval`. El diff de `vite.config.ts` queda vacío. Como la CSP solo se inyecta en el build, la consulta se verifica en `preview` (§6).

### En memoria
- Mientras dura la consulta, la DEK del backup y los datos descifrados están en la memoria de la pestaña, como con la bóveda abierta. Cerrar y el auto-bloqueo sueltan las referencias. JavaScript no permite borrar la memoria a mano: queda para el recolector, igual que hoy al bloquear.
- **El *back-forward cache*:** si te vas a otra página y volvés con "Atrás", el navegador puede devolver la pestaña tal como estaba, con la consulta abierta. Al volver, el auto-bloqueo compara los tiempos y la cierra si pasaron más de 5 minutos.
- Sigue fuera del modelo, como en `PLAN-F8.md` §4: una extensión del navegador con permiso sobre el sitio, un keylogger, o alguien que use la PC mientras la consulta está abierta.

### Lo que no cambia de F8a
El pipeline de validación (`stageBackup`) es el mismo, con falla cerrada: frase incorrecta, archivo adulterado, versión desconocida y límites de tamaño dan los mismos errores, y nunca se muestra nada a medias.

---

## 3. Archivos

| Archivo | Cambio | ¿Lo toca F6? |
|---|---|---|
| `src/app/errors.ts` | `ReadOnlyVaultError` | No se sabe (no hay plan de F6 todavía). Si agrega un error, el choque es al final del archivo |
| `src/app/vault-store.ts` | `VaultStoreOptions`, `persist`, `enqueue` con guardia, `enqueueRead`, `load()` en solo lectura | **Sí:** la colección nueva, sus métodos y `DATA_VERSION = 7` |
| `src/app/viewer.ts` (nuevo) | `openViewer(staged)` | No |
| `src/app/use-viewer.ts` (nuevo) | `useViewedBackup()` | No |
| `src/app/session.tsx` | `'viewing'`, `viewRef`, `openBackupForViewing`, `closeViewing`, `checkDevice`, guardias, auto-bloqueo y el aviso entre pestañas | Probablemente no |
| `src/app/use-auto-lock.ts` | Recibe las opciones de `AutoLockPolicy` (decisión 7) | No |
| `src/app/index.ts` | Exports | Probablemente: choque al final del archivo |
| `src/ui/ViewerScreen.tsx` (nuevo) | El armazón de la consulta | No, pero ver §4 |
| `src/ui/App.tsx` | `'viewing'` y `StorageUnavailableScreen` | No |
| `src/ui/OpenBackupFlow.tsx` | `mode: 'view'` | No |
| `src/ui/InstallScreen.tsx`, `SetupScreen.tsx`, `UnlockScreen.tsx` | Las entradas | No |
| `src/ui/HistoryScreen.tsx` | `store: VaultStore \| null` e `initialMonth` (decisión 6) | No, salvo que F6 muestre objetivos en el Historial |
| `src/ui/MonthList.tsx`, `CardsScreen.tsx` | `store: VaultStore \| null` (en `MonthList`, `deleting` y `onEdit` opcionales) | No, salvo que F6 muestre objetivos en Tarjetas |
| `src/ui/SummaryScreen.tsx` | `initialMonth` | **Posible:** `PLAN-F7.md` dejó afuera "el avance de objetivos, que depende de F6" |
| `src/ui/error-messages.ts` | `ReadOnlyVaultError` y el mensaje de la versión más nueva en una pestaña | Probablemente: mensajes nuevos |
| `src/styles.css` | Las clases del encabezado y de la sección de la PC | **Sí:** choque esperable al final del archivo |
| `src/ui/HomeScreen.tsx` | **Nada** | Sí: por eso F8b no lo toca |
| Tests | `src/app/read-only.test.ts` (nuevo) y `src/app/viewer.test.ts` (nuevo); casos nuevos en `src/ui/error-messages.test.ts` | Los dos nuevos, no. `error-messages.test.ts`, probablemente |

**No se tocan:** `src/backup/`, `src/app/backup.ts`, `src/storage/`, `src/domain/`, `vite.config.ts`, `package.json` ni `package-lock.json`.

---

## 4. Coordinación con F6 (objetivos)

Supuesto, porque F6 todavía no tiene plan: sube `dataVersion` a 7, agrega una colección, y toca `vault-store.ts`, `backup.ts`, `format.ts`, `HomeScreen.tsx` y `styles.css`.

- **F8b no depende de la colección de F6.** `openViewer` carga lo que traiga el backup con el mismo `VaultStore`. Si F6 entra primero, un backup v7 se ve sin cambios en F8b. Si entra después, F6 suma su colección al store y la consulta la carga sola.
- **Los métodos nuevos de F6 quedan bloqueados en la consulta sin hacer nada**, porque usan `enqueue` (§1.1). Si F6 agrega una **lectura** que use la cola, la tiene que pasar a `enqueueRead`: si no, el test del §5 falla y lo avisa.
- **Punto de coordinación (pantalla):** si F6 agrega una pantalla o una pestaña, **en la consulta no aparece** hasta que alguien la sume a `ViewerScreen` (es una lista blanca, decisión 4). Para sumarla, la pantalla tiene que aceptar `store: null` y ocultar sus controles de escritura, como Tarjetas. Lo hace el que mergee segundo, o un cambio chico aparte.
- **Punto de coordinación (Resumen):** si F6 muestra el avance de objetivos en el Resumen, ese bloque tiene que verse sin escribir nada. Si tiene botones, con `store === null` no se dibujan.
- **Choques de texto esperables:** `vault-store.ts` (F8b cambia el constructor, `load()`, `enqueue` y las dos lecturas; F6 agrega métodos y la colección: son zonas distintas), y los finales de `styles.css`, `src/app/index.ts` y `error-messages.ts`.
- **Orden:** cualquiera. Si F6 entra antes, F8b se rebasa sobre `main` antes de tocar `vault-store.ts`.

---

## 5. Tests

**`src/app/read-only.test.ts` (nuevo):**
1. **Ninguna escritura llega al adapter.**
   - Se carga un store con datos (cuentas, una tarjeta con un pago, movimientos, una regla) y después se crea otro, con `readOnly`, sobre un adapter **espía**: sus métodos de escritura (`transaction`, `put`, `delete`, `initMeta`, `replaceVault`, `swapVault` y `updateMeta`) cuentan las llamadas y lanzan.
   - Se recorren **todos** los métodos de `VaultStore.prototype` contra una **lista explícita de lecturas**: `constructor`, `load`, `exportData`, `whenIdle`, `enqueueRead` y las privadas que no escriben (`loadAll`, `emit`, y `seedIfNeeded`, que con `settings` presente no hace nada y sin él pasa por `persist`: lo cubre el test 4). `getSnapshot` y `subscribe` no están en el prototipo: son propiedades de la instancia. Cada uno de los demás, llamado con argumentos de relleno, da `ReadOnlyVaultError` (síncrono o como promesa rechazada).
   - Al final: **0 llamadas** de escritura al espía, el snapshot es el mismo objeto y ningún suscriptor recibió un aviso.
   - Un método nuevo que no esté en la lista de lecturas tiene que lanzar: así, el test cubre solo los de F6.
2. La guardia corre **antes** de validar: `createTransaction` con datos inválidos da `ReadOnlyVaultError`, no `ValidationError`.
3. **`load()` en solo lectura de una versión vieja:** un volcado de `dataVersion` 5 carga, el `settings` exportado dice 6, y el volcado crudo del adapter es **idéntico** antes y después.
4. `load()` en solo lectura **sin `settings`**: `CorruptDataError('settings')`, y no se sembró nada.
5. `exportData` y `whenIdle` funcionan con `readOnly`.

**`src/app/viewer.test.ts` (nuevo, con fake-indexeddb):**

6. Un backup armado con `sealBackup`, pasado por `stageBackupWithKey` y `openViewer`: el snapshot de la consulta es igual al de la bóveda original (`toStrictEqual`, con cada colección ordenada por id).
7. **Ningún camino de la consulta abre IndexedDB:** `indexedDB.databases()` no cambia después de validar y abrir la consulta.
8. Un backup con `dataVersion` 7 da `UnsupportedDataVersionError` y no arma ninguna consulta.
9. Un backup v5 (sin `recurringRules`) se ve con `recurringRules: []`.

**`src/ui/error-messages.test.ts` (compartido):**

10. `ReadOnlyVaultError` tiene su propio mensaje, y la variante "en una pestaña" de la versión más nueva también, sin `error.message`.

**Sin tests nuevos para la sesión ni los componentes** (el entorno es node, como en F8a): la lógica vive en `vault-store.ts` y `viewer.ts`. Las cuatro barreras del §2 se revisan en el diff (§6, paso 2).

---

## 6. Verificación

1. **Implementer:** `npm run typecheck`, `npx eslint . --ignore-pattern ".claude/**"`, `npx vitest run --exclude ".claude/**" --exclude "**/node_modules/**"` y `npm run build`, en verde. Sin `any`, sin `style=` y sin dependencias nuevas; el diff de `vite.config.ts`, vacío.
2. **Líder, revisión del diff,** con foco en:
   - el store de la consulta nunca toca el `DexieAdapter`;
   - `storeRef` y `keyRef` quedan en `null` durante la consulta;
   - toda escritura del store pasa por `persist`;
   - `ViewerScreen` no recibe ni consigue un `VaultStore`.
3. **Navegador. Nunca en el puerto 5173: ahí hay una bóveda con datos.** Dos orígenes propios y vacíos (IndexedDB es por puerto):
   - **El backup de prueba, en `dev` en el puerto 5190** con `VITE_ALLOW_BROWSER=true`: crear una bóveda con una frase de prueba y datos inventados (gastos en ARS y USD, una tarjeta con una compra en 3 cuotas y un pago, un ingreso, una regla recurrente), y Backup → **Descargar el archivo**.
   - **La pestaña común de la PC, en `preview` en el puerto 4190** (con la CSP del build), a **375×812** y a **1280×800**:
     - antes de abrir nada, `meta` y `records` tienen 0 filas;
     - Instalá la app → **Ver un backup** → el archivo y la frase;
     - solo están Historial, Resumen y Tarjetas, y abre en Historial, en el mes del backup;
     - no hay Editar ni Borrar en las filas (tampoco en la búsqueda), ni Nueva tarjeta, Editar, Archivar, Borrar, Corregir fechas o Registrar pago en Tarjetas;
     - Ver detalle, los filtros, la búsqueda y el selector Flujo | Consumo funcionan;
     - durante la consulta y después de Cerrar, `meta` y `records` siguen con 0 filas;
     - Cerrar vuelve a Instalá la app; recargar no deja nada;
     - frase incorrecta: el mensaje, y nada cambia;
     - en la consola, ninguna violación de CSP ni error;
     - sin desborde horizontal a 375px ni a 320px.
   - **Desde el desbloqueo, en el mismo `dev` 5190** (con su bóveda): volcar `meta` y `records`, Desbloqueo → **Ver un backup** → ver → Cerrar → vuelve al desbloqueo, el volcado es **idéntico**, y la frase de la bóveda desbloquea como siempre.
   - El auto-bloqueo de 5 minutos lo cubren los tests de `AutoLockPolicy`. En el navegador alcanza con revisar que `useAutoLock` esté activo en `'viewing'`.
4. **Usuario, en la PC:**
   1. Abrí la dirección de la app en Chrome o Edge, en una pestaña común. Abajo de las instrucciones del iPhone tocá **Ver un backup**.
   2. Elegí el backup (desde iCloud para Windows, o copiado a mano) y escribí la frase. Si tiene `ñ` o tildes, tipeala en Windows: tiene que abrir igual.
   3. Ves el Historial, el Resumen y las Tarjetas, sin botones para cargar, editar o borrar.
   4. Pasá a otra pestaña un par de minutos y volvé: sigue abierto.
   5. Cerrar te devuelve a la pantalla de instalación. Recargá: no queda nada.
5. **Usuario, en el iPhone:** desde el desbloqueo, **Ver un backup** con el último backup → mirá el Historial → Cerrar → entrá con Face ID como siempre. La bóveda no cambió.

---

## 7. Riesgos
1. **Confundir el backup con la bóveda:** en el iPhone, la consulta se ve muy parecida a la app. Lo mitigan el encabezado (decisión 5), que no haya pestaña Cargar y el botón Cerrar en lugar de Bloquear.
2. **Una pantalla nueva que se olvide de la consulta:** lo evita la lista blanca de `ViewerScreen`. Lo peor que puede pasar es que una pantalla nueva no se vea en la consulta (§4).
3. **Una lectura nueva del store bloqueada por error:** si F6 u otra fase lee usando `enqueue`, la consulta daría `ReadOnlyVaultError` en esa pantalla. Lo detecta el test 1.
4. **Una PC con una versión vieja en caché:** un backup más nuevo no abre hasta recargar (decisión 10). Es una molestia, no una pérdida.
5. **Memoria en la PC:** el backup entero se descifra en memoria dos veces (el staging y la consulta), y el staging se suelta enseguida. Con el máximo de 32 MiB y unos pocos MB reales, alcanza.
6. **Datos a la vista en una PC compartida:** el auto-bloqueo de 5 minutos los acota, pero no los evita si alguien se sienta mientras está abierta. Es el mismo límite que con el iPhone desbloqueado.

---

## 8. Desvíos de la implementación (15/12)
1. **El mensaje de la versión más nueva en una pestaña vale también para restaurar**, no solo para ver: `backupErrorMessage(error, { inTab })` elige el texto con `detectStandalone`. En una pestaña, restaurar igual falla antes por la guardia de instalación (salvo en `dev`).
2. **Las dos pistas del formulario van en un solo párrafo** ("Es la frase que tenía la billetera… Se abre en solo lectura: no se guarda nada en este dispositivo."): separadas dejaban un hueco grande a 375px.
3. **`useBackupFlow` suma `mode` y `openView()`**; `open()` sigue abriendo Restaurar, así `BackupScreen.tsx` no cambia.
4. **`EMPTY_SNAPSHOT` pasa a exportarse desde `use-vault.ts`** (lo usa `useViewedBackup`). F6 probablemente agrega su colección a esa constante: el choque, si lo hay, es de una línea.
5. **`detectStandalone` se exporta** desde `src/app/index.ts`, para el mensaje del desvío 1.
6. **`useAutoLock` recibe `backgroundMs`** como tercer parámetro opcional, en lugar de un objeto de opciones: un número no cambia de identidad entre renders.
7. **"Fechas fijas: tiene pagos"** (el candado de Tarjetas) tampoco se ve en la consulta: solo explica por qué no se pueden corregir las fechas.
8. **Tests:** 590 en 37 archivos (14 nuevos): `src/app/read-only.test.ts` (8), `src/app/viewer.test.ts` (5) y un caso nuevo en `src/ui/error-messages.test.ts`. El rechazo de un backup más nuevo se prueba contra `DATA_VERSION + 1`, así no se rompe cuando F6 suba a 7. Un test aparte comprueba que cualquier `commit` en solo lectura da `ReadOnlyVaultError`, sea de la colección que sea.
9. **Riesgo nuevo (casi inalcanzable):** si otra pestaña avisa "bóveda reemplazada" justo mientras `closeViewing` está mirando el dispositivo (unos milisegundos), el aviso cancela esa mirada y la pantalla queda en "Cargando…" hasta recargar. No se arregla ahora: hace falta que dos pestañas coincidan en ese instante.
