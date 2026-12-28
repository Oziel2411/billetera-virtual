# R5: resúmenes viejos, pago total, y tarjetas y categorías al importar

> Pedido del usuario, 28/12/2026. No cambia la forma de los datos: `DATA_VERSION` sigue en 11.

## Decisiones
1. **Pago total.** "Registrar pago" propone "Pago total: $ X" (el saldo de esa moneda) y deja "Otro monto". Si se
   pagan dólares en pesos, se escribe solo la cotización, y los pesos se calculan (`arsForUsd`).
2. **Tarjeta desde el resumen.** Al importar el PDF se puede crear la tarjeta: el nombre propuesto lleva los últimos 4,
   y los días salen de los cierres del PDF (`cardDaysFrom`). La tarjeta se reconoce por los últimos 4 de las claves ya
   guardadas. Si no se reconoce, hay que elegirla o crearla, aunque haya una sola.
3. **Categoría nueva** en el selector de los dos importadores (`CategorySelect`). Queda elegida en esa fila.
4. **Cuotas de resúmenes viejos.** Si la app tiene "lo que falta" (3 a 6 de 6) y llega la cuota 1 o 2, la misma compra
   se extiende hacia atrás (`extendPurchase`): mismo movimiento, y las cuotas que ya estaban no cambian de mes ni de
   monto. Solo si coinciden el mes, el monto y la cantidad de cuotas. "Volver a pendientes" le saca las cuotas que esa
   marca había sumado (`shrinkPurchase`), si la compra se creó al importar una cuota posterior.
5. **Compras iguales en cuotas el mismo día.** Una compra que ya tiene ese número de cuota es otra compra.
6. **"¿Es esta?"** también busca por mes, monto y cantidad de cuotas, aunque cambie la clave (otra tarjeta u otro
   texto), y en un pago pasa de ±1 a ±3 días. Con una sugerencia, la categoría no se elige sola, y elegirla avisa que
   puede quedar dos veces.

7. **Fechas en cualquier orden.** El "próximo cierre" de un PDF es una estimación: no pisa las fechas del resumen
   siguiente si ya las tiene o si ya tiene compras importadas. Si un cierre se corrige, "lo que falta" y los cargos
   que tenían la fecha del cierre viejo toman la nueva, y siguen en su mes (`redateImported`).

## Límites
- Solo el resumen de la Visa de Galicia.
- Las cuotas pueden diferir en centavos del banco si la compra no se divide justo (ya pasaba en R4).
- Un resumen con pagos no cambia sus fechas (F4c): conviene cargar los resúmenes viejos antes que los pagos.
- Tarjetas muestra los dos últimos resúmenes cerrados. Los más viejos se ven en el Historial y en el Resumen.
- V1 y V2 de R4 siguen sin confirmar con dos resúmenes reales seguidos.
