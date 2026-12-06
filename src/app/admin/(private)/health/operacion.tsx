import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Panel } from '@/components/admin/panel';
import { StateBadge, type Tone } from '@/components/admin/state-badge';
import { checkEnvironment, configEnvFromProcess, type ConfigLevel } from '@/lib/admin/config-check';
import { rosterReport } from '@/lib/admin/operators';
import { noticesAreConfigured, noticesSecret } from '@/lib/cuenta/avisos';
import { heartbeatReport } from '@/lib/cuenta/latido';
import { mailFindings, type FindingLevel, type HeartbeatFinding } from '@/lib/cuenta/latido-puro';
import { remoteHeartbeat } from '@/lib/cuenta/latido-remoto';

const CONFIG_TONE: Record<ConfigLevel, Tone> = { error: 'bad', warn: 'warn', info: 'unknown' };
const CONFIG_LABEL: Record<ConfigLevel, string> = { error: 'Error', warn: 'Aviso', info: 'Nota' };
const BEAT_TONE: Record<FindingLevel, Tone> = { ok: 'ok', warn: 'warn', bad: 'bad' };
const BEAT_LABEL: Record<FindingLevel, string> = { ok: 'Bien', warn: 'Revisar', bad: 'Falla' };

interface Row {
  key: string;
  scope: string;
  tone: Tone;
  label: string;
  message: string;
}

/**
 * Cuentas, correo y avisos: lo que ninguna comprobación externa ve.
 *
 * Reúne tres cosas que fallaban en silencio: la lista de operadores mal
 * escrita (el portal queda sin nadie que entre), la configuración a medias
 * (una llave sin su pareja, el origen de los enlaces sin fijar) y el latido de
 * la tarea de avisos con el último fallo de Resend. No necesita el núcleo, así
 * que se ve aunque el resto de la página no cargue. No muestra valores de
 * variables ni datos de clientes.
 */
export async function OperacionPanel() {
  const rows: Row[] = [];

  const roster = rosterReport();
  // `partial`: entran los operadores válidos y se descartó alguna entrada; es «Revisar», no «Falla».
  const rosterTone: Tone =
    roster.state === 'ok' ? 'ok' : roster.state === 'missing' ? 'unknown' : roster.state === 'partial' ? 'warn' : 'bad';
  rows.push({
    key: 'roster',
    scope: 'Operadores de este portal',
    tone: rosterTone,
    label:
      roster.state === 'ok'
        ? 'Bien'
        : roster.state === 'missing'
          ? 'Sin lista'
          : roster.state === 'partial'
            ? 'Revisar'
            : 'Falla',
    message: roster.message,
  });

  for (const finding of checkEnvironment(configEnvFromProcess(), {
    publicFileExists: (path) => existsSync(join(process.cwd(), 'public', path)),
  })) {
    rows.push({
      key: `config-${finding.id}`,
      scope: 'Configuración',
      tone: CONFIG_TONE[finding.level],
      label: CONFIG_LABEL[finding.level],
      message: finding.message,
    });
  }

  const remote = await remoteHeartbeat();
  const configured = noticesAreConfigured();
  const local = heartbeatReport({
    secret: noticesSecret() !== null,
    core: configured.core,
    mail: configured.mail,
    origin: configured.origin,
  });
  const beat = (scope: string, findings: readonly HeartbeatFinding[]) => {
    findings.forEach((finding, index) =>
      rows.push({
        key: `${scope}-${index}`,
        scope,
        tone: BEAT_TONE[finding.level],
        label: BEAT_LABEL[finding.level],
        message: finding.message,
      }),
    );
  };

  if (remote.state === 'ok') {
    beat('Avisos y correo del sitio público', remote.findings);
    // Lo que este portal mandó por su cuenta (enlaces de activación): solo el correo.
    beat('Correo de este portal', mailFindings(local.snapshot));
  } else if (remote.state === 'unavailable') {
    rows.push({
      key: 'remote',
      scope: 'Avisos y correo del sitio público',
      tone: BEAT_TONE[remote.level],
      label: BEAT_LABEL[remote.level],
      message: remote.reason,
    });
    beat('Correo de este portal', mailFindings(local.snapshot));
  } else {
    // No se sabe a qué sitio preguntar (o no es seguro mandarle el secreto): se
    // dice por qué. NO se muestran los hallazgos locales de «sin corrida»: este
    // proceso es el portal, no el que corre la tarea, y marcaría una falla falsa.
    rows.push({
      key: 'remote',
      scope: 'Avisos a clientes',
      tone: 'warn',
      label: 'Revisar',
      message: remote.reason,
    });
    beat('Correo de este portal', mailFindings(local.snapshot));
  }

  return (
    <Panel
      title="Cuentas, correo y avisos"
      subtitle="Lo que falla en silencio: operadores, variables a medias, la última corrida de la tarea de avisos y el último rechazo de Resend. Sin valores de variables ni datos de clientes."
    >
      <div className="admin-scroll" tabIndex={0} role="region" aria-label="Tabla desplazable">
        <table className="admin-table" data-stack>
          <thead>
            <tr>
              <th scope="col">Qué</th>
              <th scope="col">Estado</th>
              <th scope="col">Detalle</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key}>
                <td data-label="Qué">{row.scope}</td>
                <td data-label="Estado">
                  <StateBadge tone={row.tone} label={row.label} />
                </td>
                <td data-label="Detalle" className="wrap">
                  {row.message}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
