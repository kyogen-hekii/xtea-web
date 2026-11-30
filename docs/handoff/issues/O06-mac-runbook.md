# O06 — Mac operation / alternate-root recovery runbook

Owner: **O06 Windows/Mac installation/start/update** ([handoff](O06.md), design step 3), with O03 owning the shared backup format. M1 G07.4 requires this procedure and honest unverified fields, **not** a Mac pass. Actual attended Mac execution remains after M1. No Mac was available for batch 1111a. Windows automation is separate evidence in [M1-acceptance](../../tasks/M1-acceptance.md).

## Record before running

Copy the results table below into `docs/handoff/issues/O06-mac-results-YYYY-MM-DD.md`; link the completed record from O06's “次の担当者が記録する欄”. Record operator/date, Git SHA, macOS version, Intel/Apple Silicon architecture, Node/npm versions, browser/version, install directory, both absolute data roots, selected port, backup filename/size/SHA-256, project UUIDs, definition draft/active revisions, and names/IDs of entry and report functions. Attach screenshots, terminal log (no passwords), downloaded PDF/hash and observed rows. A step changes from **unverified** to pass/fail only after execution; a failure stops dependent steps and records its error and recovery, not a guessed pass.

Prerequisites: an operator-authorized Mac and disposable test data; Node.js **24.19.0 or later 24.x**, npm, a checkout of the recorded revision and its locked dependencies. Node-bundled distribution, signing/notarization and updating are not certified by this developer-install journey (D9/O06 after-M1 work). Java, Derby and an external database server are not needed. Never choose an existing user's data root or port 4317 on a shared machine. Do not copy a live SQLite file, delete a recovery journal, disable authentication or bypass a failed preview.

Prepare a **disposable whole-project backup** through the application's backup button, not definition-only JSON/xeaf. Its source project must have (a) an editable XF200 input function with a key and title field, (b) an XF290 PDF function/caller reading that same key/title, with all fonts/images registered as project assets, and (c) at least one known saved row. Record the baseline row/key/title, all row counts, draft/active versions, asset path/hash list, and a baseline PDF's text/page count before download. A newly authored test project or a copy of a user project is valid; do not use real confidential data. If no such project is available, mark restore and subsequent steps **unverified: test backup missing** rather than substituting an unrelated sample or the original definition-only BackupFolder.

## 1. Install and start on source root

Run in Terminal (zsh), with paths quoted. Use the same shell variables in the restart steps; substitute the checkout path, not the data directories. The generated trial folder is intentionally outside the checkout, includes spaces/Japanese text, and must not be a symlink.

```sh
cd '/absolute/path/to/xtea-web'
APP="$PWD"
TRIAL="$(mktemp -d "$HOME/xtea-mac-test.XXXXXX")"
SOURCE="$TRIAL/source root 元"
RESTORED="$TRIAL/alternate root 復元"
mkdir -m 700 "$SOURCE" "$RESTORED"
export XTEA_HOST=127.0.0.1
export XTEA_PORT=4328
unset XTEA_DEV_SKIP_LOGIN XTEA_TLS_CERT XTEA_TLS_KEY XTEA_PUBLIC_ORIGIN
unset XTEA_TRUSTED_PROXY_ORIGIN XTEA_TRUSTED_PROXY_ADDRESS
node --version
npm --version
npm ci
npm run check
npm run build
export XTEA_DATA_DIR="$SOURCE"
node "$APP/dist/server/index.mjs" owner setup
```

Enter owner ID/password/confirmation interactively; do not put passwords in shell history/logs. Start the built app, capture its actual PID and log, and wait for the health response (do not use a fixed sleep as evidence):

```sh
node "$APP/dist/server/index.mjs" >"$TRIAL/source-server.log" 2>&1 &
PID=$!
printf 'source PID=%s\n' "$PID"
curl --fail "http://127.0.0.1:$XTEA_PORT/api/health"
```

If the first health request precedes readiness, inspect the log and retry health **only after diagnosing**; an exited child or used port is a failed start, not a reason to connect to another server. Open `http://127.0.0.1:4328`, log in, restore the prepared backup through “バックアップから復元”, upload “プロジェクトバックアップ”, inspect “復元の検証結果”, check the explicit new-project confirmation and press “新しいプロジェクトに復元”. Record its new UUID, expected data/versions/assets, then download it with “プロジェクト全体をバックアップ”. Finish/cancel any input-waiting functions before backup. Compute `shasum -a 256 '/path/to/download.json'` and retain it outside the temporary root.

## 2. Restore to alternate root

Stop and wait for the source process (closing a browser is not stopping the server):

```sh
kill "$PID"
wait "$PID"  # record exit status; an interrupted process may return nonzero
export XTEA_DATA_DIR="$RESTORED"
node "$APP/dist/server/index.mjs" owner setup
node "$APP/dist/server/index.mjs" >"$TRIAL/restore-server.log" 2>&1 &
PID=$!
printf 'alternate PID=%s\n' "$PID"
curl --fail "http://127.0.0.1:$XTEA_PORT/api/health"
```

Reload and log in to this root's owner. Authentication/user grants are root-local and are **not** inside the project backup. Upload the source-root download through the same restore UI; inspect versions/files/assets/migrations before confirming. Confirm only a new project; record the alternate-root UUID and verify it differs from the source-root UUID. Inspect data and registered assets against the baseline. The application publishes under `RESTORED/<new UUID>`; the archive's logical paths do not select arbitrary Mac folders.

## 3. Real restart on restored root

```sh
OLD_PID="$PID"
kill "$OLD_PID"
wait "$OLD_PID"
# Verify this PID no longer exists before starting, and record the result:
ps -p "$OLD_PID" -o pid=,command=
# Run from a different working directory to test asset/data path independence:
cd "$TRIAL"
node "$APP/dist/server/index.mjs" >"$TRIAL/restarted-server.log" 2>&1 &
PID=$!
printf 'old=%s new=%s root=%s\n' "$OLD_PID" "$PID" "$XTEA_DATA_DIR"
curl --fail "http://127.0.0.1:$XTEA_PORT/api/health"
```

The old PID must have exited, and the new PID must differ. Re-login after reload (server sessions intentionally expire at process restart). Open the alternate-root project and compare the saved definitions/data/assets again. A browser reload, a new in-process store or a different project alone does not satisfy this step.

## 4. Design edit after restart

Open “画面・ルールを設計”, select the recorded PDF caller/function, change only “機能名” to a unique value containing the run date, and press “設計を保存”. Wait for “未保存の変更あり” to disappear, reload, reselect the function, and verify the exact name persists. Record draft/active versions separately: saving a design does **not** automatically apply it. For this rename-only check, keep the original active version for the next operations; do not perform an unrelated destructive schema migration.

## 5. Data entry after restart

Open “アプリを実行”, select the recorded XF200 entry function and “新規登録”. Enter a new unique key and title `Mac restart YYYY-MM-DD`; use the actual field labels recorded in prerequisites. Save with “保存する”, verify the row is visible, reload and verify its exact key/title again. Record count increased by one and the unchanged baseline row. A CHECK-only result or unsaved dialog is not a data-entry pass. If validation refuses, retain the input, record the reason and correct only the test data, not the definition to hide a defect.

## 6. PDF output after restart

Select the recorded report caller, supply the **newly entered key** using its defined prompt/parameters and run it. Use “PDFをダウンロード”; inspect the downloaded file in the Mac viewer and record filename/hash, `%PDF-` signature, page count, new key/title text, Japanese glyphs and images if present. Confirm there is no unexpected business-row change. Do not count an HTTP 200, old PDF or blank/missing-glyph page as output success. Missing assets/errors remain visible failures, not a reason to substitute an image/text placeholder.

## 7. Local packaged install/update — pending a real Mac

Use `node tools/install-mac.mjs` on the same Mac and Node architecture that produced the fresh, verified build in step 1. `arm64` and `x64` select separate sharp/libvips trees; do not switch between Rosetta and native Node between build, install and launch. The installer copies the reviewed application stage and only the selected target runtime trees into a separate local release. `LOCAL-INSTALL.json` distinguishes reviewed tree hashes from hashes observed by this Mac during copy; the latter are **not** pre-reviewed payloads or license clearance. SQLite, QuickJS and sharp are smoke-tested before selection. No `.pkg`/`.dmg`, signing/notarization, Node bundling, Java, external DB or distribution is implied. Use a project that does not need PostgreSQL (`pg` is not copied).

```sh
cd "$APP"                         # original checkout, freshly built in step 1
INSTALL="$TRIAL/local install"
node tools/install-mac.mjs install "$INSTALL" "$SOURCE"
node "$INSTALL/launch-local.mjs" start "$SOURCE" "$XTEA_PORT"
```

Stop the step 1 foreground/background source server first. Source owner setup was already done; use `launch-local.mjs owner-setup` only for a new root. Verify health and the baseline. Back up and preview-verify every project; record backup hashes and `PREVIOUS=$(tr -d '\n' < "$INSTALL/active.txt")`. Stop the server and record its exit. From a separately prepared **target checkout** (locked dependencies, fresh build, same target/Node architecture):

```sh
node tools/install-mac.mjs stage "$INSTALL" "$SOURCE"
# Set CANDIDATE to the printed ID; use a root never opened by another version.
CANDIDATE_ROOT="$TRIAL/candidate data"
node tools/install-mac.mjs rehearse "$INSTALL" "$SOURCE" "$CANDIDATE" "$CANDIDATE_ROOT" owner-setup "$XTEA_PORT"
node tools/install-mac.mjs rehearse "$INSTALL" "$SOURCE" "$CANDIDATE" "$CANDIDATE_ROOT" start "$XTEA_PORT"
```

Repeat steps 2–6 on the candidate, using its `rehearse ... start` command after each stop; Ctrl+C in the launcher terminal and wait for it to return. If rehearsal fails, stop and retain it without promoting. If it succeeds, confirm both processes have stopped, then `node tools/install-mac.mjs promote "$INSTALL" "$SOURCE" "$CANDIDATE" "$PREVIOUS" --backup-confirmed`. Verify the selected build with the normal launcher. If recovery is needed after promotion, run `recover "$INSTALL" "$SOURCE" "$PREVIOUS" <fresh-absolute-root> owner-setup` and again with `start`, prefixed by `node tools/install-mac.mjs`; restore the pre-update backups there. `rollback "$INSTALL" "$SOURCE" "$PREVIOUS" "$CANDIDATE"` reselects only program files. Do not reopen source data already used by a newer build in the older build; use the recovery root. See [Windows local install](O06-windows-local.md) for the common lock, recovery and verification contract. Record the release IDs and hashes, Mac runtime architecture/manifest, and all actual observations.

## Results (copy to dated record; every field intentionally unverified)

| Step | Result | Actual values / evidence / error / operator/date |
| --- | --- | --- |
| 1 install/dependency/check/build/start/login and source backup | **unverified** | — |
| 2 alternate-root preview/confirm, different UUID and baseline comparison | **unverified** | — |
| 3 old PID exit/new PID, same restored root, re-login and persisted state | **unverified** | — |
| 4 design save/reload, draft vs active revision | **unverified** | — |
| 5 new data entry/save/reload and baseline unchanged | **unverified** | — |
| 6 real PDF content/pages/assets and no unintended DB effects | **unverified** | — |
| 7 separate candidate build, update and old-build recovery rehearsal | **unverified** | — |
| cleanup: process exited, evidence retained, temporary roots removed | **unverified** | — |

## Cleanup / failure recovery

Stop the last server with `kill "$PID"; wait "$PID"` and confirm it exited before touching folders. On failure preserve logs, backup and disposable roots for diagnosis; never repeatedly restart over a corrupt checkpoint. Copy evidence outside `$TRIAL`, verify `$TRIAL` is the generated `xtea-mac-test.*` directory and that neither data path is a real user's root, then remove **only that generated trial** with `rm -r -- "$TRIAL"`. If process exit is uncertain, leave the root intact and report it. Keep the source backup/recovery artifacts until acceptance is recorded. This procedure does not authorize deleting the default `~/Library/Application Support/XTeaWeb/projects` root or updating a deployed installation.

Path audit for this procedure: shared `node:path` join/dirname and closed POSIX logical archive paths in `packages/storage/src/project-backup.ts`; upload staging uses `node:path` in `apps/server/src/project-backup.ts`; `sqlite-path.ts` applies Windows extended-path rules only on win32, while `start.ts` selects the explicit Mac default under `Library/Application Support`. Windows tests cover spaces/Japanese alternate roots and both Windows/POSIX hostile archive paths; Mac filesystem/permission behavior remains **unverified**.
