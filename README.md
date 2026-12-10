# Billetera

Billetera personal que corre en el navegador (PWA para iPhone). Todo queda en el dispositivo, cifrado.

## Cómo correr

```
npm ci
npm run dev        # desarrollo (con VITE_ALLOW_BROWSER=true se puede crear la bóveda sin instalar)
npm test           # Vitest (PBKDF2 con 600k iteraciones: tarda unos segundos)
npm run build      # typecheck + build de producción en dist/
npm run icons      # regenera los PNG de public/icons/
```

Otros scripts: `npm run typecheck`, `npm run lint`, `npm run preview`.

## Modelo de seguridad

- Los datos viven solo en el dispositivo (IndexedDB). No hay servidor ni cuentas.
- La frase pasa por NFC y PBKDF2-SHA256 (600.000 iteraciones) y deriva una clave AES-GCM-256 no extraíble. La clave solo existe en memoria y se descarta al bloquear.
- Cada registro se cifra con un IV nuevo y con AAD `billetera/v1/<colección>/<id>`: no se puede mover un blob a otro registro sin que falle la autenticación.
- No hay recuperación: si se olvida la frase, los datos se pierden. Hay que hacer backups.
- El backup es un `.json` cifrado con la misma frase (y la misma clave) de la bóveda: en claro solo van el formato, los parámetros del KDF y el verificador. Restaurarlo reemplaza todo, de forma atómica y con confirmación. Conviene probar cada tanto que el backup abre.
- La amenaza principal es la cadena de suministro: dependencias mínimas, `ignore-scripts`, actions fijadas por SHA, `npm audit` en CI.
- CSP estricta (`script-src 'self'`, sin inline) y service worker con actualización manual: nunca se actualiza solo.
- La bóveda solo se crea desde la app instalada en el inicio (en desarrollo, con `VITE_ALLOW_BROWSER=true`; el flag no tiene efecto en producción).
- Auto-bloqueo: 5 minutos de inactividad, o más de 1 minuto en segundo plano (se compara con timestamps al volver).

### Limitaciones conocidas

- La CSP va por `<meta>`: no soporta `frame-ancestors` ni `report-uri`, y GitHub Pages no permite headers propios.
- No hay protección contra rollback: alguien con acceso al storage puede reponer una versión vieja de un mismo registro.
- El tamaño del ciphertext revela el largo aproximado de cada registro, el nombre de la colección y la cantidad de registros.
- Los payloads tienen que ser JSON puro (fechas como string, dinero como enteros).
- Riesgo aceptado: la app se sirve desde `oziel2411.github.io`, el mismo origen que otras páginas de GitHub Pages de la cuenta (hoy, `nexus-open`). Esas páginas comparten IndexedDB, Cache Storage y service workers con la billetera: pueden leer los blobs cifrados y borrarlos. Mitigación: backups y no habilitar Pages en repos no confiables. Alternativa a futuro: una organización propia (`<org>.github.io`) o un dominio propio.
