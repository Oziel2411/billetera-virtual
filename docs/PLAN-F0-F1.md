# Plan de implementación — F0 (Setup) + F1 (Cifrado y storage)

> Plan técnico para el implementer. Fuente de verdad del producto: `docs/PLAN.md`.
> Alcance: **solo F0 y F1**. Nada de dominio de negocio (cuentas, gastos, tarjetas).
> Se ejecuta en dos corridas separadas: primero F0 (se verifica build + CSP), después F1.

---

## 0. Versiones (verificadas contra npm el 01/12/2026)

| Paquete | Versión | Nota |
|---|---|---|
| Node | 26 (`.nvmrc`) | Local: 26.13 |
| vite | ^8.4 | |
| @vitejs/plugin-react | ^6.3 | Requiere vite ^8 |
| react / react-dom | **^19.3** (decidido por el usuario el 01/12, reemplaza al 18 de `PLAN.md`) | `@types/react` y `@types/react-dom` ^19 |
| typescript | **~6.0.3** (NO 7.x) | typescript-eslint 8.74 exige `typescript <6.1.0`. TS 7 rompe el lint |
| dexie | ^4.4.7 | |
| vite-plugin-pwa | ^2.0.0 | + `workbox-window` ^7.4.1 (peer) |
| vitest | ^5.1.2 | |
| fake-indexeddb | ^6.2.8 | |
| eslint | ^10 | + `@eslint/js`, `typescript-eslint` ^8.74, `eslint-plugin-react-hooks` ^7.1 |
| @types/node | (dev) | Solo para `vite.config.ts` y scripts |

Dependencias de runtime: solo `react`, `react-dom`, `dexie` y `workbox-window`. Cualquier otra requiere justificación.

---

## F0 — Setup

### Archivos

| Archivo | Qué hace |
|---|---|
| `package.json` | Scripts: `dev`, `build` (`tsc -b && vite build`), `preview`, `test` (`vitest run`), `typecheck` (`tsc -b --noEmit` o equivalente con project refs), `lint` (`eslint .`), `icons` (genera PNG). `"type": "module"`, `"private": true` |
| `package-lock.json` | Commiteado. Se genera con `npm install` |
| `.npmrc` | `ignore-scripts=true` (los scripts de instalación son un vector de supply chain) y `save-exact=true`. Si alguna dependencia necesita postinstall para que el build funcione, **reportarlo, no sacar el flag** |
| `.nvmrc` | `26` |
| `.gitignore` | `node_modules`, `dist`, `dev-dist`, `coverage`, `*.local`, `.env.*.local`, y **`HANDOFF.md` y `prompt-claude-code.md`** (tienen datos personales; el repo va a ser público) |
| `.env.development` | `VITE_ALLOW_BROWSER=true`. **Solo acá.** Nunca en `.env`, `.env.production` ni en el workflow |
| `tsconfig.json` + `tsconfig.app.json` + `tsconfig.node.json` | Project references. `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, `noImplicitOverride: true`, `noFallthroughCasesInSwitch: true`, `verbatimModuleSyntax: true`, `isolatedModules: true`, `target/lib` ES2022 + DOM |
| `eslint.config.js` | Flat config: `@eslint/js` recommended + `typescript-eslint` `strictTypeChecked` + react-hooks. Reglas: `@typescript-eslint/no-explicit-any: error`, `no-console: ['error', { allow: ['warn', 'error'] }]`. Ignora `dist`, `dev-dist` |
| `vite.config.ts` | `base: BASE` (constante única al inicio del archivo: `'/billetera-virtual/'`; se sirve en `https://oziel2411.github.io/billetera-virtual/`), plugin React, plugin PWA, plugin CSP propio, `build.assetsInlineLimit: 0` (evita `data:` en fuentes y otros assets, que la CSP bloquearía) |
| `vitest.config.ts` | Separado del de Vite para no cargar el plugin PWA en tests. `environment: 'node'`, `testTimeout: 20_000` (PBKDF2 con 600k iteraciones tarda). En F0 `passWithNoTests: true`; **en F1 se saca** |
| `index.html` | Sin `<script>` inline ni `<style>`. Meta: `viewport` (con `viewport-fit=cover`), `theme-color`, `apple-mobile-web-app-capable`, `mobile-web-app-capable`, `apple-mobile-web-app-status-bar-style`, `apple-mobile-web-app-title`, `<link rel="apple-touch-icon">`. **Sin la CSP** (la inyecta el plugin) |
| `scripts/gen-icons.mjs` | Genera PNG de color sólido usando solo `node:zlib` (con CRC32 propio y chunks IHDR/IDAT/IEND). Sin dependencias. Salida en `public/icons/` |
| `public/icons/` | `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png` (180×180). Se commitean |
| `src/main.tsx` | Monta `<App />` en `#root` con `StrictMode` |
| `src/vite-env.d.ts` | Tipos de `ImportMetaEnv` (`VITE_ALLOW_BROWSER?: string`) y `/// <reference types="vite-plugin-pwa/react" />` |
| `src/styles.css` | Estilos base, mobile-first. Importado desde `main.tsx`, **nunca** `style={{}}` inline |
| `src/ui/App.tsx` | En F0 es un placeholder: título y `<UpdatePrompt />` |
| `src/ui/UpdatePrompt.tsx` | `useRegisterSW` de `virtual:pwa-register/react`. Si `needRefresh`, muestra un banner "Hay una versión nueva" con botones "Actualizar" (`updateServiceWorker(true)`) y "Después". **Nunca se actualiza solo.** Avisa que actualizar bloquea la app |
| `src/{crypto,storage,ui,app}/` | Carpetas creadas |
| `src/domain/README.md` | Explica que es lógica pura: sin React, sin Dexie, sin Web Crypto, testeable sin UI |
| `docs/PLAN.md` | Copia de `plan-desarrollo.md` (los 3 `.md` originales de la raíz **no se borran**) |
| `.github/workflows/deploy.yml` | Ver más abajo |
| `.github/dependabot.yml` | `npm` y `github-actions`, semanal |
| `README.md` | Se escribe en F1 (cómo correr + modelo de seguridad en 10 líneas) |

### Scaffold
**A mano.** `npm create vite` en una carpeta no vacía es interactivo. Se crean los archivos y después `npm install` con las versiones de la tabla.

### PWA (`vite-plugin-pwa`)
- `registerType: 'prompt'`, `injectRegister: false` (el registro se hace desde `UpdatePrompt` con el módulo virtual; **nunca** `'inline'` ni `'script'`).
- `strategies: 'generateSW'`, `workbox: { globPatterns: ['**/*.{js,css,html,png,svg,webmanifest}'], cleanupOutdatedCaches: true, navigateFallback: 'index.html' }`. Sin `runtimeCaching` externo.
- `devOptions: { enabled: false }`.
- Manifest: `name: 'Billetera'`, `short_name: 'Billetera'`, `lang: 'es-AR'`, `display: 'standalone'`, `orientation: 'portrait'`, `background_color`, `theme_color`, `start_url` y `scope` **relativos al base** (`'./'`), íconos con rutas relativas (`'icons/icon-192.png'`), uno `purpose: 'maskable'`.
- No confiar en defaults recordados del plugin 2.0: **verificar en `dist/`** qué genera.

### CSP: plugin propio en `vite.config.ts`
```ts
function cspPlugin(): Plugin {
  return {
    name: 'inject-csp',
    apply: 'build',                       // en dev NO: el dev server inyecta scripts y estilos inline (HMR, preámbulo de React Refresh)
    transformIndexHtml: { order: 'post', handler: (html) => /* inserta la meta como primer hijo de <head> */ },
  };
}
```
Política exacta (no se toca):
`default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'`

La meta tiene que ser **el primer elemento de `<head>`**: una CSP por meta solo aplica a lo que viene después.

Limitaciones conocidas (documentar en README, no "arreglar"): por meta no funcionan `frame-ancestors` ni `report-uri`, y GitHub Pages no permite headers propios.

### Workflow `.github/workflows/deploy.yml`
- Triggers: `push` a `main`, `pull_request` y `workflow_dispatch`.
- `permissions: contents: read` a nivel global.
- `concurrency: { group: pages, cancel-in-progress: false }`.
- Job `ci`: checkout → setup-node (`node-version-file: .nvmrc`, `cache: npm`) → `npm ci` → `npm audit --omit=dev --audit-level=high` → `npm run typecheck` → `npm run lint` → `npm test` → `npm run build`. Si es push a `main`, `upload-pages-artifact` con `dist`.
- Job `deploy`: `needs: ci`, solo con `github.ref == 'refs/heads/main' && github.event_name != 'pull_request'`, `permissions: { pages: write, id-token: write }`, `environment: github-pages`, `actions/deploy-pages`.
- **Todas las actions fijadas por SHA completo** con comentario de versión (`uses: actions/checkout@<sha> # v5.x.x`). Los SHA se resuelven con `gh api repos/<owner>/<action>/git/ref/tags/<tag>` (si el tag es anotado, seguir hasta el commit). No usar tags móviles.

### Verificación F0
1. `npm run typecheck`, `npm run lint`, `npm test`, `npm run build` sin errores.
2. `dist/index.html`: la CSP es el primer hijo de `<head>`; no hay `<script>` sin `src`, ni `<style>`, ni atributos `style=`; las rutas empiezan con el `base`.
3. En `dist/` existen `sw.js`, `manifest.webmanifest` y los íconos. **No** existe `registerSW.js` ni registro inline.
4. (Lo hace el líder) `vite preview` en el navegador: cero violaciones de CSP en consola y el service worker registrado.

---

## F1 — Cifrado y almacenamiento

### Trampas que el implementer tiene que respetar
1. **Dexie + Web Crypto:** hacer `await crypto.subtle.*` dentro de una transacción de IndexedDB la cierra (auto-commit) antes de tiempo. Por eso **se cifra antes** y `transaction(ops)` recibe operaciones ya cifradas. Dentro de la transacción solo se esperan operaciones de Dexie.
2. **Normalización de la frase:** `passphrase.normalize('NFC')` antes de PBKDF2. El iPhone y Windows pueden codificar `á`/`ñ` distinto (NFC vs NFD) y el backup se importa en la PC. Esto queda fijo en el formato de la bóveda (`cryptoVersion: 1`). No se hace `trim`.
3. **Largo mínimo:** 12 *code points* después de NFC (`Array.from(p).length`), no `p.length` (UTF-16).
4. **No sobrescribir una bóveda existente:** `initMeta` usa `add` (no `put`). Si ya existe → `VaultExistsError`. Pisar `meta` con un salt nuevo deja todos los datos indescifrables. Tampoco se crea bóveda si hay registros huérfanos en `records`.
5. **iOS congela timers en segundo plano:** el auto-bloqueo compara timestamps al volver (`visibilitychange`), no confía en `setTimeout`.
6. **Nada de la frase ni la clave** en `localStorage`, `sessionStorage`, `console.*`, estado de React serializable ni mensajes de error.

### `src/crypto/`
| Archivo | Contenido |
|---|---|
| `constants.ts` | `KDF_ITERATIONS = 600_000`, `MIN_KDF_ITERATIONS = 600_000`, `KDF_HASH = 'SHA-256'`, `SALT_BYTES = 16`, `IV_BYTES = 12`, `CRYPTO_VERSION = 1`, `MIN_PASSPHRASE_CODEPOINTS = 12` |
| `errors.ts` | `DecryptionError` (con `reason: 'auth' \| 'parse'` y `cause`), `WeakPassphraseError`. Clases con `name` propio |
| `encoding.ts` | `normalizePassphrase`, `passphraseLength` (code points), `utf8Encode`/`utf8Decode`, `aadFor(store, id)` → bytes de `` `billetera/v${CRYPTO_VERSION}/${store}/${id}` `` |
| `keys.ts` | `deriveKey(passphrase, salt, iterations): Promise<CryptoKey>`: `importKey('raw', utf8(NFC), 'PBKDF2', false, ['deriveKey'])` → `deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, …, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])`. Valida `salt.length >= 16` e `iterations >= MIN_KDF_ITERATIONS` (entero). `generateSalt()` |
| `aead.ts` | `encrypt(key, data: unknown, aad: Uint8Array): Promise<EncryptedPayload>`: `JSON.stringify` (si da `undefined` → `TypeError`), IV nuevo de 12 bytes con `crypto.getRandomValues` **en cada llamada**, AES-GCM con `additionalData: aad`. `decrypt(key, payload, aad): Promise<unknown>`: si `subtle.decrypt` rechaza → `DecryptionError('auth')`; si `JSON.parse` falla → `DecryptionError('parse')`. Nunca se traga el error |
| `verifier.ts` | `createVerifier(key)` cifra la constante `{ kind: 'billetera-verifier', v: 1 }` con AAD `billetera/v1/meta/verifier`. `checkVerifier(key, payload): Promise<boolean>`: devuelve `false` **solo** ante `DecryptionError('auth')`; si descifra pero el contenido no coincide, lanza (es corrupción, no frase incorrecta) |
| `index.ts` | Reexporta la API pública |

**AAD (decisión de seguridad):** cada blob queda atado a su `store` + `id`. Sin esto, alguien con acceso al storage podría intercambiar ciphertexts entre registros (por ejemplo, mover un gasto a otro id) y GCM no lo detectaría, porque autentica el blob y no su ubicación. No protege contra *rollback* (reponer una versión vieja del mismo registro); eso queda documentado como limitación.

El tipo `EncryptedPayload = { iv: Uint8Array; ciphertext: Uint8Array }`. Los payloads tienen que ser JSON puro: fechas como string y dinero como enteros. `Date`, `Map` y `undefined` no sobreviven al roundtrip, y eso se documenta en el JSDoc.

### `src/storage/`
| Archivo | Contenido |
|---|---|
| `types.ts` | Ver interfaz abajo |
| `errors.ts` | `VaultExistsError`, `IntegrityError` (id descifrado ≠ id en disco, store inválido) |
| `dexie-adapter.ts` | `class DexieAdapter implements StorageAdapter`. Constructor con `dbName` (default `'billetera'`; los tests usan nombres únicos). Schema `version(1).stores({ meta: 'id', records: '[store+id], store' })` |
| `encrypted-repo.ts` | `EncryptedRepo<T extends { id: string }>` |
| `ids.ts` | `newId()` = `crypto.randomUUID()`, `isUuid(s)` |

```ts
export interface EncryptedRecord {
  readonly store: string;        // nombre de colección (metadato, no dato de negocio)
  readonly id: string;           // UUID
  readonly iv: Uint8Array;
  readonly ciphertext: Uint8Array;
}
export type WriteOp =
  | { readonly type: 'put'; readonly record: EncryptedRecord }
  | { readonly type: 'delete'; readonly store: string; readonly id: string };

export interface VaultMeta {
  readonly id: 'vault';
  readonly salt: Uint8Array;
  readonly kdf: { readonly name: 'PBKDF2'; readonly hash: 'SHA-256'; readonly iterations: number };
  readonly cryptoVersion: 1;
  readonly verifier: EncryptedPayload;
}

export interface StorageAdapter {
  getMeta(): Promise<VaultMeta | undefined>;
  initMeta(meta: VaultMeta): Promise<void>;           // falla con VaultExistsError si ya hay
  countRecords(): Promise<number>;
  get(store: string, id: string): Promise<EncryptedRecord | undefined>;
  getAll(store: string): Promise<EncryptedRecord[]>;
  put(record: EncryptedRecord): Promise<void>;         // = transaction([put])
  delete(store: string, id: string): Promise<void>;
  transaction(ops: readonly WriteOp[]): Promise<void>; // atómica: todas o ninguna
  close(): void;
}
```

**Una sola tabla `records` con clave `[store+id]`** en lugar de una tabla por colección. Así, agregar colecciones en F2 no requiere migrar el schema de Dexie. Lo que el disco revela es igual en los dos diseños (nombre de la colección, cantidad de registros y tamaño aproximado de cada uno). Un `SqliteAdapter` futuro sería `records(store, id, iv, ciphertext, PRIMARY KEY(store, id))`.

`EncryptedRepo<T>`:
```ts
constructor(adapter: StorageAdapter, key: CryptoKey, store: string, parse: (u: unknown) => T)
get(id): Promise<T | undefined>
getAll(): Promise<T[]>            // se usa al desbloquear para cargar todo a memoria
put(entity: T): Promise<void>
delete(id): Promise<void>
preparePut(entity: T): Promise<WriteOp>   // cifra FUERA de la transacción
prepareDelete(id): WriteOp
```
- `store` validado con `/^[a-z][a-zA-Z0-9]*$/`. `entity.id` tiene que ser UUID (`isUuid`); si no, `TypeError`.
- Al descifrar: `parse(unknown)` y después se chequea que `parsed.id === record.id`; si no coincide → `IntegrityError`.
- `parse` es un type guard escrito a mano por entidad (sin zod: no se suman dependencias).

### `src/app/`
| Archivo | Contenido |
|---|---|
| `install-guard.ts` | Puro. `type InstallContext = { standalone: boolean; allowBrowser: boolean }`. `detectStandalone(win)` = `matchMedia('(display-mode: standalone)').matches \|\| navigator.standalone === true` (con chequeo `'standalone' in navigator`, sin `any`). `canCreateVault(ctx)`. El `allowBrowser` real se calcula en `session.tsx` como `import.meta.env.DEV && import.meta.env.VITE_ALLOW_BROWSER === 'true'`: en un build de producción el flag **no tiene efecto** aunque alguien lo setee |
| `vault.ts` | `createVault(adapter, passphrase, ctx: InstallContext): Promise<CryptoKey>` → 1) guardia (`InstallGuardError`), 2) largo de la frase (`WeakPassphraseError`), 3) sin meta y sin registros, 4) salt + `deriveKey(KDF_ITERATIONS)` + verifier, 5) `initMeta`. `unlockVault(adapter, passphrase): Promise<CryptoKey>` → lee meta (si no hay → `NoVaultError`), valida `cryptoVersion === 1` e `iterations >= MIN_KDF_ITERATIONS` (meta adulterada → error), deriva, `checkVerifier` → si da `false`, `WrongPassphraseError`. La guardia se aplica **acá**, no solo en la UI |
| `auto-lock.ts` | Puro, con reloj inyectado. `class AutoLockPolicy({ idleMs = 300_000, backgroundMs = 60_000, now })`: `recordActivity()`, `markHidden()`, `markVisible(): boolean` (true = hay que bloquear), `isIdleExpired(): boolean` |
| `use-auto-lock.ts` | Hook que conecta la política con `pointerdown`, `keydown`, `touchstart` (passive), `visibilitychange` y un `setInterval` de 15 s. Al volver a `visible`, se chequea con timestamp |
| `persist.ts` | `requestPersistence(): Promise<'granted' \| 'denied' \| 'unsupported'>`: primero `persisted()` y, si da false, `persist()`. Nunca lanza |
| `session.tsx` | Contexto React con estado `'checking' \| 'install-required' \| 'setup' \| 'locked' \| 'unlocked'` y `persistence`. La `CryptoKey` vive en un `useRef`, **no en el estado**. `lock()` pone el ref en `null` y vuelve a `'locked'`. Flujo inicial: si hay meta → `locked`; si no la hay y `canCreateVault` → `setup`; si no → `install-required` |

### `src/ui/`
| Archivo | Contenido |
|---|---|
| `App.tsx` | Elige la pantalla según el estado de la sesión, más `<UpdatePrompt />` |
| `InstallScreen.tsx` | Instrucciones para iPhone: "Abrí en Safari → Compartir → Agregar a inicio → abrí la app desde el ícono". Explica por qué (almacenamiento separado y sujeto a borrado) |
| `SetupScreen.tsx` | Frase + confirmación + aviso **"Si olvidás esta frase, perdés tus datos. No hay recuperación."** + checkbox "Entiendo" obligatorio. Valida el mínimo de 12 y que las dos frases coincidan. Botón deshabilitado y texto "Generando clave…" mientras deriva (evita el doble submit). Limpia los inputs después del submit, salga bien o mal |
| `UnlockScreen.tsx` | Frase → desbloquear. Si es incorrecta: "Frase incorrecta" (no toca los datos). Si los datos están corruptos (`DecryptionError` con el verificador correcto, o `IntegrityError`): mensaje distinto, **sin borrar nada** |
| `HomeScreen.tsx` | Placeholder desbloqueado: "Bóveda abierta", botón "Bloquear" y aviso si `persistence === 'denied'` ("El navegador puede borrar los datos. Hacé backups."). Sin datos de negocio |
| `UpdatePrompt.tsx` | (de F0) |

Inputs de frase: `type="password"`, `autoComplete="off"`, `autoCorrect="off"`, `autoCapitalize="none"`, `spellCheck={false}`. Los `<form>` siempre con `preventDefault()`: la CSP tiene `form-action 'none'`.

### Tests (Vitest, entorno node)
Storage con `import 'fake-indexeddb/auto'` y un `dbName` único por test (o `Dexie.delete` en `afterEach`). La clave se deriva una vez por archivo en `beforeAll` (600k iteraciones).

**Obligatorios:**
1. Roundtrip: objeto anidado, strings con `ñ`, tildes y emojis (`'🧉💸'`), números enteros grandes → `toStrictEqual`.
2. Dos `encrypt` del mismo valor → IV distinto y ciphertext distinto.
3. Frase incorrecta → `decrypt` lanza `DecryptionError` y `checkVerifier` devuelve `false`; `unlockVault` lanza `WrongPassphraseError`.
4. Ciphertext alterado en 1 byte → `DecryptionError`. (Extra: IV alterado → `DecryptionError`.)
5. `EncryptedRepo`: `put`/`get`/`getAll`/`delete` sobre fake-indexeddb. **Inspección cruda:** abrir la base con Dexie o IDB directo, leer `records` y verificar que cada fila tiene exactamente las claves `{store, id, iv, ciphertext}` y que ningún valor de negocio (por ejemplo, la nota `'Supermercado Día'` y el monto) aparece en claro (buscar los bytes UTF-8 en `ciphertext` y el string en el JSON de la fila).
6. `transaction`: el lote tiene un `put` válido + un `put` que **IndexedDB rechaza dentro de la transacción** (por ejemplo, un `ciphertext` no clonable forzado con `as unknown as Uint8Array`, que da `DataCloneError`). Después, el `put` válido **no** está en la base. La falla no puede venir de una validación previa en JS, porque entonces el test no prueba la atomicidad.
7. Guardia: `createVault(adapter, frase, { standalone: false, allowBrowser: false })` → `InstallGuardError` y `getMeta()` sigue `undefined`. Con `standalone: true` o `allowBrowser: true`, funciona.

**Extra (casos borde del plan):**
- Misma frase en NFC y NFD → la misma clave (cifrar con una y descifrar con la otra).
- AAD: copiar el `iv`/`ciphertext` de un registro a otro id → al leer, `DecryptionError`.
- `createVault` dos veces → `VaultExistsError` y la meta original sigue intacta (el `unlock` con la frase original funciona).
- Meta adulterada con `iterations: 1000` → `unlockVault` la rechaza.
- `deriveKey` → `key.extractable === false` y `exportKey` rechaza.
- `encrypt(key, undefined)` → `TypeError`.
- Frase de 11 code points (con emoji que ocupa 2 unidades UTF-16) → `WeakPassphraseError`.
- `AutoLockPolicy` con reloj falso: idle de 4:59 no bloquea y de 5:00 sí; oculta 59 s no bloquea y 61 s sí; la actividad resetea el idle.

### `README.md`
Cómo correr (`npm ci`, `npm run dev`, `npm test`, `npm run build`, `npm run icons`) y el modelo de seguridad en unas 10 líneas: datos solo en el dispositivo, PBKDF2-600k → AES-GCM-256 no extraíble, AAD por registro, sin recuperación, la amenaza es la cadena de suministro, CSP estricta, SW con actualización manual, limitaciones (sin `frame-ancestors` por meta, sin protección de rollback, el tamaño del ciphertext revela el largo aproximado).

**Riesgo aceptado por el usuario (01/12):** la app se sirve en `oziel2411.github.io/billetera-virtual/`, el mismo origen que cualquier otro GitHub Pages de la cuenta (hoy, `nexus-open`). Esas páginas comparten IndexedDB, Cache Storage y service workers con la billetera: pueden leer los blobs cifrados y borrarlos. Mitigación: backups y no habilitar Pages en repos no confiables. Alternativa a futuro: una organización gratuita propia (`<org>.github.io`) o un dominio propio.

### Criterio de terminado F1
- `npm run typecheck`, `npm test`, `npm run lint` y `npm run build` pasan sin `any` explícitos. Se sacó `passWithNoTests`.
- (Lo verifica el líder en el navegador) En `npm run dev`: crear frase → bloquear → desbloquear → frase incorrecta rechazada. En IndexedDB solo hay `{store, id, iv, ciphertext}` y `meta`. En `vite preview` (build), sin el flag y fuera de standalone, se muestra la pantalla de instalación y no deja crear la bóveda.
