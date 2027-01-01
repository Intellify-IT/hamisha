# Lessons

- 2026-11-13 · Google Workspace can't transfer ownership outside the organisation, even for admins. Copying as the new owner is the no-cost route.
- 2026-11-13 · Standard project subfolders created by the old account are owned by it too, so a twin appears beside each. Mark the original `[MOVED]` or the tree shows duplicate names.
- 2026-11-13 · A resumed pass that re-walks from the top can spend its whole time budget on finished folders. Record finished folders per pass.
- 2026-11-13 · Apps Script `getFolderById` returns an object for a file id instead of failing. Mocks must copy real API quirks; decide file vs folder by MIME type.
- 2026-11-13 · clasp's sign-in page uses whichever Google account the browser picks, even with a login hint. Confirm the account before pushing.
- 2026-11-13 · First built as a pasted editor script, then rebuilt to standard (repo, tests, gate, CI). Repo first next time.
- 2026-12-12 · Twins become the live folders the day they are made. Skipping them in the walk left ~38 files the old account saved later unmoved and unlogged. Walk every folder; only the done-key stops repeats.
- 2026-12-12 · "Recreate on any lookup error" made duplicate twins. Find by name (owned by the new owner) before creating; a lookup failure is never proof the folder is gone.
- 2026-12-12 · A failed rename was logged once and never retried, so clean-up kept the original forever ("not marked"). Retry the mark on every pass; log the reason only when it changes.
- 2026-12-12 · In tests, two runs at the same clock share one pass id and the second does nothing. Advance a day between nightly runs.
- 2026-12-12 · Walking every folder to find a few old-owner files spent the whole 5-minute budget on hundreds of our own photos; a folder that can't finish in one execution never gets its done-key, so every resume restarts it and burns the daily trigger quota. Search for the old owner's items instead, save the search token, and cap executions per day.
- 2027-01-01 · `clasp push --force` replaces the whole project: pushing `src/` deleted a live `Code.js` and its settings in a dry check. Deploys now take settings and permissions from the live copy, push only a change and read it back (#9).
- 2027-01-01 · The first real `CLEANUP_USER=default bin/deploy` stopped at its own gate: the deploy test read the login name from the shell. Tests set every variable the script reads (#9).
