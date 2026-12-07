FROM node:22.16.0-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22.16.0-bookworm-slim AS build
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY . .
# El tablero lee la base en cada peticion; ninguna pagina se prerenderiza en el
# build, asi que la construccion no necesita credenciales de base de datos.
ENV NEXT_TELEMETRY_DISABLED=1
# El origen publico del sitio. El codigo lo lee EN EJECUCION (`SITE_ORIGIN`, ver
# src/lib/cuenta/origen.ts), asi que para los enlaces de correo no hace falta
# nada aqui. Se declara tambien como ARG por dos razones: la pagina que Next
# llegara a prerenderizar en el build fijaria su `canonical` con lo que haya
# AHORA, y `NEXT_PUBLIC_SITE_URL` (el respaldo de antes) Next la graba en el
# bundle al construir: sin este ARG el `docker build` no la ve y
# queda vacia en el bundle para siempre. Vacios son inocuos: el resolvedor los ignora.
# Ninguna es un secreto; nunca declarar aqui claves ni contrasenas.
ARG SITE_ORIGIN=""
ARG NEXT_PUBLIC_SITE_URL=""
ENV SITE_ORIGIN=$SITE_ORIGIN
ENV NEXT_PUBLIC_SITE_URL=$NEXT_PUBLIC_SITE_URL
# La compilacion que se muestra junto a las descargas de /servicios/api
# (`etiquetaDeVersion`, src/lib/api-v1/guia.ts). Esa pagina se PRERENDERIZA en este
# build, asi que el valor tiene que estar AQUI: leerlo en ejecucion no serviria.
# Coolify entrega el SHA del commit como `--build-arg SOURCE_COMMIT` solo si el
# Dockerfile lo declara; sin declararlo (o sin pasarlo) queda vacio y la pagina
# muestra solo la version del contrato, sin inventar nada. No es un secreto.
ARG SOURCE_COMMIT=""
ENV SOURCE_COMMIT=$SOURCE_COMMIT
# `public/` lleva el QR de donacion. `mkdir -p` no lo toca cuando ya esta y
# evita que la copia de la etapa final falle en una rama que aun no lo traiga.
RUN mkdir -p public && npm run build

FROM node:22.16.0-bookworm-slim AS runtime
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
RUN groupadd --system --gid 10001 dashboard \
    && useradd --system --uid 10001 --gid dashboard --home-dir /app dashboard
# El bundle standalone trae su propio server.js y solo las dependencias que este
# usa; los estaticos y `public/` quedan fuera de el y se copian aparte.
COPY --from=build --chown=dashboard:dashboard /app/.next/standalone ./
COPY --from=build --chown=dashboard:dashboard /app/.next/static ./.next/static
COPY --from=build --chown=dashboard:dashboard /app/public ./public
USER dashboard
EXPOSE 3000
# Late contra `/api/version`, nunca contra la portada.
#
# La portada es `force-dynamic` y arma trece lecturas en cada peticion, cuatro
# de ellas rearmando sus cifras desde la evidencia de un millon y medio de
# observaciones. Sondearla cada treinta segundos son casi tres mil renders al
# dia sin que nadie mire la pagina, y el 2026-09-09 eso mantuvo a PostgreSQL
# volcando ordenaciones a disco hasta llevar al servidor a carga 95 sobre seis
# nucleos: los despliegues pasaron de dieciseis minutos a dos horas y murieron,
# incluido el que traia el arreglo. `/api/version` hace un SELECT de una fila y
# dice lo mismo que importa — el proceso vive y alcanza la base — sin cobrarlo.
# `localhost`, no `127.0.0.1`: el servidor standalone de Next.js escucha en `::`
# salvo que se le fije `HOSTNAME`, asi que una sonda contra la IPv4 de loopback
# recibe un rechazo de conexion y marca insano un contenedor que esta sirviendo
# de sobra. Con el nombre, Node prueba ambas familias.
HEALTHCHECK --interval=60s --timeout=10s --start-period=25s --retries=3 \
  CMD ["node", "-e", "fetch('http://localhost:3000/api/version').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
CMD ["node", "server.js"]
