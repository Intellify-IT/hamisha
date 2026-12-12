/**
 * Hamisha — tree walk and per-item handling.
 * Author: Vincent Wachira <vwachira@opencapital.com>
 */

/** Walk a folder; `target` is where its files should end up (itself, or its twin). */
function walk_(ctx, folder, target, path) {
  tick_(ctx);
  const doneKey = 'done:' + folder.getId();
  if (ctx.props.getProperty(doneKey) === ctx.pass) return; // finished earlier in this pass
  const files = folder.getFiles();
  while (files.hasNext()) handleFile_(ctx, files.next(), target, path);
  const subs = folder.getFolders();
  while (subs.hasNext()) {
    const sub = subs.next();
    // Twins are walked too: they are the live folders, so the old owner keeps saving into them.
    if (isOld_(ctx, sub)) walkForeign_(ctx, sub, target, path);
    else walk_(ctx, sub, sub, path + '/' + sub.getName());
  }
  ctx.props.setProperty(doneKey, ctx.pass);
}

/** A folder the old owner owns: its contents go into a twin the new owner owns. */
function walkForeign_(ctx, folder, target, path) {
  let twin;
  try { twin = twin_(ctx, folder, target); } catch (e) {
    if (e.message !== TWIN_UNSURE) throw e;
    log_(ctx, ['twin-deferred', path, folder.getName(), folder.getUrl(), '', '', '', 'could not check the existing twin; retry next run']);
    return;                                // never guess: a wrong guess is a duplicate folder
  }
  const twinPath = path + '/' + twin.getName();
  walk_(ctx, folder, twin, twinPath);
  walk_(ctx, twin, twin, twinPath); // same pass, even if the parent's listing missed a new twin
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
  const link = mirrorLinkSharing_(f, copy);
  const others = f.getEditors().concat(f.getViewers())
    .map((u) => u.getEmail())
    .filter((e) => e && e !== ctx.c.oldOwner && e !== ctx.me);
  markOriginal_(ctx, f, copy, path);
  ctx.props.setProperty('f:' + id, copy.getId());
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
