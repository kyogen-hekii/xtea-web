# M2-G3XML — I01 / E01

Both items remain **partial**. This chunk adds complete **PDF-index path classification**, selected lossless writeback fixes, and native metadata authoring. It does not certify all native execution semantics, full fidelity on legacy releases, or every nested Editor attribute.

## Sources and version boundaries

- Recovered the official [Modeler 1.4.50 ZIP](https://dbc.in.coocan.jp/XTeaModelerInstaller1_4_50.zip) and [Editor/Driver 1.3.36 ZIP](https://dbc.in.coocan.jp/XTeaDriverInstaller230127.zip). All 24 Modeler and 25 Driver entries present in the distribution and listed under those prefixes matched [sources.json](../inventory/sources.json), including both format PDFs and all relevant HTML. Read CP932 HTML with original line positions: `driver/help/Index.html` 27–35, `MainMenu.HTML` 23, 37–50, 68, `System.HTML` 32–34, 170; `Table.HTML` and `Function*.HTML` with the scopes in [E11's recovered-help matrix](E11-evidence.md). PDF paths below use the hash-matched page/attribute transcription in [details.json](../inventory/details.json); they were not independently re-extracted from the PDF in this worktree.
- Hash-matched pinned Modeler 1.4.49 `Modeler.java` (`68f1535b…`): 47111, 56791 read/write plural `DatamodelDescriptions`; 52625 copies `IntDivLoc`. Editor 1.3.34 `Editor.java` (`ee19a276…`): 32573, 33277, 33559, 41569–41573, 67383 show `Remarks` and `#EOL#` semantics; 32985–32991 and 33145–33177 show menu preload/caption spellings; 38155 migrates `TableRowNoWidth`. Driver 1.3.34 (`6c077773…`): `XFUtility.java` 2437, 2493 reads range lookup `ActiveWhere`/`RangeKey`; `Session.java` 1242 reads `OptionName`; `XF390.java` 743–747 reads canonical `RowNoWidth`. See [E11](E11-evidence.md#scope-and-source-boundary) for function field/script string `Order` vs physical `Button` ordering. The 1.3.34 pins do not prove when a setting first appeared in the distribution.
- Distribution inputs were inspected read-only, without installing or running Java. Sample scanning collected element paths and attribute **names**, not sample data; no binaries/content were added to Git. Separate CONCEPTWARE [MfgOrder archive](https://dbc.in.coocan.jp/MfgOrder160627.zip) supplied the paired design/runtime case. Physical XML `FormatVersion` is independent of product version.

| Input | XML FormatVersion | Paths / scoped attribute names | SHA-256 prefix |
| --- | --- | --- | --- |
| Both distribution `Skeleton.xead` copies (same bytes) | 1.2 | 27 / 163 | `f8bbaf8a25114cae` |
| Driver distribution `Skeleton.xeaf` | 1.2 | 25 / 165 | `c3f1399cb7eb8776` |
| Modeler distribution `MfgOrder.xead` | 1.2 | 30 / 177 | `24b718dfea0c1353` |
| CONCEPTWARE `MfgOrder.xead` | 1.2 | 30 / 177 | `31af1fe317c661f5` |
| CONCEPTWARE `MfgOrder.xeaf` | 1.2 | 42 / 315 | `f4b73b36abd8398a` |
| Repository `mini.xead`, `mini.xeaf` (synthetic compatibility fixtures) | 1 | 13 / 36; 20 / 59 | `ee09250d860fd08d`; `5863bb320abeccae` |
| Repository `department-data.xeaf` | 1.2 | 10 / 34 | `8fda242b2cd26d89` |

The baseline applies to the observed 1.2 dialect; the synthetic format-1 fixtures establish accepted inputs, not a separate original format-1 schema. No earlier version manual was found in the indexed corpus. Native classification is diagnostic only, not a filter or a claim about availability for a particular `FormatVersion`.

## I01 — import coverage and writeback

- `native-paths.ts` and the existing `functionAttributeMatrix` classify scopes by document dialect and documented function type. `importLegacyFiles` reports documented-but-unlisted slots separately from extensions (including attributes under opaque nesting). It preserves raw bytes and `sourceTree` and does not emit values in the new diagnostics. Old import summaries without classification still load. `LegacyWorkspace.tsx` displays the distinction under “未変換の設定”; a documented row there is **not** an unsupported-runtime verdict.
- `runtime-native-values.ts`, `function-export.ts`, `project-export.ts`: preserve original valid `Order` lexemes and physical child slots on attribute-only edits for runtime table fields/scripts and ordered function children. Genuine reorder/add/delete or invalid/missing native order uses the existing zero-padded export. Mixed text, CDATA, unknown descendants and interleaved siblings remain attached to source identities. Buttons are still in physical order. The function overlay no longer treats unprojected out-of-type Tab/BatchField/Detail/alternate phrase elements as deletions merely because no corresponding canonical collection exists. It refuses type changes at export when an opaque child would become a native managed slot.
- `application.ts`, `index.ts`: explicit `<Script Text="">` wins over nonempty inline/CDATA; absent `Text` still permits legacy inline exchange input. Export writes a native `Text` attribute when necessary (old reader uses the attribute), without deleting inline or extension content. Shared runtime remarks writeback preserves unchanged native spelling/newline form (including older saved copies of raw `#EOL#`), encodes edited multiline text, and refuses a new unrepresentable literal `#EOL#` rather than silently altering it.
- Remaining: end-to-end original reader round trips and earlier dialects; sample-only cases below; no guarantee that unrelated fields retain every lexical detail (other overlays still normalize optional attribute presence, IDs, numeric/type/option spellings, key/Refer/Menu placement or legacy XF390 aliases); authoring paths marked limited below. Unknown extension content is preserved where the same owner survives; explicitly deleting an owner also deletes its descendants. Whole native export already refuses incompatible scopes/IDs or references where the legacy reader could reinterpret them. Atomic runtime refusal across all rare settings was not implemented here; no claim that D16(a) is closed for unsupported cases below.

## E01 — authoring and persistence

- `DefinitionEditor.tsx` now edits the canonical runtime `Function.description` exchange slot (`Remarks`, even when absent on import), and runtime table/field remark controls now receive decoded text instead of native newline tokens on fresh imports. `ModelerSubsystems.tsx` adds the separate **データモデルの説明** field to the existing new/edit subsystem form. `modeler-subsystems.ts` resolves singular/plural, uses the original plural for new authoring, keeps an existing singular alias in sync on edit, and refuses literal `#EOL#` without discarding the form. Data-model prose is not executable, so it has no new Driver or Session API. Both forms use the same document, save/undo, revision conflict, and saved-version legacy download paths as existing native content. No additional storage engine, route, dependencies, or sample dispatch.
- Remaining: `SubsystemTable@IntDivLoc` (original internal split layout), exact Modeler `BoundarySetting`/canvas behavior and diagram printing of the new prose; document-wide raw-ID / `FormatVersion` authoring in Modeler; uncommon runtime setting precedence, including native XF310 mapping and range-table cases below. Existing typed controls cover the core eight function types and their documented nested structures (see E11); this task did not rerun all new/imported edit/activate/launch permutations or certify original GUI parity. Source-only/unverified slots are not represented as runnable controls.

## PDF coverage map (I01 / E01)

Each listed attribute inherits its scoped row's projection and authoring adapter unless qualified by the notes. `Catalogued` is the exact indexed location; `attributes` means a value carried by a scoped model owner and in many cases bound by a known-attribute control, **not** a separate typed semantic property. Pages are PDF pages from the repository index, grouped per path. Present in print documentation even when absent from samples.

### Modeler 1.4.50 (`.xead`)

| Native path | PDF pages | Indexed attributes | Model / authoring surface |
| --- | --- | --- | --- |
| `System` | 1 | Name, Descriptions, Version, RefFiles, DocFileFormat, DDLCommentMark, DDLSectionMark, DDLAdditionalParms, DDLCommentWithAlias, DDLIgnoreFK, FormatVersion | `name`, system content / DDL / settings; runtime infrastructure only editable/configured where supported |
| `System/Department` | 1 | ID, Name, Descriptions, SortKey | native definition descriptors; dedicated Modeler workspaces |
| `System/TaskType` | 1 | ID, Name, Descriptions, SortKey | native definition descriptors; dedicated Modeler workspaces |
| `System/TableType` | 1 | ID, Name, Descriptions, SortKey | native definition descriptors; dedicated Modeler workspaces |
| `System/DataType` | 1 | ID, Name, BasicType, Length, Decimal, SQLExpression, SortKey | domain dictionary and field projection; domain editor |
| `System/FunctionType` | 1 | ID, Name, Descriptions, SortKey | native definition descriptors; dedicated Modeler workspaces |
| `System/Terms` | 1 | ID, Header, HtmlFileName, Descriptions, SortKey | system terms collection; term editor (native ID retained) |
| `System/MaintenanceLog` | 1 | ID, Headder, Descriptions, SortKey | maintenance metadata; heading aliases and log editor |
| `System/SubjectArea` | 1 | ID, Name, Descriptions, BoundaryPosition, BoundarySize, BoundarySetting, SortKey | native definition descriptors; dedicated Modeler workspaces |
| `System/SubjectArea/DataflowNode` | 1 | ID, Name, NameExt, Position, SlideNumber, TaskID, Type, EventPos, Descriptions | native definition descriptors; dedicated Modeler workspaces |
| `System/SubjectArea/DataflowLine` | 1, 2 | ID, Name, NameExt, ImageType, NodeID1, NodeID2, ShowArrow1, ShowArrow2, TerminalPosIndex1, TerminalPosIndex2, SlideNumber | native definition descriptors; dedicated Modeler workspaces |
| `System/Role` | 2 | ID, Name, DepartmentID, Descriptions, SortKey | native definition descriptors; dedicated Modeler workspaces |
| `System/Task` | 2 | ID, Name, Event, TaskTypeID, Descriptions, RoleID, SortKey | native definition descriptors; dedicated Modeler workspaces |
| `System/Task/TaskAction` | 2 | ExecuteIf, Label, Descriptions, IndentLevel, SortKey | native definition descriptors; dedicated Modeler workspaces |
| `System/Task/TaskAction/TaskFunctionIO` | 2 | FunctionID, IOID, IOIDSeq, Operations, SortKey | native definition descriptors; dedicated Modeler workspaces |
| `System/Subsystem` | 2 | ID, Name, Descriptions, DatamodelDescription, SortKey | group and diagram metadata; subsystem form |
| `System/Subsystem/SubsystemTable` | 2 | TableID, BoxPosition, ExtDivLoc, IntDivLoc, ShowOnModel, ShowInstance, Instance | diagram placement / attributes; `IntDivLoc` retained, not authored |
| `System/Subsystem/SubsystemTable/Instance` | 2 | Text, SortKey | ER samples; sample editor |
| `System/Subsystem/SubsystemRelationship` | 2 | RelationshipID, TerminalIndex1, TerminalIndex2, ShowOnModel | local relationship placement; diagram editor |
| `System/Table` | 2 | ID, Name, SynchFile, Descriptions, TableTypeID, SubsystemID, Alias, SortKey | table, `attributes`; schema and metadata panels |
| `System/Table/TableField` | 2 | ID, Name, Alias, Descriptions, AttributeType, DataTypeID, ShowOnModel, NotNull, NoUpdate, Default, SortKey | field + domain + `attributes`; Modeler field panel |
| `System/Table/TableKey` | 2 | ID, Type, SortKey | key collection; Modeler keys |
| `System/Table/TableKey/TableKeyField` | 2 | FieldID, AscDesc, SortKey | key components; Modeler key editor and direction |
| `System/Relationship` | 3 | ID, Type, Table1ID, Table2ID, TableKey1ID, TableKey2ID, ExistWhen1, ExistWhen2 | endpoints and `attributes`; relationship forms |
| `System/Function` | 3 | ID, Name, Summary, Parameters, Return, DocFile, Descriptions, FunctionTypeID, SubsystemID, SortKey | design function and `attributes`; design function editor |
| `System/Function/FunctionUsedByThis` | 3 | FunctionID, LaunchEvent, SortKey | native definition descriptors; dedicated Modeler workspaces |
| `System/Function/IOPanel` | 3 | ID, Name, Descriptions, ImageText, Background, Size, FontSize, SortKey | native definition descriptors; dedicated Modeler workspaces |
| `System/Function/IOPanel/IOPanelStyle` | 3 | Value | native definition descriptors; dedicated Modeler workspaces |
| `System/Function/IOPanel/IOPanelField` | 3 | Name, Label, IOType, Descriptions, SortKey | native definition descriptors; dedicated Modeler workspaces |
| `System/Function/IOWebPage` | 3 | ID, Name, Descriptions, FileName, SortKey | native definition descriptors; dedicated Modeler workspaces |
| `System/Function/IOWebPage/IOWebPageField` | 3 | Name, Label, IOType, Descriptions, SortKey | native definition descriptors; dedicated Modeler workspaces |
| `System/Function/IOSpool` | 3 | ID, Name, Descriptions, ImageText, Background, Size, FontSize, SortKey | native definition descriptors; dedicated Modeler workspaces |
| `System/Function/IOSpool/IOSpoolStyle` | 3 | Value | native definition descriptors; dedicated Modeler workspaces |
| `System/Function/IOSpool/IOSpoolField` | 3 | Name, Label, Descriptions, SortKey | native definition descriptors; dedicated Modeler workspaces |
| `System/Function/IOTable` | 3 | ID, Position, NameExtension, Descriptions, TableID, OpC, OpR, OpU, OpD, SortKey | native definition descriptors; dedicated Modeler workspaces |
| `System/Function/IOTable/IOTableField` | 4 | FieldID, Descriptions | native definition descriptors; dedicated Modeler workspaces |

### Editor/Driver 1.3.36 (`.xeaf`)

| Native path | PDF pages | Indexed attributes | Model / authoring surface |
| --- | --- | --- | --- |
| `System` | 1 | Name, Remarks, Version, FormatVersion, DatabaseName, DatabaseUser, DatabasePassword, DBCP, AppServerName, VariantsTable, UserTable, NumberingTable, UserVariantsTable, SessionTable, SessionDetailTable, TaxTable, CalendarTable, CurrencyTable, CurrencyDetailTable, AutoConnectToEdit, EditorUser, EditorUserPassword, DriverVMOptions, ProxyIP, ProxyPort, SkipModuleCheck, SkipPreload, SmtpHost, SmtpPort, SmtpUser, SmtpPassword, SmtpAdminEmail, ImageFileFolder, OutputFolder, SystemFont, HashFormat, WelcomePageURL, DateFormat, LoginScript, ScriptFunctions | `name`, system content / DDL / settings; runtime infrastructure only editable/configured where supported |
| `System/SubDB` | 1 | ID, Name, User, Password, DBCP, Description | Editor system child; DB settings (connection binding separate) |
| `System/PrintFont` | 1 | ID, FontName, PDFFontName, PDFEncoding | Editor system child; font settings (deployment separate) |
| `System/MaintenanceLog` | 1 | ID, Header, Descriptions, SortKey | maintenance metadata; heading aliases and log editor |
| `System/Menu` | 1 | ID, Name, FunctionsToBeLoaded, HelpURL | menu and `attributes`; Editor menu form |
| `System/Menu/Option` | 1 | FunctionID, Index, Name | option collection; caption alias, slot and target editor |
| `System/Subsystem` | 1 | ID, Name, Remarks | group and diagram metadata; subsystem form |
| `System/Table` | 1 | ID, Name, DB, ModuleID, Remarks, SubsystemID, UpdateCounter, DetailRowNumberAuto | table, `attributes`; schema and metadata panels |
| `System/Table/Field` | 1, 2 | ID, Name, ColumnName, Order, Remarks, Type, Size, Decimal, Nullable, NoUpdate, TypeOptions | typed field + `attributes`; table schema editor |
| `System/Table/Key` | 2 | Type, Fields | typed key components; key editor |
| `System/Table/Refer` | 2 | Order, ToTable, TableAlias, ToKeyFields, WithKeyFields, Fields | reference and field mappings; reference editor |
| `System/Table/Script` | 2 | Name, Order, EventP, EventR, Hold, Text | script owner/event/phase/text + `attributes`; script editor |
| `System/Function[XF000]` | 2 | ID, Type, SubsystemID, Name, TimerOption, TimerMessage, ServiceName, Script | typed function + scoped attributes; FunctionAttributeEditor |
| `System/Function[XF100]` | 2 | ID, Type, SubsystemID, Name, PrimaryTable, KeyFields, OrderBy, FixedWhere, DetailFunction, ParmType, ParmAdditional, InitialListing, ProcessRowIfOnlyOne, Size, InitialReadCount, InitialMsg | typed function + scoped attributes; FunctionAttributeEditor |
| `System/Function[XF100]/Column` | 2 | DataSource, Order, FieldOptions | screen fields; FieldList (report width/alignment where scoped) |
| `System/Function[XF100]/Filter` | 2 | DataSource, Order, FieldOptions | screen filters; FieldList |
| `System/Function[XF100]/Button` | 2 | Position, Number, Caption, Action | button model; ButtonEditor |
| `System/Function[XF110]` | 2 | ID, Type, SubsystemID, Name, PrimaryTable, KeyFields, OrderBy, FixedWhere, Size, InitialReadCount, InitialListing, InitialMsg, BatchTable, BatchKeyFields, BatchWithKeyFields, BatchRecordFunction, BatchRecordFunctionMsg | typed function + scoped attributes; FunctionAttributeEditor |
| `System/Function[XF110]/Column` | 2 | DataSource, Order, FieldOptions | screen fields; FieldList (report width/alignment where scoped) |
| `System/Function[XF110]/Filter` | 2 | DataSource, Order, FieldOptions | screen filters; FieldList |
| `System/Function[XF110]/BatchField` | 2 | DataSource, Order, FieldOptions | batch screen fields; XF110 editor |
| `System/Function[XF110]/Button` | 2, 3 | Position, Number, Caption, Action | button model; ButtonEditor |
| `System/Function[XF200]` | 3 | ID, Type, SubsystemID, Name, PrimaryTable, KeyFields, FixedWhere, FunctionAfterInsert, Size, UpdateOnly, InitialMsg, DataName | typed function + scoped attributes; FunctionAttributeEditor |
| `System/Function[XF200]/Field` | 3 | DataSource, Order, FieldOptions | screen fields; FieldList |
| `System/Function[XF200]/Tab` | 3 | Caption | typed tab collection; RecordLayoutEditor |
| `System/Function[XF200]/Tab/TabField` | 3 | DataSource, Order, FieldOptions | screen field with tab membership; RecordLayoutEditor/FieldList |
| `System/Function[XF200]/Button` | 3 | Position, Number, Caption, Action | button model; ButtonEditor |
| `System/Function[XF290]` | 3 | ID, Type, SubsystemID, Name, PrimaryTable, KeyFields, PageSize, Direction, Margins, WithPageNumber | typed function + scoped attributes; FunctionAttributeEditor |
| `System/Function[XF290]/Phrase` | 3 | Block, Order, Value, Alignment, AlignmentMargin, SpacingAfter, FontID, FontSize, FontStyle | report phrase model; PhraseEditor |
| `System/Function[XF300]` | 3 | ID, Type, SubsystemID, Name, HeaderTable, HeaderKeyFields, FixedWhere, HeaderFunction, HeaderParmAdditional, Size, StructureTable, StructureUpperKeys, StructureChildKeys, StructureOrderBy, StructureRootText, StructureNodeText, StructureNodeDefaultIcon, StructureNodeIconsFieldID, StructureNodeIconsFieldValues, StructureNodeIcons, StructureViewWidth, StructureViewTitle | typed function + scoped attributes; FunctionAttributeEditor |
| `System/Function[XF300]/Field` | 3 | DataSource, Order, FieldOptions | screen fields; FieldList |
| `System/Function[XF300]/Detail` | 3, 4 | Caption, Order, Table, KeyFields, HeaderKeyFields, OrderBy, FixedWhere, DetailFunction, ParmType, ParmAdditional, InitialReadCount, InitialListing, InitialMsg | typed detail + scoped attributes; DetailEditor |
| `System/Function[XF300]/Detail/Column` | 4 | DataSource, Order, FieldOptions | screen fields; FieldList (report width/alignment where scoped) |
| `System/Function[XF300]/Detail/Filter` | 4 | DataSource, Order, FieldOptions | screen filters; FieldList |
| `System/Function[XF300]/Detail/Button` | 4 | Position, Number, Caption, Action | button model; ButtonEditor |
| `System/Function[XF310]` | 4 | ID, Type, SubsystemID, Name, HeaderTable, HeaderKeyFields, HeaderFixedWhere, DetailTable, DetailKeyFields, DetailFixedWhere, DetailOrderBy, StartInAddMode, Size, InitialMsg | typed function + scoped attributes; FunctionAttributeEditor |
| `System/Function[XF310]/Field` | 4 | DataSource, Order, FieldOptions | screen fields; FieldList |
| `System/Function[XF310]/Column` | 4 | DataSource, Order, FieldOptions | screen fields; FieldList (report width/alignment where scoped) |
| `System/Function[XF310]/AddRowListColumn` | 4 | DataSource, Order, FieldOptions | XF310 candidate fields; AddRowListEditor |
| `System/Function[XF310]/AddRowListButton` | 4 | Position, Number, Caption, Action | XF310 candidate buttons; AddRowListEditor |
| `System/Function[XF310]/Button` | 4 | Position, Number, Caption, Action | button model; ButtonEditor |
| `System/Function[XF390]` | 4 | ID, Type, SubsystemID, Name, HeaderTable, HeaderKeyFields, HeaderFixedWhere, DetailTable, DetailKeyFields, DetailFixedWhere, DetailOrderBy, PageSize, Direction, Margins, WithPageNumber | typed function + scoped attributes; FunctionAttributeEditor |
| `System/Function[XF390]/HeaderPhrase` | 4 | Block, Order, Value, Alignment, AlignmentMargin, SpacingAfter, FontID, FontSize, FontStyle | report phrase model; PhraseEditor |
| `System/Function[XF390]/Column` | 4 | DataSource, Order, Width, Alignment, FieldOptions | screen fields; FieldList (report width/alignment where scoped) |
| `System/Function[XF390]/Detail` | 4, 5 | Caption, CaptionFontSize, CaptionFontStyle, Order, Table, KeyFields, HeaderKeyFields, OrderBy, FixedWhere, FontID, FontSize, FontStyle | typed detail + scoped attributes; DetailEditor |
| `System/Function[XF390]/Detail/Column` | 5 | DataSource, Order, Width, Alignment, FieldOptions | screen fields; FieldList (report width/alignment where scoped) |

## Sample observations outside the format PDF

Each row is the union of additional paths/attribute names from the samples at the stated XML version; names already listed in the corresponding PDF are omitted. Pinned semantic evidence can make a sample observation known, but file presence alone cannot.

| Kind / version | Scope | Additional names observed |
| --- | --- | --- |
| xeaf 1 | `System/FutureExtension` | Mode (scope outside PDF) |
| xeaf 1 | `System/FutureExtension/Child` | (attribute-free element) (scope outside PDF) |
| xeaf 1 | `System/Table/Field` | CustomHint  |
| xeaf 1.2 | `System` | ExchangeRateAnnualTable, ExchangeRateMonthlyTable, UserFilterValueTable  |
| xeaf 1.2 | `System/Function[XF200]` | ContinueAdd  |
| xeaf 1.2 | `System/Function[XF290]/Phrase` | MarginLeft, MarginRight  |
| xeaf 1.2 | `System/Function[XF300]/Detail/Filter` | FieldOptions_CAPTION  |
| xeaf 1.2 | `System/Function[XF310]` | AddRowListReturnDataSources, AddRowListReturnToDetailDataSources, AddRowListTable, AddRowListWithFields, AddRowListWithHeaderFields  |
| xeaf 1.2 | `System/Function[XF390]` | TableFontID, TableFontSize, TableRowNoWidth  |
| xeaf 1.2 | `System/Function[XF390]/Detail` | CaptionSpacingAfter, RowNoWidth, TableFontID, TableFontSize, TableRowNoWidth  |
| xeaf 1.2 | `System/Function[XF390]/HeaderPhrase` | MarginLeft, MarginRight  |
| xeaf 1.2 | `System/MaintenanceLog` | Headder  |
| xeaf 1.2 | `System/Menu` | CrossCheckersToBeLoaded  |
| xeaf 1.2 | `System/Menu/Option` | OptionName  |
| xeaf 1.2 | `System/Table` | ActiveWhere, DeleteOperation, RangeKey  |
| xeaf 1.2 | `System/Table/Refer` | Optional, OrderBy  |
| xeaf 1.2 | `System/Table/Script` | Function  |
| xead 1 | `System/Function/IOPanel` | NewLayout  |
| xead 1 | `System/FutureSetting` | Feature (scope outside PDF) |
| xead 1.2 | `System/Function/IOPanel/IOPanelField` | ID  |
| xead 1.2 | `System/Subsystem` | DatamodelDescriptions  |
| xead 1.2 | `System/Task/TaskAction` | ID |

### Outstanding dispositions

| Additional path / family | Existing handling and remaining work |
| --- | --- |
| `System/Subsystem@DatamodelDescriptions` vs PDF singular | New typed text adapter and form in this chunk. Native plural preferred; existing singular kept in sync. Dedicated placement/printing of this prose is not reproduced. |
| `TaskAction@ID`, `IOPanelField@ID`, synthetic `FutureSetting`, `NewLayout`, `FutureExtension`, `CustomHint` | Preserve as opaque provenance; no inferred identities or sample-specific behavior. |
| Runtime root control tables, log settings and `System/Table/Field@ByteaTypeField` | Existing Editor/system or schema controls; runtime consumers are outside this chunk. Native `CurrencyTable`/`CurrencyDetailTable` are separate legacy metadata, not annual/monthly exchange-rate aliases. |
| `Menu@CrossCheckersToBeLoaded`, `Option@OptionName` | Existing Editor menu controls and reference checks. Source-only `Name` output still preserves an imported PDF-spelling slot; an actual Driver reading only `OptionName` won't read that caption. Original-reader export alignment for this producer remains open. |
| `Table@RangeKey`, `ActiveWhere`, `DeleteOperation`; `Refer@Optional`, `OrderBy`; `Script@Function` | Existing compatibility panes retain/edit the former two and `Optional` where scoped; do not invent global predicate/delete/order/script behavior. Driver 1.3.36 dormant-attribute policy is unchanged. `DeleteOperation`, `Refer@OrderBy`, `Script@Function` remain opaque until reader/version semantics are confirmed. |
| `XF200@ContinueAdd`, ordered `Tab@Order`, report margins and canonical `XF390/Detail@RowNoWidth` | Existing shared typed function authoring and report controls; covered as known supplements. Old `TableFontID`/`TableFontSize`/`TableRowNoWidth`, `CaptionSpacingAfter` and `FieldOptions_CAPTION` are retained where possible, but not all legacy aliases/precedence are projected and writable as canonical controls. |
| `XF310@AddRowList…` and child row-candidate controls | Existing mapping adapter for Web-native extensions and typed candidate controls; the sample's original `WithFields`, `WithHeaderFields`, `ReturnDataSources` and `ReturnToDetailDataSources` lists are retained, not interpreted as Web key maps. Verify native list/action precedence before authoring or enabling those forms. |

Additional help paths not in the PDF or samples are not exhaustively reconciled against all Java candidate readers. `native-paths.ts` incorporates corroborated supplements, not a blind allowlist of private fields. Unknowns stay editable through existing supported surfaces or retained in provenance; no new raw XML editor was added.

## Change → consumer → test impact

| Changed surface or shared behavior | Direct existing consumers / operations | Evidence and follow-up |
| --- | --- | --- |
| Dialect/type-scoped import summary (`index.ts`, `legacy.ts`, `LegacyWorkspace.tsx`) | Import/API upload, original viewer report, saved summaries; `applicationFromLegacy` uses a separate source tree | `native-paths.test.ts`: 533 locations, out-of-type nesting, unknown attr/no value leak; `import.test.ts`: original bytes, typed provenance, duplicate IDs, encoded imports; updated `legacy.spec.ts` report assertion (not run). |
| Runtime field/script order, mixed content and explicit Text (`runtime-native-values.ts`, `function-export.ts`, `project-export.ts`, `application.ts`) | Studio saved `.xeaf` download, Driver/Editor scope export and reimport, nested field/record layout/script editors; no changes to active runtime revision selection | `native-writeback.test.ts`: unchanged valid physical/lexical order vs actual reorder, scoped unknown child, CDATA, explicit empty script, encoded and invalid remarks; existing `native-reader-export.test.ts`, `function-definitions.test.ts`, `legacy-export.spec.ts`, `function-definition-editor.spec.ts` remain integration coverage (not run in bulk mode). |
| Runtime remarks and Modeler subsystem description UI | Existing function editor and table/field remarks, Modeler subsystem create/edit/rename/assignment, shared save/versioning and export | `native-writeback.test.ts`: multiline, literal rejection, CP932, alias and unknown child, original bytes; new `native-xml-authoring.spec.ts`: form edits, rejection retains draft, save/reload/export/reimport (not run); existing `editor-db-workflows.spec.ts`, `modeler-subsystems.spec.ts`, `definition-history.spec.ts` cover neighboring controls/history (not run). |
| Production origin mappings | Distribution Vite/build inventory and staging | Catalog entries added for both new production modules; scoped unit runner initialized with provenance validation. Full distribution build/gate deferred. |

Bulk verification: `npm run check` passed (0 errors; 20 warnings in untouched files). `npx vp test run packages/legacy-import/src/native-paths.test.ts packages/legacy-import/src/native-writeback.test.ts packages/legacy-import/src/import.test.ts` passed 31 tests in 3 files. No Playwright, Java GUI, full unit suite, dependency install, or gate was run. No new dependencies. Windows unit environment checked here; Mac and original-release execution are pending.
