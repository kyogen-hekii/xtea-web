# Native definition foundation

This change projects previously retained Modeler elements into a versioned, Zod-validated `ModelDocument.nativeDefinitions` collection. It does not change capability ledger status or claim original-runtime verification.

## Source contract

Read-only source: XeadModeler `68f1535b1c5dd80a327dfced37be401ecd3093c9`, available in the coordinating checkout's `.scratch/inventory-sources`. `DialogScan.java` 646–938 supplies scan attributes, including the exclusion of Process DataflowNode Name/NameExt. `Modeler.java` 20238–20345, 21233–21330 and 34785–35380 supplies creation/copy readers and writers; Task and Role are System children, not nested under one another. `DialogImportXEAD.java` 1203–1415 and 2265–2515 supplies I/O and task/call-site attribute copies. Modeler saves its DOM; SortKey is a display ordering attribute, not a unique identity. The distribution's Shift_JIS `modeler/help/MainMenu.HTML` describes scan/replace. M17's source inventory remains the scan scope contract.

## Descriptor table

Paths are relative to System. Attribute lists specify deterministic insertion order for new attributes; existing XML attribute and child order are retained. Native keys below are business references, **not** the canonical identity. All native-definition entries use `native:<source-node-id>` on import, or an independently generated UUID for Web creation. ID-less and duplicate-ID elements remain separate. Parent IDs refer to canonical entries, `$system`, or a source/canonical Function anchor.

| Kind | Native path | Native key | Ordered canonical attributes |
| --- | --- | --- | --- |
| Department | Department | ID | ID, Name, Descriptions, SortKey |
| TaskType | TaskType | ID | ID, Name, Descriptions, SortKey |
| TableType | TableType | ID | ID, Name, Descriptions, SortKey |
| FunctionType | FunctionType | ID | ID, Name, Descriptions, SortKey |
| DataType | DataType | ID | ID, Name, BasicType, SortKey, Length, Decimal, SQLExpression, Descriptions |
| SubjectArea | SubjectArea | ID | ID, Name, Descriptions, SortKey, BoundaryPosition, BoundarySize |
| DataflowNode | SubjectArea/DataflowNode | ID | ID, Name, Type, EventPos, RoleID, NameExt, SlideNumber, TaskID, Position, ImageType, Descriptions |
| DataflowLine | SubjectArea/DataflowLine | ID | ID, ImageType, Name, NameExt, NodeID1, NodeID2, ShowArrow1, ShowArrow2, TerminalPosIndex1, TerminalPosIndex2, SlideNumber |
| Role | Role | ID | ID, Name, Descriptions, SortKey, DepartmentID |
| Task | Task | ID | ID, Name, Descriptions, SortKey, Event, RoleID, TaskTypeID |
| TaskAction | Task/TaskAction | none | Label, IndentLevel, SortKey, ExecuteIf, Descriptions |
| TaskFunctionIO | Task/TaskAction/TaskFunctionIO | FunctionID, IOID, IOIDSeq | FunctionID, IOID, IOIDSeq, Operations, SortKey |
| FunctionUsedByThis | Function/FunctionUsedByThis | FunctionID | FunctionID, LaunchEvent, SortKey |
| IOPanel | Function/IOPanel | ID | ID, Name, SortKey, Descriptions, ImageText, Background, Size, FontSize |
| IOPanelField | Function/IOPanel/IOPanelField | none | Name, Label, IOType, Descriptions, SortKey |
| IOWebPage | Function/IOWebPage | ID | ID, Name, SortKey, Descriptions, FileName |
| IOWebPageField | Function/IOWebPage/IOWebPageField | none | Name, Label, IOType, Descriptions, SortKey |
| IOSpool | Function/IOSpool | ID | ID, Name, SortKey, Descriptions, ImageText, Background, Size, FontSize |
| IOSpoolField | Function/IOSpool/IOSpoolField | none | Name, Label, Descriptions, SortKey |
| IOTable | Function/IOTable | ID | ID, Position, NameExtension, SortKey, Descriptions, TableID, OpC, OpR, OpU, OpD |
| IOTableField | Function/IOTable/IOTableField | FieldID | FieldID, Descriptions |

`nativeDefinitionDescriptors` drives schema generation, path projection, child ownership, attribute overlays and scan attributes for 20 kinds. DataType uses its existing `domains.entries` canonical model, with a source ID for unambiguous native association and scan addressing. SortKey/Descriptions remain in its existing attributes bag; no duplicate editable DataType collection is introduced. Native ID text is retained even when missing or duplicated. Web-created domain IDs retain their existing semantics.

## Round-trip and editing contract

- `applicationFromLegacy` projects supported exact paths. Unknown elements, attributes and text remain in immutable sourceTree. Parsed XML records ordered text/child/comment/instruction content, preserving mixed content as well as normal element order.
- `newNativeDefinition` creates the same typed entries used by import. Canonical IDs survive array reorder, name changes and save/reload. They are document-local: a fresh import is a new identity session.
- `exportNativeDefinitionTree` / `exportNativeDefinitionsXml` overlay canonical definitions on a cloned source tree. Missing optional attributes stay missing; removing a known canonical attribute removes it on export. Reordering changes managed child slots, preserving unknown siblings. Deleting a parent requires deleting/reparenting its canonical children. Missing/forged source IDs and invalid parent kinds fail closed.
- DataType bound properties write back through the existing domain model. An unchanged Length such as `010` stays `010`; missing optional fields are not synthesized. Unknown attributes/children remain unchanged.
- `scanEntries`, `scanHits`, `editScanText`, replacement preview/apply and bookmark owners use stable canonical addresses. IDs, references, unknown attributes and sourceTree are not scan-editable. DataflowNode Process Name/NameExt are deliberately excluded. Blank native owners remain bookmarkable.
- `definition-search.ts` exposes the same engine as `definitionScanEntries`, `definitionScanHits`, `editDefinitionScanText`, `previewDefinitionScanReplacement`, and `applyDefinitionScanReplacement`, so Editor scan work can use the canonical foundation without a second mapping.
- Optional `nativeDefinitions` supports old saved JSON. `nativeDefinitionsOf` projects old retained trees; first scan edit materializes the versioned collection. An explicit empty collection means intentional deletion and is not backfilled. Existing storage persists the collection and its IDs through its normal revision and execution-busy guards.

## Verification

`packages/legacy-import/src/native-definitions.test.ts`: descriptor/scan inventory, bundled mini.xead and synthetic semantic round trips, all 20 new kinds, mixed text, comments, unknown attributes/children, absent/duplicate native IDs, Process exclusions, literal replacement, unchanged provenance, reorder/rename, Web creation, optional attribute removal, deletion, old-save migration and invalid identity/parent rejection. `packages/storage/src/application-native-definitions.test.ts`: imported/Web draft save/reopen, source preservation, stale revision rejection and in-progress execution save rejection. Existing legacy import, model and affected storage suites are also run.

No UI was added. Per delegated-worker procedure, changes remain uncommitted and no gate or browser tests are run here; the coordinator owns commit and gate evidence.

The optional `XTEA_NATIVE_SAMPLE` test also passed against the distribution's `samples/MfgOrder/MfgOrder.xead`, including attribute order and complete mixed-content semantics. One existing subprocess test in `packages/model/src/model-maintenance.test.ts` cannot start tsx in this sandbox: Node's `os.userInfo()` fails with `uv_os_get_passwd ENOMEM` before loading application code. The same startup failure was reproduced directly. The remaining related suites pass with that file explicitly excluded; no existing test was edited to hide the environment failure.

## Known boundaries

- Export is a foundation library API, not a full-Modeler export endpoint. It writes the described native kinds and domains. Other already-projected canonical areas (tables, relationships, system metadata, runtime screens, etc.) remain outside this export API's edit contract; their imported XML is preserved. A complete application exporter must compose their adapters before exposing general export UI.
- This checkout has the earlier runtime `definitionSearch`/name-only replacement UI, not the later E14 whole-definition scanner. Shared definition scan entry points are provided; wiring a separate E14 branch's UI remains integration work. The existing Modeler whole-scan editor consumes these new entries automatically. This does not complete all M17/E14 acceptance criteria.
- Older sourceTree JSON did not record mixed-content positions. Export refuses an old element containing both non-whitespace text and children; reimport the original XML to recover ordering. XML declaration formatting, entity spelling, CDATA delimiters and document-level comments outside System are not byte-preserved; element/attribute/text semantics are the guarantee.
- Unknown native attributes, styles and unrecognized paths are retained, not promoted to editable definitions. Reference integrity/business semantics and dedicated graph/task/I/O editors belong to M18–M30. Native duplicate business IDs remain ambiguous references even though canonical editing addresses are unique.
- Original desktop execution, native GUI reopen and macOS behavior remain unverified.
