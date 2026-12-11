# Plan de implementación — R2a y R2b (panel de acceso y prueba de Face ID)

> Producto: `docs/PLAN-R.md` §0 (decisiones 1, 2 y 4) y §1 R2. Lo pidió el usuario el 11/12.
> Alcance: **R2a**, el panel de desbloqueo con el ojo para ver la frase y el indicador de largo al crearla; **R2b**, una página de prueba aparte que comprueba en tu iPhone si la extensión PRF de WebAuthn (la base de "Entrar con Face ID") funciona y da siempre la misma salida.
> **Fuera de alcance:** el cifrado (`src/crypto/`, `src/app/vault.ts`, `src/backup/`) y la DEK envuelta, que son R2c; el botón "Entrar con Face ID" de verdad, que es R2d. Tampoco se tocan las pantallas de R1 (`HomeScreen`, `App`, `MonthList`, `QuickEntry`, `src/domain/`).
> **Orden:** R2a y R2b van juntas en esta rama, en paralelo con R1. El resultado de R2b decide si se hace R2d.

---

## 0. Decisiones

> Las decisiones 1 a 3 las tomaste vos el 11/12. El 11/12 aprobaste el plan y elegiste la opción recomendada de la decisión 4. La decisión 5 es un detalle técnico de la prueba: se te explicó y sigue como está.

| # | Tema | Decisión | Por qué |
|---|---|---|---|
| 1 | Ver la frase | Un **botón de ojo** al lado del campo. Al tocarlo, el campo muestra lo escrito; al volver a tocarlo, lo oculta. Cada pantalla arranca oculta | Elección tuya. La app sigue sin guardar la frase |
| 2 | Panel de desbloqueo | Encabezado con el ícono y "Billetera", el campo con ojo y **Desbloquear**. "Restaurar un backup" pasa a ser un **enlace chico** debajo | Elección tuya. El backup es la única salida si olvidás la frase, así que queda a la vista pero sin competir con Desbloquear |
| 3 | Crear la bóveda | El mismo ojo en los dos campos, y un **indicador del largo**: "7 de 12 caracteres como mínimo", que pasa a "Largo suficiente" al llegar a 12 | Elección tuya. El mínimo ya existe (12 caracteres, contados en NFC); el indicador lo muestra antes de que falle |
| 4 | **Cómo llegás a la prueba desde el ícono** | **Recomendado:** un enlace chico "Probar Face ID (prueba)" al pie del panel de desbloqueo, que abre la página de prueba **dentro de la app instalada**. Se borra en R2d o cuando se descarte | Desde el ícono no hay barra de direcciones, así que una ruta sin enlace no se puede abrir. Lo que hay que probar es justamente la app instalada (ahí están las fallas reportadas). **Alternativa:** abrir la página en Safari y agregarla a la pantalla de inicio como un segundo ícono. Es una app aparte, no la tuya, así que prueba menos |
| 5 | **Qué hace la prueba** | Crear una passkey de prueba, leer la salida PRF **dos veces, con un toque cada vez**, y mostrar solo un **resumen corto** (8 caracteres de un SHA-256). La sal es fija, así que el mismo resumen tiene que salir en Safari, en el ícono y después de recargar | Un toque por lectura porque iOS exige un gesto tuyo para cada pedido de Face ID. La sal fija permite comparar contextos, que es lo que R2d necesita: si el ícono y Safari dieran salidas distintas, Face ID no podría abrir la bóveda |

---

## 1. R2a — Panel y ojo

### `PassphraseInput.tsx`
- Sigue siendo un input **no controlado**: la frase no pasa por el estado de React.
- Estado local `visible` (booleano). Arranca en `false` en cada montaje, así que no se recuerda entre pantallas.
- Estructura: un `<div className="field">` con `<label htmlFor={id}>` (el `id` sale de `useId`) y una fila `.passphrase-row` con el input y el botón. El botón no va dentro del `<label>`.
- El input: `type={visible ? 'text' : 'password'}`, con `className="passphrase-input"`, y sigue con `autoComplete="off"`, `autoCorrect="off"`, `autoCapitalize="none"` y `spellCheck={false}`. Hoy el estilo cuelga de `input[type='password']`, que dejaría de aplicar al mostrar: pasa a una clase.
- El botón: `type="button"` (si no, enviaría el formulario), `aria-pressed={visible}`, `aria-label="Mostrar la frase"` (fijo: el estado lo dice `aria-pressed`), `aria-controls={id}`, de 44×44 como mínimo. El ícono cambia entre ojo abierto y ojo tachado.
- **Al ir a segundo plano** (`visibilitychange` a `hidden`), el campo se vuelve a ocultar. Así la frase no queda a la vista en el selector de apps del iPhone.
- Props nuevas, opcionales: `onInput` (para que `SetupScreen` cuente el largo) y `describedBy` (para enlazar el indicador con `aria-describedby`).
- Los íconos del ojo (`eye` y `eye-off` de Lucide, licencia ISC) van en el mismo archivo, no en `icons.tsx`, porque R1 puede estar agregando íconos ahí.

### `UnlockScreen.tsx`
- Panel `.access-panel` centrado: el ícono de la app (`icons/icon-192.png`, que ya está en el build) y "Billetera" como `h1`, el campo con ojo, el error si lo hay, y **Desbloquear** a todo el ancho.
- Debajo, "Restaurar un backup" como botón con aspecto de enlace (`.link-button`): texto chico y subrayado, pero con 44px de alto para el dedo.
- Si aprobás la decisión 4, al pie va el enlace "Probar Face ID (prueba)", más chico y en gris.
- El desbloqueo no cambia: la misma guardia `busy`, `try/catch/finally`, y el campo se vacía al terminar.

### `SetupScreen.tsx`
- Los dos campos con ojo.
- El indicador de largo debajo del primer campo, con `aria-live="polite"`. En el estado se guarda **solo el número**, nunca la frase. `clearInputs()` vacía los campos sin disparar `input`, así que también pone el número en 0.
- El aspecto pasa al mismo panel que el desbloqueo, para que las dos pantallas se vean iguales.

### Lógica pura nueva (`src/ui/passphrase-hint.ts`)
```ts
export interface LengthStatus { readonly count: number; readonly min: number; readonly ok: boolean; readonly text: string; }
export function lengthStatus(phrase: string, min: number): LengthStatus;
```
Cuenta con `passphraseLength` (NFC, *code points*): solo lee de `src/crypto`, no lo modifica. "0 de 12 caracteres como mínimo", "7 de 12 caracteres como mínimo", y "Largo suficiente (15 caracteres)".

---

## 2. R2b — Prueba de Face ID

### Cómo se arma
- **Una segunda página del build:** `test-prf.html` en la raíz, con su propio módulo `src/prf-test/main.ts` y su CSS. **No importa nada** de `src/app`, `src/storage`, `src/crypto`, `src/backup` ni Dexie, así que no puede tocar la bóveda ni IndexedDB. No usa React: es un DOM chico armado con `createElement` y `textContent`, sin `innerHTML`.
- **No guarda nada:** ni `localStorage` ni IndexedDB. El ID de la passkey creada vive en memoria mientras la página esté abierta. Para leer con una passkey ya creada (después de recargar, o desde el otro contexto), el pedido va sin `allowCredentials` y iOS te deja elegirla.
- **`vite.config.ts`** (no está en mi lista de archivos, lo aviso a la sesión líder): se agrega la segunda entrada del build. El plugin de la CSP ya se aplica a cada HTML, así que la página tiene la **misma CSP**, sin scripts ni estilos inline. El service worker la precachea con el resto (`**/*.html`), así que funciona sin conexión y el `navigateFallback` no la tapa.
- La URL queda `https://oziel2411.github.io/billetera-virtual/test-prf.html`.

### La pantalla
1. **Diagnóstico**, que se llena al abrir:
   - si se abrió desde el ícono o desde Safari (`navigator.standalone` y `display-mode: standalone`);
   - la versión de iOS según el userAgent. Se muestran el `OS 18_2` y el `Version/18.2`, porque en iOS recientes el primero puede quedar congelado en 18.6; y el userAgent completo, en chico;
   - si hay WebAuthn, si hay autenticador de plataforma (`isUserVerifyingPlatformAuthenticatorAvailable`), y si el navegador dice soportar PRF (`getClientCapabilities`, si existe).
2. **Botón "1. Crear passkey de prueba"**:
   - passkey de plataforma, con `residentKey: 'required'` y `userVerification: 'required'`;
   - con la extensión `prf`;
   - `rp.id` = el dominio de la página (`oziel2411.github.io`, o `localhost` en pruebas);
   - `user.id` aleatorio y el nombre "Billetera · prueba Face ID", sin datos tuyos.

   Muestra si `prf.enabled` volvió en `true`, y el resumen si iOS ya devolvió una salida al crearla.
3. **Botones "2. Primera lectura" y "3. Segunda lectura"**: piden Face ID y la salida PRF con la sal fija. Si hay una passkey creada en esta página, la usan; si no, iOS te deja elegir una. Cada uno muestra el resumen corto.
4. **Resultado**, en grande: "✅ PRF funciona: las dos lecturas dieron lo mismo", "❌ Las dos lecturas dieron distinto", o "❌ No hay PRF". Cada error muestra su `name` y su `message` (por ejemplo, `NotAllowedError`).
5. **"Volver a la app"**, un enlace a `./`.

### La salida PRF
- La comparación se hace **byte a byte en memoria**. En pantalla solo aparecen los **primeros 4 bytes de un SHA-256** de la salida (8 caracteres hexa), suficientes para comparar a ojo. La salida no se guarda, no se manda a ningún lado y no va a la consola. Después de comparar, los buffers se llenan de ceros.
- La sal es `SHA-256("billetera-virtual/prueba-prf/v1")`, una constante sin secreto.

### Lógica pura nueva (`src/prf-test/diagnostics.ts`), con tests
- `parseUaVersions(ua)`: lee `OS 18_2` y `Version/18.2`, y el dispositivo. Cada versión es `null` si no está.
- `shortHash(bytes)`: los primeros 4 bytes en hexa.
- `bytesEqual(a, b)`.
- `describeError(e)`: el `name` y el `message` de un `DOMException` o `Error`, o un texto genérico.
- `verdict(first, second)`: el resultado de las dos lecturas.

---

## 3. Archivos

| Archivo | Cambio |
|---|---|
| `src/ui/PassphraseInput.tsx` | El ojo, `useId`, la clase del input, ocultar en segundo plano, y las props `onInput` y `describedBy` |
| `src/ui/passphrase-hint.ts` (nuevo), `.test.ts` | `lengthStatus` |
| `src/ui/UnlockScreen.tsx` | El panel, el enlace del backup y, si lo aprobás, el enlace a la prueba |
| `src/ui/SetupScreen.tsx` | El panel, el ojo y el indicador del largo |
| `test-prf.html` (nuevo) | La página de prueba |
| `src/prf-test/main.ts`, `diagnostics.ts`, `diagnostics.test.ts`, `prf-test.css` (nuevos) | La prueba y su lógica |
| `vite.config.ts` | La segunda entrada del build. **No está en mi lista:** lo aviso |
| `src/styles.css` | Las clases nuevas (`.access-panel`, `.passphrase-row`, `.passphrase-input`, `.eye-button`, `.length-hint`, `.link-button`) en un bloque propio, **antes de las media queries**, y no al final, para no chocar con lo que agregue R1. `.field input[type='password']` pasa a `.passphrase-input` |

---

## 4. Tests
1. `lengthStatus`:
   - el texto vacío da 0;
   - el borde de 11 y 12 caracteres;
   - un emoji cuenta como 1;
   - `e` más un acento combinado cuenta como 1, porque se normaliza a NFC.
2. `parseUaVersions`:
   - un userAgent de iPhone con iOS 18.2;
   - uno de iOS 26, con el `OS 18_6` congelado y `Version/26.0`;
   - el de un iPad que se presenta como Mac;
   - uno de Android, que da `null`.
3. `shortHash`: un vector conocido, y que da siempre 8 caracteres.
4. `bytesEqual`: iguales, uno distinto y largos distintos.
5. `describeError`: un `DOMException`, un `Error` y un valor que no es error.
6. `verdict`: iguales, distintas, y con una lectura faltante.

---

## 5. Verificación
1. **Yo:** `typecheck`, `eslint`, `vitest` y `build` en verde.
2. **Yo, en el navegador a 375×812:**
   - con el servidor `dev`: el panel de desbloqueo, el ojo (que cambia el tipo del campo y `aria-pressed`), crear la bóveda con el indicador, el enlace al backup, y que no haya desborde;
   - con el build (`preview`), porque la CSP y el service worker solo existen ahí:
     - que `dist/test-prf.html` tenga la CSP y ningún script inline;
     - que su JS no incluya nada de la bóveda ni Dexie;
     - que la página cargue sin errores de CSP en la consola;
     - que, en un navegador sin PRF, muestre el diagnóstico y los errores bien.
   - **Lo que no puedo verificar:** el Face ID de verdad. Eso lo probás vos en el iPhone.
3. **Vos, en el iPhone** (los pasos exactos van en el aviso a la sesión líder):
   1. Abrí la app desde el ícono y aceptá la actualización. Hasta que no la aceptes, el service worker viejo te muestra la app en lugar de la prueba. Safari tiene su propio service worker: si al abrir la URL ves "Instalá la app", aceptá el aviso de actualización si aparece; si no aparece, cerrá la pestaña y volvé a abrir la URL.
   2. **En Safari:** abrí la URL de la prueba, creá la passkey, hacé las dos lecturas y anotá el resumen.
   3. **Desde el ícono:** tocá "Probar Face ID (prueba)", hacé las dos lecturas con la passkey que ya creaste, y comparalo con el resumen de Safari. Después probá crear otra passkey desde el ícono.
   4. Recargá y repetí una lectura: el resumen tiene que ser el mismo.
   5. Al final, borrá las passkeys "Billetera · prueba Face ID" desde la app Contraseñas.

---

## 6. Riesgos
1. **El teclado y la frase visible:** con `type="text"`, el teclado de iOS podría aprender palabras de la frase. Se mitiga con `autoCorrect`, `autoCapitalize` y `spellCheck` apagados, que ya están. El campo se oculta solo al ir a segundo plano.
2. **El teclado se cierra al tocar el ojo:** en iOS, tocar el botón le saca el foco al campo. Si molesta, se devuelve el foco al campo después de tocar el ojo.
3. **Origen compartido:** el RP ID `oziel2411.github.io` es el mismo para cualquier otro Pages de tu cuenta. Es un riesgo ya aceptado y documentado en `PLAN-R.md`; la passkey de prueba no protege nada.
4. **Si PRF falla solo desde el ícono** (las fallas reportadas en `PLAN-R.md` §3), R2d no se hace como está planeada, y se replantea con vos.
5. **El enlace de prueba en producción:** cualquiera que abra la app lo ve, pero la página no lee ni escribe tus datos. Se borra en R2d.

---

## 7. Resultado del spike

> **OK, confirmado por el usuario el 11/12.** Lo transmitió la sesión líder, con sus palabras: "el face ID y las otras pruebas todo ok". El detalle por contexto no se reportó: las celdas vacías quedan sin dato.

| Contexto | iOS (userAgent) | ¿PRF soportado? | ¿Crear passkey? | ¿Dos lecturas iguales? | Resumen | Errores |
|---|---|---|---|---|---|---|
| Safari | | | | | | |
| Ícono de la pantalla de inicio | | | | | | |
| Después de recargar | | | | | | |

**Conclusión:** PRF funciona en el iPhone del usuario, así que R2d sigue (plan técnico en `docs/PLAN-R2cd.md`).

**Dos datos que R2d no tiene:** si crear la passkey funcionó también **desde el ícono**, y si iOS devolvió una salida PRF **al crearla** ("Ya devolvió una salida al crearla" en el paso 1). R2d no depende del segundo: siempre pide una lectura aparte después de crear.
