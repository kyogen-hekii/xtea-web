# I02 legacy export element/attribute inventory

Batch 1102b. This is an output-authority inventory, not original-tool compatibility evidence.

E = exported from edited typed properties or the canonical owner attribute record. P = preserved from the source tree; no canonical creator/editor for that element/attribute. No indexed element is dropped. Unknown attributes on projected owners are merged; unknown descendants remain source-owned. Removing an owner deliberately removes its descendants. New files have no unrepresented source-only content to invent.

The 533 indexed rows below come from `docs/inventory/details.json` (205 .xead + 328 .xeaf). Each table cell enumerates every attribute separately; page citations refer to the named original PDF. The checked unit inventory test prevents missing scopes/attributes.

## Original-reader contract (review correction, 3537613a)

The E/P table is an attribute-authority inventory, not proof that a Web reimport implies original readability. Whole-file output now also checks the original reader constraints below. Feature-scoped XML helpers deliberately remain separate from this complete-file contract. The follow-up [I02 original-reader table](tasks/I02.md#systematic-original-reader-contract-table) inventories the numeric readers, ID scopes, required dereferences and deliberate caught/defaulted cases in detail; it supersedes the earlier audit's overly broad integer and diagram assumptions.

| Pattern | Source evidence | Whole-file behavior / direct evidence |
| --- | --- | --- |
| Required format number | Modeler.java:6159–6163; Editor.java:2649–2655; both installer Skeleton files declare 1.2 | Materialize missing FormatVersion as 1.2; reject empty, malformed, nonfinite or newer values. XML tests assert presence and finite float parsing. |
| Native integer IDs | Modeler.java:6446, 7980–7995, 8051, 8981–9042, 34740–35040; Editor.java:28978–28989 | Preserve valid imported IDs/spelling; refuse malformed imported IDs and integer overflow. New Web identifiers map deterministically to native Java ints, with matching references. Modeler ID namespaces include global table fields, table-local keys, function-local shared IO kinds and SubjectArea-local DataflowNode/DataflowLine IDs (the original area copy keeps child IDs). Imported signed Java ints retain their full range. Terms/log identities use stable canonical identities, not positions. |
| Required owners | Modeler.java:6257–6259, 6312–6313, 6380–6382; Editor.java:2757–2759, 2776–2778 | Refuse unassigned/missing Table/Function subsystems in both formats, missing Task Role, Role Department, Table TableType/key structure and Process-node Task references. New positive fixtures assign actual owners; negative tests exercise the original dereference conditions. |
| References after ID materialization | Native attribute scopes in this inventory and readers above | Rewrite only documented typed reference attributes (including table/key/field, workflow, IO, diagram and classification links); verify local targets. Unknown XML is retained, never searched heuristically for matching strings. Scope refusal follows actual global reads or active local owners: TableKey and Function IO are not global. Orphan same-name extensions and their descendants stay opaque; tags hidden inside live native owners refuse. |
| Unrepresentable function structures | function-definitions.ts:375–393; XF310 root DetailTable/DetailKeyFields slots | Refuse multiple XF310 details in scoped and whole export; whole export reuses shared function-definition checks for other illegal collections/multiplicity. API test asserts 422, no attachment and unchanged saved state. |
| Canonical deletion | Design Function/Table/TableField/Relationship/key/component attribute scopes | Omitted known unbound attributes are removed; unknown attributes/children stay source-owned. Direct XML tests verify absent DocFile, Summary and Parameters, plus Web reimport as secondary evidence. |
| Required numeric geometry/order/action attributes | Modeler.java:9123–9128, 11868–11870, 14390–14395, 18527–18530, 20252–20253, 20330–20331, 20623, 20647, 25539, 25816, 26090 | New nodes receive documented geometry defaults (boundary 70,70 / 700,500; panel/spool 100,30 / 200,30; box 600/300), numeric field/component order and action values. First TaskFunctionIO.IOIDSeq may be empty (as the normal attachment helper and original guarded reader require); only nonempty suffixes are integers. Original ten-digit fractional TableField order is a Java long, not an int. Malformed consumed geometry, action indent/parent slots, style token ranges and array indices refuse instead of borrowing Web renderer fallbacks. Hidden boundaries, caught SlideNumber defaults, tokenizer semantics and automatic subsystem endpoints retain the original reader behavior. Direct XML assertions check these numeric representations. |
| Runtime DB/font counters and references | Editor.java:28929–28972 parses SubDB ID suffix after 3 chars and PrintFont suffix after 4; 29017–29038 parses Option Index | Runtime executable DB/font IDs are never renamed: reject incompatible counter suffixes/duplicates and missing DB/font references; preserve valid IDs and script strings unchanged. Menu Option Index must be an integer 0–18. |
| Converted design references, including shared modeled content | Shared Menu/reference/system models; Modeler whole-DOM write 8705–8713; scoped fields at 7895–7915 | Menu options/preloads, startup/system-table bindings, Refer targets/key/fetched/source fields and retained companion metadata follow native integer IDs. Explicit aliases remain unchanged, implicit qualifiers follow converted table IDs. Menu-only .xead reimport honors its chosen kind. Readable Function extension bindings follow the same maps; native endpoint keys/shared DataTypes already represent valid UI relationship correspondence. Validate cache equivalence, refusing genuine conflicts. Translate resolvable Function extension references and retain unresolved extension text that Modeler never consumes. XML/reimport and owner API tests cover the boundary. |
| Runtime required controls and local references | Editor.java:30901–30902, 33318, 33428, 39102/39163, 17353–17358, 18700–18725 | Button Position/Number and Phrase/HeaderPhrase/detail FontSize are required native integers; optional CaptionFontSize retains its fallback. Tables, PK fallbacks, detail ownership and field/alias references are checked in the same scopes as the Editor. Direct XML and owner API tests cover omission/clear/invalid values and recovery. |
| Reserved IO boundary and identity collisions | Modeler.java:22969, 23031 treats IOID=0 as a Function boundary; native IO creators start at 1 | Actual IO definitions cannot use reserved ID 0. Export identity collisions refuse explicitly rather than reassigning a previously emitted owner. Term reorder and a deliberately constructed relationship collision have direct tests. |

Modeler native ID projection is export-only: it does not mutate the saved project or original bytes. New table fields and synthesized domains derive IDs from stable owner identities rather than array order. Native integer collisions are explicit refusal states with canonical JSON retained; IDs are not silently shifted to make room for a later owner. Runtime DB/font identifiers are executable content and therefore validated, not silently translated. Imported IDs remain distinct from visible SortKey/Name/Alias metadata; Web field aliases and function SortKey retain their authored identifiers where the native internal ID must be materialized. Original execution remains blocked by X2/X3, not declared verified.

## modeler/help/XeadFileFormat.pdf

| Element scope | PDF page(s) | E: edited model attributes | P: source-only attributes / reason |
| --- | --- | --- | --- |
| `System` | 1 | `Name`, `Descriptions`, `Version`, `RefFiles`, `DocFileFormat`, `DDLCommentMark`, `DDLSectionMark`, `DDLAdditionalParms`, `DDLCommentWithAlias`, `DDLIgnoreFK`, `FormatVersion` | ? |
| `System/Department` | 1 | `ID`, `Name`, `Descriptions`, `SortKey` | ? |
| `System/TaskType` | 1 | `ID`, `Name`, `Descriptions`, `SortKey` | ? |
| `System/TableType` | 1 | `ID`, `Name`, `Descriptions`, `SortKey` | ? |
| `System/DataType` | 1 | `ID`, `Name`, `BasicType`, `Length`, `Decimal`, `SQLExpression`, `SortKey` | ? |
| `System/FunctionType` | 1 | `ID`, `Name`, `Descriptions`, `SortKey` | ? |
| `System/Terms` | 1 | `ID`, `Header`, `HtmlFileName`, `Descriptions`, `SortKey` | ? |
| `System/MaintenanceLog` | 1 | `ID`, `Headder`, `Descriptions`, `SortKey` | ? |
| `System/SubjectArea` | 1 | `ID`, `Name`, `Descriptions`, `BoundaryPosition`, `BoundarySize`, `SortKey` | `BoundarySetting` ? no canonical projection; retained with parent/source |
| `System/SubjectArea/DataflowNode` | 1 | `ID`, `Name`, `NameExt`, `Position`, `SlideNumber`, `TaskID`, `Type`, `EventPos`, `Descriptions` | ? |
| `System/SubjectArea/DataflowLine` | 1, 2 | `ID`, `Name`, `NameExt`, `ImageType`, `NodeID1`, `NodeID2`, `ShowArrow1`, `ShowArrow2`, `TerminalPosIndex1`, `TerminalPosIndex2`, `SlideNumber` | ? |
| `System/Role` | 2 | `ID`, `Name`, `DepartmentID`, `Descriptions`, `SortKey` | ? |
| `System/Task` | 2 | `ID`, `Name`, `Event`, `TaskTypeID`, `Descriptions`, `RoleID`, `SortKey` | ? |
| `System/Task/TaskAction` | 2 | `ExecuteIf`, `Label`, `Descriptions`, `IndentLevel`, `SortKey` | ? |
| `System/Task/TaskAction/TaskFunctionIO` | 2 | `FunctionID`, `IOID`, `IOIDSeq`, `Operations`, `SortKey` | ? |
| `System/Subsystem` | 2 | `ID`, `Name`, `Descriptions`, `DatamodelDescription`, `SortKey` | ? |
| `System/Subsystem/SubsystemTable` | 2 | `TableID`, `BoxPosition`, `ExtDivLoc`, `IntDivLoc`, `ShowOnModel`, `ShowInstance`, `Instance` | ? |
| `System/Subsystem/SubsystemTable/Instance` | 2 | ? | `Text`, `SortKey` ? no canonical projection; retained with parent/source |
| `System/Subsystem/SubsystemRelationship` | 2 | `RelationshipID`, `TerminalIndex1`, `TerminalIndex2`, `ShowOnModel` | ? |
| `System/Table` | 2 | `ID`, `Name`, `SynchFile`, `Descriptions`, `TableTypeID`, `SubsystemID`, `Alias`, `SortKey` | ? |
| `System/Table/TableField` | 2 | `ID`, `Name`, `Alias`, `Descriptions`, `AttributeType`, `DataTypeID`, `ShowOnModel`, `NotNull`, `NoUpdate`, `Default`, `SortKey` | ? |
| `System/Table/TableKey` | 2 | `ID`, `Type`, `SortKey` | ? |
| `System/Table/TableKey/TableKeyField` | 2 | `FieldID`, `AscDesc`, `SortKey` | ? |
| `System/Relationship` | 3 | `ID`, `Type`, `Table1ID`, `Table2ID`, `TableKey1ID`, `TableKey2ID`, `ExistWhen1`, `ExistWhen2` | ? |
| `System/Function` | 3 | `ID`, `Name`, `Summary`, `Parameters`, `Return`, `DocFile`, `Descriptions`, `FunctionTypeID`, `SubsystemID`, `SortKey` | ? |
| `System/Function/FunctionUsedByThis` | 3 | `FunctionID`, `LaunchEvent`, `SortKey` | ? |
| `System/Function/IOPanel` | 3 | `ID`, `Name`, `Descriptions`, `ImageText`, `Background`, `Size`, `FontSize`, `SortKey` | ? |
| `System/Function/IOPanel/IOPanelStyle` | 3 | ? | `Value` ? no canonical projection; retained with parent/source |
| `System/Function/IOPanel/IOPanelField` | 3 | `Name`, `Label`, `IOType`, `Descriptions`, `SortKey` | ? |
| `System/Function/IOWebPage` | 3 | `ID`, `Name`, `Descriptions`, `FileName`, `SortKey` | ? |
| `System/Function/IOWebPage/IOWebPageField` | 3 | `Name`, `Label`, `IOType`, `Descriptions`, `SortKey` | ? |
| `System/Function/IOSpool` | 3 | `ID`, `Name`, `Descriptions`, `ImageText`, `Background`, `Size`, `FontSize`, `SortKey` | ? |
| `System/Function/IOSpool/IOSpoolStyle` | 3 | ? | `Value` ? no canonical projection; retained with parent/source |
| `System/Function/IOSpool/IOSpoolField` | 3 | `Name`, `Label`, `Descriptions`, `SortKey` | ? |
| `System/Function/IOTable` | 3 | `ID`, `Position`, `NameExtension`, `Descriptions`, `TableID`, `OpC`, `OpR`, `OpU`, `OpD`, `SortKey` | ? |
| `System/Function/IOTable/IOTableField` | 4 | `FieldID`, `Descriptions` | ? |

## driver/help/XeafFileFormat.pdf

| Element scope | PDF page(s) | E: edited model attributes | P: source-only attributes / reason |
| --- | --- | --- | --- |
| `System` | 1 | `Name`, `Remarks`, `Version`, `FormatVersion`, `DatabaseName`, `DatabaseUser`, `DatabasePassword`, `DBCP`, `AppServerName`, `VariantsTable`, `UserTable`, `NumberingTable`, `UserVariantsTable`, `SessionTable`, `SessionDetailTable`, `TaxTable`, `CalendarTable`, `CurrencyTable`, `CurrencyDetailTable`, `AutoConnectToEdit`, `EditorUser`, `EditorUserPassword`, `DriverVMOptions`, `ProxyIP`, `ProxyPort`, `SkipModuleCheck`, `SkipPreload`, `SmtpHost`, `SmtpPort`, `SmtpUser`, `SmtpPassword`, `SmtpAdminEmail`, `ImageFileFolder`, `OutputFolder`, `SystemFont`, `HashFormat`, `WelcomePageURL`, `DateFormat`, `LoginScript`, `ScriptFunctions` | ? |
| `System/SubDB` | 1 | `ID`, `Name`, `User`, `Password`, `DBCP`, `Description` | ? |
| `System/PrintFont` | 1 | `ID`, `FontName`, `PDFFontName`, `PDFEncoding` | ? |
| `System/MaintenanceLog` | 1 | `ID`, `Header`, `Descriptions`, `SortKey` | ? |
| `System/Menu` | 1 | `ID`, `Name`, `FunctionsToBeLoaded`, `HelpURL` | ? |
| `System/Menu/Option` | 1 | `FunctionID`, `Index`, `Name` | ? |
| `System/Subsystem` | 1 | `ID`, `Name`, `Remarks` | ? |
| `System/Table` | 1 | `ID`, `Name`, `DB`, `ModuleID`, `Remarks`, `SubsystemID`, `UpdateCounter`, `DetailRowNumberAuto` | ? |
| `System/Table/Field` | 1, 2 | `ID`, `Name`, `ColumnName`, `Order`, `Remarks`, `Type`, `Size`, `Decimal`, `Nullable`, `NoUpdate`, `TypeOptions` | ? |
| `System/Table/Key` | 2 | `Type`, `Fields` | ? |
| `System/Table/Refer` | 2 | `Order`, `ToTable`, `TableAlias`, `ToKeyFields`, `WithKeyFields`, `Fields` | ? |
| `System/Table/Script` | 2 | `Name`, `Order`, `EventP`, `EventR`, `Hold`, `Text` | ? |
| `System/Function[XF000]` | 2 | `ID`, `Type`, `SubsystemID`, `Name`, `TimerOption`, `TimerMessage`, `ServiceName`, `Script` | ? |
| `System/Function[XF100]` | 2 | `ID`, `Type`, `SubsystemID`, `Name`, `PrimaryTable`, `KeyFields`, `OrderBy`, `FixedWhere`, `DetailFunction`, `ParmType`, `ParmAdditional`, `InitialListing`, `ProcessRowIfOnlyOne`, `Size`, `InitialReadCount`, `InitialMsg` | ? |
| `System/Function[XF100]/Column` | 2 | `DataSource`, `Order`, `FieldOptions` | ? |
| `System/Function[XF100]/Filter` | 2 | `DataSource`, `Order`, `FieldOptions` | ? |
| `System/Function[XF100]/Button` | 2 | `Position`, `Number`, `Caption`, `Action` | ? |
| `System/Function[XF110]` | 2 | `ID`, `Type`, `SubsystemID`, `Name`, `PrimaryTable`, `KeyFields`, `OrderBy`, `FixedWhere`, `Size`, `InitialReadCount`, `InitialListing`, `InitialMsg`, `BatchTable`, `BatchKeyFields`, `BatchWithKeyFields`, `BatchRecordFunction`, `BatchRecordFunctionMsg` | ? |
| `System/Function[XF110]/Column` | 2 | `DataSource`, `Order`, `FieldOptions` | ? |
| `System/Function[XF110]/Filter` | 2 | `DataSource`, `Order`, `FieldOptions` | ? |
| `System/Function[XF110]/BatchField` | 2 | `DataSource`, `Order`, `FieldOptions` | ? |
| `System/Function[XF110]/Button` | 2, 3 | `Position`, `Number`, `Caption`, `Action` | ? |
| `System/Function[XF200]` | 3 | `ID`, `Type`, `SubsystemID`, `Name`, `PrimaryTable`, `KeyFields`, `FixedWhere`, `FunctionAfterInsert`, `Size`, `UpdateOnly`, `InitialMsg`, `DataName` | ? |
| `System/Function[XF200]/Field` | 3 | `DataSource`, `Order`, `FieldOptions` | ? |
| `System/Function[XF200]/Tab` | 3 | `Caption` | ? |
| `System/Function[XF200]/Tab/TabField` | 3 | `DataSource`, `Order`, `FieldOptions` | ? |
| `System/Function[XF200]/Button` | 3 | `Position`, `Number`, `Caption`, `Action` | ? |
| `System/Function[XF290]` | 3 | `ID`, `Type`, `SubsystemID`, `Name`, `PrimaryTable`, `KeyFields`, `PageSize`, `Direction`, `Margins`, `WithPageNumber` | ? |
| `System/Function[XF290]/Phrase` | 3 | `Block`, `Order`, `Value`, `Alignment`, `AlignmentMargin`, `SpacingAfter`, `FontID`, `FontSize`, `FontStyle` | ? |
| `System/Function[XF300]` | 3 | `ID`, `Type`, `SubsystemID`, `Name`, `HeaderTable`, `HeaderKeyFields`, `FixedWhere`, `HeaderFunction`, `HeaderParmAdditional`, `Size`, `StructureTable`, `StructureUpperKeys`, `StructureChildKeys`, `StructureOrderBy`, `StructureRootText`, `StructureNodeText`, `StructureNodeDefaultIcon`, `StructureNodeIconsFieldID`, `StructureNodeIconsFieldValues`, `StructureNodeIcons`, `StructureViewWidth`, `StructureViewTitle` | ? |
| `System/Function[XF300]/Field` | 3 | `DataSource`, `Order`, `FieldOptions` | ? |
| `System/Function[XF300]/Detail` | 3, 4 | `Caption`, `Order`, `Table`, `KeyFields`, `HeaderKeyFields`, `OrderBy`, `FixedWhere`, `DetailFunction`, `ParmType`, `ParmAdditional`, `InitialReadCount`, `InitialListing`, `InitialMsg` | ? |
| `System/Function[XF300]/Detail/Column` | 4 | `DataSource`, `Order`, `FieldOptions` | ? |
| `System/Function[XF300]/Detail/Filter` | 4 | `DataSource`, `Order`, `FieldOptions` | ? |
| `System/Function[XF300]/Detail/Button` | 4 | `Position`, `Number`, `Caption`, `Action` | ? |
| `System/Function[XF310]` | 4 | `ID`, `Type`, `SubsystemID`, `Name`, `HeaderTable`, `HeaderKeyFields`, `HeaderFixedWhere`, `DetailTable`, `DetailKeyFields`, `DetailFixedWhere`, `DetailOrderBy`, `StartInAddMode`, `Size`, `InitialMsg` | ? |
| `System/Function[XF310]/Field` | 4 | `DataSource`, `Order`, `FieldOptions` | ? |
| `System/Function[XF310]/Column` | 4 | `DataSource`, `Order`, `FieldOptions` | ? |
| `System/Function[XF310]/AddRowListColumn` | 4 | `DataSource`, `Order`, `FieldOptions` | ? |
| `System/Function[XF310]/AddRowListButton` | 4 | `Position`, `Number`, `Caption`, `Action` | ? |
| `System/Function[XF310]/Button` | 4 | `Position`, `Number`, `Caption`, `Action` | ? |
| `System/Function[XF390]` | 4 | `ID`, `Type`, `SubsystemID`, `Name`, `HeaderTable`, `HeaderKeyFields`, `HeaderFixedWhere`, `DetailTable`, `DetailKeyFields`, `DetailFixedWhere`, `DetailOrderBy`, `PageSize`, `Direction`, `Margins`, `WithPageNumber` | ? |
| `System/Function[XF390]/HeaderPhrase` | 4 | `Block`, `Order`, `Value`, `Alignment`, `AlignmentMargin`, `SpacingAfter`, `FontID`, `FontSize`, `FontStyle` | ? |
| `System/Function[XF390]/Column` | 4 | `DataSource`, `Order`, `Width`, `Alignment`, `FieldOptions` | ? |
| `System/Function[XF390]/Detail` | 4, 5 | `Caption`, `CaptionFontSize`, `CaptionFontStyle`, `Order`, `Table`, `KeyFields`, `HeaderKeyFields`, `OrderBy`, `FixedWhere`, `FontID`, `FontSize`, `FontStyle` | ? |
| `System/Function[XF390]/Detail/Column` | 5 | `DataSource`, `Order`, `Width`, `Alignment`, `FieldOptions` | ? |

## Additional source-backed and extension boundaries

- Editor.java:28989 writes MaintenanceLog@Headder (not the PDF's Header); 29056 writes Option@OptionName (not the PDF's Name). Both PDF spellings remain in the attribute record; typed editing uses the Java spelling. No automatic spelling correction or deletion.
- Editor.java:4893?4914 includes BINARY, VARBINARY, BLOB and BYTEA Field types. ByteaTypeField is a table-field attribute (Table.HTML and existing S03 projection), not a screen Field option. All are exported verbatim from edited canonical fields and tested through reimport. TIMESTAMP/DATETIME are the existing semantic alias.
- DataType@Descriptions, DataflowNode@RoleID/ImageType, IOPanel/IOSpool style descendants, arbitrary extension elements/attributes, comments and processing instructions inside System are preserved; descriptor-backed extras are editable. Source-only values are never guessed for new files.
- .xead has logical BasicType values SignedNumber/UnsignedNumber/String/Date/Boolean/Object, not runtime BYTEA/BINARY/BLOB physical words. Existing shared conversion exports supported physical types through a logical domain plus SQLExpression. Unsupported physical-to-logical conversions fail explicitly: select Object with explicit SQLExpression for a design object. No claim that a physical binary type and a Modeler Object are interchangeable.
- Native Modeler domain/workflow/relationship definitions in a runtime document, runtime screen controls in a design document, missing/duplicate system-child identities, Web-only enforced references, unrepresentable System script events, multiple/held Function execute scripts, and XF310 independent detail-header mappings/detail-only controls are refused rather than silently flattened. Canonical JSON remains the lossless alternative. Web AddRowList mapping attributes are retained as explicit Web extensions; original support is after M1 (X1).
- Literal `#EOL#` in decoded descriptions or script text cannot be represented by the native reserved-token format and is refused instead of silently becoming a line break; canonical JSON remains available. Imported token-encoded line breaks still round trip normally.
- XML Name/Char validation, unique provenance, field/key/reference ownership and missing targets are checked before bytes are returned. Unknown definition attributes do not authorize programs/network/file access.
- Source encoding is preserved for UTF-8, CP932, UTF-16LE/BE, including a BOM when present. CP932 unrepresentable edits refuse output and the UI offers explicit UTF-8. Originals themselves write UTF-8 (Editor.java:28255?28263; Modeler.java:8705?8713). XML lexical quote/CDATA/indentation/self-closing spelling and physical CRLF are not byte-round-trip promises; decoded text/attribute line breaks, #EOL# semantics, unknown child order and IDs are. Exact bytes remain available separately.
- Validation in the original Modeler is blocked by X2. Original-tool execution/meaning comparison is after M1 under X3. These are not automated Web verification claims.
