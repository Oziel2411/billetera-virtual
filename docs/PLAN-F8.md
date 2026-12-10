# Plan de implementación — F8 (Backup cifrado: exportar e importar)

> Producto: `docs/PLAN.md:21`, `:23`, `:27`, `:28` y `:98`. Base técnica: `docs/PLAN-F0-F1.md` (cifrado, AAD y `StorageAdapter`), `docs/PLAN-F2.md` (carga con falla cerrada y `dataVersion`), `docs/PLAN-F4.md` (`dataVersion` 2) y `docs/PLAN-F4b.md` (`dataVersion` 3).
> Alcance: exportar un archivo cifrado desde el iPhone a Archivos o iCloud Drive, con descarga como alternativa; restaurarlo con falla cerrada; recordatorio a los 7 días; abrir un backup en la PC en modo consulta.
> **Fuera de alcance:** backups automáticos (una PWA en iOS no corre en segundo plano), sincronización, mezclar un backup con los datos actuales, cambiar la frase de la bóveda, exportar en claro (CSV) y compresión.
> Estado al 10/12/2026: el usuario aprobó el plan. F4b ya está en `main` (`3deb4c2`), así que F8a se puede implementar entera sobre ese `main`.

---

## 0. Decisiones (confirmadas)

> Estado al 10/12/2026: el usuario aprobó las seis propuestas tal como están.

| # | Tema | Propuesta | Alternativas | Por qué |
|---|---|---|---|---|
| 1 | Frase del backup | **La misma frase de la bóveda, reusando su clave y su salt.** Exportar no pide la frase. Abrir o restaurar el backup, sí | (b) La misma frase, pero pedida en cada backup y derivada con un salt nuevo. (c) Una frase propia del backup | El riesgo número uno es olvidar una frase (`PLAN.md:109`). Con (c) hay dos frases, y la del backup se usa tan poco que se olvida: te enterás el día que la necesitás. (b) no suma seguridad real: si alguien adivina la frase, abre la bóveda y todos los backups, cualquiera sea el salt. Lo único que agrega es tipear la frase y esperar ~1 s de PBKDF2 en cada backup, y eso desalienta el hábito semanal. Consecuencia: un backup se abre con la frase que tenía la bóveda el día en que se hizo |
| 2 | Formato y versiones | **Un `.json` con un sobre mínimo en claro** (`format`, `formatVersion`, KDF con su salt, verificador y payload). **Todo lo demás va cifrado en un único payload**, incluido `dataVersion`. Hay dos versiones independientes: `formatVersion` (el sobre) y `dataVersion` (los datos, adentro del payload) | (b) Copiar los registros cifrados de IndexedDB tal como están. (c) Un formato binario propio | (b) deja en claro el nombre de cada colección, cuántos registros tiene, sus ids y el tamaño de cada uno: alcanza para estimar cuántos gastos cargás por mes. (c) no gana nada para unos pocos MB y es más difícil de inspeccionar y de testear. `.json` es lo que ya dice `PLAN.md:27`, y es un tipo que iOS debería poder guardar en Archivos (se verifica en el paso 1 de la checklist, §8) |
| 3 | Importar en la PC | **Modo consulta:** el backup se descifra en memoria y se muestra en solo lectura. No se escribe nada en la PC, y al cerrar o bloquear no queda nada | Restaurar en la PC (una copia editable) | No hay sincronización: lo que cargaras en la PC nunca llegaría al iPhone, y tendrías dos versiones que se separan sin aviso. El iPhone es la única fuente de verdad (`PLAN.md:8`). Además, el modo consulta funciona en una pestaña común sin instalar nada, y sirve para **probar un backup** sin riesgo |
| 4 | Importar sobre datos existentes | **Reemplazo total, atómico y con confirmación explícita.** Nunca se mezcla. La confirmación muestra el backup (fecha y cantidades) y lo que hay ahora, y pide marcar "Entiendo que se borran los datos actuales". **Después de restaurar, la frase de ese dispositivo pasa a ser la del backup** | (b) Mezclar por id. (c) Restaurar solo sobre un dispositivo vacío | Para mezclar harían falta fechas de modificación y marcas de borrado, y no existen: un gasto que borraste volvería del backup, y dos versiones del mismo registro no se pueden ordenar. (c) obliga a borrar a mano antes de restaurar, y eso es más peligroso que un reemplazo atómico. La frase cambia porque la bóveda restaurada es la del backup, con su salt y su verificador: es la única forma de escribir exactamente lo que se validó (§3) |
| 5 | Alcance | Partir en **F8a** (exportar, restaurar y recordatorio: la garantía contra la pérdida de datos) y **F8b** (modo consulta en la PC) | Todo junto | F8a ya es la garantía completa y conviene que salga primero. F8b suma el estado `'viewing'` de la sesión y una prop `readOnly` en `MonthList` y `CardsScreen`, los dos archivos que F4b más está cambiando (§6). Separarla achica el primer cambio y su revisión |
| 6 | Orden | **Ya, en una sesión aparte y en paralelo con F4b:** `src/backup/` (formato, base64 y errores), `MemoryAdapter`, `replaceVault` y `restoreVault`, con sus tests. **Después de mergear F4b a `main`:** todo lo demás (`backup.ts`, `vault-store.ts`, `session.tsx` y las pantallas) | Todo después de F4b | Esas cuatro piezas no tocan ningún archivo de F4b ni dependen de la v3. El resto sí: `backup.ts` y la sesión usan `exportData` y `markBackup` (en `vault-store.ts`, que es compartido), y los tests de versiones necesitan `DATA_VERSION = 3`. F8a toca cinco de los siete archivos compartidos del §6, así que no puede ir entera en paralelo |

---

## 1. Formato del archivo

### Sobre (lo único en claro)
```json
{
  "format": "billetera-backup",
  "formatVersion": 1,
  "kdf": { "name": "PBKDF2", "hash": "SHA-256", "iterations": 600000, "salt": "<base64>" },
  "verifier": { "iv": "<base64>", "ciphertext": "<base64>" },
  "payload": { "iv": "<base64>", "ciphertext": "<base64>" }
}
```
- Nombre: `billetera-backup-AAAA-MM-DD.json`, con la fecha de Buenos Aires. Tipo `application/json`.
- `kdf` y `salt` son los de la meta de la bóveda (decisión 1). No son secretos: sin la frase no sirven.
- `verifier` es una copia del verificador de la bóveda (AAD `billetera/v1/meta/verifier`). Sirve para distinguir "esa frase no abre este backup" de "el archivo está dañado", como `checkVerifier` en el desbloqueo. También completa la meta al restaurar.
- **`formatVersion: 1` implica `cryptoVersion: 1`** (PBKDF2-SHA256 → AES-GCM-256, frase en NFC, el AAD de cada registro). El sobre no lo repite, y la meta que se restaura lleva `cryptoVersion: 1`. Si algún día cambia el cifrado de la bóveda, cambia también el formato del backup.
- `payload` se cifra con AES-GCM, con un IV nuevo y el AAD `billetera/v1/backup/format-1`. Es un **literal fijo del formato 1**, no una llamada a `aadFor`, porque el texto de `aadFor` cambiaría si sube `CRYPTO_VERSION`.
  - **Separación de dominios:** ninguna colección se llama `backup` (el nombre queda reservado) y los ids de los registros son UUID. Por eso un payload nunca puede pasar por un registro de la bóveda ni al revés, aunque usen la misma clave.
  - **`formatVersion` va atado al AAD:** si alguien cambia el número del sobre, el payload no descifra. Un formato futuro usará `format-2`.
- Base64 estándar, con relleno y sin espacios. El decodificador es estricto (`atob` a secas acepta espacios): se valida con una regex y un largo múltiplo de 4.
- El sobre tiene **exactamente** esas claves, y `kdf` las suyas. Una clave de más o de menos es un error.

### Payload (cifrado)
```ts
interface BackupPayload {
  readonly kind: 'billetera-backup-payload';
  readonly dataVersion: number;   // igual a settings.dataVersion
  readonly exportedOn: LocalDate; // hoy, en Buenos Aires
  readonly collections: {
    readonly settings: readonly unknown[];   // exactamente 1, con SETTINGS_ID
    readonly accounts: readonly unknown[];
    readonly categories: readonly unknown[];
    readonly cards?: readonly unknown[];     // obligatoria desde dataVersion 2
    readonly transactions: readonly unknown[];
  };
  readonly pad: string;           // solo espacios
}
```
- Las entidades van tal como las tiene el store en memoria: ya validadas por los parsers y con las claves desconocidas conservadas.
- **Relleno:** `pad` agrega espacios hasta que el JSON, medido en bytes UTF-8, sea un múltiplo de 16 KiB. Así, el tamaño del archivo solo revela el volumen de datos en escalones de decenas de movimientos, y no cada gasto nuevo.

### Versiones
- **`formatVersion`** (hoy, 1). Se chequea **antes de derivar la clave**. Un número mayor da `UnsupportedBackupFormatError` ("versión más nueva"). Cualquier otro valor (0, `"1"`, 1,5) da `BackupFormatError`.
- **`dataVersion`.** Se lee después de descifrar. Si es mayor que `DATA_VERSION`, da `UnsupportedDataVersionError`. Las versiones 1, 2 y 3 se aceptan, y la compatibilidad la resuelve el mismo `load()` del desbloqueo (§3), con la migración de `settings` que ya existe.
- **Ningún backup real va a traer 1 o 2.** `load()` migra `settings` a la versión actual antes de que se pueda exportar, y F8 sale con `DATA_VERSION = 3` (`docs/PLAN-F4b.md` §2). Los tests de v1 y v2 usan payloads armados a mano. Igual se exigen: prueban que importar pasa por la misma compatibilidad que desbloquear.
- **Regla a futuro:** cada vez que suba `DATA_VERSION`, se agrega a `backup.test.ts` un payload de la versión anterior.

### Límites (se chequean antes de derivar)
| Qué | Límite | Por qué |
|---|---|---|
| Tamaño del archivo | ≤ 32 MiB (`MAX_BACKUP_BYTES`), mirando `file.size` antes de leer | Un archivo enorme colgaría la app. Los datos reales son de unos pocos MB |
| `iterations` | Entero entre 600.000 (`MIN_KDF_ITERATIONS`) y 10.000.000 (`MAX_BACKUP_KDF_ITERATIONS`) | El mínimo es la regla de `assertMetaValid`: nunca se restaura una meta que `unlockVault` rechace. El máximo evita un archivo que cuelgue la app derivando |
| `salt` | 16 a 64 bytes | Mismo mínimo que la bóveda |
| `iv` | 12 bytes | AES-GCM |
| `ciphertext` | ≥ 16 bytes | Es el largo del tag de GCM |

---

## 2. Exportar

### Flujo en el iPhone
Home → **Backup** → pantalla Backup:
1. Estado: "Último backup: mar 2 dic" o "Todavía no hiciste ningún backup".
2. **Preparar backup:** arma el archivo y **lo verifica** antes de ofrecerlo.
   - Tarda milisegundos: no hay PBKDF2, porque la clave ya está en memoria.
   - La verificación corre el mismo pipeline de la importación (§3), salvo el KDF. Después compara los ids de cada colección con los del store.
   - Si algo no coincide, no se ofrece el archivo: "No se pudo preparar el backup. Probá de nuevo."
   - Si sale bien: "Backup listo: 152 movimientos, 2 tarjetas."
3. **Guardar en Archivos:** `navigator.share({ files: [file] })` → hoja de compartir → Guardar en Archivos → iCloud Drive.
   - **Por qué son dos toques:** iOS exige que `share()` se llame durante el gesto del usuario. Si antes hay trabajo asincrónico (cifrar, verificar), el gesto puede vencer y `share()` falla con `NotAllowedError`. Con el archivo ya preparado, el segundo toque llama a `share()` directamente.
   - Si `share()` se resuelve, se guarda `lastBackupOn = hoy`. **Eso significa "se compartió", no "se guardó":** la app no puede saber qué elegiste en la hoja. Si cancelás (`AbortError`), no se guarda nada.
   - Si la app se bloqueó mientras la hoja estaba abierta, `markBackupShared` ya no tiene store: no guarda `lastBackupOn`, no lanza, y el aviso sigue. Es una falla del lado seguro, y el archivo compartido es válido igual.
   - El botón aparece solo si `navigator.canShare?.({ files: [file] })` da `true`.
4. **Descargar el archivo:** siempre visible como alternativa (es el camino principal en la PC).
   - Usa `URL.createObjectURL`, un `<a download>` creado con `document.createElement` y `click()`, y `revokeObjectURL` al final.
   - Una descarga no pasa por `connect-src`. Igual, se verifica en `preview` (§8).
   - Se marca `lastBackupOn` al tocar, porque tampoco se puede saber si el archivo se guardó.

### De dónde salen los datos
- `VaultStore.exportData()` entra en la cola de escrituras, así que ve el estado posterior a cualquier escritura pendiente. Devuelve las colecciones desde la memoria. La memoria y el disco coinciden, porque el snapshot cambia recién después de confirmar la transacción (`PLAN-F2.md` §3).
- Exportar desde la memoria es seguro gracias a la carga con falla cerrada. Si un registro estuviera dañado, la bóveda no habría abierto, así que un backup nunca sale incompleto sin aviso (`PLAN-F2.md:19`).
- `settings` pasa a quedar en memoria después de cargar (hoy se descarta), para exportarlo con sus claves desconocidas.
- La clave nunca sale de `session.tsx`. La sesión arma el archivo con la clave de su `useRef` y la meta de `adapter.getMeta()`, y le pasa a la UI un `File`, que solo tiene datos cifrados.

### Recordatorio (`PLAN.md:28`)
- Se agrega `settings.lastBackupOn?: LocalDate`. `parseSettings` lo valida si está: una fecha inválida da `InvalidEntityError`, con falla cerrada como el resto. Las demás claves desconocidas se siguen conservando.
- **No sube `dataVersion`.** Una app anterior conserva la clave sin entenderla (`parseSettings` hace `...value`), y ningún cálculo cambia. La regla de F4a y F4b es subir la versión solo si una app vieja interpretaría mal los datos.
- `backupReminder(lastBackupOn, today): 'never' | 'due' | 'ok'` es una función pura. Da `'due'` si `today > addDays(lastBackupOn, 7)`, o sea, si pasaron más de 7 días. Si `addDays` da `null` (el final del rango, en 2100), da `'ok'`: hoy no puede ser posterior. Usa `addDays` y `compareDates`, que ya existen en `dates.ts`, así que no hace falta una función nueva de fechas.
- `VaultSnapshot.lastBackupOn: LocalDate | null`, para que el aviso desaparezca apenas compartís el archivo.
- En Home, arriba de la carga rápida:
  - con `'never'`: "Todavía no hiciste ningún backup. Si el iPhone borra los datos, no hay forma de recuperarlos." y el botón **Hacer backup**;
  - con `'due'`: "Tu último backup es del mar 2 dic. Hacé uno nuevo." y el botón **Hacer backup**;
  - el aviso de `persistence === 'denied'` queda como está.
- Al restaurar, `lastBackupOn` pasa a ser el `exportedOn` del backup restaurado: ese archivo existe y es un backup válido de exactamente esos datos. Sin este cambio, el backup trae la fecha del backup *anterior* (se marca después de compartir), y Home diría "Todavía no hiciste ningún backup" justo después de restaurar uno. Cambio aprobado por el usuario el 10/12, después de F8a.
  - Es una escritura aparte, después de restaurar y de abrir la bóveda (y antes de mostrar Home): no cambia los registros validados, que se escriben tal cual.
  - Solo avanza la fecha, nunca la atrasa, y nunca pasa de hoy (`restoredBackupDate`).
  - Si esa escritura falla, se ignora: el aviso sigue, como con `markBackupShared`.
  - Si el backup tiene más de 7 días, el aviso aparece igual, como corresponde.

---

## 3. Importar con falla cerrada

### Entradas
| Desde | Qué ofrece | Por qué |
|---|---|---|
| Crear bóveda (Setup) | Restaurar | Es el caso real: iOS borró los datos, abrís la app y te pide crear una bóveda. Sin esta entrada, el backup no sirve |
| Desbloqueo | Restaurar | El mensaje de datos dañados ya dice "restaurá un backup" (`error-messages.ts:23`), y con datos dañados no se llega a Home |
| Pantalla Backup | Restaurar | Volver a un estado anterior |
| Pantalla de instalación (pestaña del navegador, F8b) | Ver en modo consulta | La PC (decisión 3) |
| Setup y desbloqueo (F8b) | Ver en modo consulta | Probar un backup sin tocar nada |

Todas usan el mismo flujo (`OpenBackupFlow`): elegir el archivo, escribir la frase, validar todo, ver el resumen y elegir la acción.

### Pipeline: se valida todo antes de escribir
`stageBackup(file, passphrase)` en `src/app/backup.ts`:
1. Comprueba que `file.size <= MAX_BACKUP_BYTES` y lee el archivo con `file.text()`. **Nunca con `fetch` sobre una URL `blob:`**, que `connect-src 'self'` bloquearía.
2. `JSON.parse` y `parseEnvelope`: la forma exacta, las versiones y los límites del §1. La meta del sobre se valida con `assertMetaValid` de `vault.ts`, que pasa a exportarse.
3. `deriveKey(passphrase, salt, iterations)`. La frase se normaliza a NFC, así que una frase con `ñ` tipeada en Windows deriva la misma clave (`PLAN-F0-F1.md:107`).
4. `checkVerifier`: si da `false`, `WrongPassphraseError`.
5. Descifra el payload. Si falla (`DecryptionError`), da `CorruptBackupError`: la frase es correcta, pero el archivo cambió.
6. `parsePayload`, **antes de tocar ningún almacenamiento**:
   - `kind` correcto, y `dataVersion` entero ≥ 1. Si es mayor que `DATA_VERSION`, `UnsupportedDataVersionError`.
   - Solo colecciones conocidas, y están todas las de esa versión (`cards`, desde la 2).
   - Cada elemento es un objeto con un `id` UUID, y no hay ids repetidos dentro de una colección: IndexedDB los pisaría sin avisar.
   - `settings` tiene **exactamente un** registro, con `SETTINGS_ID`, y su `dataVersion` es igual al del payload. **Esto es obligatorio:** sin `settings`, `load()` sembraría las categorías por defecto y un backup vacío pasaría como una bóveda nueva.
   - `exportedOn` es una `LocalDate` y `pad` tiene solo espacios.
7. **Staging:** crea un `MemoryAdapter` nuevo y le hace `initMeta` con la meta del sobre. Cifra cada entidad con `EncryptedRepo.preparePut` (IV nuevo y AAD de su colección y su id) y las escribe en una sola `transaction`.
8. `new VaultStore(memory, key).load()`: **la misma validación que el desbloqueo**, con los parsers de cada entidad, la versión y la migración de `settings`. Si algo falla, da `CorruptBackupError` o `UnsupportedDataVersionError`.
9. Devuelve `StagedBackup { meta, records, key, store, summary }`. `records` son los registros del `MemoryAdapter` **después** de la migración, tal cual están: eso es lo que se va a escribir.

`summary` = `{ exportedOn, dataVersion, counts: { accounts, categories, cards, transactions }, lastTransactionOn }`, más el estado del dispositivo: `'empty'`, `'orphans'` (registros sin meta) o `'vault'`.

**La clave no sale de la sesión.** `session.tsx` llama a `stageBackup` y guarda el `StagedBackup` en un `useRef`, igual que la clave (`PLAN-F0-F1.md`, `session.tsx`). A la UI le pasa solo el `summary`.

**El staging también se bloquea.** Hoy el auto-bloqueo corre solo en `unlocked` (`session.tsx:117`). Con F8 corre también mientras haya un staging (un estado booleano `staged`), porque ahí hay una clave derivada y datos descifrados en memoria, aunque se esté en Setup o en el desbloqueo. Al dispararse:
- descarta el staging, incluida su clave;
- si la bóveda estaba desbloqueada, bloquea como siempre;
- en Setup o en el desbloqueo, cierra el flujo y deja la misma pantalla.

`stageBackupWithKey(text, key)` es el mismo pipeline **sin el paso 3** (el KDF): el verificador se chequea igual. Lo usan los tests y la verificación al exportar del §2, que así también comprueba el verificador que después se escribe en la meta.

### Restaurar: nunca a medias y nunca sin confirmación
`restoreVault(adapter, staged, ctx, { replaceExisting })` en `vault.ts`:
1. **Guardia de instalación** (`canCreateVault(ctx)`), igual que `createVault`: restaurar crea una bóveda, y en una pestaña de Safari se perdería. Si no pasa, `InstallGuardError`.
2. **Estado del dispositivo** (`getMeta()` y `countRecords()`). Si hay meta **o** registros, aunque sean huérfanos, y `replaceExisting` no es `true`, da `VaultExistsError` sin escribir nada. **Lo único que pone `replaceExisting: true` es el checkbox de la confirmación.**
3. `adapter.replaceVault(staged.meta, staged.records)`: **una sola transacción de Dexie sobre `meta` y `records`**, con `records.clear()`, `meta.put(meta)` y `records.bulkPut(records)`. Si algo falla (cuota llena, un registro que IndexedDB rechaza), la transacción aborta y el dispositivo queda **exactamente como estaba**.
4. La sesión abre la bóveda nueva con `open(key)`: un `VaultStore` sobre IndexedDB vuelve a cargar y validar lo escrito.

Garantías:
- `replaceVault` es la **única** operación que pisa una meta: `initMeta` sigue usando `add` y lanzando `VaultExistsError` (`PLAN-F0-F1.md:108`). Se documenta en el JSDoc, y solo la llama `restoreVault`.
- Entre la validación y la escritura no se vuelve a cifrar nada: se escriben los mismos bytes que pasaron el `load()` del paso 8. **Lo validado es lo escrito.**

### Confirmación (textos de UI)
Si el dispositivo está vacío (Setup sin registros huérfanos), hay un solo botón: **Restaurar**. Si tiene datos:

> **Reemplazar los datos de este dispositivo**
> Backup del mar 2 dic: 152 movimientos, 2 tarjetas y 4 cuentas. Último movimiento: lun 1 dic.
> En este dispositivo hay 160 movimientos.
> Se borran los datos actuales y se reemplazan por los del backup. Después vas a desbloquear con la frase del backup.
> ☐ Entiendo que se borran los datos actuales
> **[Reemplazar]** (deshabilitado hasta marcar el checkbox) · [Cancelar]

- Desde el desbloqueo no se sabe qué hay, porque la bóveda está cerrada. La línea del medio dice "Se reemplaza la bóveda de este dispositivo, con todo lo que tenga."
- Si hay registros huérfanos: "Hay datos en este dispositivo que no se pueden abrir. Restaurar los borra."
- Desde la pantalla Backup se sugiere antes "¿Querés guardar primero un backup de lo que tenés ahora?", con el botón **Preparar backup**.

### Durante y después
- **Desde Home:** la sesión descarta el store actual (como `lock()`), muestra "Restaurando…", reemplaza y abre la bóveda nueva. Si `replaceVault` falla, la sesión pasa a `locked` y muestra "No se pudo restaurar. Tus datos siguen como estaban." con `carriedError`. Se desbloquea con la frase de antes.
- **Otras pestañas** (en la PC puede haber dos ventanas abiertas): una pestaña con la bóveda vieja abierta escribiría registros con la clave vieja en la bóveda nueva, y la próxima carga daría "datos dañados". Por eso, después de reemplazar, la sesión avisa por `BroadcastChannel('billetera')`, y toda pestaña que reciba el aviso se bloquea. No es una conexión de red: la CSP no cambia.

### Modo consulta (F8b)
- `viewStagedBackup()` pasa al estado nuevo `'viewing'`. El store es el `VaultStore` del staging, sobre el `MemoryAdapter`, creado con `{ readOnly: true }`.
- **Nada llega a IndexedDB**, por tres razones:
  - el modo consulta nunca recibe el `DexieAdapter`;
  - el store rechaza cualquier escritura con `ReadOnlyVaultError` antes de tocar el adapter;
  - la UI no muestra controles de escritura: Home no tiene carga rápida ni "Borrar", y Tarjetas no permite editar, corregir, archivar ni borrar.
- El encabezado dice "Backup del mar 2 dic · solo lectura", con el botón **Cerrar**.
- No pasa por la guardia de instalación: no escribe nada, así que funciona en una pestaña común de la PC.
- El auto-bloqueo aplica igual, porque hay datos descifrados en memoria. Bloquear o Cerrar descartan todo y vuelven a la pantalla que corresponda al dispositivo (instalar, crear o desbloquear).

---

## 4. Seguridad: el archivo en manos de un atacante

Supuesto: el archivo está en iCloud Drive o en la PC, y alguien lo copia (una cuenta de iCloud comprometida, Apple sin Protección de Datos Avanzada, acceso a la PC).

| Ataque | Qué consigue | Mitigación |
|---|---|---|
| Leer el archivo | El sobre: que es un backup de esta app, la fecha (por el nombre y por los metadatos de iCloud), los parámetros del KDF y el tamaño en escalones de 16 KiB. Ni colecciones, ni cantidades, ni `dataVersion` | Todo lo demás va en un único payload cifrado, con relleno |
| Adivinar la frase sin conexión | Todo, si la frase es débil | PBKDF2-SHA256 con 600.000 iteraciones por intento y una frase de 12 caracteres como mínimo. **El backup resiste lo que resiste la frase.** Recomendación: 4 o más palabras al azar. Una frase propia del backup (decisión 1) no resistiría más este ataque |
| Modificarlo | Nada | GCM autentica el payload: un byte cambiado y se rechaza entero. Cambiar `kdf` o `salt` da otra clave, y el resultado es "esa frase no abre este backup". `formatVersion` va en el AAD |
| Bajar las iteraciones o subirlas a un valor absurdo | Nada | Mínimo de 600.000 (como `unlockVault`) y máximo de 10.000.000, chequeados antes de derivar |
| Un archivo enorme o un JSON roto | Nada | 32 MiB como máximo antes de leer, y parseo estricto |
| Armar un archivo con el sobre de un backup y el payload de otro | A lo sumo, un backup viejo de la misma bóveda: lo mismo que darte el archivo viejo | Comparten la clave por diseño (decisión 1). El resumen previo muestra la fecha y las cantidades |
| *Rollback*: hacerte restaurar un backup viejo | Que pierdas lo cargado después | La criptografía no lo puede evitar sin un contador fuera del dispositivo. Restaurar siempre es una acción tuya, con la fecha y las cantidades a la vista |
| Meter contenido malicioso en un backup válido | Necesita conocer la frase | Pasa por los mismos parsers que la bóveda, React escapa el texto y no hay `innerHTML` |
| Usar un payload como si fuera un registro, o al revés | Nada | El AAD es distinto: `backup/format-1` contra `<colección>/<uuid>` |

Notas:
- **Reusar la clave de la bóveda:** con un IV aleatorio de 96 bits, AES-GCM admite unos 2³² cifrados por clave. Cada backup suma uno. No hay riesgo.
- **La CSP no cambia** (`connect-src 'self'`). Exportar usa la hoja de compartir o una descarga, e importar lee el archivo local con `File.text()`: nada abre una conexión. Ojo: la CSP solo se inyecta en el build (`vite.config.ts`), así que exportar e importar se verifican en `preview`, no en `dev`.
- **Sin dependencias nuevas.** Base64 con `btoa` y `atob`, más la validación estricta. Sin `CompressionStream` ni librerías.
- **La amenaza principal sigue siendo la cadena de suministro** (`PLAN.md` §1). Un bundle comprometido ya tiene los datos descifrados en memoria, y F8 no cambia eso.
- **Modo consulta en la PC:** mientras está abierto, los datos descifrados están en la memoria del navegador de la PC, pero nunca en disco. Un keylogger, o una extensión del navegador con permiso sobre el sitio, quedan fuera del modelo, como hoy en el iPhone.
- **Mismo origen** (`PLAN-F0-F1.md:232`): otra página de GitHub Pages de la misma cuenta puede leer y borrar la bóveda. F8 no cambia eso, y el backup es justamente la mitigación del borrado.

---

## 5. Archivos

| Archivo | Cambio | Parte |
|---|---|---|
| `src/backup/base64.ts` (nuevo) | `bytesToBase64` y `base64ToBytes` estricto | F8a |
| `src/backup/format.ts` (nuevo) | Constantes (`BACKUP_FORMAT`, `BACKUP_FORMAT_VERSION`, `MAX_BACKUP_BYTES`, `MAX_BACKUP_KDF_ITERATIONS`, `PAD_BLOCK_BYTES`), tipos `BackupEnvelope` y `BackupPayload`, `serializeEnvelope`, `parseEnvelope`, `parsePayload`, `padPayload`, `backupAad` y `backupFileName`. Puro: sin Dexie ni React | F8a |
| `src/backup/errors.ts` (nuevo) | `BackupFormatError` (`reason: 'too-large' \| 'malformed'`), `UnsupportedBackupFormatError`, `CorruptBackupError` y `BackupSelfCheckError`. Sin datos en los mensajes | F8a |
| `src/backup/index.ts` (nuevo) | Exports | F8a |
| `src/storage/types.ts` | `replaceVault(meta, records)` en `StorageAdapter`: atómica, reemplaza la meta y todos los registros | F8a |
| `src/storage/dexie-adapter.ts` | `replaceVault` en una transacción sobre `meta` y `records` | F8a |
| `src/storage/memory-adapter.ts` (nuevo) | `MemoryAdapter implements StorageAdapter`, con `Map`s. Guarda y devuelve copias con `structuredClone`: nadie puede mutar lo guardado y, como IndexedDB, rechaza lo que no se puede clonar. `transaction` y `replaceVault` arman el estado nuevo en una copia y lo reemplazan al final (todo o nada). `dump(): EncryptedRecord[]` | F8a |
| `src/storage/index.ts` | Exports | F8a |
| `src/app/backup.ts` (nuevo) | `sealBackup(data, key, meta, today): Promise<File>`, `stageBackup`, `stageBackupWithKey`, `verifySealed` y `backupReminder` | F8a |
| `src/app/vault.ts` | Exporta `assertMetaValid` y agrega `restoreVault` | F8a |
| `src/app/session.tsx` | `exportBackup`, `markBackupShared`, `stageBackup` (guarda el staging en un ref y devuelve el resumen), `restoreStagedBackup(replaceExisting)`, `discardStagedBackup`, el auto-bloqueo mientras haya staging y el aviso por `BroadcastChannel`. F8b: el estado `'viewing'`, `viewStagedBackup` y `closeViewing`, y `useAutoLock` también en `'viewing'` | F8a y F8b |
| `src/app/use-vault.ts` | `EMPTY_SNAPSHOT.lastBackupOn = null`. F8b: devuelve `readOnly` | F8a y F8b |
| `src/app/errors.ts` | `ReadOnlyVaultError` | F8b |
| `src/app/vault-store.ts` | **Compartido.** `settings` en memoria, `exportData()`, `markBackup(now)`, `VaultSnapshot.lastBackupOn` y la validación de `lastBackupOn` en `parseSettings`. F8b: la opción `{ readOnly }` | F8a y F8b |
| `src/app/index.ts` | **Compartido.** Exports | F8a |
| `src/ui/BackupScreen.tsx` (nuevo) | Estado del último backup, Preparar backup, Guardar en Archivos, Descargar el archivo y la entrada a Restaurar | F8a |
| `src/ui/OpenBackupFlow.tsx` (nuevo) | Elegir el archivo (`<input type="file" accept=".json,application/json">`), la frase (`PassphraseInput`), el resumen y la confirmación. Guardia con `useRef` y `busy`, `try/catch/finally`, y la frase se limpia después del submit, salga bien o mal | F8a |
| `src/ui/HomeScreen.tsx` | Botón **Backup** en el encabezado, la vista `'backup'` y el recordatorio. F8b: la variante de solo lectura. F4b no lo toca | F8a y F8b |
| `src/ui/SetupScreen.tsx`, `UnlockScreen.tsx` | La entrada "Restaurar un backup". F8b: "Ver un backup" | F8a y F8b |
| `src/ui/InstallScreen.tsx` | "¿Estás en la compu? Abrí un backup en modo consulta" | F8b |
| `src/ui/App.tsx` | El estado `'viewing'` en el `switch` exhaustivo | F8b |
| `src/ui/MonthList.tsx`, `CardsScreen.tsx` | **Compartidos.** Una prop `readOnly` que oculta los controles de escritura | F8b |
| `src/ui/error-messages.ts` | **Compartido.** `backupErrorMessage` y `exportErrorMessage` (ver abajo) | F8a |
| `src/styles.css` | **Compartido.** Clases nuevas, sin estilos inline | F8a y F8b |
| `README.md` | Una línea en el modelo de seguridad: el backup va cifrado con la misma frase, y conviene probarlo | F8a |
| Tests | `src/backup/format.test.ts` (nuevo), `src/app/backup.test.ts` (nuevo), `src/storage/storage.test.ts`, y los compartidos `src/app/vault-store.test.ts` y `src/ui/error-messages.test.ts` | F8a y F8b |

### Mensajes (`error-messages.ts`)
| Error | Mensaje |
|---|---|
| `BackupFormatError('too-large')` | "El archivo es demasiado grande para ser un backup de la billetera." |
| `BackupFormatError('malformed')` | "Ese archivo no es un backup de la billetera, o está dañado. No se cambió nada." |
| `UnsupportedBackupFormatError` y `UnsupportedDataVersionError` (al importar) | "Este backup es de una versión más nueva de la app. Actualizala y probá de nuevo." |
| `WrongPassphraseError` (al importar) | "Esa frase no abre este backup. Si estás seguro de la frase, el archivo puede estar dañado." |
| `CorruptBackupError` | "El backup está dañado o fue modificado. No se cambió nada." |
| `InstallGuardError` (al restaurar) | "Para restaurar, abrí la app desde el ícono de inicio." |
| `VaultExistsError` (al restaurar) | "Para reemplazar los datos de este dispositivo, marcá «Entiendo»." |
| `BackupSelfCheckError` y errores al exportar | "No se pudo preparar el backup. Probá de nuevo." |
| `ReadOnlyVaultError` (F8b) | "Estás viendo un backup: no se puede modificar." |
| Cualquier otro | "No se pudo abrir el backup. No se cambió nada." |

---

## 6. Archivos compartidos con F4b

F4b se mergeó a `main` el 10/12 (`3deb4c2`). La regla de abajo ya se cumple: F8 parte de ese `main`, y `MonthList.tsx`, `CardsScreen.tsx`, `error-messages.ts`, `styles.css` y `src/app/index.ts` se editan sobre su versión de F4b. **Contrato confirmado por la sesión de F4b**, sin cambios en el merge:
- `DATA_VERSION = 3`. Es el único cambio de F4b en `vault-store.ts`.
- No hay colecciones nuevas: siguen siendo `settings`, `accounts`, `categories`, `cards` y `transactions`.
- `settings` no tiene campos nuevos. `parseSettings` valida solo `id` y `dataVersion`, y conserva el resto.
- Formas viejas que `load()` sigue aceptando, y que por lo tanto el backup acepta:
  - `settings` con `dataVersion` 1 o 2, que se migra a 3;
  - movimientos de F2 y F3 con `source: { kind: 'account', accountId }`;
  - compras con tarjeta de F4a sin `installments`, que se leen como 1;
  - claves desconocidas en la raíz del movimiento y **dentro de `source`**, que se conservan.
- Las tarjetas no tienen forma vieja: nacieron en F4a. Pero `parseCard` **exige** `overrides` como arreglo, así que un payload no lo puede omitir (test 11).
- F4b no toca `src/ui/HomeScreen.tsx` ni `src/domain/dates.ts`: no son archivos compartidos.

| Archivo | Qué cambia F4b | Qué cambia F8 |
|---|---|---|
| `src/app/vault-store.ts` | `DATA_VERSION = 3` | `settings` en memoria, `exportData`, `markBackup`, `lastBackupOn` y `readOnly` |
| `src/app/vault-store.test.ts` | Las expectativas de la v3 | Los tests 20 y 21 |
| `src/app/index.ts` | Exports de cuotas | Exports de backup |
| `src/ui/error-messages.ts` y su test | `invalid-installments` | Los mensajes de backup |
| `src/styles.css` | Clases de cuotas | Clases de Backup y de la confirmación |
| `src/ui/MonthList.tsx` | Pasa a `monthView` (con `try/catch`), fila de cuotas, "de otros meses" | Prop `readOnly` (F8b), sobre la versión de F4b |
| `src/ui/CardsScreen.tsx` | `StatementBlock`, "Ver detalle" y "En resúmenes siguientes" | Prop `readOnly` (F8b), sobre la versión de F4b, incluidos los controles de `StatementBlock` |

**Regla:** F8 toca estos archivos recién después de que F4b esté mergeado en `main`, y la rama de F8 se rebasa sobre `main` antes de empezarlos. F8a toca cinco de estas siete filas; F8b suma `MonthList` y `CardsScreen`.

**Qué puede arrancar ya** (decisión 6): `src/backup/`, `MemoryAdapter`, `replaceVault` y `restoreVault`, con los tests 1 a 7, 12 y 13. No tocan archivos de F4b ni dependen de la v3. `backup.ts`, `session.tsx` y las pantallas nuevas no se cruzan con F4b en los archivos, pero sí en el contrato: usan `exportData` y `markBackup`, y sus tests necesitan `DATA_VERSION = 3`. Por eso esperan al merge.

---

## 7. Tests

**`src/backup/format.test.ts` (puro y rápido):**
1. Base64:
   - ida y vuelta con 0, 1, 2, 3 y 256 bytes (todos los valores);
   - el decodificador rechaza espacios, saltos de línea, caracteres fuera del alfabeto, relleno mal puesto y un largo que no sea múltiplo de 4.
2. `parseEnvelope`. Cada caso, con su error:

   | Caso | Error |
   |---|---|
   | Texto vacío, `{`, el archivo cortado a la mitad o sin el último carácter | `BackupFormatError('malformed')` |
   | JSON válido que no es un backup (`[]`, `{}`, otro `format`) | `'malformed'` |
   | Una clave de más o de menos en el sobre o en `kdf` | `'malformed'` |
   | `formatVersion: 2` | `UnsupportedBackupFormatError` |
   | `formatVersion` 0, `"1"` o 1,5 | `'malformed'` |
   | `iterations` 599.999, 10.000.001 o 1,5; `name` o `hash` distintos | `'malformed'` |
   | `salt` de 15 bytes, o base64 inválido en cualquier campo | `'malformed'` |
   | `iv` de 11 o 13 bytes; `ciphertext` de 15 bytes | `'malformed'` |
3. `parsePayload`, con objetos en claro:

   | Caso | Resultado |
   |---|---|
   | Sin `settings`, con dos, o con otro id | `CorruptBackupError` |
   | `settings.dataVersion` distinto de `payload.dataVersion` | `CorruptBackupError` |
   | Una colección desconocida | `CorruptBackupError` |
   | Sin `transactions`; sin `cards` con `dataVersion` 2 o 3 | `CorruptBackupError` |
   | Sin `cards` con `dataVersion` 1 | Se acepta |
   | Un id que no es UUID, o un id repetido en una colección | `CorruptBackupError` |
   | `dataVersion: 4` | `UnsupportedDataVersionError` |
   | `pad` con algo que no sean espacios | `CorruptBackupError` |
4. Relleno: el JSON rellenado mide un múltiplo de 16 KiB en bytes UTF-8, también con notas con `ñ` y emojis, y `parsePayload` lo acepta.

**`src/storage/storage.test.ts`:**

5. Los tests de contrato del adapter corren contra `DexieAdapter` y contra `MemoryAdapter` (`describe.each`).
6. `replaceVault` exitoso: la meta nueva reemplaza a la vieja, los registros viejos ya no están y los nuevos sí.
7. **Atomicidad:**
   - Se parte de un dispositivo con la meta A y varios registros.
   - Se llama a `replaceVault` con un lote que incluye un registro que IndexedDB rechaza **dentro** de la transacción: el `DataCloneError` del test 6 de `PLAN-F0-F1.md`.
   - Después, la meta y **todos** los registros son idénticos a los de antes, en una comparación cruda.
   - Lo mismo contra `MemoryAdapter`.

**`src/app/backup.test.ts`** (fake-indexeddb; la clave se deriva una vez, en `beforeAll`). Los casos adulterados usan `stageBackupWithKey`, sin PBKDF2. Solo tres tests pagan las 600.000 iteraciones: la ida y vuelta con frase, la frase incorrecta y el salt cambiado. **En cada falla se verifica el destino**, no solo el error: una bóveda con datos tiene que quedar con la meta y los registros idénticos a los de antes.

8. **Ida y vuelta completa** (el test de `PLAN.md:98`):
   - La bóveda tiene la siembra, una cuenta y una categoría nuevas, y una tarjeta con una corrección de fechas.
   - Tiene movimientos con cuenta y con tarjeta, en un pago y en 3 cuotas, en ARS y USD.
   - Hay una nota con `ñ` y un emoji, `lastBackupOn`, y claves desconocidas en tres lugares: en la raíz de un movimiento, **dentro de su `source`** y en `settings`.
   - Se exporta, se hace `stageBackup(file, frase)` y `restoreVault` en una base **nueva** (otro `dbName`), y después `load()` con un `VaultStore` nuevo.
   - El snapshot es igual al original (`toStrictEqual`, con cada colección ordenada por id), y `settings` también, con su clave desconocida.
   - Sobre la base nueva, `unlockVault` funciona con la frase, y con otra frase da `WrongPassphraseError`.
9. Frase incorrecta: `WrongPassphraseError`, y el destino no cambió.
10. **Archivo adulterado** (en todos los casos, el destino queda idéntico):

    | Caso | Resultado |
    |---|---|
    | 1 byte del `ciphertext` del payload | `CorruptBackupError` |
    | 1 byte del `iv` del payload | `CorruptBackupError` |
    | `ciphertext` truncado (sin los últimos 16 bytes) | `CorruptBackupError` |
    | 1 byte del verificador | `WrongPassphraseError` |
    | `formatVersion` cambiado a 2 | `UnsupportedBackupFormatError`, sin descifrar |
    | `salt` cambiado (con frase) | `WrongPassphraseError` |
    | Un archivo de más de 32 MiB | `BackupFormatError('too-large')`, sin leerlo |
    | El payload de otro backup de la misma bóveda | **Se acepta**: es el caso documentado en el §4 |
11. **Versiones** (payloads armados a mano y cifrados con la clave del test):
    - **v1:** sin `cards` y con movimientos con la forma de F3. Se acepta, el staging queda en `dataVersion: 3` y, después de restaurar, el snapshot tiene `cards: []`.
    - **v2:** tarjetas (con `overrides: []`) y compras con tarjeta **sin** `installments`. Después de restaurar, `installments: 1`.
    - **v3:** con `installments: 3`.
    - Una tarjeta sin `overrides`: `CorruptBackupError`, porque `parseCard` lo exige.
    - **v4:** `UnsupportedDataVersionError`, y el destino no cambió.
    - Una entidad que no pasa su parser (un monto de `1.5`): `CorruptBackupError`.
    - Un payload sin `settings`: `CorruptBackupError`, y **no se siembra nada**.
12. **No se pisa sin confirmación:** con meta, o solo con registros huérfanos, `restoreVault` sin `replaceExisting` da `VaultExistsError`, y nada cambió. Con `replaceExisting: true`, reemplaza.
13. **Guardia:** `restoreVault` con `{ standalone: false, allowBrowser: false }` da `InstallGuardError`, y el dispositivo no cambió.
14. **Nada en claro en el archivo.** El texto no contiene:
    - nombres de categorías, cuentas ni tarjetas, ni notas;
    - montos escritos, ni fechas de movimientos;
    - los nombres de las colecciones, ni `dataVersion`.

    Sus únicas claves son las del sobre.
15. **Relleno:** `ciphertext.length % 16384 === 16`, por el relleno más el tag.
16. Dos exportaciones seguidas dan un IV distinto en el payload, y las dos se abren.
17. `exportData` respeta la cola: si un `createTransaction` y una exportación se lanzan a la vez, el backup incluye el movimiento.
18. `verifySealed` contra datos distintos de los del archivo da `BackupSelfCheckError`.
19. `backupReminder`:
    - `null` da `'never'`;
    - a los 7 días, `'ok'`; a los 8, `'due'`;
    - también con cruce de mes y de año;
    - con `lastBackupOn` del 28/12/2100 (`addDays` da `null`), `'ok'`, sin lanzar.

**`src/app/vault-store.test.ts` (compartido):**

20. `markBackup`:
    - ida y vuelta: otro `VaultStore` lee el mismo `lastBackupOn`;
    - `dataVersion` no cambia;
    - un `settings` sin `lastBackupOn` da `null`;
    - un `lastBackupOn` inválido da `CorruptDataError`.
21. (F8b) Con `readOnly`, cada escritura da `ReadOnlyVaultError`, y el adapter no cambia.

**`src/ui/error-messages.test.ts` (compartido):**

22. Cada error de backup tiene su propio mensaje: nunca el genérico y nunca con `error.message`.

Los componentes siguen sin tests propios (el entorno es node). La lógica vive en `backup.ts`, `format.ts` y `vault.ts`.

---

## 8. Verificación

1. **Implementer:**
   - `typecheck`, `lint`, `test` y `build` en verde;
   - sin `any`, sin `style={{}}` y sin dependencias nuevas (`package.json` y `package-lock.json` sin cambios);
   - la CSP igual: el diff de `vite.config.ts` queda vacío.
2. **Líder: revisión del diff**, con foco en cinco puntos:
   - la clave nunca sale de `session.tsx`;
   - entre el staging y `replaceVault` no se vuelve a cifrar;
   - `replaceVault` es lo único que pisa una meta;
   - nada se escribe antes del paso 9 del pipeline;
   - los mensajes no incluyen datos.
3. **Líder, en el navegador** con **`preview`** (la CSP solo existe en el build), a 375×812 y con la bóveda local de prueba:
   - Preparar backup y "Descargar el archivo": el archivo se descarga, y abierto como texto muestra solo el sobre;
   - en la consola, ninguna violación de CSP al exportar ni al importar;
   - restaurar sobre la bóveda local: la confirmación, el checkbox, que **Reemplazar** esté deshabilitado sin marcarlo, y que los datos cambien;
   - un archivo con un carácter del payload cambiado a mano: aparece el mensaje y no cambia nada;
   - el recordatorio, con la fecha del sistema adelantada 8 días;
   - con tres botones en el encabezado no hay desborde horizontal;
   - (F8b) el modo consulta en una pestaña común: sin controles de escritura y, después de cerrar, IndexedDB sin cambios.
4. **Usuario, en el iPhone.** Hacelo **con datos de prueba**: hoy la bóveda tiene solo eso, y es el momento ideal para el simulacro.
   1. Backup → Preparar backup → Guardar en Archivos. Se abre la hoja de compartir con la opción **"Guardar en Archivos"**. Guardalo en iCloud Drive. *Si la opción no aparece o la hoja no se abre:* anotalo. El plan B es "Descargar el archivo" (paso 3).
   2. En Archivos aparece `billetera-backup-AAAA-MM-DD.json`. Con la vista previa se ve solo el sobre (`format`, `kdf` y texto en base64), sin ningún nombre ni monto.
   3. Tocá "Descargar el archivo" y anotá qué hace iOS: descarga, vista previa o nada.
   4. Cancelá la hoja de compartir una vez: el aviso de backup sigue. Completala: el aviso desaparece.
   5. Al volver de la hoja de compartir, anotá si la app se bloqueó.
   6. **Restaurar sobre la bóveda:**
      - hacé un backup y cargá un gasto con la nota "prueba";
      - Backup → Restaurar → elegí el archivo. *Si aparece gris y no se puede elegir,* anotalo: hay que sacar el filtro `accept` del selector;
      - escribí la frase, revisá el resumen con la fecha y las cantidades, marcá «Entiendo» y tocá Reemplazar;
      - el gasto "prueba" ya no está, y el resto sí.
   7. Con una frase incorrecta aparece "Esa frase no abre este backup…" y no cambia nada.
   8. **Simulacro de pérdida (el que importa):** sacá la app de la pantalla de inicio, volvé a agregarla desde Safari y abrila.
      - *Si pide crear una bóveda* (iOS borró los datos), tocá "Restaurar un backup": todo vuelve y desbloqueás con la misma frase.
      - *Si no la pide* (los datos siguieron), anotalo y probá restaurar desde el desbloqueo.
5. **Usuario, en la PC (F8b):**
   1. Abrí la dirección de la app en Chrome o Edge, en una pestaña común. En la pantalla de instalación tocá "Abrir un backup en modo consulta".
   2. Elegí el backup (desde iCloud para Windows, o copiado a mano) y escribí la frase. Si tiene `ñ` o tildes, tipeala en Windows: tiene que abrir igual.
   3. Ves la lista del mes y las tarjetas, sin carga rápida ni botones para borrar o editar.
   4. Cerrar te devuelve a la pantalla de instalación. Recargá la página: no queda nada.

---

## 9. Riesgos

1. **La hoja de compartir de iOS:** fuera del iPhone no se puede verificar si una PWA instalada ofrece "Guardar en Archivos" ni cuándo se resuelve `share()`. Lo mitigan "Descargar el archivo" como plan B y los pasos 1, 3 y 4 de la checklist.
2. **"Se compartió" no es "se guardó":** `lastBackupOn` puede decir que hay un backup aunque hayas elegido otra cosa en la hoja. El recordatorio es una ayuda, no una garantía. La prueba real es el simulacro (paso 8).
3. **El backup depende de la frase:** si la olvidás, el backup tampoco se abre (decisión 1). No hay recuperación, por diseño (`PLAN.md:21`).
4. **Restaurar un backup viejo** pierde lo cargado después. Lo mitigan el resumen con la fecha y las cantidades, el checkbox y la sugerencia de exportar antes.
5. **Restaurar mientras otra pestaña escribe** (solo en la PC): lo cubre `BroadcastChannel`. Si una pestaña igual llegara a escribir con la clave vieja, la carga siguiente da "datos dañados", y restaurar de nuevo lo arregla, porque `replaceVault` borra todo.
6. **Memoria:** el backup entero se arma y se descifra en memoria. Con 32 MiB de máximo y unos pocos MB reales, alcanza. Si algún día no alcanzara, se parte el payload, y eso es un `formatVersion` nuevo.
7. **Cambios futuros de datos:** cada subida de `DATA_VERSION` tiene que agregar a los tests un payload de la versión anterior (§1).
8. **Una fase futura que agregue una colección o un campo a `settings`** tiene que actualizar el §1 (colecciones por versión) y los tests 11 y 14. El contrato de F4b ya está en `main` (§6).
