# M09 — whole key editing completion

Task: [M09.md](M09.md). This supersedes the *remaining implementation* entries in
[m09-key-metadata.md](m09-key-metadata.md), not its historical verification record.
No capability ledger changes. Independent review and original GUI comparison are not claimed.

## Source-backed checklist

Pinned source read: `../.orchestration/sources/XeadModeler/Modeler.java`, upstream
`68f1535b1c5dd80a327dfced37be401ecd3093c9` (1.4.49). Help/static 1.4.50 comparison:
[modeler-key-reference.md](../inventory/modeler-key-reference.md) and its JSON.

1. **Four types / identity / defaults / empty keys — implemented.** New tables in Modeler
   retain the automatic unique PK; only SK/FK/XK can be added. Numeric max+1 IDs, PK top,
   010/900 defaults, immutable type, stable code-unit sorting and `*none` remain shared.
   Newly introduced duplicate IDs/members, unknown or ambiguous members and misaligned
   metadata are rejected by the save boundary. Unknown imported key types and directions
   remain visible, never silently normalized. Native source: 20404–20410, 20514–20544,
   4978, 24282–24297, 25434–25478; prior reference covers sorting implementations.
   Evidence: `modeler-key.test.ts`, `modeler-keys.test.ts`, new-table browser case.
2. **Composite editing / reorder — implemented.** Accessible up/down controls move fields
   together with direction/unknown attributes and renumber all component SortKeys by ten.
   Membership changes remain forbidden while referenced; order-only changes remain allowed.
   Metadata-free imported keys gain component ordering values only after explicit reorder.
   Duplicate/missing/ambiguous field IDs and broken alignment cannot be reordered/added.
   Native source: 25778–25849 (membership/duplicate checks), 35828–35846 (removal),
   38612–38710 (unconditional drag reorder; target+1, sort, ten-step renumber).
   UI moves specify the resulting row position, not the original mouse hit region.
   As in the previous slice, >999 components use uniform wider values, avoiding native wrap.
   Evidence: `modeler-keys.test.ts`, `application-modeler-keys.test.ts`, imported browser case.
3. **Direction / native roundtrip / applied indexes — implemented.** Existing A/D toggles
   on every type; absent/unknown stays unchanged. Only new XK members receive A. Roundtrip
   covers reordered components, missing direction, unknown Z and unknown attributes.
   SQLite inspection covers reordered XK column order with aligned DESC; prior tests record
   metadata-only schema/data/audit/row-version invariance, SK uniqueness and apply rollback.
   Native source: 35197–35221, 25831–25839, 10266–10290, 10332–10358.
   Evidence: `key-projection.test.ts` native export/reimport, `application-modeler-key.test.ts`
   index_xinfo test and existing index/rollback tests, imported browser case.
4. **Dependent protections / relationships / repair — implemented.** Delete controls reject
   PK and referenced keys (source 21011–21047, S3878/S3884). Save enforces immutable types,
   existing unique **design Modeler** PK identity, key structure, and unique endpoint resolution. Existing
   membership guard protects both relation sides, with detach/repoint releasing only the
   affected side. Invalid imported/historical endpoints can be repaired; unaffected imported
   defects are retained and diagnosable. Editing PUT (including first save) cannot introduce
   new defects; import ingestion may preserve an invalid original as a repairable draft.
   XK/unknown types, FK/FK, empty/duplicate/missing members and FK arity mismatch cannot be
   newly introduced into explicit key relationships. Domain identity comparisons use multisets,
   never names/SQL types. Domain mismatch is a warning, not a ban (25850–26046,
   26452–26531, S5704). Repeated domains within PK/SK also warn, without preventing addition
   (25812–25829, S5600/S5602/S5604). The directional native FK/PK branch contains a
   self-comparison typo; Web enforces the symmetric arity contract from help/opposite branch.
   PK checkbox/field deletion guards remain shared; API field-removal bypass is now rejected.
   Checkbox membership edits now use native component add/remove transformations as well:
   adding a metadata-free component beside an imported SortKey previously reordered the PK
   on native reimport. The import roundtrip regression covers this corrected path.
   Existing table-only legacy lines are not assigned fabricated key IDs. M10 inference,
   relationship subtype/existence editing and drawing are not reimplemented here.
   Evidence: `modeler-keys.test.ts`, `application-modeler-keys.test.ts` atomic save cases,
   prior missing/ambiguous endpoint repair and active-data rollback tests, API browser case.
5. **Unit / import / storage / browser evidence — implemented.** New browser spec:
   `tests/e2e/modeler-keys.spec.ts` (three cases: imported keys at 390px, new keys, API atomic
   rejection/valid endpoint repair). Existing `modeler-key-metadata.spec.ts` retains four
   cases including busy-save behavior. Added model/storage suites are
   `packages/model/src/modeler-keys.test.ts` and
   `packages/storage/src/application-modeler-keys.test.ts`; existing import/storage suites
   gain native roundtrip and applied composite order checks. Gate command on clean HEAD:
   `npm run gate -- --spec tests/e2e/modeler-keys.spec.ts`; coordinator handoff cites the
   resulting `.scratch/gate/<sha-prefix>.json`, not these self-check descriptions as verdict.

## Boundaries and unverified comparison

- Original GUI, Mac operation and 1.4.50 behavioral comparison remain **unverified**. Static
  source evidence does not claim those measurements. Original files/projects were not modified.
- Modern UI deliberately displays existing direction values on non-XK keys, unlike the native
  non-XK `-` column. The source handler nevertheless toggles their A/D values.
- Persistence compares newly introduced errors against the stored draft, retaining malformed
  imported content so it can be repaired rather than making unrelated edits impossible.
- Whole M09 is implementation evidence, not a claim of whole-platform completion or `verified`.

## Review 1 fixes — RV-01 / RV-02 / RV-03

Review target: `469951ccad0b99732a09fdf7c47c6124e8b380f8`; report:
`../.orchestration/m09-1015b2-review1-resume.md`. These are implementation self-checks,
not an independent re-review of the fixes.

- **RV-01:** Key-definition errors now carry structured constraint identity (rule, owning
  key identity, optional member). A repair of SK #2 cannot exempt a newly introduced defect
  in SK #3, even when the displayed message is identical. Unique key IDs own key-level
  defects; ambiguous/ID-less definitions have only exact whole-definition defect retention,
  never positional continuity. Property order is ignored but field/component order is not.
  Table-wide duplicate-ID/PK constraints remain table-scoped; every excess PK is counted.
  Storage regressions cover the imported duplicate-member counterexample, missing-member
  and component-alignment defect transfer, atomic rejection, and a valid standalone repair.
- **RV-02:** The unconditional PK identity/deletion prohibition is scoped to design Modeler
  documents. Runtime Editor can save an independent PK deletion as a draft and recreate it
  under a new Web ID, including an atomic replacement. Pinned Modeler.java 21011–21047
  is not the runtime contract: pinned `../.orchestration/sources/XeadEditor/Editor.java`
  29385–29399 checks relationship/reference/usage dependencies rather than PK type alone.
  Existing explicit relationship membership/endpoint protections are unchanged; runtime
  apply still requires a valid PK. Storage tests retain Modeler PK protection and dependent
  runtime relationship protection; browser regression performs the actual Editor actions.
- **RV-03:** No ID-less key is paired by array position for immutable-type checking. Only
  unique persisted IDs establish key continuity; old sourceTree-free Web keys remain in
  their original metadata-free shape through reorder and deletion/addition. No key ID or
  native metadata is fabricated as a migration shortcut. Storage and Editor browser tests
  cover `[PK, SK, XK] → [PK, XK, SK]`, save/reload, and subsequent deletion/addition.
  This is distinct from SQLite index identity: `indexIdentity` is unchanged. Reapplying a
  legacy key-list reorder preserves sqlite_schema SQL/rootpages, and the existing full
  data/audit/row-version invariance test now also changes an XK's Web ID.

Regressions: `packages/storage/src/application-modeler-keys.test.ts`,
`packages/storage/src/application-modeler-key.test.ts`, and
`tests/e2e/modeler-key-review.spec.ts`. Gate on the clean fix commit includes
`--spec tests/e2e/modeler-keys.spec.ts --spec tests/e2e/modeler-key-metadata.spec.ts
--spec tests/e2e/modeler-key-review.spec.ts --spec tests/e2e/reference-editor.spec.ts`.
The handoff cites the resulting SHA-specific gate JSON. Original GUI/Mac comparison
remains unverified; no original sources or capability ledger were modified.
