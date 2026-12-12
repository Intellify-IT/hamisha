/**
 * Hamisha — moves Drive files to the account running this script, by copying them.
 *
 * Why: Google Workspace blocks transferring ownership to accounts outside the organisation.
 * A copy is owned by whoever makes it, so running this as the new owner moves the files.
 *
 * Two roles, same code, decided by who runs it (see role_):
 *   - as the NEW owner: sweep — copy, mark originals, log.
 *   - as the OLD owner: clean-up — verify each logged copy, then trash the original.
 *
 * Entry points:
 *   setup()  — run once from the editor: installs the daily trigger and runs now.
 *   run()    — daily trigger: continues an unfinished pass, or starts a new one.
 *   resume() — scheduled when an execution nears the time cap; continues the same pass.
 *
 * The sweep never deletes. The clean-up only trashes (recoverable for 30 days) verified originals. Author: Vincent Wachira <vwachira@opencapital.com>
 */

function setup() {
  const c = config_();
  ScriptApp.getProjectTriggers().forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('run').timeBased().everyDays(1).atHour(c.runHour).create();
  run();
}

function run() { return role_(config_()) === 'cleanup' ? cleanup_(false) : sweep_(false); }
function resume() { return role_(config_()) === 'cleanup' ? cleanup_(true) : sweep_(true); }

/**
 * One sweep. A pass finds every item the old owner owns under the root (two Drive searches, for
 * folders then files) and may span several executions; a resume continues the saved search.
 * The nightly run() starts a new pass only after the last one finished, and a pass stops for the
 * day once it has used its daily budget (maxRunsPerDay executions or maxMinutesPerDay minutes).
 * @param {boolean} resuming continue the current pass in this night's budget
 * @return {{finished: boolean, moved: string[]}}
 */
function sweep_(resuming) {
  const ctx = newContext_(resuming);
  clearResumeTriggers_();
  let finished = false;
  try {
    ctx.root = DriveApp.getFolderById(ctx.c.rootId);
    ctx.c.extraIds.forEach((id) => visitSafely_(ctx, id, sweepExtra_));
    searchPhase_(ctx, 'folders', visitFolder_);
    searchPhase_(ctx, 'files', visitFile_);
    finished = true;
    ctx.props.setProperty('passDone', ctx.pass);
    log_(ctx, ['pass-done', '', '', '', '', '', '', ctx.pass]);
  } catch (e) {
    spent_(ctx);
    if (e.message !== TIME_UP) { log_(ctx, ['ERROR', '', e.message, '', '', '', '', '']); throw e; }
    const runs = Number(ctx.props.getProperty('legRuns'));
    const mins = Number(ctx.props.getProperty('legMs')) / 60000;
    if (runs >= ctx.c.maxRunsPerDay || mins >= ctx.c.maxMinutesPerDay) {
      log_(ctx, ['pass-paused', '', '', '', '', '', '', runs + ' executions, ' + Math.round(mins) +
        ' min today; the next nightly run continues this pass']);
    } else {
      ScriptApp.newTrigger('resume').timeBased().after(60 * 1000).create();
    }
  }
  if (finished) spent_(ctx);
  digest_(ctx);
  return { finished: finished, moved: ctx.moved };
}

/** Add this execution's run time to tonight's total. */
function spent_(ctx) {
  ctx.props.setProperty('legMs', String(Number(ctx.props.getProperty('legMs') || 0) + (now_() - ctx.start)));
}

/**
 * The pass (one full sweep, kept until it finishes) and the leg (tonight's share of it, which
 * carries the execution budget and the folder decisions cache).
 */
function newContext_(resuming) {
  const c = config_();
  const props = PropertiesService.getScriptProperties();
  const start = now_();
  let pass = props.getProperty('pass');
  // A new pass after a finished one, or over a pass left by v1.2 or older (no leg: its keys mean other things).
  if (!pass || props.getProperty('passDone') === pass || !props.getProperty('leg')) {
    pass = String(start) === pass ? start + '.1' : String(start);
    props.setProperty('pass', pass);
    prune_(props, ['done:', 'phase:', 'tok:']);
  }
  if (!resuming) {
    props.setProperty('leg', String(start));
    props.setProperty('legRuns', '0');
    props.setProperty('legMs', '0');
    prune_(props, ['r:']);
  }
  props.setProperty('legRuns', String(Number(props.getProperty('legRuns') || 0) + 1));
  return {
    c: c,
    props: props,
    start: start,
    pass: pass,
    leg: props.getProperty('leg'),
    memo: {},
    me: Session.getEffectiveUser().getEmail(),
    moved: [],
  };
}

/** Drop per-pass or per-leg keys left by earlier passes, so script properties stay small. */
function prune_(props, prefixes) {
  props.getKeys().forEach((k) => {
    if (prefixes.some((p) => k.indexOf(p) === 0)) props.deleteProperty(k);
  });
}

/** An extra id, passed as the id string (visitSafely_ logs it by that id if it fails). */
function sweepExtra_(ctx, id) {
  // Decide by MIME type: getFolderById does not fail for a file id in Apps Script.
  const item = DriveApp.getFileById(id);
  if (item.getMimeType() === MimeType.FOLDER) visitFolder_(ctx, DriveApp.getFolderById(id));
  else {
    const parking = parking_(ctx, ctx.root);
    handleFile_(ctx, item, parking, parking.getName());
  }
}

function clearResumeTriggers_() {
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === 'resume')
    .forEach((t) => ScriptApp.deleteTrigger(t));
}
