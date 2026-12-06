import 'server-only';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { parseOperators, type OperatorRecord, type RosterReport } from './operators-puro';

/**
 * Who may open the private area, read from the server's configuration.
 *
 * There is no identity provider in front of this deployment and inventing one
 * was not the job. What the core already knows how to do is verify an RS256
 * token against a JWKS endpoint and apply its own roles to it, so the dashboard
 * authenticates a person here and then mints a short-lived token the core
 * verifies exactly as it verifies any other. The roles a person carries are
 * the core's roles, checked by the core; this file decides only who they are.
 *
 * Passwords never appear here in the clear. The configuration carries a scrypt
 * digest and its salt, and the comparison is constant time, so a wrong password
 * and a wrong operator take the same time to refuse.
 */
export type OperatorAccount = OperatorRecord;

const SCRYPT_KEY_LENGTH = 64;

/**
 * Reads the roster once per process, and treats a broken roster as an empty one
 * — LOUDLY.
 *
 * A malformed `ADMIN_OPERATORS` must not crash the public site: the report is
 * what most visitors came for, and the private area refusing everybody is a
 * better failure than a page that will not render. But an empty roster that
 * says nothing left an operator locked out with no clue why, so the verdict
 * (`rosterReport`) is logged as an error on the first read and at start-up
 * (`src/instrumentation.ts`), and `/admin/health` shows it. The log never
 * carries the variable, which holds digests and salts.
 */
let cached: { operators: OperatorAccount[]; report: RosterReport } | undefined;

function roster(): { operators: OperatorAccount[]; report: RosterReport } {
  if (cached) return cached;
  cached = parseOperators(process.env.ADMIN_OPERATORS);
  if (cached.report.state === 'ok') console.info('[admin]', cached.report.message);
  else if (cached.report.state === 'missing') console.warn('[admin]', cached.report.message);
  else console.error('[admin]', cached.report.message);
  return cached;
}

export function operators(): OperatorAccount[] {
  return roster().operators;
}

/** What became of `ADMIN_OPERATORS`, without any of its contents. */
export function rosterReport(): RosterReport {
  return roster().report;
}

/**
 * Verifies a password without letting the answer depend on who was named.
 *
 * An unknown subject still pays for a scrypt derivation against a throwaway
 * salt, so the response time cannot be used to enumerate operators.
 */
export function authenticate(subject: string, password: string): OperatorAccount | null {
  const account = operators().find((operator) => operator.subject === subject);
  const salt = account?.salt ?? randomBytes(16).toString('hex');
  const expected = account?.digest ?? randomBytes(SCRYPT_KEY_LENGTH).toString('hex');
  const derived = scryptSync(password, salt, SCRYPT_KEY_LENGTH).toString('hex');
  const matches = constantTimeEquals(derived, expected);
  return account && matches ? account : null;
}

function constantTimeEquals(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Derives the pair an operator entry stores, for the setup documentation. */
export function deriveCredential(password: string): { salt: string; digest: string } {
  const salt = randomBytes(16).toString('hex');
  return { salt, digest: scryptSync(password, salt, SCRYPT_KEY_LENGTH).toString('hex') };
}
