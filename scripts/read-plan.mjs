// Reads the CLI's answer to `invarn capture replay --pull-request --plan-only --json` and decides whether the job
// builds and replays. Usage: node read-plan.mjs <plan.json> <exit code> <decided file>
// Prints plain lines for the job's log and writes `replay=`, `ios=` and `fail=` (true|false) to the decided file.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** The JSON object the CLI printed, also when a line came before it; null when there is none. */
export function parseAnswer(text) {
  for (const i of [0, text.search(/^\{/m)]) {
    if (i < 0) continue;
    try { return JSON.parse(text.slice(i)); } catch { /* the next start */ }
  }
  return null;
}

/**
 * The CLI's plan answer (`text`, its stdout) and exit code as `{ replay, ios, fail?, lines }` (`fail`: the step
 * fails). `lines` are printed as they are; a line that starts with `::` is a GitHub annotation.
 */
export function readPlan(text, code) {
  const plan = parseAnswer(text);
  if (!plan || typeof plan !== 'object') {
    return { replay: false, ios: false, fail: true, lines: [`::error title=Invarn replay::Invarn's answer could not be read (exit code ${code}), so nothing was replayed.`] };
  }
  const named = typeof plan.pull_request === 'number' ? `pull request #${plan.pull_request}` : 'this pull request';
  if (code === 2 || plan.status === 'refused') {
    const why = [plan.reason, plan.detail].filter(Boolean).join(': ') || 'no reason given';
    // a setup mistake (an unknown project, a token Invarn refuses): the job fails with Invarn's reason
    return { replay: false, ios: false, fail: true, lines: [`::error title=Invarn replay::Invarn refused to plan a replay for ${named}: ${why}`] };
  }
  const posted = plan.check_posted === true ? ['"Invarn replay" check: Nothing to replay on this pull request (neutral)'] : [];
  if (plan.replay !== true) {
    return { replay: false, ios: false, lines: [`${named}: ${plan.detail ?? 'nothing to replay'}`, ...posted] };
  }
  const runs = (Array.isArray(plan.flows) ? plan.flows : []).filter((f) => f && !f.skip);
  const android = runs.filter((f) => f.platform !== 'ios');
  if (runs.length && !android.length) {
    return {
      replay: false,
      ios: true,
      lines: [`${named}: its ${plural(runs.length, 'flow was', 'flows were')} recorded on iOS. This action replays Android apps only, so nothing ran.`],
    };
  }
  const by = new Map();
  for (const f of android) {
    const group = f.suite ?? f.group ?? 'flows';
    by.set(group, (by.get(group) ?? 0) + 1);
  }
  const groups = [...by].map(([g, n]) => `${g}: ${n}`).join(', ');
  const ios = runs.length - android.length;
  return {
    replay: true,
    ios: false,
    lines: [
      `${named}: ${plural(android.length, 'flow', 'flows')} to replay (${groups})`,
      ...(ios ? [`${plural(ios, 'flow', 'flows')} recorded on iOS will be skipped: this action replays Android apps only.`] : []),
    ],
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [file, code, decided] = process.argv.slice(2);
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { text = ''; }
  const out = readPlan(text, Number(code));
  for (const line of out.lines) console.log(line);
  writeFileSync(decided, `replay=${out.replay}\nios=${out.ios}\nfail=${out.fail === true}\n`);
}
