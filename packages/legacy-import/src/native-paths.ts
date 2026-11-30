import { functionAttributeMatrix, type LegacyDocument, type XmlNode } from '@xtea/model';

// Non-function paths in XeadFileFormat.pdf / XeafFileFormat.pdf (details.json).
// A documented location says nothing about runtime availability or writeback fidelity.
const modeler: Readonly<Record<string, string>> = {
  System:
    'Name Descriptions Version RefFiles DocFileFormat DDLCommentMark DDLSectionMark DDLAdditionalParms DDLCommentWithAlias DDLIgnoreFK FormatVersion',
  'System/Department': 'ID Name Descriptions SortKey',
  'System/TaskType': 'ID Name Descriptions SortKey',
  'System/TableType': 'ID Name Descriptions SortKey',
  'System/DataType': 'ID Name BasicType Length Decimal SQLExpression SortKey',
  'System/FunctionType': 'ID Name Descriptions SortKey',
  'System/Terms': 'ID Header HtmlFileName Descriptions SortKey',
  'System/MaintenanceLog': 'ID Headder Descriptions SortKey',
  'System/SubjectArea':
    'ID Name Descriptions BoundaryPosition BoundarySize BoundarySetting SortKey',
  'System/SubjectArea/DataflowNode':
    'ID Name NameExt Position SlideNumber TaskID Type EventPos Descriptions',
  'System/SubjectArea/DataflowLine':
    'ID Name NameExt ImageType NodeID1 NodeID2 ShowArrow1 ShowArrow2 TerminalPosIndex1 TerminalPosIndex2 SlideNumber',
  'System/Role': 'ID Name DepartmentID Descriptions SortKey',
  'System/Task': 'ID Name Event TaskTypeID Descriptions RoleID SortKey',
  'System/Task/TaskAction': 'ExecuteIf Label Descriptions IndentLevel SortKey',
  'System/Task/TaskAction/TaskFunctionIO': 'FunctionID IOID IOIDSeq Operations SortKey',
  'System/Subsystem': 'ID Name Descriptions DatamodelDescription SortKey',
  'System/Subsystem/SubsystemTable':
    'TableID BoxPosition ExtDivLoc IntDivLoc ShowOnModel ShowInstance Instance',
  'System/Subsystem/SubsystemTable/Instance': 'Text SortKey',
  'System/Subsystem/SubsystemRelationship':
    'RelationshipID TerminalIndex1 TerminalIndex2 ShowOnModel',
  'System/Table': 'ID Name SynchFile Descriptions TableTypeID SubsystemID Alias SortKey',
  'System/Table/TableField':
    'ID Name Alias Descriptions AttributeType DataTypeID ShowOnModel NotNull NoUpdate Default SortKey',
  'System/Table/TableKey': 'ID Type SortKey',
  'System/Table/TableKey/TableKeyField': 'FieldID AscDesc SortKey',
  'System/Relationship': 'ID Type Table1ID Table2ID TableKey1ID TableKey2ID ExistWhen1 ExistWhen2',
  'System/Function':
    'ID Name Summary Parameters Return DocFile Descriptions FunctionTypeID SubsystemID SortKey',
  'System/Function/FunctionUsedByThis': 'FunctionID LaunchEvent SortKey',
  'System/Function/IOPanel': 'ID Name Descriptions ImageText Background Size FontSize SortKey',
  'System/Function/IOPanel/IOPanelStyle': 'Value',
  'System/Function/IOPanel/IOPanelField': 'Name Label IOType Descriptions SortKey',
  'System/Function/IOWebPage': 'ID Name Descriptions FileName SortKey',
  'System/Function/IOWebPage/IOWebPageField': 'Name Label IOType Descriptions SortKey',
  'System/Function/IOSpool': 'ID Name Descriptions ImageText Background Size FontSize SortKey',
  'System/Function/IOSpool/IOSpoolStyle': 'Value',
  'System/Function/IOSpool/IOSpoolField': 'Name Label Descriptions SortKey',
  'System/Function/IOTable':
    'ID Position NameExtension Descriptions TableID OpC OpR OpU OpD SortKey',
  'System/Function/IOTable/IOTableField': 'FieldID Descriptions',
};

const driver: Readonly<Record<string, string>> = {
  System:
    'Name Remarks Version FormatVersion DatabaseName DatabaseUser DatabasePassword DBCP AppServerName VariantsTable UserTable NumberingTable UserVariantsTable SessionTable SessionDetailTable TaxTable CalendarTable CurrencyTable CurrencyDetailTable AutoConnectToEdit EditorUser EditorUserPassword DriverVMOptions ProxyIP ProxyPort SkipModuleCheck SkipPreload SmtpHost SmtpPort SmtpUser SmtpPassword SmtpAdminEmail ImageFileFolder OutputFolder SystemFont HashFormat WelcomePageURL DateFormat LoginScript ScriptFunctions',
  'System/SubDB': 'ID Name User Password DBCP Description',
  'System/PrintFont': 'ID FontName PDFFontName PDFEncoding',
  'System/MaintenanceLog': 'ID Header Descriptions SortKey',
  'System/Menu': 'ID Name FunctionsToBeLoaded HelpURL',
  'System/Menu/Option': 'FunctionID Index Name',
  'System/Subsystem': 'ID Name Remarks',
  'System/Table': 'ID Name DB ModuleID Remarks SubsystemID UpdateCounter DetailRowNumberAuto',
  'System/Table/Field':
    'ID Name ColumnName Order Remarks Type Size Decimal Nullable NoUpdate TypeOptions',
  'System/Table/Key': 'Type Fields',
  'System/Table/Refer': 'Order ToTable TableAlias ToKeyFields WithKeyFields Fields',
  'System/Table/Script': 'Name Order EventP EventR Hold Text',
};

// Companion help/source paths omitted by the PDFs. Sample-only observations without
// corroborated semantics belong in the audit, not in this allowlist.
const designSupplements: Readonly<Record<string, string>> = {
  System: 'UseTableNameToCreateTable DDLConvertCamel',
  'System/SubjectArea/DataflowNode': 'RoleID ImageType',
  'System/Subsystem': 'DatamodelDescriptions',
  'System/Function/IOPanel': 'FormID',
  'System/Function/IOSpool': 'FormID',
};
const runtimeSupplements: Readonly<Record<string, string>> = {
  System: 'ExchangeRateAnnualTable ExchangeRateMonthlyTable UserFilterValueTable',
  'System/MaintenanceLog': 'Headder',
  'System/Menu': 'CrossCheckersToBeLoaded',
  'System/Menu/Option': 'OptionName',
  'System/Table': 'ActiveWhere RangeKey',
  'System/Table/Field': 'ByteaTypeField',
  'System/Table/Refer': 'Optional',
  'System/Function[XF200]/Tab': 'Order',
  'System/Function[XF310]': 'AddRowListTable',
};

export function nativePathAttributes(
  kind: LegacyDocument['kind'],
  scope: string,
): Set<string> | undefined {
  const design = kind === 'design';
  const matrix = /^System\/Function\[([^\]]+)\](.*)$/.exec(scope);
  const fnScope = matrix ? matrix[1] + matrix[2]! : '';
  // These dictionaries have fixed keys. The discriminant comes from XML, not trusted TS.
  const fn =
    !design && Object.hasOwn(functionAttributeMatrix, fnScope)
      ? functionAttributeMatrix[fnScope]
      : undefined;
  const inventory = design ? modeler : driver;
  const supplements = design ? designSupplements : runtimeSupplements;
  const base = Object.hasOwn(inventory, scope) ? inventory[scope] : undefined;
  const extra = Object.hasOwn(supplements, scope) ? supplements[scope] : undefined;
  if (base === undefined && fn === undefined && extra === undefined) return undefined;
  return new Set([...(base?.split(' ') ?? []), ...(fn ?? []), ...(extra?.split(' ') ?? [])]);
}

/** Qualify only the direct System/Function owner, not names inside opaque extensions. */
export function nativePathScope(
  kind: LegacyDocument['kind'],
  node: XmlNode,
  parent: string,
): string {
  if (kind === 'runtime' && parent === 'System' && node.name === 'Function') {
    const type = node.attributes.Type ?? '';
    // Keep arbitrary attribute content out of the structural path and out of diagnostics.
    return `System/Function[${/^XF[0-9]{3}$/.test(type) ? type : '?'}]`;
  }
  return parent ? `${parent}/${node.name}` : node.name;
}
