// The step scripts, run against a stand-in for the Invarn CLI (an `npx` placed first on PATH).
// Run: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPlan } from '../scripts/read-plan.mjs';

const scripts = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const TOKEN = 'inv_test_token_never_printed';

/**
 * Runs `script` with a stand-in `npx`: each call is logged (its arguments, one per line, then `--`), it prints
 * `answers[i].out` and exits `answers[i].code` (the last answer repeats).
 */
function run(script, { env = {}, answers = [{ out: '', code: 0 }] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'invarn-replay-test-'));
  const bin = join(dir, 'bin');
  spawnSync('mkdir', ['-p', bin]);
  answers.forEach((a, i) => {
    writeFileSync(join(dir, `out.${i}`), a.out);
    writeFileSync(join(dir, `code.${i}`), String(a.code));
  });
  writeFileSync(join(bin, 'npx'), `#!/usr/bin/env bash
n=$(cat "${dir}/calls" 2>/dev/null || echo 0)
echo $((n + 1)) > "${dir}/calls"
i=$n; [ -e "${dir}/out.$i" ] || i=${answers.length - 1}
{ printf '%s\\n' "$@"; echo '--'; echo "GITHUB_OUTPUT=$GITHUB_OUTPUT"; echo "INVARN_TOKEN=$INVARN_TOKEN"; echo '=='; } >> "${dir}/args"
cat "${dir}/out.$i"
exit "$(cat "${dir}/code.$i")"
`);
  chmodSync(join(bin, 'npx'), 0o755);
  const output = join(dir, 'github_output');
  writeFileSync(output, '');
  const r = spawnSync('bash', [join(scripts, script)], {
    encoding: 'utf8',
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: dir,
      GRADLE_USER_HOME: join(dir, 'gradle'),
      RUNNER_TEMP: join(dir, 'runner'),
      GITHUB_OUTPUT: output,
      INVARN_TOKEN: TOKEN,
      INVARN_PROJECT: 'acme/login',
      INVARN_CLI_VERSION: '1.2.3',
      ...env,
    },
  });
  const calls = existsSync(join(dir, 'args')) ? readFileSync(join(dir, 'args'), 'utf8').split('==\n').filter(Boolean).map((c) => c.split('\n')) : [];
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, outputs: readFileSync(output, 'utf8'), calls, dir };
}

const planJson = (o) => JSON.stringify(o, null, 2);
const flows = (...fs) => planJson({ replay: true, pull_request: 12, base: 'main', head: 'feat', groups: [], flows: fs, check_posted: false });

// --- replay.sh: the exit codes

for (const [cli, step, result] of [[0, 0, 'passed'], [1, 1, 'failed'], [2, 0, 'neutral']]) {
  test(`replay: CLI exit ${cli} -> step exit ${step}, result ${result}`, () => {
    const r = run('replay.sh', { env: { INVARN_APK: '/tmp/app-capture.apk' }, answers: [{ out: 'a line\n', code: cli }] });
    assert.equal(r.code, step);
    assert.match(r.outputs, new RegExp(`^result=${result}$`, 'm'));
    assert.deepEqual(r.calls[0].slice(0, 9), ['-y', '@invarn/cli@1.2.3', 'capture', 'replay', '--pull-request', '--project', 'acme/login', '--app', '/tmp/app-capture.apk']);
    assert.ok(r.calls[0].includes(`INVARN_TOKEN=${TOKEN}`), 'the token reaches the CLI through its env');
    assert.ok(!r.stdout.includes(TOKEN) && !r.stderr.includes(TOKEN), 'the token is never printed');
  });
}

test('replay: any other CLI exit fails the step with that code', () => {
  const r = run('replay.sh', { env: { INVARN_APK: '/tmp/a.apk' }, answers: [{ out: '', code: 127 }] });
  assert.equal(r.code, 127);
});

// --- plan.sh

test('plan: no token (a fork) -> replay=false, green, the CLI never runs', () => {
  const r = run('plan.sh', { env: { INVARN_TOKEN: '' } });
  assert.equal(r.code, 0);
  assert.match(r.outputs, /^replay=false$/m);
  assert.equal(r.calls.length, 0);
  assert.match(r.stdout, /No Invarn token/);
});

test('plan: a project that is not owner/name fails the step', () => {
  const r = run('plan.sh', { env: { INVARN_PROJECT: 'login' } });
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 0);
});

test('plan: flows to replay -> replay=true; the CLI does not write the job outputs itself', () => {
  const r = run('plan.sh', { answers: [{ out: flows({ name: 'login', group: 'main gate', suite: 'main gate · Smoke', platform: 'android' }), code: 0 }] });
  assert.equal(r.code, 0);
  assert.equal(r.outputs, 'replay=true\n');
  assert.deepEqual(r.calls[0].slice(0, 9), ['-y', '@invarn/cli@1.2.3', 'capture', 'replay', '--pull-request', '--plan-only', '--project', 'acme/login', '--json']);
  assert.ok(r.calls[0].includes('GITHUB_OUTPUT='), 'the CLI gets no output file');
  assert.match(r.stdout, /pull request #12: 1 flow to replay \(main gate · Smoke: 1\)/);
  assert.ok(!r.stdout.includes(TOKEN));
});

test('plan: nothing to replay -> replay=false, green', () => {
  const r = run('plan.sh', { answers: [{ out: planJson({ replay: false, pull_request: 12, reason: 'nothing_to_replay', detail: 'no suite runs on pull requests into main', check_posted: true }), code: 0 }] });
  assert.equal(r.code, 0);
  assert.equal(r.outputs, 'replay=false\n');
  assert.match(r.stdout, /pull request #12: no suite runs on pull requests into main/);
  assert.match(r.stdout, /"Invarn replay" check: Nothing to replay on this pull request \(neutral\)/);
});

test('plan: refused (exit 2, an unknown project) -> the step fails with the reason', () => {
  const r = run('plan.sh', { answers: [{ out: planJson({ status: 'refused', reason: 'project_unknown', detail: 'no project acme/login' }), code: 2 }] });
  assert.equal(r.code, 1);
  assert.equal(r.outputs, 'replay=false\n');
  assert.match(r.stdout, /::error title=Invarn replay::Invarn refused to plan a replay for this pull request: project_unknown: no project acme\/login/);
});

test('plan: a token Invarn refuses -> the step fails, the token never printed', () => {
  const r = run('plan.sh', { answers: [{ out: planJson({ status: 'refused', reason: 'unauthorized', detail: 'the token is not valid' }), code: 2 }] });
  assert.equal(r.code, 1);
  assert.match(r.stdout, /unauthorized: the token is not valid/);
  assert.ok(!r.stdout.includes(TOKEN) && !r.stderr.includes(TOKEN));
});

test('plan: an answer that cannot be read -> the step fails', () => {
  const r = run('plan.sh', { answers: [{ out: 'not json\n', code: 0 }] });
  assert.equal(r.code, 1);
  assert.equal(r.outputs, 'replay=false\n');
  assert.match(r.stdout, /::error title=Invarn replay::Invarn's answer could not be read/);
});

test('plan: a CLI crash (exit 1) fails the step', () => {
  const r = run('plan.sh', { answers: [{ out: '', code: 1 }] });
  assert.equal(r.code, 1);
  assert.equal(r.outputs, '');
});

test('plan: only iOS flows -> replay=false, one plain line, Invarn asked again for iOS', () => {
  const r = run('plan.sh', {
    answers: [
      { out: flows({ name: 'a', group: 'Picked', suite: 'Picked', platform: 'ios' }, { name: 'b', group: 'Picked', suite: 'Picked', platform: 'ios' }), code: 0 },
      { out: 'pull request #12: pull request replays are for Android flows\n', code: 0 },
    ],
  });
  assert.equal(r.code, 0);
  assert.equal(r.outputs, 'replay=false\n');
  assert.match(r.stdout, /its 2 flows were recorded on iOS\. This action replays Android apps only, so nothing ran\./);
  assert.equal(r.calls.length, 2);
  assert.ok(r.calls[1].includes('--platform') && r.calls[1].includes('ios'));
  assert.ok(!r.calls[1].includes('--json'));
});

// --- build.sh

test('build: built -> the apk output, the given module/variant/dir passed on', () => {
  const r = run('build.sh', { env: { INVARN_MODULE: ':app', INVARN_VARIANT: 'demoDebug', INVARN_DIR: '' }, answers: [{ out: 'passed: :app demoDebug built for capture\n', code: 0 }] });
  assert.equal(r.code, 0);
  assert.match(r.outputs, /^apk=.*\/runner\/invarn-replay\/app\/app-capture\.apk$/m);
  const args = r.calls[0];
  assert.deepEqual(args.slice(0, 5), ['-y', '@invarn/cli@1.2.3', 'capture', 'build', '--project']);
  assert.ok(args.includes('--module') && args.includes(':app'));
  assert.ok(args.includes('--variant') && args.includes('demoDebug'));
  assert.ok(!args.includes('--dir'), 'an empty input is not passed');
  assert.match(readFileSync(join(r.dir, 'gradle', 'gradle.properties'), 'utf8'), /-Xmx4g/);
});

test('build: a gradle.properties already in the Gradle home is kept', () => {
  const dir = mkdtempSync(join(tmpdir(), 'invarn-gradle-'));
  writeFileSync(join(dir, 'gradle.properties'), 'mine=1\n');
  const r = run('build.sh', { env: { GRADLE_USER_HOME: dir }, answers: [{ out: '', code: 0 }] });
  assert.equal(r.code, 0);
  assert.equal(readFileSync(join(dir, 'gradle.properties'), 'utf8'), 'mine=1\n');
});

test('build: the app\'s build failed (exit 1) -> the step fails, no apk', () => {
  const r = run('build.sh', { answers: [{ out: 'failed: gradle\n', code: 1 }] });
  assert.equal(r.code, 1);
  assert.doesNotMatch(r.outputs, /apk=/);
});

test('build: refused (exit 2, a variant that cannot be captured) -> the step fails with the reason, no apk', () => {
  const r = run('build.sh', { answers: [{ out: 'refused: not_debuggable: release can be published to a store\n', code: 2 }] });
  assert.equal(r.code, 2);
  assert.doesNotMatch(r.outputs, /apk=/);
  assert.match(r.stdout, /::error title=Invarn replay::The app was not built for capture: not_debuggable: release can be published to a store/);
});

test('build: refused as an iOS project (exit 2, platform) -> green, one plain line, no apk', () => {
  const r = run('build.sh', { answers: [{ out: 'refused: platform: this is an iOS project\n', code: 2 }] });
  assert.equal(r.code, 0);
  assert.doesNotMatch(r.outputs, /apk=/);
  assert.match(r.stdout, /This is an iOS project\. This action replays Android apps only, so nothing ran\./);
});

// --- emulator-download.sh: the download runs in the background while the app builds; the boot step waits for it

/** A stand-in Android SDK whose sdkmanager logs its arguments, sleeps `sleep` seconds, prints `out` and exits `code`. */
function sdk({ sleep = 0, out = '', code = 0 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'invarn-replay-sdk-'));
  const bin = join(dir, 'sdk', 'cmdline-tools', 'latest', 'bin');
  spawnSync('mkdir', ['-p', bin]);
  writeFileSync(join(dir, 'out'), out);
  writeFileSync(join(bin, 'sdkmanager'), `#!/usr/bin/env bash
printf '%s\\n' "$@" > "${dir}/args"
echo "SDKMANAGER_OPTS=$SDKMANAGER_OPTS" >> "${dir}/args"
sleep ${sleep}
cat "${dir}/out"
exit ${code}
`);
  chmodSync(join(bin, 'sdkmanager'), 0o755);
  const env = { PATH: process.env.PATH, HOME: dir, ANDROID_HOME: join(dir, 'sdk'), RUNNER_TEMP: join(dir, 'runner') };
  const step = (arg, more = {}) => {
    const t = Date.now();
    const r = spawnSync('bash', [join(scripts, 'emulator-download.sh'), arg], { encoding: 'utf8', env: { ...env, ...more } });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr, ms: Date.now() - t };
  };
  const args = () => (existsSync(join(dir, 'args')) ? readFileSync(join(dir, 'args'), 'utf8').split('\n') : null);
  return { dir, step, args, work: join(dir, 'runner', 'invarn-replay') };
}

test('emulator download: start returns at once; wait blocks until the download is done, then the boot goes on', () => {
  const s = sdk({ sleep: 2, out: '[=======================================] 100% Unzipping...\n' });
  const started = s.step('start');
  assert.equal(started.code, 0);
  assert.ok(started.ms < 1500, `start returned after ${started.ms} ms`);
  assert.match(started.stdout, /Downloading the Android emulator in the background/);
  assert.ok(!existsSync(join(s.work, 'emulator-download.status')), 'still downloading');
  const waited = s.step('wait');
  assert.equal(waited.code, 0, waited.stdout);
  assert.ok(waited.ms >= 1000, `wait returned after ${waited.ms} ms, before the download finished`);
  assert.match(waited.stdout, /Waiting for the Android emulator download to finish/);
  assert.match(waited.stdout, /The Android emulator is downloaded\./);
  assert.equal(readFileSync(join(s.work, 'emulator-download.status'), 'utf8'), '0\n');
  assert.deepEqual(s.args().slice(0, 5), ['--install', 'system-images;android-34;google_apis;x86_64', 'emulator', 'platform-tools', 'SDKMANAGER_OPTS=-Xmx512m']);
});

test('emulator download: already done -> wait returns at once', () => {
  const s = sdk();
  s.step('start');
  for (let i = 0; i < 50 && !existsSync(join(s.work, 'emulator-download.status')); i++) spawnSync('sleep', ['0.1']);
  const waited = s.step('wait');
  assert.equal(waited.code, 0);
  assert.ok(!/Waiting for/.test(waited.stdout));
  assert.match(waited.stdout, /The Android emulator is downloaded\./);
});

test('emulator download: a failed download fails the boot step with the download\'s own reason', () => {
  const s = sdk({ sleep: 1, out: 'Loading package information...\nError: Failed to find package \'system-images;android-34;google_apis;x86_64\'\n', code: 1 });
  assert.equal(s.step('start').code, 0);
  const waited = s.step('wait');
  assert.equal(waited.code, 1);
  assert.match(waited.stdout, /::error title=Invarn replay::The Android emulator could not be downloaded: Error: Failed to find package 'system-images;android-34;google_apis;x86_64' \(sdkmanager exit code 1\)/);
  assert.match(waited.stdout, /The download's last lines:\nLoading package information/);
});

test('emulator download: no line starting with Error -> the last warning is the reason', () => {
  const s = sdk({ out: 'Warning: Failed to download package emulator\nInstall Failed\n', code: 1 });
  const waited = s.step('wait');
  assert.equal(waited.code, 1);
  assert.match(waited.stdout, /could not be downloaded: Warning: Failed to download package emulator \(sdkmanager exit code 1\)/);
});

test('emulator download: never started -> wait downloads it there', () => {
  const s = sdk();
  const waited = s.step('wait');
  assert.equal(waited.code, 0);
  assert.match(waited.stdout, /^Downloading the Android emulator\.$/m);
  assert.equal(s.args()[0], '--install');
});

test('emulator download: the download died without an exit code -> the boot step fails and says so', () => {
  const s = sdk();
  spawnSync('mkdir', ['-p', s.work]);
  const gone = spawnSync('bash', ['-c', 'echo $$'], { encoding: 'utf8' }).stdout.trim();
  writeFileSync(join(s.work, 'emulator-download.pid'), `${gone}\n`);
  const waited = s.step('wait');
  assert.equal(waited.code, 1);
  assert.match(waited.stdout, /could not be downloaded: the download stopped without an exit code/);
  assert.equal(s.args(), null);
});

test('emulator download: no Android SDK -> start does nothing and stays green (the boot step says why)', () => {
  const s = sdk();
  const started = s.step('start', { ANDROID_HOME: join(s.dir, 'none') });
  assert.equal(started.code, 0);
  assert.equal(started.stdout, '');
  assert.ok(!existsSync(join(s.work, 'emulator-download.pid')));
});

// --- readPlan, the pure part

test('readPlan: a line before the JSON is read past', () => {
  const out = readPlan(`npm notice\n${flows({ name: 'a', group: 'g' })}`, 0);
  assert.equal(out.replay, true);
});

test('readPlan: no JSON at all -> no replay, the step fails', () => {
  const out = readPlan('', 0);
  assert.equal(out.replay, false);
  assert.equal(out.fail, true);
  assert.match(out.lines[0], /could not be read/);
});

test('readPlan: iOS and Android flows -> replay, the iOS ones said to be skipped', () => {
  const out = readPlan(flows({ name: 'a', suite: 'S', platform: 'android' }, { name: 'b', suite: 'S', platform: 'ios' }), 0);
  assert.equal(out.replay, true);
  assert.equal(out.ios, false);
  assert.match(out.lines[0], /1 flow to replay \(S: 1\)/);
  assert.match(out.lines[1], /1 flow recorded on iOS will be skipped/);
});

test('readPlan: only skipped flows -> no replay', () => {
  const out = readPlan(planJson({ replay: false, pull_request: 3, flows: [{ name: 'a', skip: { reason: 'not_on_branch' } }] }), 0);
  assert.equal(out.replay, false);
  assert.match(out.lines[0], /pull request #3: nothing to replay/);
});
