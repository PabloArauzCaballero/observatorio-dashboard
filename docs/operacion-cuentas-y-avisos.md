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
| `SITE_ORIGIN` | P y A | Origen público de los enlaces de correo y del `canonical` (sección 2) | **Obligatoria en TODOS los despliegues** (o `ADMIN_ENVIRONMENT_LABEL=produccion` en producción). Sin ninguna de las dos **no se emite ningún enlace** (503 `ORIGIN_NOT_CONFIGURED`; la recuperación de clave da su 202 mudo), con una sola excepción deliberada: un **operador autenticado** del portal que llega por un host que no es `ADMIN_HOST` (p. ej. la IP cruda por el 3050) recibe el enlace con ese host (sección 2) |
| `CORE_API_URL` | P y A | Dirección del núcleo | cuentas «no disponibles», avisos 503, el consumo de la API no se cuenta (sin error visible) |
| `ADMIN_JWT_PRIVATE_KEY` | P y A | Llave RSA privada con la que el tablero firma tokens de 120 s para el núcleo (los saltos de línea pueden ir como `\n`). Va siempre con `CORE_API_URL` | lo mismo, y se apaga el tracking del portal. No quitarla de una aplicación que ya la tiene |
| `ADMIN_JWT_KEY_ID`, `ADMIN_JWT_ISSUER`, `ADMIN_JWT_AUDIENCE` | P y A | Opcionales; por omisión el id sale de la llave, `observatorio-dashboard` y `observatorio-economico-core`. Deben coincidir con `AUTH_*` del núcleo | se usan los valores por omisión |
| `SITE_TELEMETRY_SUBJECT` | P | «Quién» es el sitio ante el núcleo | `observatorio-dashboard` |
| `CUENTA_SESSION_SECRET` | P | Cookie de cliente, 32+ caracteres. **Nombre canónico.** `SUBSCRIBER_SESSION_SECRET` (el del plan) se acepta como alias; si están las dos manda la canónica | sin ninguna de las dos ni `ADMIN_SESSION_SECRET`: nadie puede ingresar a `/cuenta` |
| `ADMIN_SESSION_SECRET` | A | Cookie de operador, 32+ caracteres | nadie abre sesión en el portal |
| `ADMIN_OPERATORS` | A | Lista de operadores (sección 4) | el portal queda sin operadores |
| `ADMIN_HOST` | A | Host del portal, sin esquema | el middleware no hace nada |
| `ADMIN_PUBLIC_ORIGIN` | A | `https://<ADMIN_HOST>` exacto, sin barra final | no se verifica el origen de las acciones; solo el token CSRF |
| `ADMIN_ENVIRONMENT_LABEL` | P y A | Etiqueta de la cabecera del portal (`test`, `dev`…). El compose la pasa a las dos aplicaciones, y es lo que separa a test de producción para los enlaces: solo una etiqueta de producción **explícita** (`produccion`, `production`, `prod`, `prd`) cuenta como producción; vacía = entorno desconocido, y cualquier otra (`test`, `dev`…) = pruebas (sección 2) | la cabecera dice «por confirmar» y el entorno se toma por **desconocido**: sin `SITE_ORIGIN` no se emiten enlaces |
| `RESEND_API_KEY` + `SERVICIOS_CORREO_REMITENTE` | P y A | Correo por Resend. Van juntas; el remitente debe estar verificado | no sale ningún correo: el alta de cuenta muestra el enlace para copiarlo, la recuperación de clave no emite enlace, los avisos responden 503 y no reclaman nada |
| `AVISOS_SECRET` | P (y A para ver el latido) | Portador de la tarea de avisos (`openssl rand -base64 32`). El portal solo lo manda a una dirección `https://` o a `localhost`: nunca en claro por `http://` a otra máquina | la ruta responde 503 `NOT_CONFIGURED`, ningún aviso sale, y `/admin/health` lo marca |
| `SERVICIOS_WHATSAPP`, `SERVICIOS_CORREO` | P | Contacto de ventas. **Opcionales**: si existen se muestran | el botón o el enlace no aparecen; el cobro no depende de ellos |
| `SERVICIOS_QR_URL`, `SERVICIOS_PAGO_BENEFICIARIO`, `SERVICIOS_PAGO_MEDIO` | P | Cobro **solo por Yape**. Tienen valor por omisión en el código y se sobrescriben si se fijan: `/cobro/yape-qr-tarjeta.png`, `Pablo Arauz Caballero` y `Yape` | se usan esos valores. Si el archivo del QR no está en `public/cobro/`, el bloque de pago dice «Pago en configuración» y `/admin/health` lo anota (solo informa) |
| `SERVICIOS_CORREO_OPERADOR` | P | Buzón que recibe el aviso de cada pedido nuevo. **Opcional** | nadie recibe el aviso: `/admin/health` lo señala (aviso `operator-mailbox-missing`); la cola `/admin/pedidos` del portal sigue funcionando |
| `PROXY_SALTOS` | P y A | Proxies propios delante (límite por IP); 0 = no se lee ninguna cabecera y todos cuentan como `sin-ip`. **La declara `fix/api-v1-limites` (#25)** en el compose y en `.env.example`, una sola vez (una clave duplicada hace inválido el YAML del compose) | 1 |

`.env.example` repite esta tabla comentada y `docker-compose.coolify.yml` pasa todas al contenedor (esa lista es cerrada: una variable que no está en el compose no llega al contenedor aunque se cargue en la interfaz de Coolify).

**Identidad de los límites por IP (`PROXY_SALTOS`).** En IPv4 el límite cuenta por dirección; en IPv6, por **/64** (todas las direcciones de un /64 comparten el cupo de una; también las escritas con cola IPv4 punteada y la IPv4 mapeada, punteada o en hexadecimal, cuenta como la IPv4). Residual aceptado: un hogar o una empresa recibe de su proveedor un /56 o un /48, es decir 256 o 65.536 /64 con cupo propio cada uno: quien rota los /64 de su /56 multiplica el cupo por 256 (límite 10 → 2.560). No es una regresión (antes contaba cada dirección) y agrupar por /56 castigaría a las LAN legítimas de un campus; **queda como decisión del usuario** si se quiere ese agrupamiento.

## 2. El origen público de los enlaces (H-07)

Los enlaces que recibe un cliente (activar cuenta, recuperar clave, invitar a un miembro, avisos) y el `canonical` salen de **un solo resolvedor**: `src/lib/cuenta/origen.ts`. Antes había tres, con prioridades distintas.

Prioridad, de la primera variable con un valor válido a la última:

1. **`SITE_ORIGIN`**: la canónica. Se lee al arrancar el contenedor: cambiarla en Coolify y reiniciar basta.
2. `AVISOS_SITIO_URL`: el nombre anterior de los avisos.
3. `NEXT_PUBLIC_SITE_URL`: la de antes de este cambio. Next la graba al construir la imagen, así que cambiarla sin reconstruir no hace nada. Solo es respaldo.

Un valor válido es una dirección `https://…` (o `http://…`, para una IP cruda). Se normaliza a origen: sin ruta ni barra final. Un host sin esquema se toma como https. Cualquier otra cosa (`javascript:`, un texto suelto) se ignora y el arranque lo dice (`origin-ignored-…`).

Sin ninguna válida:

- el portal (operador autenticado) usa el host por el que llegó el operador (`source: 'request'`), **salvo** que sea `ADMIN_HOST`: un enlace al dominio del portal llevaría al cliente al formulario de operadores. **Es una excepción deliberada a «falla cerrado»**: `source: 'request'` no se bloquea, porque quien lo decide es una persona autenticada y no una petición anónima, y porque la IP cruda de Contabo no tiene otra dirección que ofrecer. Solo cubre las acciones de `/admin` (crear cuenta, emitir enlace); la recuperación de clave, las invitaciones y los avisos nunca la usan. Está probada con cabecera `Host` no-portal en `tests/unit/enlaces-sin-origen.test.mjs`;
- todo lo demás cae en `https://datosbolivia.com` (`source: 'default'`). Eso solo sale en un enlace si el entorno **declara** ser producción (`NODE_ENV=production` y `ADMIN_ENVIRONMENT_LABEL` = `produccion`/`production`/`prod`/`prd`); entonces el arranque avisa (`origin-default`, aviso) de que conviene fijar `SITE_ORIGIN`. En cualquier otro caso —test, desarrollo **o una etiqueta vacía (entorno desconocido)**— **falla cerrado**: no se emite el enlace (ver abajo) y el arranque y `/admin/health` escriben `origin-default` como **error**, con el texto de lo que hay que fijar, si hay núcleo o correo configurados.

**`SITE_ORIGIN` es obligatoria en TODOS los despliegues, producción incluida** (alternativa solo en producción: `ADMIN_ENVIRONMENT_LABEL=produccion`). En test, `SITE_ORIGIN=https://test.datosbolivia.com` en las dos aplicaciones. Sin eso, recuperar la clave y las invitaciones mandarían al cliente a producción, donde su cuenta no existe (cada servidor tiene su base): por eso no se emite nada.

**Qué es «producción» y qué pasa si no lo es.** Las imágenes de test y de producción corren las dos con `NODE_ENV=production`, así que ese valor solo descarta el desarrollo local. Lo que separa a test de producción es `ADMIN_ENVIRONMENT_LABEL` (el compose la pasa a las dos aplicaciones): solo una etiqueta de producción explícita (`produccion`, `production`, `prod`, `prd`) es producción; una etiqueta vacía es un entorno desconocido y cualquier otra (`test`, `dev`…) es un entorno de pruebas. Con el origen predeterminado y sin esa declaración:

- `POST /api/servicios/avisos` responde 503 `ORIGIN_NOT_CONFIGURED` **antes de reclamar nada**, y el latido lo marca como falla;
- `/admin/clientes` (crear cuenta, emitir enlace), la invitación de miembros y la recuperación de clave **no emiten** el enlace (503 `ORIGIN_NOT_CONFIGURED`, o el 202 genérico en la recuperación, que registra el motivo): se comprueba antes de crear la cuenta o pedir el token, porque emitirlo anula el anterior.

Un despliegue sin `SITE_ORIGIN` **y sin etiqueta de producción explícita** (test, o producción mal configurada) no emite enlaces: fijar una de las dos. La única excepción es la del operador autenticado de `/admin` llegado por un host distinto de `ADMIN_HOST` (arriba): el enlace sale con ese host, que puede no ser el que verá el cliente; fijar `SITE_ORIGIN` lo evita. La petición anónima nunca decide el origen: un `Host` alterado haría que el enlace de recuperación de otra persona apuntara a un sitio ajeno.

El `Dockerfile` declara `ARG SITE_ORIGIN` y `ARG NEXT_PUBLIC_SITE_URL` en la etapa de construcción, vacíos por omisión, para que una página que Next llegara a prerenderizar no fije su `canonical` con producción y para que `NEXT_PUBLIC_SITE_URL` pueda llegar al `docker build`. Los enlaces de correo no dependen de eso. No son secretos y no se debe declarar ningún secreto como `ARG`.

Fuera de este cambio, y con el dominio de producción escrito en el código: `src/lib/api-v1/auth.ts` (el enlace del 402) y `src/app/api/v1/openapi.json/route.ts` (`servers`). Esos archivos son del carril de la API.

## 3. El portal en dominio propio (H-08)

Con `ADMIN_HOST`, el middleware (`src/middleware.ts`, decisión en `src/lib/admin/portal-host.ts`) manda todo lo que no sea del portal a `/admin/login`. Excepción añadida: `/cuenta/activar`, `/cuenta/recuperar` y sus rutas `/api/cuenta/activar` y `/api/cuenta/recuperar` **ya no rebotan**. Si un enlace llegara al host del portal, el cliente ve su página y no el login de operadores.

Contrato con `fix/api-v1-limites` (#25): ese PR agrega, como **primera sentencia** de `middleware()`, el 405 en JSON de los métodos que `/api/v1` no admite (`if (path.startsWith('/api/v1') && !V1_METHODS.has(request.method)) return methodNotAllowedResponse(request.method);`). Aquí la firma ya es `NextResponse | Response` y el portal se decide con `portalDecisionFor` después de esa línea; al fusionar, el 405 va antes y no hay nada más que cambiar (`tests/unit/middleware.test.mjs` lo comprueba sobre el archivo integrado). Una cabecera `X-Forwarded-Proto` que no sea `http` o `https`, o un puerto fuera de rango en `X-Forwarded-Host`, ya no producen un 500: lo primero cae en `https`, lo segundo no redirige.

Es una red de seguridad, no el camino normal: con `SITE_ORIGIN` fijada, el enlace que se manda al cliente (`linkFor` en `src/lib/cuenta/admin.ts`) apunta al sitio público y nunca al host del operador. Después de fijar la contraseña el servidor responde `volver: '/cuenta'` (si la sesión del cliente queda abierta) o `/cuenta/ingresar?listo=1`, y el formulario hace `router.replace(volver)`; en el host del portal ambas rutas **sí** rebotan a `/admin/login`: no se abrió el resto del área de cliente a propósito. No ocurre con `SITE_ORIGIN` bien puesta, porque entonces el enlace (y con él la redirección) vive en el sitio público. Por eso el enlace debe salir con el origen público, y `SITE_ORIGIN` **no puede tener el mismo host y puerto que `ADMIN_HOST` ni que `ADMIN_PUBLIC_ORIGIN`**: la revisión de arranque y `/admin/health` lo marcan como error (`origin-is-portal`). Se compara el host Y el puerto (el escrito o el de omisión del esquema, 80/443): sitio y portal en la misma IP con puertos distintos (`http://IP:3050` y `http://IP:3051`) son dos servicios y no es error. Un `ADMIN_HOST` sin puerto vale para todos los puertos de ese host (el middleware compara el host de la petición sin su puerto), así que con él cualquier puerto del mismo host coincide.

## 4. `ADMIN_OPERATORS` (H-10)

JSON de una sola línea, una lista. Cada entrada: `subject`, `name`, `roles`, `salt`, `digest`. El `digest` es `scrypt(clave, salt, 64 bytes)` en hexadecimal. Generar el par sin dejar la clave en ningún archivo:

La clave se lee de la entrada estándar: como argumento de `node -e` quedaría en el historial del shell y en la lista de procesos. `read -rs` no la muestra ni la guarda, y `printf` es una orden interna del shell, así que tampoco aparece como argumento:

```sh
read -rs CLAVE; printf %s "$CLAVE" | node -e "const c=require('node:crypto');let p='';process.stdin.on('data',d=>p+=d).on('end',()=>{const s=c.randomBytes(16).toString('hex');console.log(JSON.stringify({salt:s,digest:c.scryptSync(p,s,64).toString('hex')}))})"; unset CLAVE
```

Ejemplo (valores inventados):

```json
[{"subject":"pablo","name":"Pablo","roles":["SUBSCRIPTION_ADMIN"],"salt":"0f3a…","digest":"9be1…"}]
```

El rol `SUBSCRIPTION_ADMIN` es el que exige el núcleo en `/admin/clientes` y `/admin/pedidos`; sin él, 403. Va en el `ADMIN_OPERATORS` **del portal**, no del sitio público.

Una lista mal escrita ya no deja el portal vacío en silencio. Antes, un JSON roto se leía como lista vacía sin decir nada. Ahora:

- el ruido tiene un límite: es el registro de arranque y `/admin/health`, no una alerta activa; si nadie abre `/admin/health` ni lee el registro, un `ADMIN_OPERATORS` roto solo se nota porque nadie puede entrar. Al arrancar, el registro dice `[config] operators-unusable: …` (error) si no es JSON, no es una lista o ninguna entrada sirve, y `operators-partial` (aviso) si algunas entradas se descartaron, con su posición; nunca el contenido, que lleva sales y digests;
- `/admin/health` muestra el estado en el panel «Cuentas, correo y avisos» (si nadie puede entrar, solo el registro lo cuenta, porque `/admin/health` requiere sesión);
- sigue sin tumbar el sitio público: el portal rechaza a todos, pero el informe se sirve.

## 5. Avisos por correo: la tarea programada (H-13)

Tres avisos salen solos, cada uno una vez por periodo: consumo al 80 % de la API, vencimiento en 5 días y periodo de gracia. La decisión está en `src/lib/cuenta/avisos-puro.ts`. **Nada en el repositorio ni en CI ejecuta la corrida**: hay que crear la tarea en Coolify, y nadie puede comprobar desde el repositorio que exista.

### El comando

La imagen (`node:22.16.0-bookworm-slim`) **no trae `curl`**; el `HEALTHCHECK` ya usa `node -e fetch(...)` por eso. En **Coolify → aplicación del sitio público → Scheduled Tasks**, contenedor `web`, frecuencia `0 * * * *` (cada hora):

```sh
node -e "fetch('http://127.0.0.1:3000/api/servicios/avisos',{method:'POST',headers:{authorization:'Bearer '+process.env.AVISOS_SECRET},signal:AbortSignal.timeout(280000)}).then(async r=>{console.log(r.status,await r.text());process.exit(r.ok?0:1)}).catch(e=>{console.error('avisos: fallo la llamada',e&&e.name);process.exit(1)})"
```

Es el comando que propuso la auditoría con dos ajustes: un plazo de 280 s (la corrida espera 0,6 s entre correos para no rozar el límite de Resend) y `catch`, para que un fallo de red también termine en código 1. `AVISOS_SECRET` se lee del entorno del contenedor, no se escribe en el comando. La tarea va en el sitio público, no en el portal. Si el plazo de la tarea en Coolify es menor que 280 s, igualarlo.

La ruta responde un resumen JSON solo con cifras, sin correos ni identificadores: `candidates`, `due`, `alreadySent`, `sent`, `mailFailed`, `claimFailed` (cada uno por tipo de aviso) y `durationMs`. Códigos de error: 503 `NOT_CONFIGURED` (falta `AVISOS_SECRET`), 503 `CORE_NOT_CONFIGURED`, 503 `MAIL_NOT_CONFIGURED`, 503 `ORIGIN_NOT_CONFIGURED` (sin `SITE_ORIGIN` y sin etiqueta de producción explícita), 502 `CORE_UNAVAILABLE`, 500 `RUN_FAILED` (una excepción: se anota con ese código, sin su mensaje), 401 portador incorrecto.

### Qué pasa si Resend falla (se reintenta)

El aviso se reclama en el núcleo antes de mandar el correo, para que dos corridas a la vez no lo dupliquen. Si Resend falla, el aviso **se devuelve** al núcleo (`/notices/release`) y la corrida de la hora siguiente lo reintenta. Documentos y comentarios anteriores decían que «no se reintenta»: era falso; el código siempre reintentó. Consecuencia que hay que conocer: una dirección que rebota recibe un intento por hora mientras dure la causa del aviso, y eso puede dañar la reputación del remitente. La señal para actuar es `mailFailed` en el resumen de cada corrida y el último fallo de Resend en `/admin/health`. Este cambio **no** limita los reintentos (distinguir una dirección inválida de un fallo global de Resend no es fiable con solo el código HTTP).

### El latido y la alerta

- Cada corrida deja anotado en memoria: hora, resultado, código HTTP, duración y totales. Las que fallan por configuración o por el núcleo se anotan con su código (prueba de que la tarea llega y por qué no avanza). Los 401 no entran como corrida, pero **se cuentan** (solo cuenta y hora, sin IP ni cabeceras; con tope de 10 por hora y por dirección y 100 por hora en total, para que una ráfaga ajena no infle el contador ni tape a la tarea legítima): si la tarea llega con una clave distinta, el latido dice «la ruta SÍ recibió N peticiones con credencial no válida» en lugar de «la tarea no llega».
- `GET /api/servicios/avisos` con el mismo portador devuelve ese latido y sus hallazgos ya evaluados. Sin `AVISOS_SECRET` responde 503.
- `/admin/health` (panel «Cuentas, correo y avisos») muestra: última corrida, **falla si hace más de 3 h**, falta de `AVISOS_SECRET` o de núcleo o correo, y el último rechazo de Resend con fecha y código HTTP (`401/403` llave, `402/429` saldo o límite, `422` dominio del remitente). Nunca guarda ni muestra destinatarios.
- El portal es otra aplicación y no ve la memoria del sitio público: le pregunta con `GET /api/servicios/avisos`, con su propio `AVISOS_SECRET` (el mismo valor) y `SITE_ORIGIN`. Si falta cualquiera de los dos, el panel lo dice en lugar de callar (como «Revisar», sin repetir un «ninguna corrida» que sería un falso positivo: el portal no es quien corre la tarea). Tampoco manda `AVISOS_SECRET` por `http://` a una dirección que no sea esta misma máquina (la IP cruda de Contabo por el 3050 es `http`): en ese caso el panel dice por qué no consulta; usar una dirección `https://` para el sitio público.

Límites:

- El latido vive en memoria y se pierde en cada reinicio o despliegue. Sin corrida anotada, el reloj de las 3 h parte del arranque del proceso; no reemplaza al historial de la tarea en Coolify.
- Nada **avisa activamente** (no manda correo ni mensaje): hay que abrir `/admin/health`. Quien quiera una alerta activa puede consultar el `GET` desde una sonda externa y alertar si algún hallazgo trae `"level":"bad"`.
- Solo el consumo de la API genera el aviso del 80 %. El mes del cupo y de la llave del aviso es el de **La Paz** (UTC-4), el mismo que cuenta el núcleo **solo cuando el núcleo desplegado lleva el cambio DIN-06 (mes de La Paz)**. Hoy el núcleo de `dev` cuenta el mes con `date_trunc('month', now() AT TIME ZONE 'UTC')` y solo ese cambio (en el PR #153 del núcleo, en espera) lo pasa a La Paz: sin él, entre las 00:00 y las 04:00 UTC del día 1 el tablero ya está en el mes nuevo y el núcleo todavía en el anterior (desfase de 4 h). **Dependencia declarada: el mes de La Paz del tablero (#27 y las ramas que la contienen) requiere el núcleo con DIN-06 desplegado**; desplegar el tablero antes solo afecta a ese borde de 4 h al inicio de cada mes.
- La ventana de gracia es de 5 días: si la tarea no corre, el cliente pasa a gratis sin aviso previo.

## 6. Qué comprobar en test tras desplegar

### Orden de despliegue de variables (acción del USUARIO, antes de fusionar o desplegar #27/#28)

Con la política «falla cerrado» (sección 2), un despliegue sin `SITE_ORIGIN` y sin etiqueta de producción explícita **deja de emitir enlaces desde el primer arranque**: `/admin/clientes` (crear cuenta, emitir enlace) y la invitación de miembros responden 503 `ORIGIN_NOT_CONFIGURED`, la recuperación de clave responde su 202 mudo sin enviar nada, y la ruta de avisos responde 503 sin reclamar ninguno. Por eso las variables van **antes** que el código, y en este orden:

1. En Coolify, aplicación del **sitio público** y aplicación del **portal**, de test: `SITE_ORIGIN=https://test.datosbolivia.com`. En producción: `SITE_ORIGIN=https://datosbolivia.com` (o `ADMIN_ENVIRONMENT_LABEL=produccion`). Se leen al arrancar: basta reiniciar, sin reconstruir.
2. Recién entonces fusionar y desplegar el tablero.
3. Tras el despliegue, el registro de arranque no debe traer `origin-default` en nivel error, y `/admin/health` no debe mostrarlo.

Lista de lo que debe fijar el usuario (el repositorio no puede hacerlo ni comprobarlo): `SITE_ORIGIN` en las dos aplicaciones de **cada** despliegue (test y producción); `ADMIN_ENVIRONMENT_LABEL` (`test` en test, `produccion` en producción) en las dos; `AVISOS_SECRET` (mismo valor en el sitio y en el portal), `CORE_API_URL` + `ADMIN_JWT_PRIVATE_KEY`, y `RESEND_API_KEY` + `SERVICIOS_CORREO_REMITENTE` donde se quiera que salgan correos; la tarea programada de avisos (sección 5).

No se pudo verificar nada de esto desde el repositorio (Coolify no es legible desde aquí):

1. `SITE_ORIGIN` fijada en las dos aplicaciones; en el registro de arranque no aparece `origin-default`.
2. Un cliente de prueba: crear la cuenta desde `/admin/clientes` y comprobar que el correo (o el enlace para copiar) apunta al dominio del sitio, no al del portal; abrirlo y fijar la contraseña.
3. `/cuenta/recuperar` con ese correo: el enlace recibido apunta a test, no a `datosbolivia.com`.
4. Invitar a un miembro de equipo (plan con varios usuarios): mismo control.
5. `ADMIN_OPERATORS` con `SUBSCRIPTION_ADMIN`: entrar al portal y abrir `/admin/clientes` sin 403.
6. La tarea de avisos: ejecutarla una vez a mano desde Coolify y ver la respuesta con cifras; luego `/admin/health` debe mostrar la corrida.

## 7. Cobro solo por Yape: variables y renovación del QR

El único medio de pago es el QR de Yape. No hay variable de banco: la que existía en borradores anteriores se eliminó del código, de `.env.example` y del compose; si quedó cargada en Coolify, borrarla.

| Variable | Por omisión | Qué hace |
|---|---|---|
| `SERVICIOS_QR_URL` | `/cobro/yape-qr-tarjeta.png` | Imagen del QR; una ruta de `public/` o una dirección `https://` |
| `SERVICIOS_PAGO_BENEFICIARIO` | `Pablo Arauz Caballero` | Nombre que ve el cliente al pagar |
| `SERVICIOS_PAGO_MEDIO` | `Yape` | El medio que dice el bloque «Cómo pagar» |
| `SERVICIOS_WHATSAPP`, `SERVICIOS_CORREO` | (ninguno) | Opcionales: contacto de ventas |
| `SERVICIOS_CORREO_OPERADOR` | (ninguno) | Opcional: buzón del aviso de pedidos nuevos |
| `SERVICIOS_ACUSES_POR_DIA` | `200` | Tope global de acuses por correo al día (el acuse de cada pedido de Servicios); máximo 100000 |

El compose pasa las tres primeras **con su valor por omisión**, para que una variable vacía en Coolify no tape al valor del código. Los valores por omisión viven en el código de cobro (`cobro-puro.ts`, rama `fix/cobro-ui`); `DEFAULT_QR_URL` en `src/lib/admin/config-check.ts` debe coincidir con él.

**Renovación del QR.** El QR vigente vence el **06-dic-2028**: reemplazar `public/cobro/yape-qr-tarjeta.png` antes de esa fecha. El archivo ya viene en esta rama (`public/cobro/yape-qr-tarjeta.png`); si faltara, el bloque de pago diría «Pago en configuración» y `/admin/health` lo informaría como nota.

**Avisos del pedido.** El aviso al operador por pedido nuevo tiene un tope de 30 por hora en total; pasado el tope sale UN resumen por hora («se pasó el tope de avisos») y los pedidos se siguen guardando en el núcleo y en `/admin/pedidos`. El acuse al cliente se limita por buzón (2 por día; `ana@gmail.com.`, los puntos de Gmail y `+etiqueta` cuentan como el mismo buzón) y por el tope global `SERVICIOS_ACUSES_POR_DIA`, que se mira antes de gastar el cupo del buzón.

## 8. Orden de despliegue con el núcleo

El tablero de esta cadena habla el contrato NUEVO del núcleo (los PR de pagos y de cuentas del núcleo, #153, #155 y #157). **Se despliega el núcleo primero y el tablero después.** Un tablero nuevo contra un núcleo anterior degrada así (núcleo anterior: esquemas `.strict()`, el pago con `coversUntil` obligatorio):

| Acción | Contra un núcleo anterior | Qué hace el tablero |
|---|---|---|
| Activar la cuenta o recuperar la contraseña (`/api/cuenta/activar`) | 400 por el campo desconocido `purpose` | Reintenta UNA vez sin `purpose` (un 400 ocurre al validar, antes de gastar el token). El enlace sirve; solo se pierde la comprobación de que el enlace sea del tipo correcto, que el núcleo viejo no hace. Deja `[cuenta] el núcleo no conoce purpose…` en el registro |
| Registrar un pago en el portal | 400 por `method` o `reason` desconocidos, o por no mandar `coversUntil` | El operador lee «El núcleo aún no soporta …: desplegar el núcleo primero (el orden es núcleo y después tablero)». No se reintenta: sin `method`/`coversUntil` el pago seguiría rechazado y con otra semántica |
| Emitir un enlace, anular un pago, listar | Sin cambios de contrato en esta cadena | Normal |

Si por un error de orden hubo clientes que vieron «El enlace no es válido», sus enlaces no se gastaron: se abren de nuevo cuando el núcleo esté al día. Lo que ESTE PR no cubre y es parte del despliegue del núcleo: `INVITE_RATE_LIMIT`, el 202 con `inviteToken` de las invitaciones, `ACCOUNT_NOT_ENTITLED` y el mes de La Paz de los precios de lista.

## 9. Freno del ingreso del operador y `PROXY_SALTOS`

`POST /api/admin/session` admite 5 intentos cada 15 minutos por dirección (cada intento cuenta, acierte o falle) y el sexto responde `429 TOO_MANY_ATTEMPTS` con `Retry-After`, **antes** de gastar el `scrypt` y aunque la clave sea la buena. Lo comprueba `tests/unit/admin-login-freno.test.mjs` con la ruta real.

La dirección sale de `PROXY_SALTOS` (cuántos proxies propios hay delante; ver `src/lib/client-address.ts`):

- **1 (por omisión)**: un solo proxy (Traefik de Coolify). Cuenta la última entrada de `X-Forwarded-For`, la que agregó el proxy; cambiar la primera no regala intentos.
- **0**: ninguna cabecera se lee y TODOS cuentan como `sin-ip`: el contador del portal pasa a ser uno solo. Cinco intentos fallidos de cualquiera, desde cualquier lugar, **bloquean el ingreso del operador legítimo durante 15 minutos**. Es seguro frente a falsificación, pero fácil de usar como negación de servicio. En el portal, que tiene dominio propio detrás del proxy de Coolify, debe quedar en 1.
- **Más saltos de los que hay**: se toma una entrada que escribió quien pide y el freno se puede saltar cambiando la cabecera. Con menos entradas que saltos declarados no se confía en nada (`sin-ip`).
- Los contadores viven en la memoria del proceso: un despliegue los pone a cero, y con varias instancias cada una cuenta aparte.

## 10. Riesgos residuales aceptados del cobro y del equipo

**Invitar a un miembro (SEG-07).** La respuesta de la llamada es la misma para un correo nuevo y para uno que ya era cliente (202, el mismo texto neutro, el enlace solo por correo y el correo sale después de responder). El texto de la pantalla no promete más que eso: dice que, si el correo puede invitarse, le llegará la invitación. **No impide inferirlo**: tras invitar, la lista del equipo se refresca y la fila «Sin activar» aparece solo si el núcleo creó al miembro; con un señuelo no hay fila. Una titular autenticada puede, entonces, distinguir «correo nuevo» de «ya era cliente». Decisión tomada: se acepta. Lo acotan que hace falta una cuenta titular con plan vigente, el tope de invitaciones por cuenta y por día del núcleo (`INVITE_RATE_LIMIT`, 10) y el freno de 20 por hora y por dirección del tablero. Contra un núcleo anterior, el 409 sin motivo dice «o el correo ya está en uso» (texto de la transición, que desaparece al desplegar el núcleo nuevo); ahí el correo sí se revela. Una prueba (`tests/unit/precios.test.mjs`) recorre `src/` y falla si algún texto del tablero promete que no se revela si una persona ya tenía cuenta.

**Tope global de acuses (`SERVICIOS_ACUSES_POR_DIA`, 200 por omisión).** Con 5 pedidos por hora y por dirección, pocas direcciones pueden agotar el tope del día y dejar sin acuse a los pedidos legítimos. Falla seguro: el pedido se guarda, aparece en `/admin/pedidos` y el operador recibe su aviso (o el resumen horario); solo el correo de acuse al cliente se omite. Se acepta; si ocurre, subir el tope o contestar a mano con el código del pedido. El cupo por buzón (2 al día) se lleva con una clave resumida (SHA-256 del correo normalizado), de modo que dos correos con el mismo prefijo no comparten contador y el correo no queda en claro en la memoria.

## 11. «Ya pagué»: reclamo de pago con verificación del operador

Yape no avisa al sitio. Tras pagar el QR con el código de pedido (`DB-XXXX-XXXX`) en el mensaje, el cliente pulsa **Ya pagué** (en «Cómo pagar» tras crear el pedido y en «Mi cuenta») y escribe el número de operación de Yape. Eso crea un **reclamo** en el núcleo (migración 0111): no cambia la cuenta ni el plan. El operador lo ve en **Clientes › Pagos por verificar**, mira su app de Yape y pulsa «Verificar pago y activar plan» (el núcleo registra el pago, calcula `paid_until` y marca el reclamo en una transacción) o «Rechazar» con motivo.

**Orden de despliegue: el núcleo con la 0111 antes que el tablero.** Sin ella, la cola del portal dice que el núcleo todavía no tiene los avisos y el botón del cliente recibe un 503.

| Pieza | Dónde | Notas |
|---|---|---|
| Aviso del cliente | `POST /api/servicios/reclamo` (y `GET ?codigo=` para el estado) | Mismo origen obligatorio; 5 avisos al día por dirección, por cuenta y por pedido (`ip-limit`); el prefijo de red (`origin`) lo calcula el servidor con `clientIp()`, nunca el cuerpo |
| Correspondencia código/pedido | `reclamo-red.ts` + `reclamo-indice.ts` | El núcleo solo valida la forma del código: el tablero lee `operations.service_inquiry` con `DASHBOARD_DATABASE_URL` y exige `orderCode(id) === código`. Para no leer hasta 50.000 filas (y calcular 50.000 hashes) por consulta, mantiene un índice código → pedido en memoria: una carga completa por proceso (y otra cada 10 min), y después solo los pedidos nuevos cuando llega un código que no conoce, como mucho cada 5 s. Tope de 50.000 pedidos. Ver «Prerrequisito de base» abajo |
| Correo al operador | `SERVICIOS_CORREO_OPERADOR` + Resend | Un aviso por reclamo hasta 3 al día por origen y 20 en total; pasado el tope, UN resumen a los 15 min con el conteo de este proceso (el total de la cola se ve en el portal; el sitio no firma el rol de operador, SEG-03). Enlace a `/admin/clientes?reclamo=<id>` con `ADMIN_PUBLIC_ORIGIN` (o `ADMIN_HOST`, o `SITE_ORIGIN`); sin origen seguro el correo sale sin enlace. Sin la variable, la cola del portal sigue y `/admin/health` lo señala |
| Correo al cliente | Portal, al verificar o rechazar | «Pago recibido» con plan y vigencia; el rechazo lleva el motivo del operador. Solo al correo de la cuenta (o del pedido); la respuesta del portal dice si salió. Si el núcleo avisa `notice: ACCOUNT_NOT_REACTIVATED` (cuenta `SUSPENDED` o `CANCELLED`), el pago consta pero el plan NO se reactivó: el portal le dice al operador «Pago verificado, pero la cuenta sigue suspendida o cancelada: el plan NO se reactivó» y al cliente le sale un correo neutro («recibimos y verificamos tu pago; tu cuenta necesita una revisión; nos comunicaremos»), nunca el de «Ya puedes entrar». Decisión: se manda el neutro (el cliente pagó y merece saber que se recibió) en vez de callar |
| Renovaciones (mes 2 en adelante) | «Mi cuenta» › «Cómo pagar o renovar» | «Mi cuenta» usa el código permanente de la cuenta. Con un aviso ABIERTO la pantalla dice «Pago en verificación» y no deja avisar otro (el núcleo admite uno abierto por código, índice único parcial). Con uno VERIFICADO o RECHAZADO el núcleo libera el código: la pantalla muestra «Pago verificado» (o el rechazo) y un botón «Avisar otro pago» que abre el formulario de nuevo. Tope del núcleo: 5 avisos por código en 24 horas (`ORDER_DAILY_LIMIT`, rechazados incluidos), igual al del tablero |

El comprobante en imagen **no se admite** (decisión del núcleo): el número de operación basta y no se guarda ningún archivo.

**Prerrequisito de base (verificar en vivo antes de fusionar).** La conexión `DASHBOARD_DATABASE_URL` debe poder leer dos tablas del esquema `operations`, y no es lo mismo en las dos:

- `operations.service_inquiry`: `backend_reader` ya tiene `SELECT` (migración 0107, línea 64). Solo se leen `service_inquiry_id`, `plan_code`, `created_at` y, para el correo al operador, `full_name`, `email` y `organization`.
- `operations.subscriber_account`: **`backend_reader` NO la tenía** (la 0075 concedió `ALL TABLES` una sola vez, antes de que la tabla existiera; la 0108 la concede solo a `backend_writer` y `backup_operator`; no hay `DEFAULT PRIVILEGES` para `backend_reader` en `operations`). El tablero lee de ella las columnas `subscriber_account_id` y `service_inquiry_id` (para saber si un pedido ya tiene cuenta). **La migración 0111 del núcleo concede exactamente eso al rol `backend_reader`: `GRANT SELECT (subscriber_account_id, service_inquiry_id) ON operations.subscriber_account TO backend_reader`** (núcleo, rama `feat/pago-reclamos`, commit 504c328). Con la 0111 aplicada, si el tablero conecta como `backend_reader`, no hay nada más que dar.
- Si el tablero conecta con **otro rol**, hay que darle los dos permisos a mano (solo columnas, nunca la tabla entera: `subscriber_account` guarda correo y datos de facturación):

```sql
GRANT SELECT (service_inquiry_id, plan_code, created_at, full_name, email, organization)
  ON operations.service_inquiry TO <rol_del_tablero>;
GRANT SELECT (subscriber_account_id, service_inquiry_id)
  ON operations.subscriber_account TO <rol_del_tablero>;
```

Sin esos permisos el aviso falla CERRADO (nunca activa ni deja pasar nada): `POST /api/servicios/reclamo` responde **503 `ORDER_LOOKUP_FAILED`** («No se pudo comprobar el pedido en este momento…») para cualquier código de PEDIDO, y el registro dice `[reclamo] no se pudo leer operations.service_inquiry <código>` o `[reclamo] no se pudo leer operations.subscriber_account <código>`; **`42501` es «permission denied»** y es la señal de que falta este `GRANT`; **`42P01` («relation does not exist», relación inexistente) es la otra señal posible**: aparece si `DASHBOARD_DATABASE_URL` apunta a OTRA base (otro contenedor, o la base del tablero en vez de la del núcleo), donde no existe el esquema `operations`, y no se arregla con un `GRANT` sino corrigiendo a qué base apunta esa variable (debe ser la MISMA base que el núcleo, con el rol `backend_reader`). Este archivo (`reclamo-red.ts`) es el único del tablero que lee `operations.*` por SQL directo. El `GET` contesta `{ claim: null }`. Solo el código propio de la cuenta, con sesión iniciada, funciona sin leer esas tablas. El `GRANT` lo da el usuario o quien administre la base (o la 0111 del núcleo); este código no lo ejecuta. Si la 0111 aún no está aplicada en el servidor, el aviso de un pedido no funciona hasta que lo esté. **NO VERIFICADO EN VIVO**: los permisos de cada servidor (pablo-h310, Contabo) se comprueban con `SELECT subscriber_account_id, service_inquiry_id FROM operations.subscriber_account LIMIT 1` desde la conexión del tablero.

**ANTES DE FUSIONAR #44/#45: comprobar el `GRANT` de la 0111 en CADA base** (pablo-h310 y Contabo; no se pudo hacer desde el repositorio). La 0111 del núcleo se **editó en su lugar** para incluir el `GRANT SELECT (subscriber_account_id, service_inquiry_id) ON operations.subscriber_account TO backend_reader` (commit 504c328). Si algún servidor ya aplicó una versión anterior de la 0111 (commits 11f0dd6 / aee1bd1), ese `GRANT` no le llegó, porque una migración ya aplicada no se vuelve a ejecutar, y todo `POST /api/servicios/reclamo` sobre un código de PEDIDO daría **503 `ORDER_LOOKUP_FAILED`**. Comando, con la cadena de conexión del tablero (`DASHBOARD_DATABASE_URL`) en cada servidor:

```sql
SELECT subscriber_account_id, service_inquiry_id FROM operations.subscriber_account LIMIT 1;
```

Si responde (aunque sea sin filas), el permiso está. Si dice `relation "operations.subscriber_account" does not exist` (`42P01`), la conexión va a otra base: corregir `DASHBOARD_DATABASE_URL`, no añadir permisos. Si dice `permission denied` (`42501`), hace falta una migración **0112** del núcleo con ese `GRANT` (la añade el núcleo si es necesario; se coordina leyendo el PR #160) o darlo a mano con el SQL de arriba. Evidencia hasta hoy: test estaba en la 0109 según `/api/version` el 6-dic a las 22:14Z, es decir, sin la 0111 aplicada; falta confirmar pablo-h310 y Contabo.

**Una sola compuerta de acceso.** El `POST` y el `GET` usan la misma decisión (`decidirAcceso`): un pedido con cuenta solo lo ve o lo reclama la sesión de esa cuenta; para cualquier otro, el `GET` contesta `{ claim: null }`, idéntico a un código inexistente. Al anónimo nunca se le devuelve el motivo del rechazo (llega por correo y se ve en Mi cuenta). La consulta se limita por dirección (120/h) y por código (30/h).

**Residuales conocidos del «Ya pagué» (aceptados, no corregidos).**

- *Oráculos del POST por diseño.* El `POST` distingue 404 (el código no es de ningún pedido), 401 `ACCOUNT_LOGIN_REQUIRED` (el pedido ya tiene cuenta) y 503; el `GET` contesta igual para todo. Lo mitiga la entropía del código (31^8 combinaciones), el tope de 5 avisos al día por dirección, cuenta y pedido, y los 30 `GET` por hora y código. El tiempo de respuesta del `GET` puede diferir entre un código conocido y uno desconocido: no se ha medido ni se ha igualado.
- *Cubo sin cuenta.* El núcleo admite 100 avisos abiertos sin cuenta en total y 10 por prefijo de red (`NO_ACCOUNT_BUCKET_FULL`, `ORIGIN_OPEN_LIMIT`): con unos 10 prefijos /24 se puede llenar el cubo y bloquear los avisos anónimos de pedidos sin cuenta. Las cuentas no se afectan (tienen su propio tope) y el correo al operador está acotado (3 por origen y 20 al día, luego un resumen). Se mide en la cola del portal.
- *Aviso anónimo y cuenta posterior.* Un aviso hecho sin cuenta (pedido todavía sin cuenta) no se ve por `GET` con la sesión de la cuenta que nace después de ese pedido; el operador lo ve y lo verifica en la cola igual. Es benigno: el cliente puede avisar de nuevo desde «Mi cuenta» si hace falta.
- *Retraso del índice código → pedido (5 s) y solape.* (a) Un pedido recién creado puede contestar `404 ORDER_NOT_FOUND` durante **hasta 5 s** (`REFRESCO_MS`): un código que el índice no conoce solo provoca una lectura de los pedidos nuevos cada 5 s por proceso; pasado ese plazo aparece. (b) La lectura incremental retrocede `SOLAPE_MS` = 5 s sobre el último pedido leído para recoger los que confirman fuera de orden; una transacción que confirme un pedido con más de 5 s de retraso respecto de su `created_at` **no entra hasta la recarga completa** (cada 10 min, `RECONSTRUIR_MS`). Con el tráfico de pedidos de hoy es teórico; si pasara, el cliente ve «no se encontró el pedido» y basta reintentar pasados unos minutos. (c) El código de cada fila se calcula una sola vez al agregarla al índice.
- *Errores 400 del núcleo.* El campo que se marca en el formulario sale de `details.issues[0].path[0]` del núcleo; si no lo trae no se marca ninguno (antes se culpaba siempre al número de operación).
