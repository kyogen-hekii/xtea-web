# Filter prompt lists (R27)

## Source and scope

The help location is `driver/help/Function100.HTML`, Filter “・プロンプト”, line 91, indexed by [manual-coverage.json](inventory/manual-coverage.json). The source manifest pins Driver `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef` (1.3.34). Implementation follows the supplied fixed sources:

- `XF100.java` 3225–3335: BOOLEAN before prompt selection; LIST0 input assist; LIST1 adds blank, LIST2 does not; KUBUN before VALUES before refer-record lists. Refer lists match both target table and alias, order by the displayed field and **do not** use DISTINCT.
- `XF300.java` 5753–5890: the same precedence and list rules for each detail tab.
- `XFUtility.java` 5582–5716 (`XFInputAssistField`): SELECT DISTINCT field ORDER BY field, then trim; case-sensitive `startsWith`; Right completes the first prefix candidate; Enter learns new input and sorts the in-memory list; Escape hides suggestions. Empty input does not open suggestions.
- `XFTableOperator.java` 1079–1100: SQL NULL becomes empty string; string values use Java `trim()`.
- `XF100.java` 3533–3616: selection input/parameter mapping. KUBUN uses code identity, not display label.
- `XFUtility.java` 6321–6335: BOOLEAN tokenization skips empty semicolon tokens, with an omitted false code represented by empty string.

The existing [field comparison](inventory/driver-field-reference.md) establishes VALUES/KUBUN/BOOLEAN code/label behavior for the distribution, but probes XF200 controls, **not** XF100/XF300 prompt lists. No new 1.3.36 binary/UI comparison, Mac operation or independent review is claimed here. The distribution help's indexed location is used; its original HTML is not present in the supplied source directory. Prompt filter ordering, duplicate handling, initialization and keyboard behavior are source-backed, not marked distribution-verified.

## Runtime contract

`packages/model/src/prompt-list.ts` interprets canonical filter options. `packages/storage/src/application-prompt-list.ts` derives indexed candidate lists from the trusted active function/document/table. Repeated sources can have distinct modes. KUBUN reads the configured UserVariantsTable with a bound classification ID; VALUES retains literal order and duplicates; reference choices match the active reference alias; assist reads the actual resolved table with DISTINCT **before** trimming. CHAR codes are unpadded and decimal codes retain exact scale/precision.

Candidates travel with filter preparation and list pages (`filterPromptLists`). All ordinary list, retained selection and detail-tab queries compile through `application-query.ts`; submitted filter/parameter values are checked against current candidates, so removed/foreign codes cannot broaden a search. Existing execution revision, owner and step checks remain in force; no client-supplied table, alias or candidate definitions are accepted.

Prompt-only filter fields are excluded from the separate display/edit `screenChoices` pass: its VALUES/KUBUN/BOOLEAN ordering must not re-read a lower-priority candidate source after the filter chose BOOLEAN or input assist. Display columns, edit fields and ordinary filters still use their existing choice handling. `application-prompt-list-edge.test.ts` exercises both BOOLEAN+KUBUN and LIST0+KUBUN with an oversized unused classification through public metadata, ordinary/retained XF100 and both XF300 tabs; it also checks that a visible VALUES column is unchanged and a real edit field still reports its required KUBUN limit.

`apps/web/src/PromptListFilter.tsx` supplies editable accessible prefix assistance and native selects. The shared `MetadataFilters` wiring covers ordinary FunctionRunner, retained FunctionPrompt and existing HeaderDetailRunner detail filters. Existing draft/query retention preserves selected codes over searches, child return, tab switches and browser reload. Editor's existing canonical option inputs save/reload these options without new application-specific branches.

Safety differences are explicit:

- LIST2 defaults to the first usable candidate, has no blank choice, and rejects explicit blank/null/unregistered API values. Actual empty candidate codes are omitted from LIST2, preserving the checklist's no-blank contract. LIST1 remains optional independent of business-field nullability.
- Empty required lists render disabled with “候補がありません”; an omitted value yields zero rows, never an unrestricted search. This restriction is outside adjacent OR groups. Explicit invalid values still fail. The original `setSelectedIndex(0)` on an empty combo can throw; this crash is not reproduced.
- Unknown selection values are rejected rather than silently retaining an old selection. Assist remains editable, including new values; it does not pretend the original assist getter's selected-index/text ambiguity is a verified UI match.
- BOOLEAN takes precedence over all prompt modes and retains the existing filter's distinct unspecified/empty-false behavior.
- More than 1000 candidates fails visibly without truncation. Ambiguous aliases, non-reference LIST1/2 without KUBUN/VALUES, virtual SQL candidate fields and unbound or unsupported external dialects fail explicitly.

PostgreSQL candidate fields use the shared mapped table adapter ([configuration](tasks/M2-EXTDB.md)); the target database's collation orders the results. LIST1/2 can share one projection within a request, while LIST0 uses its own DISTINCT projection. No sample-specific or guessed connection is substituted. Binary projections and virtual SQL candidate fields without a source-backed executable SELECT expression are refused instead of silently converting or dropping values.

## Numbered checklist / test mapping

| R27 criterion | Implementation | Focused evidence |
| --- | --- | --- |
| 1. Prefix editable assistance, matching/order/duplicates | model suggestions + candidate service + PromptListFilter | `packages/model/src/prompt-list.test.ts`: precedence and case-sensitive prefixes; `packages/storage/src/application-prompt-list-edge.test.ts`: DISTINCT-before-trim; `apps/web/src/PromptListFilter.test.tsx`: Right/arrows/Enter/Escape/new entries; browser Editor scenario |
| 2. Optional/required initialization, empty/invalid safety | promptListValue + compileQuery + select UI | `packages/storage/src/application-prompt-list.test.ts`: blank/null/invalid/empty/parameter rejection; edge tests: exact decimal candidates and BOOLEAN override; UI test: first required item/no blank/disabled empty; browser empty scenario |
| 3. KUBUN/VALUES/refer candidates, identities/types/nulls/ownership | indexed trusted service + shared variant adapter | storage tests: renamed and imported definitions, alias resolution, ordering/duplicates/NULL, integer/decimal values, removed candidates, ambiguous aliases, >1000 error, external DB rejection. PostgreSQL mapped reads and visible refusals: `packages/storage/src/external-database.test.ts` |
| 4. Canonical/imported/web, XF100/XF300 retention and safe requests | AppPage/selection metadata + three MetadataFilters call sites | storage tests: native XEAF projection, direct and retained XF100, two XF300 tabs, revision/foreign owner/stale step/closed run rejection; browser scenarios: Editor save/reload, search/reload/child return and independent XF300 tab values |
| 5. Focused source-backed checks and Editor persistence | dedicated fixture, unit and browser tests | `tests/fixtures/prompt-list.ts`; `tests/e2e/prompt-list.spec.ts` (three scenarios above); imported fixture in storage test has a distinct native document/function structure; edge fixture uses a differently keyed nullable code table |

Run the task gate on the committed revision: `npm run gate -- --spec tests/e2e/prompt-list.spec.ts`. The generated `.scratch/gate/<sha-prefix>.json` is the verdict; this document is a source/implementation/test mapping, not a progress or independent-review record.
