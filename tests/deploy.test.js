/**
 * bin/deploy and bin/build-single.mjs (#9): a deploy keeps the live settings, builds what runs
 * live, pushes only a change and reads it back. clasp is a stub that copies files.
 * Author: Vincent Wachira <vwachira@opencapital.com>
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const SETTINGS = "/** Live settings. */\nconst SETTINGS = {\n  oldOwner: 'a@b.example',\n  rootId: 'R1',\n  cleanup: false,  // SAFETY\n};";
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.hooksPath=/dev/null', ...a], { cwd });

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hamisha-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(path.join(repo, 'bin'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'src'), path.join(repo, 'src'), { recursive: true, filter: (f) => !f.endsWith('/Settings.js') });
  for (const f of ['bin/deploy', 'bin/build-single.mjs', 'package.json']) fs.copyFileSync(path.join(ROOT, f), path.join(repo, f));
  git(repo, 'init', '-q'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'x');
  const live = {};
  for (const [name, files] of Object.entries({
    cleanup: { 'Code.js': `// Hamisha v0\n${SETTINGS}\n\nold code\n` },
    sweep: { 'Settings.js': `${SETTINGS}\n`, 'Main.js': 'old\n' },
  })) {
    live[name] = path.join(dir, `live-${name}`);
    fs.mkdirSync(live[name]);
    fs.writeFileSync(path.join(live[name], 'appsscript.json'), '{}');
    for (const [f, body] of Object.entries(files)) fs.writeFileSync(path.join(live[name], f), body);
    fs.writeFileSync(path.join(repo, `.clasp.${name}.json`), JSON.stringify({ scriptId: live[name], rootDir: 'src' }));
  }
  const stub = path.join(dir, 'stub'); fs.mkdirSync(stub);
  const log = path.join(dir, 'clasp.log');
  fs.writeFileSync(path.join(stub, 'clasp'), `#!/bin/bash
id=$(node -p 'JSON.parse(require("fs").readFileSync(".clasp.json")).scriptId'); echo "$1 $3 $(basename "$id")" >> "${log}"
[ -z "$STUB_FAIL" ] || [ "$1 $(basename "$id")" != "$STUB_FAIL" ] || { [ "$1" = pull ] && exit 1; cp ./* "$id"/; echo '// lost' >> "$id/Main.js"; exit 0; }
if [ "$1" = pull ]; then cp "$id"/* .; else rm -f "$id"/*; cp ./* "$id"/; fi
`, { mode: 0o755 });
  const run = (...args) => runWith({}, ...args);
  const runWith = (env, ...args) => spawnSync('bash', ['bin/deploy', ...args], {
    cwd: repo, encoding: 'utf8',
    env: { ...process.env, CLEANUP_USER: '', SWEEP_USER: '', PATH: `${stub}:${process.env.PATH}`, HAMISHA_CHECK: 'true', HAMISHA_BACKUPS: path.join(dir, 'keep'), ...env },
  });
  const pushes = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '').split('\n').filter((l) => l.startsWith('push'));
  return { dir, repo, live, run, runWith, pushes };
}

test('a deploy keeps both live settings, reads back, and the next one pushes nothing', (t) => {
  const s = setup(t);
  const r = s.run();
  assert.equal(r.status, 0, r.stderr);
  const code = fs.readFileSync(path.join(s.live.cleanup, 'Code.js'), 'utf8');
  assert.ok(code.includes(SETTINGS), 'the clean-up settings are unchanged');
  assert.ok(!code.includes('old code'));
  assert.ok(code.includes('const DEFAULTS'));
  assert.equal(fs.readFileSync(path.join(s.live.cleanup, 'appsscript.json'), 'utf8'), '{}', 'the live permissions stay');
  assert.equal(fs.readFileSync(path.join(s.live.sweep, 'Settings.js'), 'utf8'), `${SETTINGS}\n`);
  assert.ok(fs.existsSync(path.join(s.live.sweep, 'Cleanup.js')));
  assert.ok(!fs.existsSync(path.join(s.live.sweep, 'Settings.example.js')));
  assert.deepEqual(s.pushes(), ['push old-owner live-cleanup', 'push new-owner live-sweep']);
  assert.equal(fs.readdirSync(path.join(s.dir, 'keep')).length, 2, 'the old live copies are kept');
  git(s.repo, 'commit', '-qm', 'docs only', '--allow-empty'); // a new commit, the same code
  const again = s.run();
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /cleanup: live already matches/);
  assert.equal(s.pushes().length, 2);
});

test('--dry-run says what would change and pushes nothing', (t) => {
  const s = setup(t);
  const r = s.run('--dry-run', 'cleanup');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /cleanup: would change/);
  assert.deepEqual(s.pushes(), []);
});

test('a live copy without its settings stops the deploy before any push', (t) => {
  const s = setup(t);
  fs.writeFileSync(path.join(s.live.cleanup, 'Code.js'), 'no settings here\n');
  const r = s.run();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /expected one SETTINGS block/);
  assert.deepEqual(s.pushes(), []);
});

test('uncommitted source is refused', (t) => {
  const s = setup(t);
  fs.appendFileSync(path.join(s.repo, 'src', 'Main.js'), '// x\n');
  const r = s.run();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /commit first/);
  assert.deepEqual(s.pushes(), []);
});

test('a sweep without its settings stops both pushes, not only its own', (t) => {
  const s = setup(t);
  fs.writeFileSync(path.join(s.live.sweep, 'Settings.js'), '// empty\n');
  const r = s.run();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /sweep has no live settings/);
  assert.deepEqual(s.pushes(), []);
});

test('a live project that cannot be read stops both pushes and names the login', (t) => {
  const s = setup(t);
  const r = s.runWith({ STUB_FAIL: 'pull live-sweep' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /live sweep project as clasp login 'new-owner'/);
  assert.deepEqual(s.pushes(), []);
});

test('a push that does not read back the same fails and points at the kept copy', (t) => {
  const s = setup(t);
  const r = s.runWith({ STUB_FAIL: 'push live-sweep' }, 'sweep');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /does not match after the push/);
  assert.equal(fs.statSync(path.join(s.dir, 'keep')).mode & 0o077, 0, 'only the owner can read the kept copy');
});

test('a new source file must be given its place in the single-file build', (t) => {
  const s = setup(t);
  fs.writeFileSync(path.join(s.repo, 'src', 'Extra.js'), '// x\n');
  git(s.repo, 'add', '-A'); git(s.repo, 'commit', '-qm', 'extra');
  const r = s.run();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /add Extra to ORDER/);
  assert.deepEqual(s.pushes(), []);
});

test('a login with another name is used', (t) => {
  const s = setup(t);
  const r = s.runWith({ CLEANUP_USER: 'default' }, 'cleanup');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(s.pushes(), ['push default live-cleanup']);
});
