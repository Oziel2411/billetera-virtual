# R6: rediseño "Noche ordenada" (opción A)

> Elegida por Oziel el 29/12/2026. Diseño: artefacto "Billetera: alternativas de diseño", fila A (Inicio, Cargar, Movimientos, Gastos).
> Base: `main@888aa6f`. Copiar este archivo al repo como `docs/PLAN-R6.md`.
> Solo interfaz: no cambian `DATA_VERSION`, el cifrado, el storage ni el formato de backup.

## Objetivo
Que cada pantalla responda una sola pregunta. Hoy Cargar tiene 41 botones visibles, el coral marca a la vez la acción principal y lo elegido, y el menú sigue los módulos del código.

## Reglas visuales
1. **Coral en degradado: un solo uso por pantalla**, la acción principal. En el menú, el botón +. Los enlaces de texto usan `accent-2`.
2. **Lo elegido se marca en blanco** (fondo `text`, contenido `on-accent`), nunca en coral. Cambia la regla de `aria-pressed` del design system.
3. Listas con divisor `hairline`, sin una tarjeta por fila. Íconos en `text-secondary`, sin anillo.
4. Un solo número grande por pantalla. En él, los centavos van más chicos. Las filas de Movimientos conservan los centavos.
5. Se mantienen: 44px de mínimo táctil, 16px en los campos, foco visible, errores con `role="alert"`.

## Decisiones
| # | Tema | Decisión | Estado |
|---|---|---|---|
| 1 | Menú | Abajo: Inicio, Movim., +, Tarjetas, Más. **Reemplaza la decisión 1 de R1** (menú arriba) | Elegida con el diseño |
| 2 | Pantalla al desbloquear | Inicio, no Cargar. Cargar queda a un toque más | Elegida con el diseño |
| 3 | "Más" | En tres grupos. Tu plata: Resumen, Presupuestos, Objetivos, Recurrentes. Tus datos: Importar, Backup. La app: Ajustes | Confirmada el 29/12/2026 |
| 4 | "Te queda este mes" | Ingresos menos gastos del mes, en vista flujo (`savings` de `monthSummary`), igual que Resumen. No descuenta los resúmenes futuros. Debajo, una línea: "En enero ya tenés $ 49.800 comprometidos" (`committedAfter`) | Confirmada el 29/12/2026 |
| 5 | "Próximos pagos" | `upcomingDues` a 30 días, la misma lista que Tarjetas: todo lo que vence dentro del aviso y, si son menos, hasta tres. Lo vencido y lo por confirmar va en el aviso de arriba. Ver Trampa 1 | Confirmada el 29/12/2026 |
| 6 | Resumen | Sigue existiendo completo, dentro de Más. "Gastos" no lo reemplaza: no tiene medio de pago, consumo ni comparación | Propuesta |

## Trampas: donde el dibujo no alcanza
1. **El dibujo de "Próximos pagos" muestra resúmenes abiertos**, y `upcomingDues` solo devuelve los dos últimos **cerrados** con saldo (`CLOSED_STATEMENTS`): ampliar el horizonte no los trae. Se usa el mismo horizonte de 30 días, y lo que viene de tarjeta se ve en "En enero ya tenés $ X comprometidos", solo del mes siguiente (no `Committed.total`). Sin vencimientos, la sección no se muestra.
2. **La CSP prohíbe estilos inline.** Las barras del dibujo usan `style="width"`. En la app van con el SVG `Bar` que ya existe, duplicado en `SummaryScreen` y `BudgetsScreen`: extraerlo a `src/ui/Bar.tsx`.
3. **Dólares.** El dibujo es solo en pesos. Si `hasUsd`, va una segunda línea más chica con su propio saldo. Nunca sumar monedas.
4. **Mes sin ingresos.** La barra divide por cero: ocultarla y mostrar "Gastaste $ X". Con saldo negativo, el texto pasa a "Te pasaste por $ X" y la barra queda llena.
5. **Tope total.** Un presupuesto puede ser por categoría o por el total del mes. En Gastos, el total va debajo del número grande y no en "Con tope". `near` arranca en el 80 %; `reached` necesita texto propio ("Te pasaste por $ X").
6. **Categorías propias.** "Súper" y "Comida" no existen como nombres: usar el nombre real en dos líneas como máximo. Las 7 visibles son las más usadas de los últimos 90 días; con "Todas" se abre el resto. La elegida siempre se ve.
7. **Cargar tiene más estados que el dibujo:** moneda y cuotas con tarjeta, primera fecha con Mercado Crédito, aviso de duplicado, vista previa de cuotas, error y nota de presupuesto. Moneda y cuotas aparecen como filas debajo de "Pagás con", solo si corresponden.
8. **Teclado del iPhone.** Un menú `fixed` puede subir con el teclado y tapar Guardar. En Cargar no va el menú. El safe-area ya lo suma `body`: no contarlo dos veces.
9. **El borrador no se pierde.** `QuickEntry` sigue montado y oculto, como hoy.
10. **Backup abierto (`staged`) y modo consulta (`ViewerScreen`).** Sin menú con `staged`. La consulta conserva sus tres pestañas y `store={null}`: ninguna fila debe abrir el editor.
11. **Avisos.** Lo vencido y las recurrentes por confirmar siguen arriba en Inicio. El aviso de almacenamiento denegado y el de "nunca hiciste un backup" conservan `warning`: solo el recordatorio común pasa a una línea.

## Etapas
Cada etapa va en su rama y se prueba en el iPhone antes de seguir. Un push a `main` publica la app: mergear recién con la etapa completa y con OK de Oziel.

| Etapa | Qué | Archivos | Listo cuando |
|---|---|---|---|
| **R6a** Movimientos | Fila sin botones; tocarla abre el editor, y Borrar pasa ahí con su confirmación en dos pasos. Filtros plegados. Total por día | `MonthList`, `HistoryScreen`, `styles.css` | Editar, borrar una compra en cuotas y buscar funcionan; la consulta no abre el editor. **Publicada el 29/12/2026.** |
| **R6b** Menú e Inicio | `BottomNav`, `StartScreen`, `MoreScreen`, `Bar`. `HomeScreen` queda como armazón | `HomeScreen`, nuevos, `styles.css`, `icons` | Se llega a todos los módulos; se cumplen las trampas 1, 3, 4, 10 y 11 |
| **R6c** Cargar | Monto, 7 categorías y Todas, filas plegadas, Guardar abajo | `QuickEntry`, `styles.css` | Gasto en efectivo en 3 toques más el monto; tarjeta en cuotas, dólares y Mercado Crédito siguen andando; editar también |
| **R6d** Gastos | Pantalla nueva desde "Ver en qué se fue" | `SpendingScreen`, `Bar` | Los totales coinciden con Resumen en flujo |

El orden va de menor a mayor riesgo. R6a sola ya limpia la pantalla más cargada y se puede publicar aparte.

### Lógica con tests (Vitest)
Funciones puras, fuera de los componentes:
- `startSummary`: saldo, porcentaje, sin ingresos, saldo negativo, solo dólares.
- `topCategories`: desempate estable, archivadas afuera, menos de 7, la elegida incluida.
- `dayTotal`: suma solo los cargos del mes en flujo; una compra con tarjeta que cae en otro resumen no suma ese día.
- `spendingRows`: con tope, sin tope, tope total, moneda separada.

### Verificación de cada etapa
`npm run typecheck`, `npm run lint`, `npm test` y `npm run build`. Después, a mano a 320, 375 y 390px, y en el iPhone con la app instalada y el teclado abierto.

## Falta dibujar
Tarjetas y Cargar con tarjeta en cuotas. Hace falta antes de R6c (cuotas). Tarjetas no cambia en R6.

## Prompt para Claude Code (R6a)
```
/opus-lider
Leé docs/PLAN-R6.md completo. Implementá SOLO la etapa R6a, en la rama r6a-movimientos.
Antes de escribir código mostrame: archivos que tocás, casos borde y cómo lo verificás.
No cambies src/domain salvo dayTotal con sus tests, ni src/crypto, src/storage o src/backup.
No uses estilos inline: la CSP los bloquea.
Al terminar corré typecheck, lint, test y build, y mostrame el resultado. No hagas merge a main.
```
