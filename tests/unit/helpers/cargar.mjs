/*
 * Registra los ganchos de `hooks.mjs`. Se importa PRIMERO en una prueba, y los
 * módulos del tablero se cargan después con `await import(...)`: las
 * importaciones estáticas se resuelven antes de que este archivo corra.
 */
import { register } from 'node:module';
import { fileURLToPath } from 'node:url';

const aqui = (relativa) => fileURLToPath(new URL(relativa, import.meta.url));

register('./hooks.mjs', {
  parentURL: import.meta.url,
  data: {
    raiz: aqui('../../../'),
    dobles: {
      // Lo que habla con el núcleo, la base o Next: reemplazado por dobles.
      'src/lib/cuenta/servidor': aqui('./dobles/cuenta-servidor.mjs'),
      'src/lib/admin/telemetry': aqui('./dobles/telemetria.mjs'),
      'src/lib/places': aqui('./dobles/lugares.mjs'),
      'src/lib/series': aqui('./dobles/series.mjs'),
      'src/lib/transport': aqui('./dobles/transporte.mjs'),
      'src/lib/business-directory': aqui('./dobles/directorio.mjs'),
      'src/lib/business-directory-workbook': aqui('./dobles/libro-directorio.mjs'),
      'src/lib/exogenous-factors': aqui('./dobles/factores.mjs'),
      'src/lib/abi-news': aqui('./dobles/noticias.mjs'),
      'src/lib/automotive-study': aqui('./dobles/estudio.mjs'),
      'src/lib/vehicle-prices': aqui('./dobles/vehiculos.mjs'),
      'src/data/fuel-prices': aqui('./dobles/carburantes.mjs'),
      'src/data/passenger-fares': aqui('./dobles/pasajes.mjs'),
      'next/server': aqui('./dobles/next-server.mjs'),
    },
  },
});
