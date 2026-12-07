# QR de cobro por Yape

El único medio de pago de Datos Bolivia es Yape. El bloque «Cómo pagar» de
`/servicios` y de `/cuenta` muestra el QR de `public/cobro/yape-qr-tarjeta.png`
(1080 × 1500, tarjeta con el nombre del beneficiario y la leyenda «Escanea con
la app Yape») junto al monto exacto y al código de pedido: el QR de Yape no
lleva monto, así que el cliente lo escribe en la app.

## Renovación del QR

**El QR vence el 06-dic-2028.** Antes de esa fecha:

1. Generar el QR nuevo en la app Yape y armar la tarjeta con el mismo tamaño.
2. Reemplazar `public/cobro/yape-qr-tarjeta.png` y desplegar. No hace falta
   tocar variables de entorno ni código: la ruta no cambia.
3. Abrir `/servicios`, escanear el QR de la pantalla con la app y comprobar que
   el beneficiario es el esperado antes de dar por buena la renovación.

Un QR vencido hace que el cliente no pueda pagar sin ningún aviso en el sitio.

## Variables (todas opcionales)

| Variable | Por defecto | Para qué |
|---|---|---|
| `SERVICIOS_QR_URL` | `/cobro/yape-qr-tarjeta.png` | Ruta del sitio (`/…`) o `https://…` de la imagen del QR |
| `SERVICIOS_PAGO_BENEFICIARIO` | `Pablo Arauz Caballero` | Nombre que se muestra y se cita en los correos |
| `SERVICIOS_PAGO_MEDIO` | `Yape` | Medio de pago que se nombra |
| `SERVICIOS_WHATSAPP` | (ninguno) | Si existe, se ofrece enviar el comprobante por WhatsApp |
| `SERVICIOS_CORREO` | (ninguno) | Si existe, se ofrece enviar el comprobante por correo |

`SERVICIOS_PAGO_BANCO` ya no existe: no hay banco ni transferencia.

Si la ruta apunta a un archivo local (`/…`) que no está en `public/`, el bloque
dice «Pago en configuración» en lugar de dibujar una imagen rota, y el portal
de operadores avisa de que la configuración de cobro está incompleta.

## Qué contiene el archivo

El PNG se comprobó antes de guardarlo: decodifica a un QR (OpenCV), pesa
834 042 bytes y no tiene chunks `tEXt`, `iTXt`, `zTXt` ni `eXIf`. Lo único
legible en la imagen es el nombre del beneficiario, que ya es público en el
sitio. Al reemplazarlo, repetir esa comprobación: los editores de imagen suelen
agregar metadatos de autor o de ubicación.
