# Windows x64: install, launch, update and restore (local only)

This installs the locally built, blocked inspection artifact. **Do not distribute the install directory or ZIP.** Windows x64, Node **>=24.19.0 <25** and a modern browser are required. Only the builder needs the checkout, npm and locked dependencies. No Java, Derby or external database is required. The program and application data must be on separate paths (use ordinary local directories, not network shares or managed/protected folders). Do not use a deployed instance or existing live data for a rehearsal.

## Install and launch

In PowerShell, from the checkout that produced the intended build:

```powershell
$Install = Join-Path $env:LOCALAPPDATA 'XTeaWeb Local Install'
$Data = Join-Path $env:LOCALAPPDATA 'XTeaWeb Trial 元'
$Port = '4328' # choose an unused loopback port
npm ci
npm run build
node tools/install-windows.mjs install "$Install" "$Data"
node "$Install/launch-local.mjs" owner-setup "$Data" $Port
node "$Install/launch-local.mjs" start "$Data" $Port
```

Follow the interactive credential prompts, wait for `X-TEA Web: http://127.0.0.1:4328`, then open that address and sign in. The launcher works from another directory. It starts a foreground process; Ctrl+C in that console is the normal stop. Closing the browser does not stop the app. If the port is in use, the app exits with a diagnostic; choose another port, never assume the listener is the intended data root. Starting an unprovisioned root cannot substitute another root's credentials. For forgotten credentials use `owner-recover` with the exact same absolute data path.

The installer verifies the staged manifest against its local envelope, all staged file bytes, and separately pinned Windows QuickJS and sharp runtime trees. It checks the server entry syntax and loads SQLite, QuickJS WASM and sharp in the staged copy before selection; it does not bind a port or open user databases during update. The envelope is *integrity evidence for a trusted local build*, not authentication of a third-party download. The installed `LOCAL-INSTALL.json` records the staged manifest and separately copied runtime trees. Node and browser remain machine prerequisites. There is no elevation, service, auto-download or release command.

## Safe update and rollback rehearsal

1. In the current app, finish/cancel pending input and use **プロジェクト全体をバックアップ** for **each** project. Save the JSON files outside both roots. Verify a restore preview; keep the backups, SHA-256 values (`Get-FileHash`), project IDs, draft/active revisions, and a data/asset baseline. Root-local credentials and grants are not in these archives. Keep any independently administered sub-DB files backed up with their own tools.
2. Stop the foreground server and wait for the launcher to return. Record `$Previous = (Get-Content "$Install/active.txt" -Raw).Trim()`. From a separately prepared target checkout with a fresh verified build, use the attended flow below. `stage` prepares and verifies the candidate without changing `active.txt` or opening project data. Record the candidate ID it prints.

   ```powershell
   node tools/install-windows.mjs stage "$Install" "$Data"
   # Set $Candidate to the ID printed by stage. Choose an unused root and port.
   $Alt = Join-Path $env:LOCALAPPDATA 'XTeaWeb Trial 復元'
   node tools/install-windows.mjs rehearse "$Install" "$Data" $Candidate "$Alt" owner-setup $Port
   node tools/install-windows.mjs rehearse "$Install" "$Data" $Candidate "$Alt" start $Port
   ```

3. Perform the recovery check below **on the candidate**. For each restart of the unselected candidate, use the same `rehearse ... start` command, not the active launcher. Record the candidate ID, pre/post-stop PID/port checks, backup SHA-256, restored revisions, rows, numbering, assets and PDF, plus any errors. If rehearsal fails, stop here; the active release is unchanged and you can relaunch it. If rehearsal passes, stop the candidate and use `node tools/install-windows.mjs promote "$Install" "$Data" $Candidate $Previous --backup-confirmed`. This checks the previous selection under the install interlock before one pointer rename. The flag records your acknowledgement, not proof of backup or a passing rehearsal. Launch the active candidate against the original `$Data` only after that decision; compare the same baseline and retain the backups.
4. If the candidate fails, stop it. To reselect old program files: `node tools/install-windows.mjs rollback "$Install" "$Data" $Previous`. That action **does not roll data back**. If the newer build has opened the original root, do not open that root with an older build until storage compatibility is established; instead restore the pre-update backup into a fresh root with the old build. Root-local user grants must be reconfigured separately if needed.

Launcher/installer interlock is per install; do not run a different install, `npm start`, or `node server/index.mjs` against the same data root. An interrupted launcher can leave `operation.lock`; keep it until you have confirmed that the recorded PID **and its server process** are gone (e.g. reboot, then verify nothing runs against the root). Only then delete that lock, not a SQLite journal/checkpoint. Keep a failed install and its logs if process status or storage state is uncertain. Locally failed preparation may leave a complete, unselected release if pointer replacement itself failed; do not select it without inspecting the failure.

## Restore into an alternate root

```powershell
$Alt = Join-Path $env:LOCALAPPDATA 'XTeaWeb Trial 復元'
node "$Install/launch-local.mjs" owner-setup "$Alt" $Port
node "$Install/launch-local.mjs" start "$Alt" $Port
```

Require a fresh root and no running source server. Sign into the new root's owner account, use **バックアップから復元**, upload the **プロジェクトバックアップ**, check **復元の検証結果**, and confirm **新しいプロジェクトに復元**. This creates a new project ID, not an overwrite. Compare versions, rows and assets to the baseline. Stop, restart with the same `$Alt`, re-login, and repeat the comparison; then save a design edit and a new record and open a generated PDF if the project provides one. Do not move/copy a live SQLite file or substitute a definition export for a project backup. Record exact roots, version IDs, PIDs, health result, backup hash and the restart observations. This end-to-end local build/installed application run is pending; [the Mac runbook](O06-mac-runbook.md) is separately pending a real Mac.
