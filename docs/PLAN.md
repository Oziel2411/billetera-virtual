# Plan de desarrollo — App de Gestión de Gastos (local, cifrada)

## 1. Decisiones de arquitectura

| Tema | Decisión | Por qué |
|---|---|---|
| Plataforma | **PWA local-first** (React + Vite + TypeScript), instalada en la pantalla de inicio del iPhone | Sin Mac ni cuenta Apple Developer, una app nativa iOS implica firmas que vencen cada 7 días. La PWA instalada se comporta como app, funciona offline y no necesita servidor. |
| Dispositivo principal | **iPhone** (sync opción a) | Donde ocurre el gasto. La PC usa backup importado (solo lectura o copia). |
| Persistencia | **IndexedDB** vía **Dexie**, detrás de una interfaz `StorageAdapter` | El adaptador permite migrar a SQLite nativo (Capacitor) si en el futuro hay Mac o presupuesto, sin tocar dominio ni cifrado. |
| Modelo de servidor | **Ninguno.** Sin backend, sin base de datos remota, sin login | Lo que no existe no se puede hackear. El hosting solo entrega archivos estáticos. |
| Cifrado | **Web Crypto API**: PBKDF2-SHA256 (≥ 600.000 iteraciones) → clave AES-GCM 256, no extraíble | Nativo, sin dependencias criptográficas de terceros. |
| Dinero | **Enteros en centavos** (`amountMinor: number`) + `currency` | Los `float` pierden precisión: `0.1 + 0.2 !== 0.3`. En finanzas eso es un bug, no un detalle. |
| Tests | **Vitest** + `fake-indexeddb` | El dominio (cuotas, recurrencias, estadísticas) es lógica pura: se testea sin UI. |
| Hosting | Build estático en **GitHub Pages / Netlify** | Una PWA se instala solo desde HTTPS. Se sirven archivos estáticos: **los datos nunca salen del dispositivo**. |

### Cifrado: cómo funciona y qué implica
- Al abrir la app se pide una **frase clave** y se deriva la clave con PBKDF2 y un salt aleatorio guardado en claro.
- Cada registro se guarda como `{ id, iv, ciphertext }`. El IV es aleatorio por escritura y **nunca se reutiliza** con la misma clave.
- Al desbloquear se descifra todo a memoria y las consultas se hacen en memoria. Con miles de registros esto es instantáneo.
- Un registro "verificador" cifrado permite detectar una frase incorrecta sin corromper datos.
- **Si olvidás la frase, los datos se pierden.** No hay recuperación, por diseño. Por eso el backup exportado (también cifrado) es obligatorio en el MVP.
- Bloqueo automático por inactividad: la clave se descarta de memoria.
- Se llama a `navigator.storage.persist()` para evitar que el navegador borre los datos al liberar espacio. En Safari puede devolver `false`, así que **no se confía en eso**: el backup es la garantía real.

### iOS: reglas específicas
- **Los datos se usan solo en la app instalada** (`display: standalone`). En iOS, la pestaña de Safari y la app de inicio no comparten almacenamiento, y Safari aplica borrado por inactividad. Si la app detecta que corre en una pestaña (`matchMedia('(display-mode: standalone)')` / `navigator.standalone`), muestra instrucciones de "Agregar a inicio" y **no permite crear la bóveda**.
- **Backup a Archivos/iCloud Drive** con la hoja de compartir (Web Share API con un archivo `.json` cifrado). Al estar cifrado, subirlo a iCloud no expone nada.
- Recordatorio de backup si pasaron más de 7 días desde el último.

### Seguridad de la PWA: la amenaza real es la cadena de suministro
En una PWA, quien controla **el código que se sirve** controla tus datos descifrados en memoria. Por eso:
- **Cuenta de GitHub con 2FA** (o llave de seguridad). Es la llave de tu bóveda.
- **CSP estricta:** `default-src 'self'`, sin `unsafe-inline` ni `unsafe-eval` y `connect-src 'self'`. La app no puede hablar con ningún dominio externo aunque se le inyecte código.
- **Cero scripts de terceros:** sin CDNs, analytics, fuentes de Google ni widgets. Todo empaquetado en el build.
- **Dependencias mínimas**, `package-lock.json` commiteado, `npm ci` en el build, `npm audit` y Dependabot.
- **Actualizaciones del service worker con confirmación** (`registerType: 'prompt'`), no automáticas. Una actualización comprometida no se aplica sin que la aceptes.
- Build y deploy con GitHub Actions desde `main` protegido.
- Sin `innerHTML`/`dangerouslySetInnerHTML`: las notas de los gastos son texto del usuario y React las escapa.

## 2. Modelo de dominio

```
Account       { id, name, type: 'cash'|'bank'|'wallet', currency: 'ARS'|'USD', archived }
Card          { id, name, closingDay, dueDay }            // saldo deudor por moneda, separado
Category      { id, name, icon, kind: 'expense'|'income' }
Transaction   { id, date, amountMinor, currency, categoryId, note,
                source: { kind:'account', accountId } | { kind:'card', cardId },
                installmentPlanId?, recurringRuleId? }
InstallmentPlan { id, cardId, totalMinor, currency, count, firstStatement: 'YYYY-MM' }
Installment   { id, planId, number, statement: 'YYYY-MM', amountMinor, paid }
CardPayment   { id, cardId, date, statement, currency,
                paidMinor, fromAccountId,
                conversion?: { rate, dollarType } }        // cuando pagás deuda USD con pesos
RecurringRule { id, template, frequency: 'weekly'|'monthly'|'yearly', dayOfPeriod, startDate, endDate? }
Goal          { id, name, currency, targetMinor, deadline? }
GoalContribution { id, goalId, date, amountMinor }
DollarType    = 'oficial' | 'mep' | 'blue' | 'tarjeta' | 'cripto' | 'otro'
```

**Regla de oro: ARS y USD nunca se suman implícitamente.** Cada estadística sale por moneda. Solo se convierte en un pago real, con la cotización y el tipo de dólar que cargás vos.

### Casos borde que el código tiene que cubrir
- **Cuotas:** $100.000 en 3 cuotas da 33.333,33 periódico, que no cierra. Se reparte en centavos y el residuo va a la primera cuota: 33.333,34 + 33.333,33 + 33.333,33.
- **Mes de impacto de una compra con tarjeta:** depende del día de cierre. Una compra posterior al cierre entra en el resumen del mes siguiente.
- **Recurrente el día 31:** en febrero se ajusta al último día del mes.
- **Generación de recurrentes idempotente:** abrir la app dos veces no puede duplicar gastos. La clave es `ruleId + período`.
- **Pago parcial de resumen** y **pago en ARS de deuda en USD** (con conversión).
- **Zona horaria:** todas las fechas en hora local de Buenos Aires; nada de `new Date('2026-11-01')`, que se interpreta como UTC.

### Estadísticas (sin gráficos)
- Gasto del mes por categoría y por moneda, con comparación contra el mes anterior.
- **Dos vistas de cuotas:** *consumo* (por fecha de compra) y *flujo* (por resumen en que se pagan).
- Deuda futura comprometida en cuotas, por mes y por moneda.
- Tasa de ahorro mensual: (ingresos − gastos) / ingresos.
- Avance de cada objetivo: % logrado y aporte mensual necesario para llegar a la fecha.

## 3. Mercado Pago: evaluación

**Veredicto: fuera del MVP. En la fase 2 se suma importación de CSV, nunca la API directa.**

- Las APIs de reportes de Mercado Pago están pensadas para **vendedores**: el reporte de Liberaciones detalla el saldo disponible y los cobros, no tu historial de compras como consumidor.
- La generación es **asíncrona**, tarda unos minutos, y requiere un **access token**. Meter ese token en una app que corre en el navegador lo expone a cualquiera que tenga acceso al dispositivo o al bundle, y además obliga a pasar por un servidor por CORS. Eso rompe el principio de "100% local".
- El reporte "Dinero retirado" está siendo deprecado: la integración es inestable.
- **Alternativa segura:** descargás el CSV desde la web de Mercado Pago y la app lo importa con mapeo de columnas, detección de duplicados y vista previa antes de guardar.

## 4. Fases

| Fase | Entregable | Verificación |
|---|---|---|
| **F0** Setup | Vite + React + TS estricto, ESLint, Vitest, PWA (`vite-plugin-pwa`), estructura de carpetas | `npm run build`, `npm test`, `tsc --noEmit` |
| **F1** Cripto + storage | Módulo `crypto/` (derivación, cifrar/descifrar, verificador), repositorio Dexie cifrado, pantalla de desbloqueo, auto-lock | Tests: roundtrip, frase incorrecta, IV único |
| **F2** Dominio núcleo | `Money`, cuentas, categorías por defecto, transacciones | Tests de dinero y redondeo |
| **F3** Carga rápida | Pantalla principal: monto → categoría → guardar en ≤ 3 toques; lista del mes | Prueba manual en el celular |
| **F4** Tarjetas y cuotas | Tarjetas con cierre y vencimiento, planes de cuotas, resúmenes por moneda, pagos con conversión y tipo de dólar | Tests de reparto y de cálculo del período |
| **F5** Recurrentes | Reglas + generación idempotente al abrir | Tests de días 29–31, doble apertura |
| **F6** Objetivos | Objetivos, aportes, avance | Tests de cálculo |
| **F7** Estadísticas | Vistas de la sección 2 | Tests con un dataset fijo |
| **F8** Backup | Exportar/importar archivo cifrado; importar en la PC | Test de roundtrip export → import |
| **F9** (post-MVP) | Importador CSV de Mercado Pago | — |

**Orden no negociable:** F1 va antes que cualquier pantalla de negocio. Agregar cifrado después de tener datos en claro obliga a migrar y deja datos sin cifrar en el camino.

## 5. Decisión iOS vs. web (27/11)
- Se descartó la app nativa iOS: sin Mac ni USD 99/año, la firma vence cada 7 días y desinstalar por error borra los datos.
- También se descartó una web con servidor y login: daría sincronización, pero suma autenticación, base de datos remota, costos y datos financieros en internet.
- Se eligió **PWA local-first estática**. Es reversible gracias a `StorageAdapter`: si mañana hay Mac, se envuelve con Capacitor.

## 6. Riesgos
- **Pérdida de la frase clave = pérdida total.** Mitigación: backup periódico, con un recordatorio en la app.
- **El navegador puede borrar el almacenamiento.** Mitigación: instalar la PWA y usar `storage.persist()` y backups.
- **Alcance:** las tarjetas y cuotas son lo más complejo del MVP. Si se atrasa, se recorta F6 antes que F4.
