# Política de precios

Fecha: 6-dic-2026. Complementa el [plan de monetización](plan-monetizacion-2026-10-27.md). Lo que está aquí es la regla para **mover** los precios; las cifras vigentes viven en el código.

## Precios vigentes

Decisión del 6-dic-2026. Tope mensual: Bs 1.500. El anual cuesta 10 meses (2 gratis).

| Plan | Mensual | Anual | Ahorro anual | Equivalente mensual del anual |
|---|---|---|---|---|
| Analista | Bs 150 | Bs 1.500 | Bs 300 | Bs 125 |
| Profesional | Bs 500 | Bs 5.000 | Bs 1.000 | ≈ Bs 417 |
| Institucional | Bs 1.500 (fijo) | Bs 15.000 | Bs 3.000 | Bs 1.250 |

La fuente única es `PRECIO_MENSUAL_BOB` en `src/lib/plans.ts`. El anual, el ahorro, el equivalente mensual, la página `/servicios`, el JSON-LD y los correos se calculan de esa constante. **Si esta tabla y el código difieren, manda el código.** La prueba `tests/unit/precios.test.mjs` fija la tabla de arriba: cambiar una cifra es una decisión y la prueba la obliga a pasar por aquí.

## Principios

- **Un precio por plan, en bolivianos y a la vista.** Sin «desde», sin «a cotizar» y sin precios distintos según quién pregunte. Lo único que se cotiza aparte es un informe o un estudio a medida (no es un plan).
- **El Institucional es el tope, no una invitación a negociar.** Cuesta el triple del Profesional y se muestra como ancla de la escalera; el Profesional es el recomendado.
- **El anual siempre vale 10 meses.** Es la única forma de descuento general; no hay cupones.
- **Un solo medio de pago: Yape.** Sin transferencia bancaria, tarjeta ni efectivo.
- **No se promete devolución ni reembolso.** Ninguna página lo ofrece ni lo niega: es una decisión legal pendiente (LEG-01) y la toma el usuario.

## Cuándo revisarlos

Revisar la tabla **a los ~60 días del primer cobro o cuando haya 20 clientes de pago, lo que ocurra primero**. Hasta entonces no se tocan los precios por impresiones: se recogen datos.

Qué se mira en la revisión:

- Pedidos creados y cuántos llegan a pago, por plan y por periodo (mensual contra anual).
- Cuántas pruebas de 7 días terminan en pago.
- Cuántas cuentas llegan al 80 % del cupo de la API (señal de que el plan queda corto) y cuántas no pasan del 10 % (señal de que sobra).
- Cuántos pedidos eligen un plan y escriben pidiendo otra cosa.
- Qué cuestan de atender el soporte del Profesional (2 días hábiles) y el prioritario del Institucional.

## Cómo se suben (o bajan) los precios

1. **Se prueba primero con clientes nuevos.** El precio nuevo se publica en `/servicios` y rige solo para pedidos nuevos; se observa la conversión un periodo completo antes de tocar a nadie más.
2. **Los clientes existentes conservan su precio un periodo de transición.** La duración la fija el usuario al decidir la subida. Sugerencia: el periodo ya pagado más una renovación completa. Se les avisa por correo con anticipación, antes de que venza el periodo que tienen pagado.
3. **Una baja se aplica a todos desde la renovación siguiente**; nadie paga más caro que un cliente nuevo.
4. El aviso a los clientes existentes y el cambio de términos van juntos: si cambia el texto de `/terminos`, se sube `TERMS_VERSION` (`src/lib/cuenta/puro.ts`).

## Cómo cambiar un precio en el código

1. `PRECIO_MENSUAL_BOB` en `src/lib/plans.ts` (tablero). Es lo único que se escribe a mano.
2. La tabla de precios de lista del núcleo (`subscription-billing.ts`): **debe coincidir** con la del tablero. El núcleo valida el monto de cada pago contra su tabla y rechaza con 422 el que difiere salvo que el operador lo confirme.
3. La prueba de la tabla definitiva (`tests/unit/precios.test.mjs`) y la del núcleo, que fijan las cifras.
4. Esta nota y `plan-monetizacion-2026-10-27.md` §2.
5. `TERMS_VERSION`, si el cambio toca el texto de `/terminos`.

## Reglas que dependen del precio

| Regla | Hoy | Qué revisar si cambia el precio |
|---|---|---|
| Prueba | 7 días de Analista o Profesional, a pedido, sin pago | Que un Analista de Bs 150 siga justificando el costo de abrir pruebas a mano |
| Gracia | 5 días con el plan completo tras vencer; hasta 12 días de acceso desde el inicio de una prueba | Que 5 días de gracia sobre un periodo de Bs 150 no regalen más que el margen |
| Anual | 10 meses pagados | Que el ahorro siga siendo claro (2 meses) y no se confunda con un descuento por volumen |
| Renovación | No es automática: el plan dura el periodo pagado | Nada: sin cobro recurrente no hay contracargos |
| Descuento universitario | 50 % en Analista y Profesional, lo aplica el operador | Con los precios del 6-dic-2026 el Analista universitario costaría Bs 75 por mes: confirmar si el descuento sigue |

## Renovación del QR de cobro

El QR de Yape vence el 06-dic-2028; el procedimiento para reemplazarlo está en [`cobro-yape-qr.md`](cobro-yape-qr.md).
