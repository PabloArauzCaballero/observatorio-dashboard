# Operación de cuentas, correo y avisos

Guía para quien despliega o vigila el tablero. Nace de la auditoría del 2026-12-06 (hallazgos H-07, H-08, H-10 y H-13). Complementa a `docs/plan-monetizacion-2026-10-27.md` (qué se vende) con lo que hay que configurar para que funcione. Los valores reales viven en Coolify; este repositorio nunca los guarda, y nada de lo que se escribe aquí o en el registro incluye el valor de una variable.

## 1. Dos aplicaciones, un solo código

El mismo repositorio se despliega dos veces en Coolify, y cada una necesita solo parte de las variables:

| | Sitio público `[P]` | Portal `/admin` `[A]` |
|---|---|---|
| Qué sirve | `/cuenta`, `/servicios`, la API, los avisos | login de operadores, `/admin/clientes`, `/admin/pedidos`, `/admin/health` |
| Dominio | `datosbolivia.com` / `test.datosbolivia.com` | uno propio (p. ej. `test.portaladmin.datosbolivia.com`) |

Las dos arrancan, comprueban su propia configuración y escriben en el registro del contenedor lo que está a medias o mal escrito, con el prefijo `[config]`. `/admin/health` repite esa lista (panel «Cuentas, correo y avisos»).

### Variables

«Si falta» es lo que pasa de verdad según el código; ninguna hace caer el sitio.

| Variable | Quién | Para qué | Si falta |
|---|---|---|---|
| `SITE_ORIGIN` | P y A | Origen público de los enlaces de correo y del `canonical` (sección 2) | los enlaces caen en `https://datosbolivia.com` (producción) |
| `CORE_API_URL` | P y A | Dirección del núcleo | cuentas «no disponibles», avisos 503, el consumo de la API no se cuenta (sin error visible) |
| `ADMIN_JWT_PRIVATE_KEY` | P y A | Llave RSA privada con la que el tablero firma tokens de 120 s para el núcleo (los saltos de línea pueden ir como `\n`). Va siempre con `CORE_API_URL` | lo mismo, y se apaga el tracking del portal. No quitarla de una aplicación que ya la tiene |
| `ADMIN_JWT_KEY_ID`, `ADMIN_JWT_ISSUER`, `ADMIN_JWT_AUDIENCE` | P y A | Opcionales; por omisión el id sale de la llave, `observatorio-dashboard` y `observatorio-economico-core`. Deben coincidir con `AUTH_*` del núcleo | se usan los valores por omisión |
| `SITE_TELEMETRY_SUBJECT` | P | «Quién» es el sitio ante el núcleo | `observatorio-dashboard` |
| `CUENTA_SESSION_SECRET` | P | Cookie de cliente, 32+ caracteres. **Nombre canónico.** `SUBSCRIBER_SESSION_SECRET` (el del plan) se acepta como alias; si están las dos manda la canónica | sin ninguna de las dos ni `ADMIN_SESSION_SECRET`: nadie puede ingresar a `/cuenta` |
| `ADMIN_SESSION_SECRET` | A | Cookie de operador, 32+ caracteres | nadie abre sesión en el portal |
| `ADMIN_OPERATORS` | A | Lista de operadores (sección 4) | el portal queda sin operadores |
| `ADMIN_HOST` | A | Host del portal, sin esquema | el middleware no hace nada |
| `ADMIN_PUBLIC_ORIGIN` | A | `https://<ADMIN_HOST>` exacto, sin barra final | no se verifica el origen de las acciones; solo el token CSRF |
| `ADMIN_ENVIRONMENT_LABEL` | A | Etiqueta de la cabecera (test, dev) | «por confirmar» |
| `RESEND_API_KEY` + `SERVICIOS_CORREO_REMITENTE` | P y A | Correo por Resend. Van juntas; el remitente debe estar verificado | no sale ningún correo: el alta de cuenta muestra el enlace para copiarlo, la recuperación de clave no emite enlace, los avisos responden 503 y no reclaman nada |
| `AVISOS_SECRET` | P (y A para ver el latido) | Portador de la tarea de avisos (`openssl rand -base64 32`) | la ruta responde 503 `NOT_CONFIGURED`, ningún aviso sale, y `/admin/health` lo marca |
| `SERVICIOS_WHATSAPP`, `SERVICIOS_CORREO` | P | Contacto de ventas | el botón no aparece |
| `SERVICIOS_QR_URL`, `SERVICIOS_PAGO_BENEFICIARIO`, `SERVICIOS_PAGO_BANCO`, `SERVICIOS_CORREO_OPERADOR` | P | Cobro y aviso de pedidos. **Las agrega la rama `fix/cobro-ui`**; aquí solo se documentan para que `.env.example` y el compose ya las lleven | lo que decida esa rama; no se verificó aquí |
| `PROXY_SALTOS` | P y A | Proxies propios delante (límite por IP). Mínimo 1 | 1 |

`.env.example` repite esta tabla comentada y `docker-compose.coolify.yml` pasa todas al contenedor (esa lista es cerrada: una variable que no está en el compose no llega al contenedor aunque se cargue en la interfaz de Coolify).

## 2. El origen público de los enlaces (H-07)

Los enlaces que recibe un cliente (activar cuenta, recuperar clave, invitar a un miembro, avisos) y el `canonical` salen de **un solo resolvedor**: `src/lib/cuenta/origen.ts`. Antes había tres, con prioridades distintas.

Prioridad, de la primera variable con un valor válido a la última:

1. **`SITE_ORIGIN`**: la canónica. Se lee al arrancar el contenedor: cambiarla en Coolify y reiniciar basta.
2. `AVISOS_SITIO_URL`: el nombre anterior de los avisos.
3. `NEXT_PUBLIC_SITE_URL`: la de antes de este cambio. Next la graba al construir la imagen, así que cambiarla sin reconstruir no hace nada. Solo es respaldo.

Un valor válido es una dirección `https://…` (o `http://…`, para una IP cruda). Se normaliza a origen: sin ruta ni barra final. Un host sin esquema se toma como https. Cualquier otra cosa (`javascript:`, un texto suelto) se ignora y el arranque lo dice (`origin-ignored-…`).

Sin ninguna válida:

- el portal (operador autenticado) usa el host por el que llegó el operador, **salvo** que sea `ADMIN_HOST`: un enlace al dominio del portal llevaría al cliente al formulario de operadores;
- todo lo demás cae en `https://datosbolivia.com` y el arranque escribe `origin-default` como **error** si hay núcleo o correo configurados.

**En test hay que fijar `SITE_ORIGIN=https://test.datosbolivia.com` en las dos aplicaciones.** Sin eso, recuperar la clave y las invitaciones mandan al cliente a producción, donde su cuenta no existe (cada servidor tiene su base). La petición anónima nunca decide el origen: un `Host` alterado haría que el enlace de recuperación de otra persona apuntara a un sitio ajeno.

El `Dockerfile` declara `ARG SITE_ORIGIN` y `ARG NEXT_PUBLIC_SITE_URL` en la etapa de construcción, vacíos por omisión, para que una página que Next llegara a prerenderizar no fije su `canonical` con producción y para que `NEXT_PUBLIC_SITE_URL` pueda llegar al `docker build`. Los enlaces de correo no dependen de eso. No son secretos y no se debe declarar ningún secreto como `ARG`.

Fuera de este cambio, y con el dominio de producción escrito en el código: `src/lib/api-v1/auth.ts` (el enlace del 402) y `src/app/api/v1/openapi.json/route.ts` (`servers`). Esos archivos son del carril de la API.

## 3. El portal en dominio propio (H-08)

Con `ADMIN_HOST`, el middleware (`src/middleware.ts`, decisión en `src/lib/admin/portal-host.ts`) manda todo lo que no sea del portal a `/admin/login`. Excepción añadida: `/cuenta/activar`, `/cuenta/recuperar` y sus rutas `/api/cuenta/activar` y `/api/cuenta/recuperar` **ya no rebotan**. Si un enlace llegara al host del portal, el cliente ve su página y no el login de operadores.

Es una red de seguridad, no el camino normal: con `SITE_ORIGIN` fijada, el enlace que se manda al cliente (`linkFor` en `src/lib/cuenta/admin.ts`) apunta al sitio público y nunca al host del operador. Después de fijar la contraseña el formulario lleva a `/cuenta/ingresar`, que en el host del portal **sí** rebota al login de operadores: no se abrió el resto del área de cliente a propósito. Por eso el enlace debe salir con el origen público.

## 4. `ADMIN_OPERATORS` (H-10)

JSON de una sola línea, una lista. Cada entrada: `subject`, `name`, `roles`, `salt`, `digest`. El `digest` es `scrypt(clave, salt, 64 bytes)` en hexadecimal. Generar el par sin dejar la clave en ningún archivo:

```sh
node -e "const c=require('node:crypto');const p=process.argv[1];const s=c.randomBytes(16).toString('hex');console.log(JSON.stringify({salt:s,digest:c.scryptSync(p,s,64).toString('hex')}))" 'LA-CLAVE'
```

Ejemplo (valores inventados):

```json
[{"subject":"pablo","name":"Pablo","roles":["SUBSCRIPTION_ADMIN"],"salt":"0f3a…","digest":"9be1…"}]
```

El rol `SUBSCRIPTION_ADMIN` es el que exige el núcleo en `/admin/clientes` y `/admin/pedidos`; sin él, 403. Va en el `ADMIN_OPERATORS` **del portal**, no del sitio público.

Una lista mal escrita ya no deja el portal vacío en silencio. Antes, un JSON roto se leía como lista vacía sin decir nada. Ahora:

- al arrancar, el registro dice `[config] operators-unusable: …` (error) si no es JSON, no es una lista o ninguna entrada sirve, y `operators-partial` (aviso) si algunas entradas se descartaron, con su posición; nunca el contenido, que lleva sales y digests;
- `/admin/health` muestra el estado en el panel «Cuentas, correo y avisos» (si nadie puede entrar, solo el registro lo cuenta, porque `/admin/health` requiere sesión);
- sigue sin tumbar el sitio público: el portal rechaza a todos, pero el informe se sirve.

## 5. Avisos por correo: la tarea programada (H-13)

Tres avisos salen solos, cada uno una vez por periodo: consumo al 80 % de la API, vencimiento en 5 días y periodo de gracia. La decisión está en `src/lib/cuenta/avisos-puro.ts`. **Nada en el repositorio ni en CI ejecuta la corrida**: hay que crear la tarea en Coolify, y nadie puede comprobar desde el repositorio que exista.

### El comando

La imagen (`node:22.16.0-bookworm-slim`) **no trae `curl`**; el `HEALTHCHECK` ya usa `node -e fetch(...)` por eso. En **Coolify → aplicación del sitio público → Scheduled Tasks**, contenedor `web`, frecuencia `0 * * * *` (cada hora):

```sh
node -e "fetch('http://localhost:3000/api/servicios/avisos',{method:'POST',headers:{authorization:'Bearer '+process.env.AVISOS_SECRET},signal:AbortSignal.timeout(280000)}).then(async r=>{console.log(r.status,await r.text());process.exit(r.ok?0:1)}).catch(e=>{console.error('avisos: fallo la llamada',e&&e.name);process.exit(1)})"
```

Es el comando que propuso la auditoría con dos ajustes: un plazo de 280 s (la corrida espera 0,6 s entre correos para no rozar el límite de Resend) y `catch`, para que un fallo de red también termine en código 1. `AVISOS_SECRET` se lee del entorno del contenedor, no se escribe en el comando. La tarea va en el sitio público, no en el portal. Si el plazo de la tarea en Coolify es menor que 280 s, igualarlo.

La ruta responde un resumen JSON solo con cifras, sin correos ni identificadores: `candidates`, `due`, `alreadySent`, `sent`, `mailFailed`, `claimFailed` (cada uno por tipo de aviso) y `durationMs`. Códigos de error: 503 `NOT_CONFIGURED` (falta `AVISOS_SECRET`), 503 `CORE_NOT_CONFIGURED`, 503 `MAIL_NOT_CONFIGURED`, 502 `CORE_UNAVAILABLE`, 401 portador incorrecto.

### Qué pasa si Resend falla (se reintenta)

El aviso se reclama en el núcleo antes de mandar el correo, para que dos corridas a la vez no lo dupliquen. Si Resend falla, el aviso **se devuelve** al núcleo (`/notices/release`) y la corrida de la hora siguiente lo reintenta. Documentos y comentarios anteriores decían que «no se reintenta»: era falso; el código siempre reintentó. Consecuencia que hay que conocer: una dirección que rebota recibe un intento por hora mientras dure la causa del aviso, y eso puede dañar la reputación del remitente. La señal para actuar es `mailFailed` en el resumen de cada corrida y el último fallo de Resend en `/admin/health`. Este cambio **no** limita los reintentos (distinguir una dirección inválida de un fallo global de Resend no es fiable con solo el código HTTP).

### El latido y la alerta

- Cada corrida deja anotado en memoria: hora, resultado, código HTTP, duración y totales. Las que fallan por configuración o por el núcleo se anotan con su código (prueba de que la tarea llega y por qué no avanza). Los 401 no se anotan.
- `GET /api/servicios/avisos` con el mismo portador devuelve ese latido y sus hallazgos ya evaluados. Sin `AVISOS_SECRET` responde 503.
- `/admin/health` (panel «Cuentas, correo y avisos») muestra: última corrida, **falla si hace más de 3 h**, falta de `AVISOS_SECRET` o de núcleo o correo, y el último rechazo de Resend con fecha y código HTTP (`401/403` llave, `402/429` saldo o límite, `422` dominio del remitente). Nunca guarda ni muestra destinatarios.
- El portal es otra aplicación y no ve la memoria del sitio público: le pregunta con `GET /api/servicios/avisos`, con su propio `AVISOS_SECRET` (el mismo valor) y `SITE_ORIGIN`. Si falta cualquiera de los dos, el panel lo dice en lugar de callar.

Límites:

- El latido vive en memoria y se pierde en cada reinicio o despliegue. Sin corrida anotada, el reloj de las 3 h parte del arranque del proceso; no reemplaza al historial de la tarea en Coolify.
- Nada **avisa activamente** (no manda correo ni mensaje): hay que abrir `/admin/health`. Quien quiera una alerta activa puede consultar el `GET` desde una sonda externa y alertar si algún hallazgo trae `"level":"bad"`.
- Solo el consumo de la API genera el aviso del 80 %.
- La ventana de gracia es de 5 días: si la tarea no corre, el cliente pasa a gratis sin aviso previo.

## 6. Qué comprobar en test tras desplegar

No se pudo verificar nada de esto desde el repositorio (Coolify no es legible desde aquí):

1. `SITE_ORIGIN` fijada en las dos aplicaciones; en el registro de arranque no aparece `origin-default`.
2. Un cliente de prueba: crear la cuenta desde `/admin/clientes` y comprobar que el correo (o el enlace para copiar) apunta al dominio del sitio, no al del portal; abrirlo y fijar la contraseña.
3. `/cuenta/recuperar` con ese correo: el enlace recibido apunta a test, no a `datosbolivia.com`.
4. Invitar a un miembro de equipo (plan con varios usuarios): mismo control.
5. `ADMIN_OPERATORS` con `SUBSCRIPTION_ADMIN`: entrar al portal y abrir `/admin/clientes` sin 403.
6. La tarea de avisos: ejecutarla una vez a mano desde Coolify y ver la respuesta con cifras; luego `/admin/health` debe mostrar la corrida.
