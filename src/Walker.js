/**
 * Hamisha — tree walk and per-item handling.
 * Author: Vincent Wachira <vwachira@opencapital.com>
 */

/**
 * Run one Drive search for the old owner's folders or files, continuing from the saved token.
 * The token is taken before each item, so an item cut off by the time cap is redone, never lost,
 * and a resume carries on where the last execution stopped instead of starting the search again.
 */
function searchPhase_(ctx, name, visit) {
  const doneKey = 'phase:' + name;
  if (ctx.props.getProperty(doneKey) === ctx.pass) return;
  const tokKey = 'tok:' + name;
  const folders = name === 'folders';
  const saved = ctx.props.getProperty(tokKey);
  let it = null;
  if (saved) {
    try { it = folders ? DriveApp.continueFolderIterator(saved) : DriveApp.continueFileIterator(saved); } catch (e) {
      log_(ctx, ['search-restarted', '', name, '', '', '', '', 'saved search token not accepted: ' + e.message]);
    }
  }
  if (!it) {
    const q = "'" + ctx.c.oldOwner.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "' in owners and trashed = false";
    it = folders ? DriveApp.searchFolders(q) : DriveApp.searchFiles(q + " and mimeType != '" + MimeType.FOLDER + "'");
  }
  let tok = saved;
  let n = 0;
  try {
    for (;;) {
      tick_(ctx);
      tok = it.getContinuationToken();
      if (!it.hasNext()) break;
      visitSafely_(ctx, it.next(), visit);
      if (++n % 25 === 0) ctx.props.setProperty(tokKey, tok);
    }
  } catch (e) {
    if (tok) ctx.props.setProperty(tokKey, tok);
    throw e;
  }
  ctx.props.setProperty(doneKey, ctx.pass);
  ctx.props.deleteProperty(tokKey);
}

/** Drive-wide failures (daily quota, outage): stop the execution, never skip items over them. */
const FATAL = /too many times|quota|rate limit|service unavailable|server error|temporarily/i;

/**
 * One item. A failure on the item itself (e.g. a file the new owner may not copy) is logged once
 * per reason and skipped, so it cannot hold the pass back; the time cap and Drive-wide failures
 * still stop the execution. The error key is cleared when the item later succeeds.
 */
function visitSafely_(ctx, item, visit) {
  let id = typeof item === 'string' ? item : '';
  if (!id) { try { id = item.getId(); } catch (e) { /* logged below if the visit fails too */ } }
  const key = 'e:' + id;
  try { visit(ctx, item); } catch (e) {
    if (e.message === TIME_UP || FATAL.test(e.message)) throw e;
    let name = id, url = '';
    if (typeof item !== 'string') { try { name = item.getName(); url = item.getUrl(); } catch (e2) { /* log what we can */ } }
    if (ctx.props.getProperty(key) === e.message) return;
    ctx.props.setProperty(key, e.message);
    log_(ctx, ['item-error', '', name, url, '', '', '', e.message]);
    return;
  }
  if (ctx.props.getProperty(key) !== null) ctx.props.deleteProperty(key);
}

/**
 * An old-owner folder in scope: make sure its twin exists, then move the new owner's own files into
 * it. The old owner's files inside are left to the files search, so a big folder is not relisted.
 */
function visitFolder_(ctx, folder) {
  const doneKey = 'done:' + folder.getId();
  if (ctx.props.getProperty(doneKey) === ctx.pass) return;
  const t = targetOf_(ctx, folder, 0);
  if (!t) return;                            // out of scope, or its twin deferred: no done-key, retried
  if (t.f.getId() !== folder.getId()) {
    const files = folder.getFiles();
    while (files.hasNext()) {
      const f = files.next();
      if (!isOld_(ctx, f)) handleFile_(ctx, f, t.f, t.path);
    }
  }
  ctx.props.setProperty(doneKey, ctx.pass);
}

/** An old-owner file: copy it into its folder's target, if that folder is in scope. */
function visitFile_(ctx, f) {
  if (f.getName().indexOf(ctx.c.prefix) === 0) return;     // an original already replaced
  const parents = f.getParents();
  let t = null;
  while (!t && parents.hasNext()) t = targetOf_(ctx, parents.next(), 0);
  if (t) handleFile_(ctx, f, t.f, t.path);
}

/**
 * Where items inside `folder` belong: {f: folder, path}, or null when `folder` is outside the root
 * and the extra ids. The new owner's folders are their own target; an old-owner folder's target is
 * its twin (created if needed). Decisions are cached per nightly run (the leg) in memory and props.
 */
function targetOf_(ctx, folder, depth) {
  const id = folder.getId();
  if (Object.prototype.hasOwnProperty.call(ctx.memo, id)) return ctx.memo[id];
  const key = 'r:' + id;
  let t = cachedTarget_(ctx, ctx.props.getProperty(key));
  if (t === undefined) {
    t = computeTarget_(ctx, folder, depth);
    // A deferred twin is not cached, so a later execution tries again; out of scope is cached short.
    if (t !== DEFERRED) {
      try { ctx.props.setProperty(key, ctx.leg + '|' + (t ? t.f.getId() + '|' + t.path : '-')); } catch (e) { /* cache only */ }
    } else t = null;
  }
  ctx.memo[id] = t;
  return t;
}

/** A cached decision from this leg: a target, null (out of scope), or undefined (not cached / stale). */
function cachedTarget_(ctx, v) {
  if (!v || v.indexOf(ctx.leg + '|') !== 0) return undefined;
  const rest = v.slice(ctx.leg.length + 1);
  if (rest === '-') return null;
  const cut = rest.indexOf('|');
  try { return { f: DriveApp.getFolderById(rest.slice(0, cut)), path: rest.slice(cut + 1) }; } catch (e) { return undefined; }
}

const DEFERRED = { deferred: true };

function computeTarget_(ctx, folder, depth) {
  if (depth > 100) return null;                               // a parent loop; never expected
  const id = folder.getId();
  if (id === ctx.c.rootId) return { f: folder, path: folder.getName() };
  let up = null;
  if (ctx.c.extraIds.indexOf(id) >= 0) {
    const parking = parking_(ctx, ctx.root);
    up = { f: parking, path: parking.getName() };
  } else {
    const parents = folder.getParents();
    while (!up && parents.hasNext()) up = targetOf_(ctx, parents.next(), depth + 1);
    if (!up) return null;
  }
  if (!isOld_(ctx, folder)) return { f: folder, path: up.path + '/' + folder.getName() };
  let twin;
  try { twin = twin_(ctx, folder, up.f); } catch (e) {
    if (e.message !== TWIN_UNSURE) throw e;
    log_(ctx, ['twin-deferred', up.path, folder.getName(), folder.getUrl(), '', '', '', 'could not check the existing twin; retry next run']);
    return DEFERRED;                       // never guess: a wrong guess is a duplicate folder
  }
  return { f: twin, path: up.path + '/' + twin.getName() };
}

function handleFile_(ctx, f, target, path) {
  tick_(ctx);
  const id = f.getId();
  if (ctx.c.skipIds.indexOf(id) >= 0) return;
  const copied = ctx.props.getProperty('f:' + id);
  if (copied) return remark_(ctx, f, copied, path);
  if (f.isTrashed() || f.getMimeType() === MimeType.SHORTCUT) return;

  if (!isOld_(ctx, f)) {                       // already ours: just make sure it sits in the target
    if (!inFolder_(f, target)) {
      f.moveTo(target);
      log_(ctx, ['moved', path, f.getName(), f.getUrl(), id, f.getUrl(), '', '']);
    }
    return;
  }
  if (f.getName().indexOf(ctx.c.prefix) === 0) return;          // an original already replaced
  if (idleDays_(f) < ctx.c.idleDays) return;                    // still being worked on

  const copy = f.makeCopy(f.getName(), target);
  ctx.props.setProperty('f:' + id, copy.getId());   // first, so a later failure can never cause a second copy
  const link = mirrorLinkSharing_(f, copy);
  let others;
  try {
    others = f.getEditors().concat(f.getViewers())
      .map((u) => u.getEmail())
      .filter((e) => e && e !== ctx.c.oldOwner && e !== ctx.me);
  } catch (e) {
    if (FATAL.test(e.message)) throw e;                 // f: is saved, so the resume marks it, never recopies
    others = ['check: ' + e.message];                   // the copy exists: log it whatever happens
  }
  markOriginal_(ctx, f, copy, path);
  ctx.moved.push(f.getName());
  log_(ctx, ['copied', path, copy.getName(), f.getUrl(), copy.getId(), copy.getUrl(), others.join(' '), link]);
}

function mirrorLinkSharing_(f, copy) {
  try {
    const access = f.getSharingAccess();
    if (access === DriveApp.Access.ANYONE_WITH_LINK || access === DriveApp.Access.ANYONE) {
      const perm = f.getSharingPermission();
      copy.setSharing(access, perm);
      return access + '/' + perm;
    }
    return '';
  } catch (e) { return 'check: ' + e.message; }
}

/** Old links stay useful: for Docs, point to the new copy; for every file, rename the original. */
function markOriginal_(ctx, f, copy, path) {
  if (f.getMimeType() === MimeType.GOOGLE_DOCS) {
    try {
      const p = DocumentApp.openById(f.getId()).getBody()
        .insertParagraph(0, 'This document has moved. Current version: ' + copy.getUrl());
      p.setLinkUrl(copy.getUrl()).setBold(true);
    } catch (e) { markFailed_(ctx, f, path, 'banner: ' + e.message); }
  }
  rename_(ctx, f, path);
}

/** Add the mark; on failure log why (once per distinct reason) and return false. */
function rename_(ctx, f, path) {
  const name = f.getName();
  try {
    f.setName(ctx.c.prefix + name);
  } catch (e) {
    markFailed_(ctx, f, path, 'rename: ' + e.message);
    return false;
  }
  ctx.props.deleteProperty('m:' + f.getId());
  return true;
}

/** An original copied in an earlier run but never marked (e.g. rename was denied): try again. */
function remark_(ctx, f, copyId, path) {
  const name = f.getName();
  if (name.indexOf(ctx.c.prefix) === 0 || f.isTrashed() || !isOld_(ctx, f)) return;
  let made;
  try { made = DriveApp.getFileById(copyId).getDateCreated().getTime(); } catch (e) {
    return markFailed_(ctx, f, path, 'copy not found; not marked');
  }
  if (f.getLastUpdated().getTime() > made + ctx.c.editMarginMs) {
    return markFailed_(ctx, f, path, 'edited after it was copied; not marked');   // it holds newer content
  }
  if (rename_(ctx, f, path)) {
    log_(ctx, ['marked', path, ctx.c.prefix + name, f.getUrl(), copyId, '', '', 'marked on a later run']);
  }
}

function markFailed_(ctx, item, path, reason) {
  const key = 'm:' + item.getId();
  if (ctx.props.getProperty(key) === reason) return; // already logged; no new row every night
  ctx.props.setProperty(key, reason);
  log_(ctx, ['mark-failed', path || '', item.getName(), item.getUrl(), '', '', '', reason]);
}

function markFolder_(ctx, folder) {
  try {
    if (folder.getName().indexOf(ctx.c.prefix) !== 0) folder.setName(ctx.c.prefix + folder.getName());
    ctx.props.deleteProperty('m:' + folder.getId());
  } catch (e) { markFailed_(ctx, folder, '', 'rename: ' + e.message); }
}

/**
 * The new owner's folder that stands in for `folder` under `target`. Exactly one per name:
 * the saved twin if it is still live, else an existing same-name folder the new owner owns
 * (a failed or lost lookup must never create a second), else a new folder.
 */
function twin_(ctx, folder, target) {
  const key = 'd:' + folder.getId();
  const name = folder.getName().replace(ctx.c.prefix, '');
  const saved = ctx.props.getProperty(key);
  let t = savedTwin_(ctx, saved) || findTwin_(ctx, target, name);
  if (t) {
    if (t.getId() !== saved) {
      ctx.props.setProperty(key, t.getId());
      ctx.props.setProperty('twin:' + t.getId(), '1');
      log_(ctx, ['folder', '', t.getName(), folder.getUrl(), t.getId(), t.getUrl(), '', 'reused existing twin']);
    }
    markFolder_(ctx, folder);
    return t;
  }
  t = target.createFolder(name);
  ctx.props.setProperty(key, t.getId());
  ctx.props.setProperty('twin:' + t.getId(), '1');
  markFolder_(ctx, folder);
  log_(ctx, ['folder', '', t.getName(), folder.getUrl(), t.getId(), t.getUrl(), '', '']);
  return t;
}

/** The saved twin, or null when it is missing, unreadable, trashed or not ours. */
function savedTwin_(ctx, id) {
  if (!id) return null;
  try {
    const t = DriveApp.getFolderById(id);
    return (!t.isTrashed() && t.getOwner().getEmail() === ctx.me) ? t : null;
  } catch (e) { return null; }
}

/** A live folder named `name` in `target` that the new owner owns; Hamisha's own twins first. */
function findTwin_(ctx, target, name) {
  const it = target.getFoldersByName(name);
  let found = null;
  let unsure = false;
  while (it.hasNext()) {
    const f = it.next();
    if (f.isTrashed()) continue;
    try { if (f.getOwner().getEmail() !== ctx.me) continue; } catch (e) { unsure = true; continue; }
    if (ctx.props.getProperty('twin:' + f.getId())) return f;
    if (!found) found = f;
  }
  if (!found && unsure) throw new Error(TWIN_UNSURE);  // a same-name folder may be ours; don't create another
  return found;
}

function parking_(ctx, root) {
  const have = ctx.props.getProperty('parking');
  if (have) return DriveApp.getFolderById(have);
  const f = root.createFolder(ctx.c.parkingName);
  ctx.props.setProperty('parking', f.getId());
  ctx.props.setProperty('twin:' + f.getId(), '1');
  return f;
}
