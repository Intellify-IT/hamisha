'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorld, loadHamisha, ACCESS, MIME } = require('./gas-mock');

const ME = 'owner@gmail.com';
const OLD = 'agent@work.com';
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 13, 18, 0, 0);

/** A small tree: root (mine) > Client (mine) > 01 Plans (theirs) > files. */
function setupWorld(extra = {}) {
  const w = createWorld({ me: ME, now: NOW });
  const root = w.make('folder', { id: 'root', name: 'Root' });
  const client = w.make('folder', { id: 'client', name: 'Client', parents: ['root'] });
  const plans = w.make('folder', { id: 'plans', name: '01 Plans', owner: OLD, parents: ['client'] });
  w.make('file', { id: 'old-doc', name: 'Plan doc', owner: OLD, mime: MIME.GOOGLE_DOCS, parents: ['client'],
    updated: NOW - 5 * DAY, access: ACCESS.ANYONE_WITH_LINK, perm: 'EDIT', editors: [OLD, 'client@x.com'] });
  w.make('file', { id: 'fresh', name: 'Fresh sheet', owner: OLD, mime: MIME.GOOGLE_SHEETS, parents: ['client'], updated: NOW - 3600e3 });
  w.make('file', { id: 'in-plans', name: 'Brief', owner: OLD, mime: MIME.GOOGLE_DOCS, parents: ['plans'], updated: NOW - 9 * DAY });
  w.make('file', { id: 'mine-in-plans', name: 'My notes', owner: ME, parents: ['plans'] });
  w.make('file', { id: 'skip-me', name: 'Owners form', owner: OLD, mime: MIME.GOOGLE_DOCS, parents: ['client'], updated: NOW - 9 * DAY });
  w.make('file', { id: 'short', name: 'Shortcut', owner: OLD, mime: MIME.SHORTCUT, parents: ['client'], updated: NOW - 9 * DAY });
  const settings = Object.assign({ oldOwner: OLD, rootId: 'root', skipIds: ['skip-me'], parkingName: 'Parking' }, extra);
  const api = loadHamisha(w, settings);
  api.now(() => w.state.now);
  return { w, api, root, client, plans };
}

const rows = (w) => [...w.state.sheets.values()][0] || [];
const actions = (w, a) => rows(w).filter((r) => r[0] === a);
const childrenNamed = (w, parent, name) => [...w.items.values()].filter((x) => x.parents.includes(parent) && x.name === name);

test('copies an idle file the old owner owns, in place, and marks the original', () => {
  const { w, api } = setupWorld();
  const res = api.run();
  assert.equal(res.finished, true);
  const copies = childrenNamed(w, 'client', 'Plan doc');
  assert.equal(copies.length, 1, 'one copy with the original name');
  assert.equal(copies[0].owner, ME);
  assert.equal(copies[0].access, ACCESS.ANYONE_WITH_LINK, 'link sharing mirrored');
  assert.equal(copies[0].perm, 'EDIT');
  assert.equal(w.items.get('old-doc').name, '[MOVED] Plan doc');
  assert.match(w.state.docs.get('old-doc'), /has moved/);
  const logged = actions(w, 'copied').find((r) => r[2] === 'Plan doc');
  assert.equal(logged[6], 'client@x.com', 'other people with access are listed for re-sharing');
});

test('leaves files that are still being edited, skipped ids and shortcuts alone', () => {
  const { w, api } = setupWorld();
  api.run();
  assert.equal(w.items.get('fresh').name, 'Fresh sheet');
  assert.equal(w.items.get('skip-me').name, 'Owners form');
  assert.equal(childrenNamed(w, 'client', 'Owners form').length, 1);
  assert.equal(childrenNamed(w, 'client', 'Shortcut').length, 1);
});

test('a folder the old owner owns gets a twin; the original is marked, contents move or copy', () => {
  const { w, api } = setupWorld();
  api.run();
  const twins = childrenNamed(w, 'client', '01 Plans');
  assert.equal(twins.length, 1, 'exactly one folder now carries the plain name');
  assert.equal(twins[0].owner, ME);
  assert.equal(w.items.get('plans').name, '[MOVED] 01 Plans');
  assert.deepEqual(w.items.get('mine-in-plans').parents, [twins[0].id], 'my own file moved into the twin');
  assert.equal(childrenNamed(w, twins[0].id, 'Brief').length, 1, 'their file copied into the twin');
});

test('running again changes nothing that was already handled', () => {
  const { w, api } = setupWorld();
  api.run();
  const count = w.items.size;
  const res = api.run();
  assert.equal(w.items.size, count, 'no new copies or folders');
  assert.equal(res.moved.length, 0);
});

test('a file becomes eligible once it has been idle long enough', () => {
  const { w, api } = setupWorld();
  api.run();
  w.state.now += 2 * DAY;
  api.run();
  assert.equal(w.items.get('fresh').name, '[MOVED] Fresh sheet');
  assert.equal(childrenNamed(w, 'client', 'Fresh sheet').length, 1);
});

test('stops near the time cap, schedules a resume, and the resume finishes without redoing work', () => {
  const { w, api } = setupWorld({ limitMs: 10 });
  // Every clock read advances 4 ms, so the pass times out part-way through.
  let t = NOW;
  api.now(() => (t += 4));
  const first = api.run();
  assert.equal(first.finished, false);
  assert.ok(w.state.triggers.some((x) => x.getHandlerFunction() === 'resume'));
  api.now(() => NOW);                       // plenty of time for the resume
  const second = api.resume();
  assert.equal(second.finished, true);
  assert.ok(!w.state.triggers.some((x) => x.getHandlerFunction() === 'resume'), 'resume trigger cleared');
  assert.equal(childrenNamed(w, 'client', 'Plan doc').length, 1, 'still exactly one copy');
});

test('setup installs one daily trigger and sweeps straight away', () => {
  const { w, api } = setupWorld();
  api.setup();
  api.setup();
  assert.equal(w.state.triggers.filter((x) => x.getHandlerFunction() === 'run').length, 1);
  assert.ok(actions(w, 'pass-done').length >= 1);
});

test('emails a digest only when something moved', () => {
  const { w, api } = setupWorld();
  api.run();
  assert.equal(w.state.mails.length, 1);
  assert.match(w.state.mails[0].subject, /moved/);
  api.run();
  assert.equal(w.state.mails.length, 1, 'no email on a quiet day');
});

test('items outside the root are swept into the parking folder', () => {
  const { w, api } = setupWorld({ extraIds: ['outside'] });
  w.make('file', { id: 'outside', name: 'Stray doc', owner: OLD, mime: MIME.GOOGLE_DOCS, updated: NOW - 9 * DAY });
  api.run();
  const parking = childrenNamed(w, 'root', 'Parking');
  assert.equal(parking.length, 1);
  assert.equal(childrenNamed(w, parking[0].id, 'Stray doc').length, 1, 'the doc is copied, not twinned as a folder');
  assert.equal([...w.items.values()].filter((x) => x.kind === 'folder' && x.name === 'Stray doc').length, 0);
});

test('refuses to run without the required settings', () => {
  const w = createWorld({ me: ME, now: NOW });
  const api = loadHamisha(w, {});
  assert.throws(() => api.run(), /set oldOwner and rootId/);
});

// --- HAMISHA-S03: twins are live folders; no duplicate twins; uploads get marked or a reason ---

const nextNight = (w) => { w.state.now += DAY; }; // each nightly run is a new pass
const twinOf = (w, parent, name) => childrenNamed(w, parent, name).filter((x) => x.kind === 'folder' && x.owner === ME);

test('a file the old owner saves into a twin folder later is copied in place', () => {
  const { w, api } = setupWorld();
  nextNight(w); api.run();
  const twin = twinOf(w, 'client', '01 Plans')[0];
  // After the move, the old account keeps working in the live (twin) folder.
  w.make('file', { id: 'late', name: 'Team update 11 Dec', owner: OLD, mime: MIME.GOOGLE_DOCS, parents: [twin.id],
    updated: w.state.now - 5 * DAY });
  const sub = w.make('folder', { id: 'late-sub', name: '02 Notes', owner: OLD, parents: [twin.id] });
  w.make('file', { id: 'late-deep', name: 'Retro', owner: OLD, mime: MIME.GOOGLE_DOCS, parents: [sub.getId()],
    updated: w.state.now - 5 * DAY });
  nextNight(w); api.run();
  const copies = childrenNamed(w, twin.id, 'Team update 11 Dec');
  assert.equal(copies.length, 1, 'copied into the twin it was saved in');
  assert.equal(copies[0].owner, ME);
  assert.equal(w.items.get('late').name, '[MOVED] Team update 11 Dec');
  const subTwin = twinOf(w, twin.id, '02 Notes');
  assert.equal(subTwin.length, 1, 'an old-owner folder inside a twin gets its own twin');
  assert.equal(childrenNamed(w, subTwin[0].id, 'Retro').length, 1);
  assert.ok(actions(w, 'copied').some((r) => r[2] === 'Team update 11 Dec'), 'logged');
});

test('a twin is filled in the same pass it is created', () => {
  const { w, api } = setupWorld();
  nextNight(w); const res = api.run();
  assert.equal(res.finished, true);
  const twin = twinOf(w, 'client', '01 Plans')[0];
  assert.equal(childrenNamed(w, twin.id, 'Brief').length, 1, 'the old file is copied into the new twin this pass');
});

test('never creates a second twin when the saved twin id cannot be read', () => {
  const { w, api } = setupWorld();
  nextNight(w); api.run();
  const twin = twinOf(w, 'client', '01 Plans')[0];
  w.make('file', { id: 'later', name: 'Growth plan v1.1', owner: OLD, mime: MIME.GOOGLE_DOCS, parents: ['plans'],
    updated: w.state.now - 5 * DAY });
  w.state.failGet.add(twin.id);                       // a transient Drive error on getFolderById
  nextNight(w); api.run();
  assert.equal(twinOf(w, 'client', '01 Plans').length, 1, 'still one twin after a failed lookup');
  w.state.failGet.clear();
  w.state.props.delete('d:plans');                   // the saved mapping is lost altogether
  nextNight(w); api.run();
  assert.equal(twinOf(w, 'client', '01 Plans').length, 1, 'still one twin without the saved mapping');
  assert.equal(childrenNamed(w, twin.id, 'Growth plan v1.1').length, 1, 'the new file went into the existing twin');
});

test('a trashed twin is replaced, not reused', () => {
  const { w, api } = setupWorld();
  nextNight(w); api.run();
  const twin = twinOf(w, 'client', '01 Plans')[0];
  w.items.get(twin.id).trashed = true;
  w.make('file', { id: 'later2', name: 'Faith group list', owner: OLD, mime: MIME.GOOGLE_SHEETS, parents: ['plans'],
    updated: w.state.now - 5 * DAY });
  nextNight(w); api.run();
  const live = twinOf(w, 'client', '01 Plans').filter((x) => !x.trashed);
  assert.equal(live.length, 1);
  assert.equal(childrenNamed(w, live[0].id, 'Faith group list').length, 1, 'nothing copied into the trash');
});

test('an uploaded file original gets the [MOVED] mark', () => {
  const { w, api } = setupWorld();
  w.make('file', { id: 'logo', name: 'logo.png', owner: OLD, mime: MIME.PNG, parents: ['client'], size: 42,
    updated: NOW - 9 * DAY });
  nextNight(w); api.run();
  assert.equal(w.items.get('logo').name, '[MOVED] logo.png');
  assert.equal(childrenNamed(w, 'client', 'logo.png').length, 1);
});

test('an upload that cannot be renamed logs why once, and is marked on a later run', () => {
  const { w, api } = setupWorld();
  w.make('file', { id: 'kit', name: 'brand-kit.svg', owner: OLD, mime: MIME.PNG, parents: ['client'], size: 7,
    updated: NOW - 9 * DAY, nameLocked: true });
  nextNight(w); api.run();
  const failed = actions(w, 'mark-failed').filter((r) => r[2] === 'brand-kit.svg');
  assert.equal(failed.length, 1, 'one logged reason');
  assert.match(failed[0][7], /Access denied/);
  nextNight(w); api.run();
  assert.equal(actions(w, 'mark-failed').filter((r) => r[2] === 'brand-kit.svg').length, 1, 'not logged again each night');
  assert.equal(childrenNamed(w, 'client', 'brand-kit.svg').filter((x) => x.owner === ME).length, 1, 'still one copy');
  w.items.get('kit').nameLocked = false;             // access fixed
  nextNight(w); api.run();
  assert.equal(w.items.get('kit').name, '[MOVED] brand-kit.svg', 'retried and marked');
  assert.ok(actions(w, 'marked').some((r) => r[2] === '[MOVED] brand-kit.svg'), 'late mark logged');
  assert.equal(childrenNamed(w, 'client', 'brand-kit.svg').filter((x) => x.owner === ME).length, 1, 'still one copy');
});

test('a twin whose owner cannot be checked is not duplicated; the folder waits for the next run', () => {
  const { w, api } = setupWorld();
  api.run();
  const twin = twinOf(w, 'client', '01 Plans')[0];
  w.make('file', { id: 'later3', name: 'UAT 5 Dec', owner: OLD, mime: MIME.GOOGLE_DOCS, parents: ['plans'],
    updated: w.state.now - 5 * DAY });
  w.state.failGet.add(twin.id);
  w.items.get(twin.id).ownerFails = true;              // the same Drive outage hits the name lookup too
  nextNight(w); const res = api.run();
  assert.equal(res.finished, true, 'the rest of the tree is still swept');
  assert.equal([...w.items.values()].filter((x) => x.kind === 'folder' && x.name === '01 Plans' && x.parents.includes('client')).length, 1,
    'no second twin');
  assert.ok(actions(w, 'twin-deferred').length >= 1, 'the skip is logged');
  w.state.failGet.clear();
  w.items.get(twin.id).ownerFails = false;
  nextNight(w); api.run();
  assert.equal(childrenNamed(w, twin.id, 'UAT 5 Dec').length, 1, 'moved on the next run');
});

test('a late mark is not applied when the original was edited after it was copied', () => {
  const { w, api } = setupWorld();
  w.make('file', { id: 'kit2', name: 'palette.png', owner: OLD, mime: MIME.PNG, parents: ['client'], size: 9,
    updated: NOW - 9 * DAY, nameLocked: true });
  api.run();
  nextNight(w);
  w.items.get('kit2').updated = w.state.now;          // the old account edited it after the copy was made
  w.items.get('kit2').nameLocked = false;
  nextNight(w); nextNight(w); api.run();
  assert.equal(w.items.get('kit2').name, 'palette.png', 'not pointed away from newer content');
  assert.ok(actions(w, 'mark-failed').some((r) => r[2] === 'palette.png' && /edited after/.test(r[7])));
});

// --- HAMISHA-S04: find old-owner items by Drive search; a pass fits the quota; resumes continue ---

/** Run tonight's pass the way the triggers would: run(), then resume() while one is scheduled. */
function night(w, api, cap = 20) {
  let res = api.run();
  let execs = 1;
  while (!res.finished && execs < cap && w.state.triggers.some((t) => t.getHandlerFunction() === 'resume')) {
    res = api.resume();
    execs++;
  }
  return { res, execs };
}
const fileSearches = (w) => w.state.searches.filter((s) => !s.folders && s.start === 0);

test('2,000 owned files and 5 old-owner files in twins: one pass, within the budget', () => {
  const { w, api } = setupWorld();
  nextNight(w); api.run();                                  // first night: the twin of 01 Plans exists
  const twin = twinOf(w, 'client', '01 Plans')[0];
  const web = w.make('folder', { id: 'web', name: 'Websites', parents: ['client'] });
  for (let i = 0; i < 2000; i++) w.make('file', { name: 'photo-' + i + '.jpg', parents: [web.getId()], size: 1 });
  for (let i = 0; i < 3; i++) w.make('file', { name: 'Update ' + i, owner: OLD, mime: MIME.GOOGLE_DOCS, parents: [twin.id], updated: w.state.now - 5 * DAY });
  for (let i = 0; i < 2; i++) w.make('file', { name: 'Hero ' + i + '.png', owner: OLD, parents: [web.getId()], updated: w.state.now - 5 * DAY });
  w.state.cost = 50;                                        // every Drive call takes 50 ms
  nextNight(w);
  const { res, execs } = night(w, api);
  assert.equal(res.finished, true, 'pass-done');
  assert.ok(execs <= 6, 'within the default budget of 6 executions, took ' + execs);
  for (let i = 0; i < 3; i++) assert.equal(childrenNamed(w, twin.id, 'Update ' + i).filter((x) => x.owner === ME).length, 1);
  for (let i = 0; i < 2; i++) assert.equal(childrenNamed(w, 'web', 'Hero ' + i + '.png').filter((x) => x.owner === ME).length, 1);
  assert.equal(twinOf(w, 'client', '01 Plans').length, 1, 'no duplicate twin');
});

test('a resumed pass continues the Drive search from its token, never restarts it', () => {
  const { w, api } = setupWorld();
  const old = w.make('folder', { id: 'old2', name: '02 Reports', owner: OLD, parents: ['client'] });
  for (let i = 0; i < 40; i++) {
    w.make('file', { id: 'r' + i, name: 'Report ' + i, owner: OLD, mime: MIME.GOOGLE_DOCS, parents: [i % 2 ? old.getId() : 'client'],
      updated: NOW - 9 * DAY });
  }
  w.state.cost = 1000;                                      // slow Drive: one execution can't do it all
  nextNight(w);
  const { res, execs } = night(w, api);
  assert.equal(res.finished, true);
  assert.ok(execs > 1, 'the pass spanned several executions');
  assert.equal(fileSearches(w).length, 1, 'the file search started once this pass');
  assert.ok(w.state.continued >= 1, 'resumes continued from the saved token');
  const twins = twinOf(w, 'client', '02 Reports');
  assert.equal(twins.length, 1, 'no duplicate twins across resumes');
  for (let i = 0; i < 40; i++) {
    const where = i % 2 ? twins[0].id : 'client';
    assert.equal(childrenNamed(w, where, 'Report ' + i).filter((x) => x.owner === ME).length, 1, 'Report ' + i + ' copied once');
  }
});

test('stops for the day after the execution budget, logs pass-paused, and the next night continues', () => {
  const { w, api } = setupWorld({ maxRunsPerDay: 2 });
  for (let i = 0; i < 60; i++) {
    w.make('file', { id: 'p' + i, name: 'Paper ' + i, owner: OLD, mime: MIME.GOOGLE_DOCS, parents: ['client'], updated: NOW - 9 * DAY });
  }
  w.state.cost = 1000;
  nextNight(w);
  const first = night(w, api);
  assert.equal(first.res.finished, false);
  assert.equal(first.execs, 2, 'stopped at the budget');
  assert.equal(actions(w, 'pass-paused').length, 1);
  assert.ok(!w.state.triggers.some((t) => t.getHandlerFunction() === 'resume'), 'no resume after the budget');
  const pass = w.state.props.get('pass');
  let nights = 1;
  let res = first.res;
  while (!res.finished && nights < 10) { nextNight(w); res = night(w, api).res; nights++; }
  assert.equal(res.finished, true);
  assert.equal(w.state.props.get('pass'), pass, 'the paused pass was continued, not restarted');
  assert.equal(fileSearches(w).length, 1, 'one search start for the whole pass');
  for (let i = 0; i < 60; i++) assert.equal(childrenNamed(w, 'client', 'Paper ' + i).filter((x) => x.owner === ME).length, 1);
});

test('old-owner files outside the root and the extra ids are left alone', () => {
  const { w, api } = setupWorld();
  w.make('folder', { id: 'elsewhere', name: 'OCA', owner: OLD });
  w.make('file', { id: 'oca-doc', name: 'Board pack', owner: OLD, mime: MIME.GOOGLE_DOCS, parents: ['elsewhere'], updated: NOW - 9 * DAY });
  w.make('file', { id: 'loose', name: 'Loose', owner: OLD, mime: MIME.GOOGLE_DOCS, updated: NOW - 9 * DAY });
  nextNight(w); api.run();
  assert.equal(w.items.get('oca-doc').name, 'Board pack');
  assert.equal(w.items.get('loose').name, 'Loose');
  assert.equal([...w.items.values()].filter((x) => x.name === 'Board pack' || x.name === 'Loose').length, 2, 'no copies');
});

test('a pass left by v1.2 (no leg) is replaced by a new pass, so its folder keys are not trusted', () => {
  const { w, api } = setupWorld();
  w.state.props.set('pass', '123');
  w.state.props.set('done:plans', '123');                   // v1.2 finished this folder in its pass
  nextNight(w); const res = api.run();
  assert.equal(res.finished, true);
  assert.notEqual(w.state.props.get('pass'), '123');
  const twin = twinOf(w, 'client', '01 Plans')[0];
  assert.deepEqual(w.items.get('mine-in-plans').parents, [twin.id], 'my file in the old folder still moved');
});

// --- W3 notes on #6 ---

test('one file that cannot be copied is logged once and does not stop the pass', () => {
  const { w, api } = setupWorld();
  w.make('file', { id: 'locked', name: 'View-only deck', owner: OLD, parents: ['client'], updated: NOW - 9 * DAY, copyFails: true });
  w.make('file', { id: 'after', name: 'Later doc', owner: OLD, mime: MIME.GOOGLE_DOCS, parents: ['client'], updated: NOW - 9 * DAY });
  nextNight(w); const res = api.run();
  assert.equal(res.finished, true, 'pass-done despite the bad file');
  assert.equal(childrenNamed(w, 'client', 'Later doc').filter((x) => x.owner === ME).length, 1);
  const errs = () => actions(w, 'item-error').filter((r) => r[2] === 'View-only deck');
  assert.equal(errs().length, 1);
  assert.match(errs()[0][7], /copying is disabled/);
  nextNight(w); api.run();
  assert.equal(errs().length, 1, 'not logged again each night');
});

test('a saved search token that Drive no longer accepts restarts that search and the pass still finishes', () => {
  const { w, api } = setupWorld();
  nextNight(w); api.run();
  w.state.props.set('passDone', '');                          // a pass in progress...
  w.state.props.delete('phase:files');                        // ...still in its files search...
  w.state.props.set('tok:files', 'expired');                  // ...whose token has expired
  nextNight(w); const res = api.run();
  assert.equal(res.finished, true);
  assert.equal(actions(w, 'search-restarted').length, 1);
});

test('a pass pauses for the day after maxMinutesPerDay', () => {
  const { w, api } = setupWorld({ maxMinutesPerDay: 6 });
  for (let i = 0; i < 60; i++) {
    w.make('file', { name: 'Memo ' + i, owner: OLD, mime: MIME.GOOGLE_DOCS, parents: ['client'], updated: NOW - 9 * DAY });
  }
  w.state.cost = 1000;
  nextNight(w);
  const { res, execs } = night(w, api);
  assert.equal(res.finished, false);
  assert.equal(execs, 2, 'about 5 minutes each; the second passes 6 minutes');
  assert.equal(actions(w, 'pass-paused').length, 1);
});

test('old-owner files inside an old folder are left to the files search, not handled twice', () => {
  const { w, api } = setupWorld();
  nextNight(w); api.run();
  assert.equal(actions(w, 'copied').filter((r) => r[2] === 'Brief').length, 1);
  assert.equal(childrenNamed(w, twinOf(w, 'client', '01 Plans')[0].id, 'Brief').length, 1);
});

test('a twin created mid-pass is swept for old-owner files saved into it', () => {
  const { w, api } = setupWorld();
  const reports = w.make('folder', { id: 'rep', name: '03 Reports', owner: OLD, parents: ['client'] });
  w.make('file', { id: 'q1', name: 'Q1', owner: OLD, mime: MIME.GOOGLE_DOCS, parents: [reports.getId()], updated: NOW - 9 * DAY });
  nextNight(w); api.run();
  const twin = twinOf(w, 'client', '03 Reports')[0];
  w.make('file', { id: 'q2', name: 'Q2', owner: OLD, mime: MIME.GOOGLE_DOCS, parents: [twin.id], updated: w.state.now - 5 * DAY });
  nextNight(w); api.run();
  assert.equal(childrenNamed(w, twin.id, 'Q2').filter((x) => x.owner === ME).length, 1);
  assert.equal(twinOf(w, 'client', '03 Reports').length, 1);
});

// --- W3 fix-check notes on #6 ---

test('Drive quota exhaustion stops the execution instead of skipping every item and claiming pass-done', () => {
  const { w, api } = setupWorld();
  w.make('file', { id: 'q', name: 'Quota doc', owner: OLD, parents: ['client'], updated: NOW - 9 * DAY,
    trashedFails: 'Service invoked too many times for one day: driveapp.' });
  nextNight(w);
  assert.throws(() => api.run(), /too many times/);
  assert.equal(actions(w, 'pass-done').length, 0);
  assert.equal(actions(w, 'item-error').length, 0);
  w.items.get('q').trashedFails = null;                 // the quota resets
  nextNight(w); api.run();
  assert.equal(childrenNamed(w, 'client', 'Quota doc').filter((x) => x.owner === ME).length, 1);
  assert.equal(actions(w, 'copied').filter((r) => r[2] === 'Quota doc').length, 1, 'the copy is logged for clean-up');
});

test('a quota error while listing who has access still logs the copy and marks the original', () => {
  const { w, api } = setupWorld();
  w.make('file', { id: 'q2', name: 'Quota deck', owner: OLD, parents: ['client'], updated: NOW - 9 * DAY,
    editorsFail: 'Service invoked too many times for one day: driveapp.' });
  nextNight(w); api.run();
  w.items.get('q2').editorsFail = null;
  nextNight(w); api.run();
  assert.equal(childrenNamed(w, 'client', 'Quota deck').filter((x) => x.owner === ME).length, 1, 'one copy');
  assert.equal(actions(w, 'copied').filter((r) => r[2] === 'Quota deck').length, 1, 'copied row for clean-up');
  assert.equal(w.items.get('q2').name, '[MOVED] Quota deck');
});

test('a failure after the copy is made never leads to a second copy', () => {
  const { w, api } = setupWorld();
  w.make('file', { id: 'half', name: 'Half done', owner: OLD, parents: ['client'], updated: NOW - 9 * DAY,
    editorsFail: 'Access denied: permissions' });
  nextNight(w); api.run();
  w.items.get('half').editorsFail = null;
  nextNight(w); api.run();
  nextNight(w); api.run();
  assert.equal(childrenNamed(w, 'client', 'Half done').filter((x) => x.owner === ME).length, 1, 'one copy only');
});

test('an extra id that fails is logged as item-error and the pass still ends', () => {
  const { w, api } = setupWorld({ extraIds: ['stuck'] });
  w.make('file', { id: 'stuck', name: 'Stuck', owner: OLD, updated: NOW - 9 * DAY, copyFails: true });
  nextNight(w); const res = api.run();
  assert.equal(res.finished, true);
  assert.equal(actions(w, 'item-error').filter((r) => r[2] === 'stuck').length, 1, 'logged by its id');
});

test('an error key is cleared once the item succeeds, so a later failure is logged again', () => {
  const { w, api } = setupWorld();
  w.make('file', { id: 'locked2', name: 'Locked', owner: OLD, parents: ['client'], updated: NOW - 9 * DAY, copyFails: true });
  nextNight(w); api.run();
  assert.ok(w.state.props.has('e:locked2'));
  w.items.get('locked2').copyFails = false;
  nextNight(w); api.run();
  assert.ok(!w.state.props.has('e:locked2'), 'cleared on success');
  assert.equal(childrenNamed(w, 'client', 'Locked').filter((x) => x.owner === ME).length, 1);
});
