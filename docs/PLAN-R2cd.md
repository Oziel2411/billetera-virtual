# Plan de implementación — R2c y R2d (clave de datos aparte y Face ID)

> Producto: `docs/PLAN-R.md` §0 (decisión 1) y §1 R2. El spike de R2b dio OK el 11/12 (`docs/PLAN-R2.md` §7).
> Alcance:
> - **R2c:** los datos pasan a cifrarse con una **clave de datos (DEK)** aleatoria, guardada envuelta con la clave de la frase (`cryptoVersion` 2). Incluye la migración de la bóveda actual, el backup formato 2 y **cambiar la frase** desde un módulo nuevo, **Ajustes**.
> - **R2d:** activar y desactivar **Face ID** en Ajustes, y **"Entrar con Face ID"** en el panel de desbloqueo. Al final se borran la página de prueba y su enlace.
>
> **Fuera de alcance:** recuperar la frase olvidada (no existe, decisión 1 de `PLAN-R.md`); más de una passkey; Face ID en otros dispositivos.
> **Entregas:** van en **dos tandas**. R2c sola primero: toca tus datos reales, así que se publica y se prueba en el iPhone antes de sumar Face ID. F9 (R3) espera a que R2c esté en `main`, porque toca `vault-store.ts` y `src/backup/`. Después va R2d.

---

## 0. Lo que tenés que decidir

> En palabras simples, con lo que pasa en cada caso. Lo técnico, que no necesita tu OK, está en el §1.

| # | Tema | Propuesta | Qué significa para vos |
|---|---|---|---|
| 1 | **La actualización no tiene vuelta atrás** | La primera vez que desbloqueés después de actualizar, la app vuelve a cifrar todo sola. Tarda unos segundos y muestra "Actualizando la seguridad…". **Antes de aceptar la actualización, hacé un backup** | Si algo sale mal a mitad de camino, no se escribe nada y la bóveda queda como estaba. Pero una vez hecho, la versión vieja de la app ya no la abre. Tus backups de hoy se siguen pudiendo restaurar siempre |
| 2 | **Cambiar la frase** | En Ajustes. Te pide la frase actual y dos veces la nueva. Tarda un par de segundos, porque no vuelve a cifrar los datos: solo cambia la llave que los abre | Los backups **viejos** se siguen abriendo con la frase **vieja**, y si restaurás uno, vuelve esa frase. Por eso, después de cambiarla, la app te pide un backup nuevo. Si cambiás la frase porque alguien la vio, borrá también los backups viejos |
| 3 | **Face ID y el código del iPhone** | "Entrar con Face ID" usa una passkey del iPhone | Si Face ID falla, iOS ofrece el **código del iPhone**. O sea: con Face ID activado, la bóveda queda tan protegida como el código de tu teléfono. La frase sigue funcionando siempre |
| 4 | **Cuándo se apaga Face ID** | Restaurar un backup lo apaga y hay que volver a activarlo. Cambiar la frase **no** lo apaga. Desactivarlo **no** pide la frase | Activarlo sí pide la frase, como decidiste. Restaurar lo apaga porque el backup no lleva la copia de Face ID: es de este iPhone |
| 5 | **La passkey** | Se llama "Billetera". Al desactivar Face ID, la app te dice que la borres en la app Contraseñas | Una página web **no puede borrar** una passkey: eso lo hacés vos. Las passkeys "Billetera · prueba Face ID" de la prueba también se borran a mano |

---

## 1. Decisiones técnicas (no necesitan tu OK)

| # | Tema | Decisión | Por qué |
|---|---|---|---|
| T1 | Cómo se envuelve la DEK | **AES-GCM** (`wrapKey` / `unwrapKey`) con un IV propio y un AAD por propósito: `billetera/v2/meta/dek-frase` y `billetera/v2/meta/dek-faceid`. No AES-KW | Es la misma primitiva que ya usa la app, y el AAD ata cada copia a su uso: una copia no se puede pasar por la otra |
| T2 | AAD de los registros | **Cambia con la versión:** `billetera/v2/<store>/<id>`. El v1 se lee con funciones de versión explícita (`aadFor(store, id, 1)`), solo en la migración y al importar un backup v1 | Cada cifrado declara su versión, sin ambigüedad. Era la intención original: `format.ts` ya dice que `aadFor` "cambiaría si sube `CRYPTO_VERSION`" |
| T3 | La DEK en memoria | La sesión la tiene **no extraíble**. Una copia extraíble existe solo **dentro de una función**, mientras se envuelve: en la migración, al cambiar la frase, al activar Face ID y al preparar un backup v1. Nunca va a un `ref`, al estado ni a la consola | Si algo del navegador la expusiera, una clave no extraíble no se puede exportar |
| T4 | Clave de la frase (KEK) | PBKDF2 igual que hoy (600.000 iteraciones, NFC), con los usos que pida cada paso. En la migración, **una sola derivación** sirve para descifrar lo v1 y para envolver la DEK | PBKDF2 tarda ~1 s en el iPhone: no se repite |
| T5 | Verificador | En v2 se cifra con la **DEK**: `{ kind: 'billetera-verifier', v: 2 }`, con el AAD `billetera/v2/meta/verifier` | Confirma que la DEK desenvuelta es la correcta, venga de la frase o de Face ID |
| T6 | Errores | Ver la tabla del §2.4 | Hay que separar "frase incorrecta" de "datos dañados" en cada paso |
| T7 | Escrituras atómicas nuevas en el adaptador | `getAllRecords()` (todos los registros, de cualquier colección); `swapVault(expected, meta, records)`, que reemplaza todo **solo si la meta no cambió**; y `updateMeta(expected, next)`, lo mismo pero solo la meta. Si la meta cambió, `VaultChangedError` y no se escribe nada | `replaceVault` es solo para restaurar y pisa sin mirar. Si dos pestañas desbloquean a la vez, la segunda no puede pisar a la primera |
| T8 | La migración | Todo el cifrado se hace en memoria (`MemoryAdapter` y `VaultStore.load()`, como en la validación del backup). Después hay **una sola** escritura de la meta y los registros | Dexie no admite Web Crypto dentro de una transacción. Y se escribe exactamente lo que se validó |
| T9 | Restaurar un backup v1 | Se convierte a v2 **en memoria**, al validarlo: DEK nueva, envuelta con la misma frase y la misma sal | La app nunca corre sobre una bóveda v1: la v1 solo se lee para migrarla |
| T10 | Clave de Face ID | HKDF-SHA256 sobre la salida PRF (32 bytes), con `info` = `billetera/v2/faceid-kek`. Da una clave AES-GCM **no extraíble**, que solo envuelve y desenvuelve | Nunca se usa la salida PRF directo como clave |
| T11 | Sal de la PRF | 32 bytes aleatorios en cada activación, guardados en la meta (no es secreta) | Activar de nuevo da otra clave, así que una copia vieja no sirve |
| T12 | Dónde vive la copia de Face ID | En la meta: `faceId: { credentialId, prfSalt, wrappedDek }`. **No va en el backup** | Es de este iPhone. Cambiar la frase la conserva (la DEK es la misma), y restaurar la descarta |
| T13 | El gesto | El `credentialId` y la `prfSalt` se leen al llegar al panel, con la bóveda cerrada (no son secretos). Al tocar el botón, **lo primero** que corre es el pedido de WebAuthn. PBKDF2 nunca va entre el toque y Face ID | iOS exige un gesto tuyo, y con una espera en el medio podría rechazar el pedido |
| T14 | Otras pestañas | Después de migrar, de cambiar la frase o de tocar Face ID, se avisa por el `BroadcastChannel` que ya existe, y las otras pestañas se bloquean | La meta cambió debajo de ellas |

---

## 2. R2c — Clave de datos aparte (`cryptoVersion` 2)

### 2.1 Modelo
```ts
// src/storage/types.ts
interface VaultMetaV1 { id: 'vault'; salt; kdf; cryptoVersion: 1; verifier }   // la de hoy
interface VaultMetaV2 {
  readonly id: 'vault';
  readonly salt: Bytes;                              // sal de PBKDF2
  readonly kdf: { name: 'PBKDF2'; hash: 'SHA-256'; iterations: number };
  readonly cryptoVersion: 2;
  readonly wrappedDek: EncryptedPayload;             // DEK envuelta con la frase (T1)
  readonly verifier: EncryptedPayload;               // con la DEK (T5)
  readonly faceId?: {                                // R2d (T12)
    readonly credentialId: Bytes;
    readonly prfSalt: Bytes;                         // 32 bytes
    readonly wrappedDek: EncryptedPayload;
  };
}
type VaultMeta = VaultMetaV1 | VaultMetaV2;
```
- `CRYPTO_VERSION = 2`. `assertMetaValid` acepta las dos formas, con todos los límites (sal, iteraciones, IV de 12 bytes, ciphertext con tag). Si `faceId` está, tiene que estar completo.
- `src/crypto/` suma `generateDek()`, `deriveKek(frase, sal, iteraciones, usos)`, `wrapDek` / `unwrapDek` (T1), `deriveFaceIdKek(prfOutput)` (T10), `aadFor(store, id, version)` y el verificador por versión.
- `createVault` crea directamente una v2.

### 2.2 Desbloquear
- **v2:** KEK de la frase → desenvolver la DEK, no extraíble → verificador → `VaultStore` con la DEK.
- **v1 (una sola vez):** se migra antes de abrir (§2.3). La pantalla muestra "Actualizando la seguridad de tu bóveda…".

### 2.3 Migración v1 → v2 (al desbloquear)
1. Leer la meta v1 y derivar la KEK con los usos `decrypt` y `wrapKey` (T4). Comprobar el verificador v1: si no abre, `WrongPassphraseError` y nada más.
2. `getAllRecords()`: todos, de cualquier colección.
3. Generar la DEK (extraíble solo dentro de esta función), envolverla con la KEK y cifrar el verificador v2.
4. En memoria: descifrar cada registro con la clave vieja y el AAD v1, volver a cifrarlo con la DEK y el AAD v2, guardarlo en un `MemoryAdapter`, y correr `VaultStore.load()` sobre él. Es la misma validación del desbloqueo, con los parsers y la migración de `dataVersion`.
5. **Si cualquier registro falla** (no descifra o no valida): `CorruptDataError`, **no se escribe nada** y la bóveda sigue v1. Se puede reintentar.
6. `swapVault(metaV1, metaV2, registros)`: una sola transacción, que solo escribe si la meta sigue siendo la v1 que se leyó (T7).
7. Avisar a las otras pestañas (T14) y abrir la bóveda con la DEK no extraíble (se desenvuelve de nuevo).

### 2.4 Errores
| Paso | Falla | Error | Qué ve el usuario |
|---|---|---|---|
| Desenvolver con la frase (v2) | GCM no autentica | `WrongPassphraseError` | "Frase incorrecta." (no se puede distinguir de una copia dañada) |
| Verificador v2 después de desenvolver | No coincide | `InvalidVaultError` | El mensaje de bóveda dañada que ya existe |
| Migración, un registro | No descifra o no valida | `CorruptDataError` (con la colección) | El mensaje que ya existe. Nada cambió |
| `swapVault` / `updateMeta` | La meta cambió | `VaultChangedError` (nuevo) | "La bóveda cambió en otra pestaña. Volvé a desbloquear." |
| Importar un backup v2: desenvolver | GCM no autentica | `WrongPassphraseError` | Igual que hoy |
| Importar un backup v2: verificador o payload | No coincide | `CorruptBackupError` | Igual que hoy |
| Desenvolver la copia de Face ID, u otra passkey | GCM no autentica, o el `credentialId` no coincide | `FaceIdMismatchError` (nuevo) | "Face ID no abrió la bóveda. Entrá con la frase y volvé a activarlo en Ajustes." |
| Face ID: cancelar o vencer el tiempo | `NotAllowedError` / `AbortError` | (de WebAuthn) | "Cancelaste Face ID o se venció el tiempo…" |
| Face ID sin salida PRF | iOS no devolvió `prf.results` | `PrfUnavailableError` (nuevo) | Al entrar: "Face ID no devolvió la clave. Entrá con la frase." |
| Navegador sin WebAuthn | — | `PasskeyUnsupportedError` (nuevo) | Ajustes no ofrece Face ID |
| Activación cortada | Bloqueo, cancelar o un paso fuera de orden | `FaceIdSetupInterruptedError` (nuevo) | "Se cortó la activación… Empezá de nuevo." |

### 2.5 Backup formato 2
```ts
// src/backup/format.ts: el sobre v2 (lo único en claro)
{ format, formatVersion: 2, kdf: { name, hash, iterations, salt }, wrappedDek, verifier, payload }
```
- El payload no cambia de forma. Se cifra con la **DEK** y el AAD `billetera/v2/backup/format-2`.
- `parseEnvelope` acepta 1 y 2, y valida **las claves exactas de cada versión**. Más de 2 da `UnsupportedBackupFormatError`.
- **Importar un v2:** KEK de la frase → desenvolver (si falla, frase incorrecta) → verificador → payload → staging con la DEK → la meta restaurada es v2, con la sal, la `wrappedDek` y el verificador del archivo, **sin `faceId`**.
- **Importar un v1:** igual que hoy hasta el payload, y después se convierte a v2 en memoria (T9).
- **Exportar:** siempre v2. `sealBackup` recibe la meta v2 y la DEK. La copia de Face ID nunca sale.
- Los tests de `BACKUP_COLLECTIONS` no cambian, porque las colecciones son las mismas.
- **Consecuencia (decisión 2):** un backup lleva la DEK envuelta con la frase **de ese día**. Por eso se abre con esa frase, y restaurarlo la trae de vuelta.

### 2.6 Cambiar la frase (Ajustes)
- **Formulario:**
  - campos: frase actual, frase nueva y repetirla, todos con ojo; la nueva con el indicador de largo de R2a;
  - guardia `useRef` más `busy`, y `try/catch/finally`;
  - al terminar, se vacían los campos.
- **Pasos:**
  1. KEK actual → desenvolver la DEK **extraíble**, dentro de la función. Si falla: "La frase actual no es correcta."
  2. Sal nueva → KEK nueva → envolver la DEK.
  3. `updateMeta(meta, { ...meta, salt, wrappedDek })`, que conserva el `verifier` y el `faceId`.
  4. Avisar a las otras pestañas.
- **Al terminar:** "Listo. Hacé un backup nuevo: los anteriores se abren con la frase vieja." El aviso de backup se marca vencido: `lastBackupOn` vuelve a `null`, con la misma escritura de `settings` que ya existe.

### 2.7 Módulo Ajustes
- `HomeScreen.tsx` (de R1, ya en `main`) suma `'settings'` a `Module`, con el ícono `settings` de Lucide en `icons.tsx`.
- Pantalla nueva: `SettingsScreen.tsx`, con dos secciones: **Frase** (§2.6) y **Face ID** (§3).

---

## 3. R2d — Face ID

### 3.1 Activar (en Ajustes, con la bóveda abierta)
Son tres toques, en este orden, para que nada se interponga entre cada toque y Face ID (T13):
1. **"Crear passkey"**:
   - se crea una passkey de plataforma, con `residentKey: 'required'`, `userVerification: 'required'` y `prf`;
   - el nombre es "Billetera" y el `user.id` es aleatorio;
   - la `prfSalt` nueva (T11) se genera antes y va en `prf.eval`, igual que en la prueba que dio OK; si iOS devuelve una salida al crear, se descarta;
   - se guardan en memoria el `credentialId` y la `prfSalt`.
2. **"Confirmar con Face ID"**:
   - se hace una lectura con `allowCredentials` en esa passkey y `prf.eval.first = prfSalt`;
   - de la salida sale la KEK de Face ID (T10), no extraíble, que se guarda en un ref hasta el paso 3;
   - la salida PRF se llena de ceros enseguida.
3. **Escribir la frase y "Activar"**:
   - KEK de la frase → desenvolver la DEK extraíble, dentro de la función → envolverla con la KEK de Face ID;
   - `updateMeta` con `faceId`.

Si en el medio se bloquea la app o se cancela, se descarta todo lo que había en memoria y no se escribe nada. Cada paso compara la época de bloqueo, igual que la restauración. El auto-bloqueo podría cortar la activación si el cartel de Face ID deja la app en segundo plano más de un minuto: en ese caso falla limpio y se vuelve a empezar.

### 3.2 Entrar con Face ID (panel de desbloqueo)
- Con la bóveda cerrada, la sesión lee de la meta si hay `faceId` y expone el `credentialId` y la `prfSalt`.
- El panel muestra **"Entrar con Face ID"** arriba de la frase. La frase queda siempre abajo.
- Al tocar:
  1. `credentials.get` con esa passkey y esa sal, lo primero;
  2. KEK de Face ID → desenvolver la DEK, no extraíble → verificador → abrir.
- **Errores:**
  - si cancelás (`NotAllowedError`): "Cancelaste Face ID." y la frase sigue a mano;
  - si no vuelve la salida PRF: "Face ID no devolvió la clave. Entrá con la frase.";
  - si no desenvuelve: `FaceIdMismatchError` (§2.4).
- No se pide Face ID solo al abrir: iOS exige el toque.

### 3.3 Desactivar
- En Ajustes: **"Desactivar Face ID"**, en dos pasos (confirmar), sin frase.
- `updateMeta` sin `faceId`.
- Mensaje: "Listo. Para borrar la passkey 'Billetera', andá a la app Contraseñas."

### 3.4 Limpieza
- Se borran `test-prf.html`, `src/prf-test/`, la entrada del build en `vite.config.ts` y el enlace "Probar Face ID (prueba)" de `UnlockScreen`.
- El código de WebAuthn va en un módulo fino, `src/app/passkey.ts`, que el navegador necesita y node no. La lógica pura (`isPasskeyCancel`, `toBytes` y los errores) va en `src/app/passkey-errors.ts`, con sus tests.

---

## 4. Archivos

| Archivo | Cambio |
|---|---|
| `src/crypto/` (`constants`, `keys`, `encoding`, `verifier`, `aead`, nuevo `dek.ts`) | `CRYPTO_VERSION = 2`, DEK, KEK, envolver y desenvolver, HKDF, y AAD y verificador por versión |
| `src/storage/types.ts`, `dexie-adapter.ts`, `memory-adapter.ts`, `errors.ts`, `encrypted-repo.ts` | `VaultMeta` v1 y v2, `getAllRecords`, `swapVault`, `updateMeta` y `VaultChangedError`. El repo usa el AAD v2 |
| `src/app/vault.ts` | `createVault` v2, `unlockVault` (v2, y v1 con migración), `migrateVault`, `changePassphrase`, `assertMetaValid` v1 y v2, y la parte pura de Face ID (`enableFaceId`, `unlockWithFaceId`, `disableFaceId`) |
| `src/app/session.tsx` | `changePassphrase`, `faceId` (con la bóveda cerrada), `unlockWithFaceId`, la activación por pasos, `disableFaceId`, el estado `'migrating'` y los avisos entre pestañas |
| `src/app/passkey.ts`, `passkey-errors.ts` (nuevos) | WebAuthn (crear y leer con PRF) y sus errores |
| `src/backup/format.ts`, `src/app/backup.ts` | El sobre v2, aceptar v1, exportar v2, y la conversión de v1 a v2 en el staging |
| `src/app/errors.ts`, `src/ui/error-messages.ts` | `VaultChangedError`, `FaceIdMismatchError` y sus mensajes |
| `src/ui/SettingsScreen.tsx` (nuevo), `HomeScreen.tsx`, `icons.tsx` | El módulo Ajustes |
| `src/ui/UnlockScreen.tsx` | "Entrar con Face ID", "Actualizando la seguridad…", y sin el enlace de prueba |
| `src/styles.css` | Clases nuevas, sin estilos inline. Sin desborde a 375px |
| `test-prf.html`, `src/prf-test/`, `vite.config.ts` | Se borran o se revierten (R2d) |

---

## 5. Tests
1. **Cripto:**
   - ida y vuelta de envolver y desenvolver;
   - con otra KEK o con el AAD de la otra copia, falla;
   - la DEK desenvuelta no es extraíble;
   - el AAD v1 y el v2 no se cruzan;
   - HKDF con una salida PRF falsa da siempre la misma clave, y con otra salida no desenvuelve.
2. **Bóveda v2:**
   - crear, bloquear y desbloquear;
   - con una frase incorrecta, `WrongPassphraseError`;
   - con un verificador adulterado, `InvalidVaultError`;
   - los montos y nombres no quedan en claro en el disco.
3. **Migración:**
   - una bóveda v1 con datos de todas las colecciones (incluida una colección desconocida) queda v2, con los mismos datos, el AAD v2, y la clave vieja ya no abre los registros;
   - **falla cerrada:** con un registro dañado, `CorruptDataError`, y la meta y los registros quedan **byte a byte** iguales;
   - **corte a mitad de camino:** con un adaptador cuyo `swapVault` lanza, todo queda byte a byte igual y el reintento funciona;
   - **otra pestaña:** si la meta cambió antes de escribir, `VaultChangedError` y nada escrito.
4. **Adaptadores (memoria y Dexie, con `fake-indexeddb`):** `getAllRecords`, `swapVault` y `updateMeta`, con la meta esperada y con otra.
5. **Backup:**
   - ida y vuelta de un v2;
   - un **v1 armado como hoy** se importa y queda v2 en memoria;
   - v2 con la frase incorrecta da `WrongPassphraseError`;
   - con la `wrappedDek` adulterada, `WrongPassphraseError` (no se distingue de una frase incorrecta, §2.4); con el verificador o el payload adulterados, `CorruptBackupError`;
   - las claves de más o de menos para cada versión dan `malformed`;
   - el formato 3 da `UnsupportedBackupFormatError`;
   - restaurar descarta el `faceId`;
   - los tests de `BACKUP_COLLECTIONS` siguen pasando.
6. **Cambiar la frase:**
   - la vieja ya no abre y la nueva sí, con los mismos datos;
   - el `faceId` se conserva;
   - un backup hecho **antes** se abre con la frase vieja;
   - con la frase actual incorrecta, no cambia nada;
   - `lastBackupOn` queda en `null`.
7. **Face ID, con una salida PRF falsa:**
   - activar, bloquear y entrar;
   - con otra salida, `FaceIdMismatchError`;
   - desactivar borra el `faceId`;
   - después de cambiar la frase, sigue entrando.
8. `error-messages` de los códigos nuevos, y los errores de WebAuthn.

---

## 6. Verificación
1. **Yo:** `typecheck`, `eslint`, `vitest` y `build` en verde, con `--ignore-pattern ".claude/**"` y `--exclude ".claude/**"`.
2. **Yo, en el navegador a 375×812:**
   - con una bóveda v1 creada con la versión de hoy, desbloquear migra y los datos siguen;
   - cambiar la frase y volver a entrar;
   - exportar un backup v2 y restaurarlo;
   - restaurar un backup v1;
   - Ajustes sin desborde.

   Face ID no lo puedo probar acá: pruebo con simulaciones los caminos de error.
3. **Vos, en el iPhone. Tanda R2c:**
   0. **Antes de aceptar la actualización, hacé un backup** (decisión 1).
   1. Aceptá la actualización, desbloqueá, y fijate que esté todo.
      **Si el desbloqueo falla con la frase correcta, no reintentes: avisá.** La migración no escribió nada y la bóveda sigue como antes, así que volver a publicar la versión anterior te devuelve el acceso. (El envolver y desenvolver la clave se probó en Node y en Chromium, todavía no en el Safari del iPhone.)
   2. Cambiá la frase, bloqueá y entrá con la nueva. Hacé un backup nuevo.
4. **Vos, en el iPhone. Tanda R2d:**
   1. Activá Face ID desde Ajustes.
   2. Bloqueá y entrá con Face ID **desde el ícono**.
   3. Cancelá Face ID una vez y entrá con la frase.
   4. Desactivalo y fijate que el botón desaparezca.
   5. Borrá en Contraseñas las passkeys de prueba ("Billetera · prueba Face ID") y las "Billetera" que hayan quedado de activaciones canceladas: cada activación crea una nueva, y la app no las puede borrar.

---

## 7. Riesgos
1. **Sin vuelta atrás (decisión 1):** después de migrar, la versión anterior de la app no abre la bóveda. Lo mitigan la escritura atómica con verificación previa, el backup del paso 0, y que los backups v1 se sigan importando.
2. **Los backups viejos y la frase vieja (decisión 2):** cambiar la frase no protege lo que ya se exportó.
3. **El código del iPhone (decisión 3):** Face ID baja la protección de la bóveda a la del código del teléfono.
4. **Origen compartido:** otro Pages de la cuenta `oziel2411.github.io` comparte el origen, el IndexedDB y el RP ID. Es un riesgo ya aceptado; Face ID no lo agranda, porque ese sitio ya podía leer la bóveda cifrada.
5. **La passkey en iCloud:** se sincroniza a tus otros dispositivos Apple, pero la copia de la DEK vive solo en este iPhone. Sin ella, la passkey sola no abre nada.
6. **Tamaño de la migración:** se descifra todo en memoria. Con los volúmenes de una billetera personal no es un problema.
7. **Gesto de iOS:** si iOS rechaza el pedido igual, aparece `NotAllowedError` y la frase sigue funcionando.
