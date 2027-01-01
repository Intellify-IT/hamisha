# To do

Last updated 1 Jan 2027

- [ ] Check the first clean-up run after the grace period; review every "kept: …" row
- [ ] Remove a skip-list entry once its owner has finished with the file
- [ ] Make named clasp logins reliable: confirm `clasp show-authorized-user --user <name>` before every push
- [ ] Optional: report-only dashboard view of the log (counts per status)
- [x] Walk twin folders so files saved into them later are moved (HAMISHA-S03)
- [x] Reuse an existing same-name twin; never create a second (HAMISHA-S03)
- [x] Retry the [MOVED] rename on later passes; log a failed mark once per reason (HAMISHA-S03)
- [x] Find old-owner items by Drive search, resume from the saved token, pause after the daily budget (HAMISHA-S04)
- [ ] After deploy (W-O2): first nightly run ends with pass-done; the ~24 Personal Work — Review files are copied
- [ ] After deploy: W-O2 merges the existing duplicate twins by hand (e.g. Moriah "01 Plans & Decisions", "99 Archive")
- [x] Daily limit of 149 binned items, all runs together (#7)
- [ ] After deploy: W-O2 sets cleanup:true in the clean-up project's Settings.js
