# W09 — live update and data invariance (2026-11-26)

The user authorized this update on 2026-11-25, after the final full gate passed and main was fast-forwarded. The authorization covered: back up first, measure before and after, and restore if a check fails. This record covers the live-update and data-invariance part of G08.4. Final reconciliation and the separate whole-platform estimate are still open.

## Environment

- **Machine:** the recorded 4317 instance (`docs/handoff/snapshot.json#/live`) ran under another user profile, `C:\Users\me\…`. That profile doesn't exist on the current machine.
- **Source data:** the user identified the migration bundle `C:\workspace\_deprecated\xtea-migration\out\bundle-20261005-2300\app-data\XTeaWeb\projects`: 21 projects, 97 files, 46,609,143 bytes, made at the 2026-10-05 migration. The bundle stays untouched and is the backup.
- **Live data directory:** the bundle was copied to the default data directory, `%LOCALAPPDATA%\XTeaWeb\projects`. The file count, total bytes and SHA-256 of the original database matched.
- **Build:** main `fb22b29f` (final integration `b95f50a2`, plus the 31/36 audit document). Built with `npm run build`; the tree stayed clean. Served by `node dist/server/index.mjs` on port 4317 in normal mode. The owner credentials were created by the user with `owner setup` on this machine.
- **Original data project:** `a76db0c8-905d-42b5-8775-b4d54d1b420c`, "受注生産（全データ・移植確認）".

## Method

- All measurements open SQLite read-only.
- **Business data:** the 58 `legacy_*` tables, excluding `legacy_data_import`.
  - For each table, every row is serialized as JSON with keys sorted; bigint values become strings and BLOBs become base64.
  - The serialized rows are sorted and hashed together with the table name.
  - The per-table hashes are then combined in table-name order.
- **Management data:** `xtea_application`, `xtea_definition_versions` and `xtea_table_bindings`, measured the same way.
- **Draft/active revision:** read from `xtea_application`.

This hash method differs from the one behind the historical `e7665e05…` value, so the two hashes are not comparable. The counts and revisions are.

## Results

The user logged in and opened the project in the browser; no application functions were run. The server created the sidecar file `data.sqlite3.workspace`, which shows the new version opened the project.

| Measurement | Before (copy, before the new version ran) | After (opened by the new version) |
| --- | --- | --- |
| Business tables / rows | 58 / 744 | 58 / 744 |
| Business data hash | `900a7179847a9769b2e749616ecabe79e4bbcc7a2512fc3a3a12192a64938a3d` | identical |
| Management rows / hash | 61 / `64f850934983eb5a437a8f668c224acdda2bcf115489ba497378f5407933ea22` | identical |
| Draft / active revision | 2 / 2 | 2 / 2 |
| `PRAGMA user_version` | 1 | 1 |
| `data.sqlite3` SHA-256 | `1BED2E78…10D` | identical (byte-for-byte) |

Of the 21 project databases, only `2f812568…` ("受注生産（原本の定義）", definition-only), which the user also opened, changed. The new version added the empty `xtea_assets` and `xtea_asset_state` (1 row) tables. Its 5 existing tables (6 rows) are unchanged. The other 19 databases are byte-identical.

No check failed, so no restore was needed. The bundle remains available for recovery.

## Not covered

- The final reconciliation of all 36 criteria and the separate whole-platform estimate (G08.4's other parts). G08.4 completes last, once the other criteria hold.
- The old machine's historical live instance and its `e7665e05…` hash method.
