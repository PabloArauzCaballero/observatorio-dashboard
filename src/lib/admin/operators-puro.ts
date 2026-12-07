/**
 * La lectura de `ADMIN_OPERATORS`, sin Next ni `node:crypto`: devuelve los
 * operadores válidos Y un veredicto de qué pasó con el resto.
 *
 * Una lista mal escrita no debe tumbar el sitio público (el informe es a lo que
 * llega casi todo el mundo), pero tampoco puede dejar el portal sin operadores
 * EN SILENCIO: eso fue lo que pasó antes y nadie podía entrar sin saber por qué.
 * Por eso quien lee esto registra el veredicto en el log de arranque y lo
 * muestra en `/admin/health`.
 *
 * El veredicto nunca incluye el texto de la variable ni sus campos: lleva
 * digests y sales. Solo cuenta y los números de posición de las entradas
 * descartadas.
 */

export interface OperatorRecord {
  readonly subject: string;
  readonly name: string;
  readonly roles: readonly string[];
  readonly organizationId?: string;
  readonly salt: string;
  readonly digest: string;
}

export type RosterState =
  /** La variable no existe o está vacía. */
  | 'missing'
  /** Existe pero no es JSON. */
  | 'malformed'
  /** Es JSON pero no una lista. */
  | 'not-a-list'
  /** Todas las entradas sirven. */
  | 'ok'
  /** Hay entradas que sirven y otras que se descartaron. */
  | 'partial'
  /** Es una lista, pero ninguna entrada sirve (o está vacía). */
  | 'empty';

export interface RosterReport {
  state: RosterState;
  /** Operadores válidos. */
  count: number;
  /** Posiciones (desde 1) de las entradas descartadas. */
  rejected: number[];
  /** Cuántos de los válidos llevan el rol `SUBSCRIPTION_ADMIN`. */
  subscriptionAdmins: number;
  /** Una frase para el log y la pantalla; sin datos de la variable. */
  message: string;
}

export function isOperator(value: unknown): value is OperatorRecord {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.subject === 'string' &&
    typeof candidate.name === 'string' &&
    Array.isArray(candidate.roles) &&
    candidate.roles.every((role) => typeof role === 'string') &&
    typeof candidate.salt === 'string' &&
    typeof candidate.digest === 'string'
  );
}

export function parseOperators(raw: string | undefined): {
  operators: OperatorRecord[];
  report: RosterReport;
} {
  const text = raw?.trim();
  if (!text) {
    return {
      operators: [],
      report: {
        state: 'missing',
        count: 0,
        rejected: [],
        subscriptionAdmins: 0,
        message: 'ADMIN_OPERATORS no está definida: nadie puede entrar al portal.',
      },
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {
      operators: [],
      report: {
        state: 'malformed',
        count: 0,
        rejected: [],
        subscriptionAdmins: 0,
        message:
          'ADMIN_OPERATORS no es JSON válido: el portal quedó SIN operadores y nadie puede entrar. Revisar comillas y comas, y que el valor sea una sola línea.',
      },
    };
  }
  if (!Array.isArray(parsed)) {
    return {
      operators: [],
      report: {
        state: 'not-a-list',
        count: 0,
        rejected: [],
        subscriptionAdmins: 0,
        message:
          'ADMIN_OPERATORS es JSON pero no una lista ([ ... ]): el portal quedó SIN operadores.',
      },
    };
  }
  const operators: OperatorRecord[] = [];
  const rejected: number[] = [];
  parsed.forEach((entry, index) => {
    if (isOperator(entry)) operators.push(entry);
    else rejected.push(index + 1);
  });
  const subscriptionAdmins = operators.filter((operator) =>
    operator.roles.includes('SUBSCRIPTION_ADMIN'),
  ).length;
  if (operators.length === 0) {
    return {
      operators,
      report: {
        state: 'empty',
        count: 0,
        rejected,
        subscriptionAdmins: 0,
        message:
          rejected.length > 0
            ? `ADMIN_OPERATORS no tiene ninguna entrada válida (${rejected.length} descartadas): el portal quedó SIN operadores. Cada una necesita subject, name, roles, salt y digest.`
            : 'ADMIN_OPERATORS es una lista vacía: nadie puede entrar al portal.',
      },
    };
  }
  if (rejected.length > 0) {
    return {
      operators,
      report: {
        state: 'partial',
        count: operators.length,
        rejected,
        subscriptionAdmins,
        message: `ADMIN_OPERATORS: ${operators.length} operador(es) válidos y ${rejected.length} entrada(s) descartadas (posición ${rejected.join(', ')}). Cada una necesita subject, name, roles, salt y digest.`,
      },
    };
  }
  return {
    operators,
    report: {
      state: 'ok',
      count: operators.length,
      rejected,
      subscriptionAdmins,
      message: `ADMIN_OPERATORS: ${operators.length} operador(es), ${subscriptionAdmins} con el rol SUBSCRIPTION_ADMIN.`,
    },
  };
}
