/** Two independent native domain mismatches; physical types intentionally all match. */
export const compositeConditionRepairXml = `<System Name="Composite repair">
  ${['D1', 'D2', 'E1', 'E2'].map((id) => `<DataType ID="${id}" Name="${id}" BasicType="String" Length="10"/>`).join('')}
  <Table ID="P" Name="Parent"><TableField ID="X" Name="X" DataTypeID="D1"/><TableField ID="Z" Name="Z" DataTypeID="D2"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="X"/><TableKeyField FieldID="Z"/></TableKey></Table>
  <Table ID="C" Name="Child"><TableField ID="Y" Name="Y" DataTypeID="E1"/><TableField ID="W" Name="W" DataTypeID="E2"/><TableKey ID="2" Type="FK"><TableKeyField FieldID="Y"/><TableKeyField FieldID="W"/></TableKey></Table>
  <Relationship ID="R" Type="REFFER" Table1ID="P" TableKey1ID="1" Table2ID="C" TableKey2ID="2" Extra="keep" ExistWhen1="opaque"/>
</System>`;
