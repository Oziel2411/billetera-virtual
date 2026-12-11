# Plan general — R (rediseño: acceso, módulos e importación)

> Pedido del usuario del 11/12: mejorar el acceso, separar el historial y el resumen de la pantalla de carga, y armar un módulo de importación. Este documento fija el **alcance, las decisiones, el orden y quién hace cada parte**. Cada fase tiene su plan técnico detallado (`docs/PLAN-R1.md`, etc.), que se escribe y se aprueba antes de implementarla.
> Base: F0–F4c y F8a, publicadas en `main`. F9 (importar el CSV de Mercado Pago, `docs/PLAN-F9.md`) ya está aprobada y se suma al módulo de importación.

---

## 0. Decisiones del usuario (11/12)

| # | Tema | Decisión | Nota técnica |
|---|---|---|---|
| 1 | Entrar sin la frase | **Face ID**, con una passkey del iPhone. No hay código de recuperación ni recuperación por mail | El mail necesitaría servidor y rompe el modelo de amenazas. Face ID **no es recuperación**: si se borra la passkey o se cambia de teléfono, solo queda la frase o un backup |
| 2 | "Ver la frase" | Un **botón de ojo** para mostrar lo que se escribe | La app no guarda la frase y no la va a guardar |
| 3 | Navegación | **Menú arriba** | — |
| 4 | Panel de acceso | **Entrar con Face ID** (si está activado) y la **frase con ojo** | Recomendación: "Restaurar un backup" queda como un enlace chico debajo, porque es la única salida si se olvida la frase y no hay Face ID |
| 5 | Historial | Navegar por mes (como hoy), **buscar** por nota o monto, **filtrar** por categoría o medio de pago, y **editar** movimientos | Editar no cambia el formato: `updateTransaction` ya existe en el dominio |
| 6 | Resumen | Gasto **por categoría**, **por medio de pago**, e **ingresos, gastos y ahorro**. Todo por moneda y por mes | Usa la vista *flujo* de F4b: los cargos de tarjeta suman en el mes de su resumen |
| 7 | Importar | El CSV de Mercado Pago (F9, ya planeada) y los **resúmenes de tarjeta en PDF** | La importación de PDF tiene su propia decisión: ver R4 |

---

## 1. Fases

### R1 — Navegación y módulos (sin cambios de formato)
- **Encabezado con menú.** Los módulos son Cargar (la pantalla de inicio), Historial, Resumen, Tarjetas, Backup, Importar (cuando exista F9) y Bloquear.
- **Cargar:** solo `QuickEntry`. Se van de ahí la lista del mes y los totales.
- **Historial:** `MonthList` se muda acá, con:
  - una búsqueda por nota o monto sobre todos los meses;
  - filtros por categoría, cuenta o tarjeta;
  - **edición** de un movimiento (monto, categoría, fecha, nota, medio, moneda y cuotas) con el mismo formulario de la carga en modo edición.
- **Resumen:** funciones puras nuevas en `src/domain/summary.ts` (por categoría, por medio de pago, ingresos, gastos y ahorro) y una pantalla `SummaryScreen.tsx` con navegación de meses.
- **Riesgos:**
  - editar una compra con tarjeta en un resumen con pagos cambia el saldo (F4c lo permite y lo muestra);
  - editar las cuotas mueve cargos;
  - la tasa de ahorro con ingresos en 0 no se calcula: se muestra "—".

### R2 — Acceso
- **R2a — Panel y ojo:**
  - `PassphraseInput` con un botón para mostrar u ocultar (`aria-pressed`, `aria-label`). Cuando se muestra, pasa a `type="text"` y no se recuerda entre pantallas;
  - `UnlockScreen` como panel: título y logo, el campo con ojo, Desbloquear, y "Restaurar un backup" como enlace secundario;
  - `SetupScreen` con el mismo ojo y un medidor simple del largo de la frase.

  No toca el cifrado.
- **R2b — Prueba de factibilidad de Face ID** (*spike*). Una página de prueba, detrás de un flag de desarrollo y publicada aparte o en una ruta oculta, que en **tu** iPhone, con la app instalada:
  1. crea una passkey con PRF;
  2. pide dos veces la salida PRF con la misma sal y verifica que sea **idéntica**;
  3. confirma que funciona desde el ícono de la pantalla de inicio y en Safari.

  Las fuentes al 11/12 dicen que PRF llegó en iOS 18, pero hay reportes de fallas (ver la sección Fuentes). **Si la prueba falla, R2d no se hace** y se replantea con vos.
- **R2c — Clave de datos aparte (`cryptoVersion` 2).** Hoy los registros se cifran con la clave que sale de la frase (PBKDF2), y no hay forma de cambiarla sin volver a cifrar todo. R2c:
  - genera una clave de datos aleatoria (DEK) y la guarda **envuelta** con la clave de la frase (AES-KW o AES-GCM);
  - migra una vez, al desbloquear: vuelve a cifrar todos los registros con la DEK, en **una sola transacción**, con falla cerrada y el backup recomendado antes;
  - de yapa, permite **cambiar la frase** desde Ajustes, porque solo se vuelve a envolver la DEK;
  - exige un formato de backup 2, que lleva la DEK envuelta. El backup v1 se sigue aceptando.

  Es la parte de más riesgo: tiene un plan técnico propio y tests de ida y vuelta, de migración, de corte a mitad de camino y de backup v1 y v2.
- **R2d — Face ID** (solo si R2b dio bien):
  - en Ajustes, "Activar Face ID" crea una passkey y guarda **otra copia de la DEK envuelta** con una clave derivada de la salida PRF;
  - en el panel de acceso, "Entrar con Face ID" la desenvuelve;
  - se puede desactivar, y desactivarlo borra esa copia;
  - la frase sigue siendo obligatoria para crear la bóveda y para activar Face ID.

### R3 — F9 en el módulo Importar
Es el plan aprobado de `docs/PLAN-F9.md` (`dataVersion` 5). La pantalla `ImportScreen` cuelga del menú. Se implementa después de R1 (el menú) y con las verificaciones V1 a V4 de F9 hechas.

### R4 — Importar resúmenes de tarjeta en PDF (a definir)
- Leer un PDF sin servidor exige **pdf.js**: una dependencia nueva y grande, con un worker que se sirve desde la propia app para respetar la CSP (`worker-src` cae en `script-src 'self'`). Esto choca con "dependencias mínimas" y necesita tu OK explícito.
- Cada banco arma el PDF distinto, así que se hace **banco por banco**. Para planear hace falta un resumen de muestra de cada banco, **con los datos tapados** (el repo es público y la carpeta `Reportes/` no se commitea).
- Antes de su plan técnico, la decisión es: ¿se agrega pdf.js, sí o no? Y ¿qué bancos primero?

---

## 2. Orden y trabajo en paralelo

Siguiendo tu instrucción de usar sesiones en paralelo cuando las fases son independientes:

| Tramo | Sesión | Archivos propios | Puede ir en paralelo con |
|---|---|---|---|
| R1 (navegación, Historial, Resumen) | Sesión "R1" | `HomeScreen.tsx`, `App.tsx` (la parte de `unlocked`), `MonthList.tsx`, `QuickEntry.tsx`, `src/domain/summary.ts`, las pantallas nuevas y `styles.css` (las clases nuevas) | R2a y R2b |
| R2a (panel y ojo) y R2b (prueba de Face ID) | Sesión "R2" | `PassphraseInput.tsx`, `UnlockScreen.tsx`, `SetupScreen.tsx`, y la página de prueba aparte | R1 |
| R2c y R2d | Sesión "R2", después de R2b | `src/crypto/`, `src/app/vault.ts`, `src/storage/types.ts`, `src/backup/`, `src/app/session.tsx` y Ajustes | Solo después de que R1 esté en `main`, porque Ajustes cuelga del menú |
| R3 (F9) | La sesión que planeó F9 | La que dice `docs/PLAN-F9.md` | Después de R1 |
| R4 | A definir | — | — |

- **Coordinación:** cada sesión trabaja en su worktree y su rama. Si toca un archivo de otra, primero lo acuerda por mensaje. La sesión líder (esta) revisa, mergea en `main` y publica con tu OK.
- **Verificación local:** con worktrees anidados, `npm run lint` y `npm test` se corren con `--ignore-pattern ".claude/**"` y `--exclude ".claude/**"`. Una tarea chica pendiente es dejar esas exclusiones en la configuración.

---

## 3. Fuentes (consultadas el 11/12)
- PRF en iOS 18 y los problemas reportados: [Apple Developer Forums 733413](https://developer.apple.com/forums/thread/733413), [774112](https://developer.apple.com/forums/thread/774112), [782466](https://developer.apple.com/forums/thread/782466), y las passkeys en apps de la pantalla de inicio en [815784](https://developer.apple.com/forums/thread/815784).
- pdf.js y la CSP: [MDN worker-src](https://developer.mozilla.org/docs/Web/HTTP/Headers/Content-Security-Policy/worker-src) y [pdf.js issue 8204](https://www.github.com/mozilla/pdf.js/issues/8204).
