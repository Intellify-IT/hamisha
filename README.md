# Hamisha

*Hamisha* (Kiswahili: "move", "transfer") moves Google Drive files to the account that should own them, every night, without anyone clicking anything.

## The problem

Google Workspace won't transfer ownership of a file to an account outside the organisation. If you create work for another business from a Workspace account, that business's files stay owned by your employer.

## How it works

A copy is owned by whoever makes it. Hamisha runs as the account that should own the files, as an Apps Script project, and once a day it:

1. Finds everything the old account owns with two Drive searches (folders, then files) and keeps what sits under one root folder (plus any extra files or folders you list). It never lists the new owner's own files one by one, so big folders of photos cost nothing.
2. Copies every file owned by the old account, if nobody has edited it for 2 days, into the same folder. Files still being worked on wait for a later run.
3. For folders owned by the old account, creates a twin folder with the same name and puts the contents there. Twins are swept every night too (the old account may keep saving into them), and an existing same-name folder the new owner owns in the same place is reused (Hamisha's own twins first), never duplicated. If Drive can't confirm who owns such a folder, that folder waits for the next run (`twin-deferred` in the log).
4. Marks each original: renamed `[MOVED] …`, and Google Docs get a first line linking to the new copy, so old links still lead somewhere. A mark that fails (for example, no edit access to rename an upload) is logged once with the reason and retried on later runs, unless the original was edited after it was copied. Clean-up measures edits from the late mark.
5. Mirrors link sharing. Named people with access are listed in the log for re-sharing.
6. Writes every action to a log sheet (old link → new link) and emails a short digest when anything moved.

### Clean-up (same code, run as the old owner)

Only an owner can delete a file, so the same project, deployed under the **old** account, does the clean-up. Who runs it decides the job. Each day it reads the log and trashes an original only when every check passes:

- the original is still the old owner's, marked `[MOVED]`, and not on the skip list;
- the grace period (3 days) since the copy was made has passed;
- the copy exists, isn't trashed, and the old owner doesn't own it;
- name and file type match, and nobody edited the original after it was copied;
- the content matches: Docs text, Sheets values, and for uploads an MD5 match (files over `maxHashBytes` are kept).

Emptied `[MOVED]` folders are trashed the same way. Every decision goes back into the log (*trashed*, *waiting*, or *kept: reason*). It uses the trash, not permanent deletion, so Drive keeps everything for 30 days. Set `cleanup: false` to verify and report without trashing.

Long runs pause before Apps Script's 6-minute cap and resume a minute later from the saved search position (a resume never restarts the search). A pass stops for the day after 6 executions or 30 minutes (`pass-paused` in the log), because Apps Script's daily trigger runtime is shared with your other scripts; the next nightly run continues the same pass. A new pass starts only after `pass-done`. Running `run()` or `setup()` by hand counts as a new night and starts a fresh daily budget. An item that fails on its own (for example, a file the new owner may not copy) is logged once as `item-error` with the reason and skipped, so it never holds the pass back.

## Setup

```bash
cp src/Settings.example.js src/Settings.js     # fill in oldOwner and rootId
cp .clasp.json.example .clasp.sweep.json      # scriptId of a project owned by the NEW owner
cp .clasp.json.example .clasp.cleanup.json    # scriptId of a project owned by the OLD owner
clasp login --user new-owner && clasp login --user old-owner   # one named login per account
cp .clasp.sweep.json .clasp.json && clasp push --user new-owner       # first time only
cp .clasp.cleanup.json .clasp.json && clasp push --user old-owner     # first time only
rm .clasp.json                                                        # so a bare clasp push cannot reach a live project
```

After that, deploy with `bin/deploy --dry-run` (shows what would change) and then `npm run deploy`. It takes the settings and permissions from the live copy, so a push can never delete them, keeps the old live copy in `~/repo-backups/hamisha-live`, pushes only when something changed, and reads the result back. Set `CLEANUP_USER` or `SWEEP_USER` when your clasp logins have other names.

Then open each project in the Apps Script editor as its owner, run `setup()` once and approve the permissions. That installs the daily trigger and runs straight away.

`Settings.js` and `.clasp.json` are git-ignored: folder ids and accounts never reach the repo.

## Settings

| Key | Default | Meaning |
|---|---|---|
| `oldOwner` | — (required) | Account whose files should change hands |
| `rootId` | — (required) | Folder owned by the new owner; everything under it is swept |
| `extraIds` | `[]` | Files or folders outside the root to sweep into a parking folder |
| `skipIds` | `[]` | Ids never touched |
| `idleDays` | `2` | Days without edits before a file is moved |
| `runHour` | `2` | Hour of the daily run (project time zone) |
| `maxRunsPerDay` | `6` | Executions a pass may use per day before it pauses until the next night |
| `maxMinutesPerDay` | `30` | Minutes a pass may use per day before it pauses until the next night |
| `digest` | `true` | Email a summary when files move or are trashed |
| `logId` | — | Log sheet id; required for the clean-up role |
| `graceDays` | `3` | Days a marked original is kept after its copy is made |
| `maxTrashPerDay` | `149` | Items the clean-up may bin in one night (20 hours), all runs together; the rest waits for the next night |
| `cleanup` | `true` | `false` = verify and report only |
| `maxHashBytes` | `52428800` | uploaded files are trashed only when their MD5 matches the copy; larger files are kept |

## Development

```bash
npm test        # node:test with in-memory Apps Script mocks, no network
bin/check       # tests, syntax, no secrets, author headers — the same gate CI runs
```

No dependencies. Node 22 or later.

## Limits

- Comments, suggestions and version history stay with the original; the copy starts fresh.
- Copies get new links. The marked originals point to them until the clean-up trashes them.
- Named sharing (specific people) is not copied automatically; the log lists who to re-share with.

Author: Vincent Wachira. MIT licence.

Version 1.4 (12 Dec 2026: search instead of walking the tree; daily budget; 14 Dec: uploads must match by MD5, #8). Last updated 1 Jan 2027
