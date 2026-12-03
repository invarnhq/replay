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
  assert.equal(r.outputs, 'replay=false\nbuild=false\n');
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
  assert.equal(r.outputs, 'replay=true\nbuild=true\n');
  assert.deepEqual(r.calls[0].slice(0, 9), ['-y', '@invarn/cli@1.2.3', 'capture', 'replay', '--pull-request', '--plan-only', '--project', 'acme/login', '--json']);
  assert.ok(r.calls[0].includes('GITHUB_OUTPUT='), 'the CLI gets no output file');
  assert.match(r.stdout, /pull request #12: 1 flow to replay \(main gate · Smoke: 1\)/);
  assert.ok(!r.stdout.includes(TOKEN));
});

test('plan: nothing to replay -> replay=false, green', () => {
  const r = run('plan.sh', { answers: [{ out: planJson({ replay: false, pull_request: 12, reason: 'nothing_to_replay', detail: 'no suite runs on pull requests into main', check_posted: true }), code: 0 }] });
  assert.equal(r.code, 0);
  assert.equal(r.outputs, 'replay=false\nbuild=false\n');
  assert.match(r.stdout, /pull request #12: no suite runs on pull requests into main/);
  assert.match(r.stdout, /"Invarn replay" check: Nothing to replay on this pull request \(neutral\)/);
});

test('plan: refused (exit 2, an unknown project) -> the step fails with the reason', () => {
  const r = run('plan.sh', { answers: [{ out: planJson({ status: 'refused', reason: 'project_unknown', detail: 'no project acme/login' }), code: 2 }] });
  assert.equal(r.code, 1);
  assert.equal(r.outputs, 'replay=false\nbuild=false\n');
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
  assert.equal(r.outputs, 'replay=false\nbuild=false\n');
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
  assert.equal(r.outputs, 'replay=false\nbuild=false\n');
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

// --- warm runs and the Gradle cache

test('plan: a warm run -> builds only: build=true, replay=false, Invarn is not asked for a plan', () => {
  const r = run('plan.sh', { env: { INVARN_WARM: 'true' } });
  assert.equal(r.code, 0);
  assert.equal(r.outputs, 'replay=false\nbuild=true\n');
  assert.equal(r.calls.length, 0);
  assert.match(r.stdout, /Warm run: the app is built to fill the Gradle cache\. Invarn is not asked for a plan, and nothing is replayed\./);
});

test('plan: a warm run without the token -> nothing is built, green', () => {
  const r = run('plan.sh', { env: { INVARN_WARM: 'true', INVARN_TOKEN: '' } });
  assert.equal(r.code, 0);
  assert.equal(r.outputs, 'replay=false\nbuild=false\n');
  assert.equal(r.calls.length, 0);
});

/** A checkout with Gradle build files; `files` maps a path to its text. */
function checkout(files) {
  const dir = mkdtempSync(join(tmpdir(), 'invarn-replay-checkout-'));
  for (const [path, text] of Object.entries(files)) {
    spawnSync('mkdir', ['-p', dirname(join(dir, path))]);
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

const gradleProject = {
  'settings.gradle.kts': 'include(":app")\n',
  'build.gradle.kts': 'plugins {}\n',
  'app/build.gradle.kts': 'android {}\n',
  'gradle/libs.versions.toml': '[versions]\nagp = "8.5.0"\n',
  'gradle/wrapper/gradle-wrapper.properties': 'distributionUrl=gradle-8.9-bin.zip\n',
};

/** Runs gradle-cache.sh in `cwd`; returns the step's outputs as an object (multi-line ones as their text). */
function cacheStep(cwd, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'invarn-replay-cache-'));
  const output = join(dir, 'github_output');
  writeFileSync(output, '');
  const r = spawnSync('bash', [join(scripts, 'gradle-cache.sh')], {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: '/home/runner', RUNNER_OS: 'Linux', INVARN_CLI_VERSION: '1.2.3', GITHUB_OUTPUT: output, ...env },
  });
  const outputs = {};
  const lines = readFileSync(output, 'utf8').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const many = lines[i].match(/^([\w-]+)<<(\S+)$/);
    if (many) {
      const end = lines.indexOf(many[2], i + 1);
      outputs[many[1]] = lines.slice(i + 1, end).join('\n');
      i = end;
    } else if (lines[i].includes('=')) {
      outputs[lines[i].slice(0, lines[i].indexOf('='))] = lines[i].slice(lines[i].indexOf('=') + 1);
    }
  }
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, outputs };
}

test('gradle cache: key = invarn-gradle-<os>-<cli version>-<hash of the build files>; the fallback stops at the CLI version', () => {
  const r = cacheStep(checkout(gradleProject));
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.outputs.key, /^invarn-gradle-Linux-1\.2\.3-[0-9a-f]{64}$/);
  assert.equal(r.outputs['restore-key'], 'invarn-gradle-Linux-1.2.3-');
  assert.equal(r.outputs.save, 'false');
  assert.match(r.stdout, /from 5 build files/);
});

test('gradle cache: the key changes with a build file, the catalogue, the wrapper and the CLI version, never with build output', () => {
  const key = (files, env) => cacheStep(checkout(files), env).outputs.key;
  const base = key(gradleProject);
  assert.equal(key(gradleProject), base, 'the same files give the same key');
  assert.notEqual(key({ ...gradleProject, 'app/build.gradle.kts': 'android { namespace = "x" }\n' }), base);
  assert.notEqual(key({ ...gradleProject, 'gradle/libs.versions.toml': '[versions]\nagp = "8.6.0"\n' }), base);
  assert.notEqual(key({ ...gradleProject, 'gradle/wrapper/gradle-wrapper.properties': 'distributionUrl=gradle-8.10-bin.zip\n' }), base);
  assert.notEqual(key({ ...gradleProject, 'core/build.gradle': 'apply plugin: "x"\n' }), base, 'a Groovy build file counts too');
  assert.notEqual(key(gradleProject, { INVARN_CLI_VERSION: '1.2.4' }), base);
  assert.ok(key(gradleProject, { INVARN_CLI_VERSION: '1.2.4' }).startsWith('invarn-gradle-Linux-1.2.4-'));
  assert.equal(key({ ...gradleProject, 'app/build/tmp/x.gradle': 'output', '.gradle/8.9/y.gradle.kts': 'state', 'app/src/Main.kt': 'code' }), base);
});

test('gradle cache: the dir input names the build directory', () => {
  const root = checkout(Object.fromEntries(Object.entries(gradleProject).map(([p, t]) => [`android/${p}`, t])));
  const inDir = cacheStep(root, { INVARN_DIR: 'android' });
  assert.equal(inDir.outputs.key, cacheStep(checkout(gradleProject)).outputs.key);
  const missing = cacheStep(root, { INVARN_DIR: 'nope' });
  assert.equal(missing.code, 1);
  assert.match(missing.stdout, /The dir input "nope" is not a folder/);
});

test('gradle cache: the Gradle home folders are cached (GRADLE_USER_HOME when set), never the build root', () => {
  const at = (home) => [
    `${home}/caches/modules-2`,
    `!${home}/caches/modules-2/*.lock`,
    `!${home}/caches/modules-2/gc.properties`,
    `${home}/caches/transforms-*`,
    `${home}/caches/jars-*`,
    `${home}/caches/build-cache-1`,
    `${home}/wrapper/dists`,
  ].join('\n');
  assert.equal(cacheStep(checkout(gradleProject)).outputs.path, at('/home/runner/.gradle'));
  assert.equal(cacheStep(checkout(gradleProject), { GRADLE_USER_HOME: '/opt/gradle' }).outputs.path, at('/opt/gradle'));
  assert.ok(!cacheStep(checkout(gradleProject)).outputs.path.includes('.invarn'));
});

test('gradle cache: a warm run on the default branch saves', () => {
  const r = cacheStep(checkout(gradleProject), { INVARN_WARM: 'true', GITHUB_EVENT_NAME: 'push', GITHUB_REF_NAME: 'main', INVARN_DEFAULT_BRANCH: 'main' });
  assert.equal(r.outputs.save, 'true');
  assert.match(r.stdout, /Warm run on main: the Gradle cache is saved after the build/);
});

test('gradle cache: a warm run on another branch saves and says who sees it', () => {
  const r = cacheStep(checkout(gradleProject), { INVARN_WARM: 'true', GITHUB_EVENT_NAME: 'push', GITHUB_REF_NAME: 'release', INVARN_DEFAULT_BRANCH: 'main' });
  assert.equal(r.outputs.save, 'true');
  assert.match(r.stdout, /::notice title=Invarn replay::Warm run on release, not on the default branch main: the Gradle cache it saves is used only by runs on release and pull requests into it\./);
});

test('gradle cache: a warm run that saves names the CLI version pull requests must match', () => {
  const r = cacheStep(checkout(gradleProject), { INVARN_WARM: 'true', GITHUB_EVENT_NAME: 'push', GITHUB_REF_NAME: 'main', INVARN_DEFAULT_BRANCH: 'main' });
  assert.match(r.stdout, /This Gradle cache is saved for Invarn CLI 1\.2\.3: pull request workflows use it only when they run the same cli-version \(or when both workflows leave cli-version unset\)\./);
  for (const env of [{ GITHUB_EVENT_NAME: 'pull_request' }, { INVARN_WARM: 'true', GITHUB_EVENT_NAME: 'pull_request', GITHUB_REF_NAME: '12/merge' }]) {
    assert.doesNotMatch(cacheStep(checkout(gradleProject), env).stdout, /is saved for Invarn CLI/, 'only a run that saves says it');
  }
});

test('gradle cache miss: a warning names the CLI version, says the app was built from scratch and names the causes', () => {
  const r = spawnSync('bash', [join(scripts, 'gradle-cache-miss.sh')], { encoding: 'utf8', env: { PATH: process.env.PATH, INVARN_CLI_VERSION: '0.9.474' } });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split('\n');
  assert.equal(lines.length, 1, 'one annotation');
  assert.equal(lines[0], "::warning title=Invarn replay: no Gradle cache::No Gradle cache was found for Invarn CLI 0.9.474, so the app was built from scratch, which takes several minutes longer. The cache is saved by a warm run (warm: true) on pushes to the default branch. This happens when: the warm workflow runs a different cli-version, or sets none while this workflow sets one (use the same cli-version in both, or leave it unset in both); no warm run has finished yet with CLI 0.9.474, for example just after a version change or the first set-up (a push to the default branch fixes it); or GitHub removed the cache because it was not used for 7 days.");
  assert.doesNotMatch(lines[0], /build files/, 'changed build files never cause a miss: the fallback restores the last cache of the version');
  assert.doesNotMatch(lines[0], /fake|video|human/i);
});

test('gradle cache miss: no CLI version -> the step fails', () => {
  const r = spawnSync('bash', [join(scripts, 'gradle-cache-miss.sh')], { encoding: 'utf8', env: { PATH: process.env.PATH, INVARN_CLI_VERSION: '' } });
  assert.notEqual(r.status, 0);
});

test('gradle cache: never saved on a pull request, warm or not', () => {
  for (const event of ['pull_request', 'pull_request_target']) {
    const warm = cacheStep(checkout(gradleProject), { INVARN_WARM: 'true', GITHUB_EVENT_NAME: event, GITHUB_REF_NAME: '12/merge', INVARN_DEFAULT_BRANCH: 'main' });
    assert.equal(warm.outputs.save, 'false');
    assert.match(warm.stdout, /A warm run on a pull request does not save the Gradle cache/);
    assert.equal(cacheStep(checkout(gradleProject), { GITHUB_EVENT_NAME: event }).outputs.save, 'false');
  }
});

// --- action.yml: which steps run. The steps' `if:` conditions, evaluated for a run's inputs and step outputs.

const actionYml = readFileSync(join(scripts, '..', 'action.yml'), 'utf8');

/** The composite's steps as { name, id, if }. */
function steps() {
  const body = actionYml.slice(actionYml.indexOf('  steps:\n') + 9);
  return body.split(/\n(?=    - )/).map((block) => {
    const field = (k) => block.match(new RegExp(`^(?:    - |      )${k}: (.+)$`, 'm'))?.[1];
    return { name: field('name') ?? field('uses'), id: field('id'), if: field('if') };
  });
}

/** The names of the steps that run, given the inputs and the outputs each step would set when it runs. */
function ran(inputs, outputs) {
  const ctx = { inputs: { 'gradle-cache': 'false', warm: 'false', ...inputs }, steps: {} };
  const names = [];
  for (const step of steps()) {
    let runs = true;
    if (step.if) {
      const js = step.if
        .replace(/steps\.([\w-]+)\.outputs\.([\w-]+)/g, (_, s, o) => `(ctx.steps[${JSON.stringify(s)}]?.[${JSON.stringify(o)}] ?? '')`)
        .replace(/inputs\.([\w-]+)/g, (_, i) => `ctx.inputs[${JSON.stringify(i)}]`)
        .replace(/([!=])=/g, '$1==');
      runs = new Function('ctx', `return (${js});`)(ctx);
    }
    if (!runs) continue;
    names.push(step.name);
    if (step.id) ctx.steps[step.id] = outputs[step.id] ?? {};
  }
  return names;
}

const replayRun = { plan: { replay: 'true', build: 'true' }, build: { apk: '/tmp/app-capture.apk' }, cache: { key: 'k', 'restore-key': 'p', path: 'x', save: 'false' }, restore: { 'cache-hit': 'true', 'cache-matched-key': 'k' } };
const before = [
  'actions/setup-node@v4',
  'Ask Invarn what this pull request replays',
  'Start downloading the Android emulator',
  'actions/setup-java@v4',
  'Build the app for capture',
  'Boot an Android emulator',
  "Replay the pull request's flows",
];

test('action: the Gradle cache off (the default) -> exactly the steps as before, no cache step', () => {
  assert.deepEqual(ran({}, replayRun), before);
  assert.deepEqual(ran({}, { plan: { replay: 'false', build: 'false' } }), ['actions/setup-node@v4', 'Ask Invarn what this pull request replays']);
});

test('action: gradle-cache on, pull request -> the cache is restored before the build, never saved', () => {
  assert.deepEqual(ran({ 'gradle-cache': 'true' }, replayRun), [
    'actions/setup-node@v4',
    'Ask Invarn what this pull request replays',
    'Start downloading the Android emulator',
    'actions/setup-java@v4',
    'Work out the Gradle cache',
    'Restore the Gradle cache',
    'Build the app for capture',
    'Boot an Android emulator',
    "Replay the pull request's flows",
  ]);
  assert.deepEqual(ran({ 'gradle-cache': 'true' }, { plan: { replay: 'false', build: 'false' } }), ['actions/setup-node@v4', 'Ask Invarn what this pull request replays'], 'nothing to replay: no cache work');
});

test('action: gradle-cache on, pull request, nothing restored -> after the build, a step says no Gradle cache was found', () => {
  const miss = { ...replayRun, restore: { 'cache-hit': '', 'cache-matched-key': '' } };
  assert.deepEqual(ran({ 'gradle-cache': 'true' }, miss), [
    'actions/setup-node@v4',
    'Ask Invarn what this pull request replays',
    'Start downloading the Android emulator',
    'actions/setup-java@v4',
    'Work out the Gradle cache',
    'Restore the Gradle cache',
    'Build the app for capture',
    'Say that no Gradle cache was found',
    'Boot an Android emulator',
    "Replay the pull request's flows",
  ]);
  assert.ok(ran({ 'gradle-cache': 'true' }, { ...miss, restore: { 'cache-hit': 'false' } }).includes('Say that no Gradle cache was found'), 'cache-hit false and no matched key is a miss too');
  const said = (inputs, outputs) => ran(inputs, outputs).includes('Say that no Gradle cache was found');
  assert.ok(!said({ 'gradle-cache': 'true' }, replayRun), 'an exact hit says nothing');
  assert.ok(!said({ 'gradle-cache': 'true' }, { ...replayRun, restore: { 'cache-hit': 'false', 'cache-matched-key': 'p-older' } }), 'a cache of the same CLI version for older build files says nothing');
  assert.ok(!said({ 'gradle-cache': 'true' }, { ...miss, build: {} }), 'nothing built: nothing said');
  assert.ok(!said({}, miss), 'the cache off: nothing said');
  assert.ok(!said({ warm: 'true' }, { ...miss, plan: { replay: 'false', build: 'true' }, cache: { ...miss.cache, save: 'true' } }), 'a warm run saves the cache, it does not warn of a miss');
});

test('action: the no-cache step runs the script with the workflow\'s cli-version', () => {
  const block = actionYml.split(/\n(?=    - )/).find((b) => b.includes('name: Say that no Gradle cache was found'));
  assert.match(block, /INVARN_CLI_VERSION: \$\{\{ inputs\.cli-version \}\}/);
  assert.match(block, /scripts\/gradle-cache-miss\.sh/);
  assert.ok(existsSync(join(scripts, 'gradle-cache-miss.sh')));
});

test('action: warm -> restore, build, save; no emulator, no replay', () => {
  const warm = { plan: { replay: 'false', build: 'true' }, build: { apk: '/tmp/app-capture.apk' }, cache: { key: 'k', 'restore-key': 'p', path: 'x', save: 'true' }, restore: { 'cache-hit': 'false' } };
  assert.deepEqual(ran({ warm: 'true' }, warm), [
    'actions/setup-node@v4',
    'Ask Invarn what this pull request replays',
    'actions/setup-java@v4',
    'Work out the Gradle cache',
    'Restore the Gradle cache',
    'Build the app for capture',
    'Save the Gradle cache',
  ]);
  const hit = { ...warm, restore: { 'cache-hit': 'true' } };
  assert.ok(ran({ warm: 'true' }, hit).includes('The Gradle cache is already saved'));
  assert.ok(!ran({ warm: 'true' }, hit).includes('Save the Gradle cache'));
  const onPr = { ...warm, cache: { ...warm.cache, save: 'false' } };
  assert.ok(!ran({ warm: 'true' }, onPr).some((n) => /Save|already saved/.test(n)), 'a warm run on a pull request saves nothing');
  const notBuilt = { ...warm, build: {} };
  assert.ok(!ran({ warm: 'true' }, notBuilt).includes('Save the Gradle cache'), 'nothing built: nothing saved');
});

test('action: the cache steps use explicit restore and save, not a post-job save', () => {
  assert.match(actionYml, /uses: actions\/cache\/restore@v\d+/);
  assert.match(actionYml, /uses: actions\/cache\/save@v\d+/);
  assert.doesNotMatch(actionYml, /uses: actions\/cache@/);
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
