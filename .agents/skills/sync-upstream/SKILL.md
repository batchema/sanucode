---
name: sync-upstream
description: Sync Sanu Code with pingdotgg/t3code in a reviewable PR, or set, change, pause or resume this fork’s upstream sync schedule.
---

# Sync Sanu Code with upstream

## Configure the schedule

Only change the schedule on explicit request. A scheduling request ends after configuration.
Use Sanu Code’s scheduled tasks for this project. Ask how often to run if a new task lacks a cadence.

- Find the existing sync with `list_scheduled_tasks`. Check a candidate’s prompt by ID if needed.
  If several match, ask which to change. Update by `scheduledTaskId` with `schedule_task`,
  changing only the requested fields. Pause or resume with `enabled`.
- For a new schedule, use `schedule_task` with title `Sync Sanu Code with upstream`, prompt
  `Use the sync-upstream skill to sync this fork once.` and `bindToCurrentThread: false` so
  each run gets a new thread and worktree.
- Use `interval` for elapsed time or `fixed_time` for server-local time and optional weekdays.
  Confirm the saved schedule and next run or paused state.

## Run once

A manual or scheduled run prepares one PR for a maintainer. Never merge the PR or push upstream.

- Fetch the fork (`batchema/sanucode`) and upstream (`pingdotgg/t3code`). Stop with a short
  reason if upstream has no new commits. Check open PRs explicitly on `batchema/sanucode`
  since the default list can point upstream. If a `chore/sync-upstream-*` PR exists, link it and stop.
- Use an isolated worktree, reusing the scheduled one when present. Merge `upstream/main`
  into a fresh `chore/sync-upstream-*` branch from `origin/main` with a merge commit.
- Review the fork’s changes against upstream, including files Git merged cleanly. Preserve
  fork behavior, adapt it to upstream APIs and take upstream everywhere else. Regenerate
  derived files with the repo’s tools.
- Run `vp run check:changed upstream/main` and `vp run i18n:check`. Fix regressions before
  opening the PR. Document failures that also reproduce on clean upstream.
- Exercise the merged app with [test-t3-app](../test-t3-app/SKILL.md). Check startup,
  migrations, the sidebar, a settled thread and its diff. Run a Sanu Code command from the
  palette. Test affected fork features even when Git reported no conflicts.
- Verify the push destination and explicitly target `batchema/sanucode`’s `main` for the PR.
  Summarize the upstream revision, resolutions, adaptations and verification. If a trade-off
  needs judgment or validation is incomplete, open a draft explaining what remains.
  Request a merge commit so future syncs retain upstream history.
