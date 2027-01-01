'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorld, loadHamisha, MIME } = require('./gas-mock');

const ME = 'owner@gmail.com';
const OLD = 'agent@work.com';
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 13, 18, 0, 0);

/**
 * Sweep as the new owner, then switch to the old owner for clean-up.
 * Tree: root (mine) > Client (mine) > [doc, sheet, png] (theirs) and 01 Plans (theirs) > brief (theirs).
 */
function sweptWorld(cleanupSettings = {}) {
  const w = createWorld({ me: ME, now: NOW });
  w.make('folder', { id: 'root', name: 'Root' });
  w.make('folder', { id: 'client', name: 'Client', parents: ['root'] });
  w.make('folder', { id: 'plans', name: '01 Plans', owner: OLD, parents: ['client'] });
  w.make('file', { id: 'doc', name: 'Plan', owner: OLD, mime: MIME.GOOGLE_DOCS, parents: ['client'], updated: NOW - 5 * DAY });
  w.state.texts.set('doc', 'Day 1: Mara\nDay 2: Naivasha');
  w.make('file', { id: 'sheet', name: 'Budget', owner: OLD, mime: MIME.GOOGLE_SHEETS, parents: ['client'], updated: NOW - 5 * DAY,
    tabs: [[['Item', 'KES'], ['Fuel', 5000]]] });
  w.make('file', { id: 'png', name: 'Logo.png', owner: OLD, parents: ['client'], updated: NOW - 5 * DAY, size: 1234 });
  w.make('file', { id: 'brief', name: 'Brief', owner: OLD, mime: MIME.GOOGLE_DOCS, parents: ['plans'], updated: NOW - 5 * DAY });
  w.make('file', { id: 'skipme', name: 'Owners form', owner: OLD, mime: MIME.GOOGLE_DOCS, parents: ['client'], updated: NOW - 5 * DAY });

  const base = { oldOwner: OLD, rootId: 'root', skipIds: ['skipme'] };
  const sweeper = loadHamisha(w, base);
  sweeper.now(() => w.state.now);
  sweeper.run();
  const logId = w.state.props.get('log');

  // The clean-up project belongs to the old owner and has its own (empty) properties.
  w.state.me = OLD;
  w.state.props = new Map();
  w.state.triggers = [];
  const cleaner = loadHamisha(w, Object.assign({}, base, { logId }, cleanupSettings));
  cleaner.now(() => w.state.now);
  return { w, cleaner, sweeper, logId };
}

const log = (w, logId) => w.state.sheets.get(logId);
const statusOf = (w, logId, oldId) => {
  const row = log(w, logId).find((r) => String(r[3]).includes('/' + oldId + '/'));
  return row ? row[9] : undefined;
};

test('the old owner runs clean-up, not a sweep', () => {
  const { w, cleaner } = sweptWorld();
  const before = w.items.size;
  cleaner.run();
  assert.equal(w.items.size, before, 'clean-up never creates copies');
});

test('waits for the grace period before trashing anything', () => {
  const { w, cleaner, logId } = sweptWorld();
  const res = cleaner.run();
  assert.equal(res.trashed.length, 0);
  assert.equal(w.items.get('doc').trashed, false);
  assert.equal(statusOf(w, logId, 'doc'), 'waiting (grace period)');
});

test('after grace, trashes verified originals of every kind and records it', () => {
  const { w, cleaner, logId } = sweptWorld();
  w.state.now += 4 * DAY;
  const res = cleaner.run();
  for (const id of ['doc', 'sheet', 'png', 'brief']) {
    assert.equal(w.items.get(id).trashed, true, id + ' trashed');
    assert.equal(statusOf(w, logId, id), 'trashed');
  }
  assert.equal(res.trashed.length, 5, 'four files plus the emptied folder');
  assert.equal(w.state.mails.filter((m) => /clean-up/.test(m.subject)).length, 1);
});

test('an emptied [MOVED] folder is trashed once its files are gone', () => {
  const { w, cleaner, logId } = sweptWorld();
  w.state.now += 4 * DAY;
  cleaner.run();
  assert.equal(w.items.get('plans').trashed, true);
  assert.equal(statusOf(w, logId, 'plans'), 'trashed');
});

test('keeps a folder that still holds live files', () => {
  const { w, cleaner, logId } = sweptWorld();
  w.make('file', { id: 'late', name: 'Late file', owner: OLD, parents: ['plans'], updated: NOW + 3 * DAY });
  w.state.now += 4 * DAY;
  cleaner.run();
  assert.equal(w.items.get('plans').trashed, false);
  assert.equal(statusOf(w, logId, 'plans'), 'kept: folder not empty yet');
});

test('keeps an original that was edited after it was copied', () => {
  const { w, cleaner, logId } = sweptWorld();
  w.items.get('doc').updated = NOW + 1 * DAY;
  w.state.now += 4 * DAY;
  cleaner.run();
  assert.equal(w.items.get('doc').trashed, false);
  assert.equal(statusOf(w, logId, 'doc'), 'kept: original edited after it was copied');
});

test('keeps an original whose copy is missing, trashed or differs', () => {
  const { w, cleaner, logId } = sweptWorld();
  const copyOf = (name) => [...w.items.values()].find((x) => x.name === name && x.owner === ME);
  copyOf('Budget').trashed = true;
  copyOf('Logo.png').size = 999;
  w.state.texts.set(copyOf('Plan').id, 'something else');
  w.state.now += 4 * DAY;
  cleaner.run();
  assert.equal(statusOf(w, logId, 'sheet'), 'kept: copy is in the trash');
  assert.equal(statusOf(w, logId, 'png'), 'kept: file size differs');
  assert.equal(statusOf(w, logId, 'doc'), 'kept: document text differs');
  for (const id of ['sheet', 'png', 'doc']) assert.equal(w.items.get(id).trashed, false);
});

test('keeps a sheet whose copy has different values', () => {
  const { w, cleaner, logId } = sweptWorld();
  const copy = [...w.items.values()].find((x) => x.name === 'Budget' && x.owner === ME);
  copy.tabs[0][1][1] = 6000;
  w.state.now += 4 * DAY;
  cleaner.run();
  assert.equal(statusOf(w, logId, 'sheet'), 'kept: sheet values differ');
});

test('never touches skipped, unmarked or other people\'s files', () => {
  const { w, cleaner, logId } = sweptWorld();
  const row = log(w, logId).find((r) => String(r[3]).includes('/doc/'));
  w.items.get('doc').name = 'Plan';                 // someone removed the mark
  w.state.now += 4 * DAY;
  cleaner.run();
  assert.equal(w.items.get('skipme').trashed, false);
  assert.equal(w.items.get('doc').trashed, false);
  assert.equal(row[9], 'kept: original not marked [MOVED]');
});

test('report-only mode verifies without trashing', () => {
  const { w, cleaner, logId } = sweptWorld({ cleanup: false });
  w.state.now += 4 * DAY;
  cleaner.run();
  assert.equal(w.items.get('doc').trashed, false);
  assert.equal(statusOf(w, logId, 'doc'), 'verified (clean-up off)');
});

test('running clean-up again is a no-op', () => {
  const { w, cleaner } = sweptWorld();
  w.state.now += 4 * DAY;
  cleaner.run();
  const mails = w.state.mails.length;
  const res = cleaner.run();
  assert.equal(res.trashed.length, 0);
  assert.equal(w.state.mails.length, mails, 'no repeat email');
});

test('refuses to clean up without the log id', () => {
  const w = createWorld({ me: OLD, now: NOW });
  w.make('folder', { id: 'root', name: 'Root' });
  const api = loadHamisha(w, { oldOwner: OLD, rootId: 'root' });
  assert.throws(() => api.run(), /set logId/);
});

test('an upload marked on a later run is trashed after grace, even though the rename counts as an edit', () => {
  const w = createWorld({ me: ME, now: NOW });
  w.make('folder', { id: 'root', name: 'Root' });
  w.make('file', { id: 'kit', name: 'brand-kit.svg', owner: OLD, parents: ['root'], updated: NOW - 5 * DAY, size: 77,
    nameLocked: true });
  const base = { oldOwner: OLD, rootId: 'root' };
  const sweeper = loadHamisha(w, base);
  sweeper.now(() => w.state.now);
  sweeper.run();                                       // copied; rename denied
  w.items.get('kit').nameLocked = false;
  w.state.now += DAY;
  sweeper.run();                                       // late mark; Drive bumps the modified time
  assert.equal(w.items.get('kit').name, '[MOVED] brand-kit.svg');
  const logId = w.state.props.get('log');
  w.state.me = OLD;
  w.state.props = new Map();
  const cleaner = loadHamisha(w, Object.assign({}, base, { logId }));
  cleaner.now(() => w.state.now);
  w.state.now += 4 * DAY;
  const res = cleaner.run();
  assert.equal(w.items.get('kit').trashed, true, statusOf(w, logId, 'kit'));
  assert.deepEqual([...res.trashed], ['brand-kit.svg']);
});

test('gate (a): keeps an uploaded file whose copy has the same size but different bytes (md5)', () => {
  const { w, cleaner, logId } = sweptWorld();
  const copy = [...w.items.values()].find((x) => x.name === 'Logo.png' && x.owner === ME);
  copy.bytes = 'tampered-same-size';
  w.state.now += 4 * DAY;
  cleaner.run();
  assert.equal(statusOf(w, logId, 'png'), 'kept: file checksum differs');
  assert.equal(w.items.get('png').trashed, false);
});

test('gate (a): keeps an uploaded file too large to checksum instead of trusting its size', () => {
  const { w, cleaner, logId } = sweptWorld();
  w.items.get('png').size = 60 * 1024 * 1024;
  [...w.items.values()].find((x) => x.name === 'Logo.png' && x.owner === ME).size = 60 * 1024 * 1024;
  w.state.now += 4 * DAY;
  cleaner.run();
  assert.equal(statusOf(w, logId, 'png'), 'kept: too large to checksum');
  assert.equal(w.items.get('png').trashed, false);
});

test('a day never bins more than maxTrashPerDay, also across a resumed or second run', () => {
  const { w, cleaner, logId } = sweptWorld({ maxTrashPerDay: 2 });
  w.state.now += 4 * DAY;
  const binned = () => [...w.items.values()].filter((i) => i.trashed).length;
  assert.equal(cleaner.run().trashed.length, 2);
  assert.equal(cleaner.resume().trashed.length, 0, 'a resumed run shares the same limit');
  assert.equal(cleaner.run().trashed.length, 0, 'so does a second run on that day');
  assert.equal(binned(), 2);
  assert.equal(log(w, logId).filter((r) => r[9] === 'waiting (daily limit)').length, 1, 'the log says why it stopped');
  assert.equal(w.state.triggers.filter((x) => x.getHandlerFunction() === 'resume').length, 0, 'no resume tonight');
  assert.match(w.state.mails.filter((m) => /clean-up/.test(m.subject))[0].body, /Daily limit of 2 reached/);
  w.state.now += DAY;
  cleaner.run();
  assert.equal(binned(), 4, 'the next night goes on');
});

test('midnight, UTC or Nairobi, does not start a new limit in the same night', () => {
  const { w, cleaner } = sweptWorld({ maxTrashPerDay: 1 });
  for (const at of [Date.UTC(2026, 10, 18, 23, 50), Date.UTC(2026, 10, 19, 20, 50)]) { // 02:50 and 23:50 Nairobi
    w.state.now = at;
    assert.equal(cleaner.run().trashed.length, 1);
    w.state.now = at + 20 * 60 * 1000;
    assert.equal(cleaner.resume().trashed.length, 0);
  }
});

test('a run that finds another one busy does nothing', () => {
  const { w, cleaner } = sweptWorld();
  w.state.now += 4 * DAY;
  w.state.locked = true;
  assert.equal(cleaner.run().trashed.length, 0);
  assert.equal(w.items.get('doc').trashed, false);
});

test('an unreadable count stops the run instead of lifting the limit', () => {
  const { w, cleaner } = sweptWorld();
  w.state.now += 4 * DAY;
  w.state.props.set('trashDay', '2027-01-01|x');
  assert.throws(() => cleaner.run(), /trashDay/);
  assert.equal(w.items.get('doc').trashed, false);
});

test('the default limit is under 150 and a bad value stops the run', () => {
  const { w, cleaner } = sweptWorld({ maxTrashPerDay: 'many' });
  w.state.now += 4 * DAY;
  assert.throws(() => cleaner.run(), /maxTrashPerDay/);
  assert.equal(w.items.get('doc').trashed, false);
  const cfg = require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/Config.js'), 'utf8');
  assert.ok(Number(cfg.match(/maxTrashPerDay: (\d+)/)[1]) < 150);
});
