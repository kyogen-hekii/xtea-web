package xeadDriver;

import java.io.ByteArrayInputStream;
import java.lang.reflect.Field;
import java.lang.reflect.Modifier;
import java.lang.reflect.Proxy;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import javax.script.ScriptEngineManager;
import javax.script.ScriptEngine;
import javax.script.ScriptException;
import javax.script.Bindings;
import javax.xml.parsers.DocumentBuilderFactory;
import org.w3c.dom.Document;
import org.w3c.dom.NodeList;
import sun.misc.Unsafe;

/** Calls installed Driver methods, not copies of their algorithms. Uses only a fresh temporary DB. */
public final class DriverProbe {
  static final List<String> trace = new ArrayList<String>();
  static void set(Object target, String name, Object value) throws Exception {
    Field field = member(target.getClass(),name);
    field.setAccessible(true);
    field.set(target, value);
  }
  static Object get(Object target, String name) throws Exception {
    Field field = member(target.getClass(),name);
    field.setAccessible(true);
    return field.get(target);
  }
  static Field member(Class<?> type,String name) throws Exception {
    for (Class<?> current=type;current!=null;current=current.getSuperclass()) {
      try { return current.getDeclaredField(name); } catch(NoSuchFieldException missing) { }
    }
    throw new NoSuchFieldException(name);
  }
  /** Run the original save action; replace GUI/validation/event dependencies, not its control flow. */
  static class ActionDialog extends XF200 {
    Session probeSession; Connection connection; List<String> events; boolean reject;
    ActionDialog() { super(null,0); }
    public void setCursor(java.awt.Cursor cursor) { }
    void resetFieldError() { events.add("reset"); }
    int checkFieldValueErrors(String event) { events.add(event); return reject?1:0; }
    synchronized boolean hasNoErrorWithKey(String operation) { events.add("key:"+operation); return true; }
    public XFTableOperator createTableOperator(String sql) {
      events.add("write");
      try { return new XFTableOperator(probeSession,new StringBuffer(),sql,false); }
      catch(Exception e) { throw new IllegalStateException(e); }
    }
    public void commit() { events.add("commit"); try { connection.commit(); } catch(Exception e) { throw new IllegalStateException(e); } }
    public void rollback() { events.add("rollback"); try { connection.rollback(); } catch(Exception e) { throw new IllegalStateException(e); } }
    void closeFunction() { events.add("close"); }
    public void cancelWithException(Exception error) { throw new IllegalStateException(error); }
    public void cancelWithScriptException(javax.script.ScriptException error,String name) { throw new IllegalStateException(error); }
  }
  static class ButtonRecord extends ActionDialog {
    ButtonRecord() { super(); }
    public java.awt.Dimension getPreferredSize() { return new java.awt.Dimension(1000,700); }
    public void setTitle(String title) { }
    void setFocusOnComponent() { }
    public int fetchReferTableRecords(String events,boolean check,String specific) { return 0; }
  }
  static class ButtonTable extends XF200_PrimaryTable {
    ButtonTable() { super(null,null); }
    public String getTableID() { return "PROBE_ROWS"; }
    public String getSQLToSelect() { return "SELECT * FROM PROBE_ROWS WHERE ID='A'"; }
    public void setUpdateCounterValue(XFTableOperator operator) { }
    public int runScript(String event,String phase) { return 0; }
  }
  static List<Object> recordButtons(Session session,Unsafe unsafe) throws Exception {
    List<Object> output=new ArrayList<Object>();
    for(String mode:Arrays.asList("DISPLAY","EDIT","ADD","COPY","INQ")) for(Object disabled:Arrays.asList(null,"","2","2,3","2, 3",",,2,,99",Integer.valueOf(2))) {
      ButtonRecord dialog=(ButtonRecord)unsafe.allocateInstance(ButtonRecord.class);
      dialog.probeSession=session;dialog.events=new ArrayList<String>();
      org.w3c.dom.Element definition=DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(new ByteArrayInputStream((
        "<Function ID='BUTTONS'><Button Position='6' Number='10' Caption='Exit' Action='EXIT'/>"+
        "<Button Position='4' Number='2' Caption='Edit' Action='EDIT'/><Button Position='1' Number='3' Caption='Copy' Action='COPY'/>"+
        "<Button Position='3' Number='8' Caption='Delete' Action='DELETE'/><Button Position='2' Number='5' Caption='Output' Action='OUTPUT'/></Function>"
      ).getBytes(StandardCharsets.UTF_8))).getDocumentElement();
      set(dialog,"session_",session);set(dialog,"functionElement_",definition);set(dialog,"panelMode_",mode.equals("INQ")?"DISPLAY":mode);
      java.util.HashMap<String,Object> parameters=new java.util.HashMap<String,Object>();
      if(disabled!=null) parameters.put("DISABLED_BUTTON_LIST",disabled);if(mode.equals("INQ"))parameters.put("INSTANCE_MODE","INQ");
      set(dialog,"parmMap_",parameters);set(dialog,"returnMap_",new java.util.HashMap<String,Object>());
      set(dialog,"primaryTable_",unsafe.allocateInstance(ButtonTable.class));set(dialog,"fieldList",new ArrayList<XF200_Field>());
      set(dialog,"columnOldValueMap",new java.util.HashMap<String,Object>());set(dialog,"jPanelMain",new javax.swing.JPanel());set(dialog,"messageList",new ArrayList<String>());
      javax.swing.JButton[] buttons=new javax.swing.JButton[7];ButtonAction[] actions=new ButtonAction[7];String[] numbers=new String[7];Arrays.fill(numbers,"");
      for(int i=0;i<7;i++){buttons[i]=new javax.swing.JButton();actions[i]=new ButtonAction(buttons[i]);}
      set(dialog,"jButtonArray",buttons);set(dialog,"actionButtonArray",actions);set(dialog,"jButtonNumberArray",numbers);set(dialog,"actionDefinitionArray",new String[7]);
      // Actual execute ordering: an existing-row fetch precedes button setup.
      dialog.fetchTableRecord();dialog.setupFunctionKeysAndButtons();
      List<Object> initial=buttonStates(dialog,buttons);
      // A second fetch uses the already assigned numbers and toggles the actual Swing buttons.
      dialog.fetchTableRecord();List<Object> fetched=buttonStates(dialog,buttons);
      List<Integer> clicked=new ArrayList<Integer>();
      for(int i=0;i<7;i++){final int slot=i;buttons[i].addActionListener(event->clicked.add(slot));if(buttons[i].isVisible())actions[i].actionPerformed(null);}
      Map<String,Object> result=map("mode",mode,"disabled",disabled,"initial",initial,"afterFetch",fetched,"clickedSlots",clicked,"parameters",new LinkedHashMap<String,Object>(parameters));
      if(mode.equals("DISPLAY")) {
        dialog.doButtonActionSetEditMode();result.put("afterEdit",buttonStates(dialog,buttons));
        set(dialog,"panelMode_","DISPLAY");dialog.setupFunctionKeysAndButtons();dialog.fetchTableRecord();
        dialog.doButtonActionSetCopyMode();result.put("afterCopy",buttonStates(dialog,buttons));
      }
      output.add(result);
    }
    return output;
  }
  static List<Object> buttonStates(XF200 dialog,javax.swing.JButton[] buttons) throws Exception {
    List<Object> result=new ArrayList<Object>();String[] numbers=(String[])get(dialog,"jButtonNumberArray");String[] actions=(String[])get(dialog,"actionDefinitionArray");
    for(int i=0;i<buttons.length;i++)result.add(map("position",i,"number",numbers[i],"action",actions[i],"visible",buttons[i].isVisible(),"enabled",buttons[i].isEnabled()));
    return result;
  }
  static class ActionTable extends XF200_PrimaryTable {
    ActionDialog owner; boolean closing;
    ActionTable() { super(null,null); }
    String getSQLToUpdate() { return "UPDATE PROBE_ROWS SET LABEL='saved' WHERE ID='A'"; }
    String getSQLToInsert() { return "INSERT INTO PROBE_ROWS (ID,LABEL) VALUES ('INSERTED','saved')"; }
    public int runScript(String event,String phase) throws javax.script.ScriptException {
      owner.events.add(event);
      if(closing) try { set(owner,"isClosing",true); } catch(Exception e) { throw new IllegalStateException(e); }
      return 0;
    }
  }
  static class PromptSession extends Session {
    java.util.HashMap<String,Object> answer; Map<String,Object> received; List<String> events; Runnable effect; boolean mutateParameters;
    PromptSession() { super((String[])null,null); }
    public java.util.HashMap<String,Object> executeFunction(String id,java.util.HashMap<String,Object> parameters) {
      received=map("function",id,"parameters",new LinkedHashMap<String,Object>(parameters));
      if(mutateParameters) { parameters.put("CHILD_CHANGED","yes"); parameters.remove("REMOVE_ME"); }
      if(events!=null) events.add("child:"+id);
      if(effect!=null) effect.run();
      return answer;
    }
  }
  static class HeaderProbe extends XF300 {
    HeaderProbe() { super(null,0); }
    public java.awt.Dimension getPreferredSize() { return new java.awt.Dimension(1000,700); }
    public void setCursor(java.awt.Cursor cursor) { }
    public void setVisible(boolean visible) { }
    void setMessagesOnPanel() { }
    void selectDetailRecordsAndSetupTableRows(int index,boolean messages) { }
    void clearTableRows(int index) { }
    public void cancelWithException(Exception error) { throw new IllegalStateException(error); }
    public void cancelWithScriptException(javax.script.ScriptException error,String name) { throw new IllegalStateException(error); }
  }
  static class RowOperator extends XFTableOperator {
    java.util.HashMap<String,Object> values;
    RowOperator() throws Exception { super(null,null,"Select","PROBE_ROWS"); }
    public Object getValueOf(String field) { return values.get(field); }
  }
  static RowOperator rowOperator(java.util.HashMap<String,Object> values,Unsafe unsafe) throws Exception {
    RowOperator operator=(RowOperator)unsafe.allocateInstance(RowOperator.class);
    operator.values=values;return operator;
  }
  /** XF300 detail-row scenarios: processRow and the RETURN_ROWS button, with real row models and
   * detail columns populated through setValueOfResultSet, so boxed numeric types are compared. */
  static HeaderProbe headerRowProbe(Session session,Unsafe unsafe,java.util.HashMap<String,Object> parameters,
      String functionId,String parmType,String additional,boolean checkbox,boolean sameTable,
      boolean selectedFirst,boolean selectedThird) throws Exception {
    HeaderProbe dialog=headerProbe(session,unsafe,parameters);
    set(dialog,"detailFunctionIDArray",new String[]{functionId,"CHILD","CHILD"});
    set(dialog,"detailParmTypeArray",new String[]{parmType,"",""});
    set(dialog,"detailParmAdditionalArray",new String[]{additional,"",""});
    XF300_DetailTable[] tables=(XF300_DetailTable[])get(dialog,"detailTableArray");
    set(tables[0],"tableID",sameTable?"PROBE_ROWS":"PROBE_CHILD");
    org.w3c.dom.Element element=(org.w3c.dom.Element)get(tables[0],"detailTableElement_");
    element.setAttribute("Table",sameTable?"PROBE_ROWS":"PROBE_CHILD");
    if(checkbox) {
      // A real checkbox tab always carries the RETURN_ROWS button; setup binds it to the slot.
      org.w3c.dom.Element rows=element.getOwnerDocument().createElement("Button");
      rows.setAttribute("Position","2");rows.setAttribute("Number","5");rows.setAttribute("Caption","Rows");rows.setAttribute("Action","RETURN_ROWS");
      element.appendChild(rows);
    }
    // Rows carry real XF300_DetailColumn values read through setValueOfResultSet/getInternalValue:
    // INTEGER becomes a Long, DECIMAL/DOUBLE a Double, NULL numerics the strings "0"/"0.0",
    // VARCHAR a trimmed string and a missing VARCHAR an empty string. Nothing is overwritten after.
    String[][] fields=new String[][]{{"ID","CHAR"},{"LABEL","VARCHAR"},{"QUANTITY","INTEGER"},{"AMOUNT","DECIMAL"},{"WEIGHT","DOUBLE"}};
    java.util.ArrayList[] columnArray=new java.util.ArrayList[3];
    TableModelReadOnly[] models=new TableModelReadOnly[3];javax.swing.JTable[] grid=new javax.swing.JTable[3];
    List<Object> rows=new ArrayList<Object>();
    for(int i=0;i<3;i++) {
      models[i]=new TableModelReadOnly();models[i].addColumn("");grid[i]=new javax.swing.JTable(models[i]);
      if(i==0) {
        for(int r=0;r<3;r++) {
          java.util.ArrayList<Object> columnList=new java.util.ArrayList<Object>();
          java.util.HashMap<String,Object> values=new java.util.HashMap<String,Object>();
          java.util.HashMap<String,Object> keys=new java.util.HashMap<String,Object>();
          keys.put("ID","R"+(r+1));keys.put("QUANTITY",Integer.valueOf(7*(r+1)));
          for(String table:Arrays.asList("PROBE_ROWS","PROBE_CHILD")) {
            java.util.HashMap<String,Object> byField=new java.util.HashMap<String,Object>();
            boolean child=table.equals("PROBE_CHILD");
            byField.put("ID",child?"R"+(r+1):"A");
            byField.put("LABEL",child?(r==1&&checkbox?null:"row"+(r+1)):"initial");
            byField.put("QUANTITY",Integer.valueOf(child?7*(r+1):4));
            byField.put("AMOUNT",child?new java.math.BigDecimal(new String[][]{{"1.0"},{"2.50"},{"1e23"}}[r][0]):null);
            byField.put("WEIGHT",child?Double.valueOf(new double[][]{{4.9E-324},{2.5},{1.0E7}}[r][0]):null);
            for(String[] fieldAndType:fields) {
              XF300_DetailColumn column=(XF300_DetailColumn)unsafe.allocateInstance(XF300_DetailColumn.class);
              set(column,"tableAlias_",table);set(column,"fieldID_",fieldAndType[0]);set(column,"dataType",fieldAndType[1]);
              column.setValueOfResultSet(rowOperator(byField,unsafe));
              String dataSource=table+"."+fieldAndType[0];
              columnList.add(column);
              values.put(dataSource,column.getInternalValue());
            }
          }
          XF300_DetailRowNumber row=new XF300_DetailRowNumber(r+1,keys,values,new ArrayList<TableCellReadOnly>());
          row.setSelected(r==0?selectedFirst:r==2&&selectedThird);
          rows.add(row);models[i].addRow(new Object[]{row});
          if(r==0)columnArray[0]=columnList;
        }
        if(selectedFirst)grid[0].setRowSelectionInterval(0,0);
      }
    }
    set(dialog,"detailColumnListArray",columnArray);
    set(dialog,"tableModelMainArray",models);set(dialog,"jTableMainArray",grid);
    Class<?> rendererClass=Class.forName("xeadDriver.XF300$TableHeadersRenderer");
    Object renderers=java.lang.reflect.Array.newInstance(rendererClass,3);
    Object renderer=unsafe.allocateInstance(rendererClass);set(renderer,"isWithCheckBox_",checkbox);
    java.lang.reflect.Array.set(renderers,0,renderer);
    set(dialog,"headersRenderer",renderers);
    javax.swing.JButton[] returnButtons=(javax.swing.JButton[])get(dialog,"buttonReturnRows");
    for(int i=0;i<returnButtons.length;i++) {
      returnButtons[i]=new javax.swing.JButton("Rows");
      returnButtons[i].setEnabled(false);
    }
    return dialog;
  }
  static XF300_HeaderField headerField(Unsafe unsafe,String alias,String id,String dataType,String value) throws Exception {
    XF300_HeaderField field=(XF300_HeaderField)unsafe.allocateInstance(XF300_HeaderField.class);
    set(field,"tableAlias_",alias);set(field,"fieldID_",id);set(field,"dataType",dataType);set(field,"dataTypeOptions","");
    set(field,"component",new XFTextField(dataType.equals("INTEGER")?"INTEGER":"STRING",60,0,"","","Dialog"));
    field.setValue(value);
    return field;
  }
  static List<Object> headerRowActions(Session session,Connection manual,Connection auto,Unsafe unsafe) throws Exception {
    List<Object> output=new ArrayList<Object>();
    // The evaluations section has already inserted and committed PROBE_ROWS row ID='A'
    // (QUANTITY=3, LABEL='initial'); fetchHeaderRecord reads it in every case below.
    // processRow with a detail function: KEYS copies the frame map and overlays row keys;
    // COLUMNS passes row columns plus header fields keyed by getDataSourceID().
    for(String parmType:Arrays.asList("KEYS","COLUMNS")) for(String code:Arrays.asList("00","10","20","30","99")) {
      manual.rollback();try(Statement statement=auto.createStatement()){statement.execute("DELETE FROM PROBE_PENDING");}
      try(Statement statement=manual.createStatement()){statement.execute("INSERT INTO PROBE_PENDING VALUES 7");}
      RoutingSession child=routingSession(session,unsafe);child.answer=new java.util.HashMap<String,Object>();
      child.answer.put("RETURN_CODE",code);child.answer.put("RETURN_MESSAGE","child result");
      java.util.HashMap<String,Object> parameters=new java.util.HashMap<String,Object>();
      parameters.put("ID","A");parameters.put("FRAME","kept");parameters.put("INSTANCE_MODE","INQ");
      HeaderProbe dialog=headerRowProbe(child,unsafe,parameters,"CHILD",parmType,"ADDED:yes;EMPTY:;BAD:a:b",false,false,true,false);
      set(dialog,"headerFieldList",new ArrayList<XF300_HeaderField>(Arrays.asList(headerField(unsafe,"PROBE_ROWS","ID","CHAR",""),headerField(unsafe,"PROBE_ROWS","LABEL","VARCHAR",""),headerField(unsafe,"PROBE_ROWS","QUANTITY","INTEGER","0"),headerField(unsafe,"PROBE_ROWS","UPDCOUNTER","INTEGER","0"))));
      dialog.fetchHeaderRecord(false);dialog.setupFunctionKeysAndButtonsForTabIndex(0);
      dialog.processRow(false);
      output.add(map("action","processRow","parmType",parmType,"childCode",code,"child",child.received,
        "returned",new LinkedHashMap<String,Object>(dialog.getReturnMap()),"messages",new ArrayList<Object>((List<?>)get(dialog,"messageList")),
        "events",new ArrayList<String>(child.events)));
    }
    // processRow row-return and checkbox toggling, with header fields populated by the fetch.
    for(String scenario:Arrays.asList("return","return-same-table","toggle","toggle-none")) {
      manual.rollback();try(Statement statement=auto.createStatement()){statement.execute("DELETE FROM PROBE_PENDING");}
      try(Statement statement=manual.createStatement()){statement.execute("INSERT INTO PROBE_PENDING VALUES 7");}
      RoutingSession child=routingSession(session,unsafe);child.answer=null;
      java.util.HashMap<String,Object> parameters=new java.util.HashMap<String,Object>();parameters.put("ID","A");
      boolean checkbox=scenario.startsWith("toggle");
      boolean none=scenario.equals("toggle-none");
      HeaderProbe dialog=headerRowProbe(child,unsafe,parameters,none?"NONE":"","","",checkbox,scenario.equals("return-same-table"),true,false);
      set(dialog,"headerFieldList",new ArrayList<XF300_HeaderField>(Arrays.asList(headerField(unsafe,"PROBE_ROWS","ID","CHAR",""),headerField(unsafe,"PROBE_ROWS","LABEL","VARCHAR",""),headerField(unsafe,"PROBE_ROWS","QUANTITY","INTEGER","0"),headerField(unsafe,"PROBE_ROWS","UPDCOUNTER","INTEGER","0"))));
      dialog.fetchHeaderRecord(false);dialog.setupFunctionKeysAndButtonsForTabIndex(0);
      dialog.processRow(false);
      javax.swing.JButton[] returnButtons=(javax.swing.JButton[])get(dialog,"buttonReturnRows");
      XF300_DetailRowNumber first=(XF300_DetailRowNumber)((TableModelReadOnly)((Object[])get(dialog,"tableModelMainArray"))[0]).getValueAt(0,0);
      Map<String,Object> item=map("action","processRow","scenario",scenario,"child",child.received,
        "returned",new LinkedHashMap<String,Object>(dialog.getReturnMap()),
        "messages",new ArrayList<Object>((List<?>)get(dialog,"messageList")));
      item.put("events",child.events==null?new ArrayList<String>():new ArrayList<String>(child.events));
      item.put("firstRowSelected",first==null?null:Boolean.valueOf(first.isSelected()));
      item.put("returnButtonEnabled",returnButtons[0]==null?null:Boolean.valueOf(returnButtons[0].isEnabled()));
      output.add(item);
    }
    // RETURN_ROWS: selected rows join with <ListSeparator>; close only when RETURN_TO was present.
    for(String scenario:Arrays.asList("rows","rows-empty","rows-return-to","rows-return-to-self","rows-repeat","rows-none-selected")) {
      manual.rollback();try(Statement statement=auto.createStatement()){statement.execute("DELETE FROM PROBE_PENDING");}
      try(Statement statement=manual.createStatement()){statement.execute("INSERT INTO PROBE_PENDING VALUES 7");}
      RoutingSession child=routingSession(session,unsafe);child.answer=null;
      java.util.HashMap<String,Object> parameters=new java.util.HashMap<String,Object>();parameters.put("ID","A");
      if(scenario.equals("rows-return-to"))parameters.put("RETURN_TO","MENU");
      if(scenario.equals("rows-return-to-self"))parameters.put("RETURN_TO","HEADER_VIEW");
      HeaderProbe dialog=headerRowProbe(child,unsafe,parameters,"","","",true,false,
        !scenario.equals("rows-none-selected"),!scenario.equals("rows-none-selected"));
      set(dialog,"headerFieldList",new ArrayList<XF300_HeaderField>(Arrays.asList(headerField(unsafe,"PROBE_ROWS","ID","CHAR",""),headerField(unsafe,"PROBE_ROWS","LABEL","VARCHAR",""),headerField(unsafe,"PROBE_ROWS","QUANTITY","INTEGER","0"),headerField(unsafe,"PROBE_ROWS","UPDCOUNTER","INTEGER","0"))));
      dialog.fetchHeaderRecord(false);dialog.setupFunctionKeysAndButtonsForTabIndex(0);
      dialog.doButtonAction("RETURN_ROWS");
      Map<String,Object> first=new LinkedHashMap<String,Object>(dialog.getReturnMap());
      if(scenario.equals("rows-repeat")) {
        TableModelReadOnly model=(TableModelReadOnly)((Object[])get(dialog,"tableModelMainArray"))[0];
        for(int r=0;r<model.getRowCount();r++)((XF300_DetailRowNumber)model.getValueAt(r,0)).setSelected(false);
        ((XF300_DetailRowNumber)model.getValueAt(1,0)).setSelected(true);
        dialog.doButtonAction("RETURN_ROWS");
      }
      output.add(map("action","returnRows","scenario",scenario,"first",first,
        "returned",new LinkedHashMap<String,Object>(dialog.getReturnMap()),"messages",new ArrayList<Object>((List<?>)get(dialog,"messageList")),
        "events",new ArrayList<String>(child.events)));
    }
    return output;
  }
  static class HeaderProbeTable extends XF300_HeaderTable {
    HeaderProbeTable() { super(null,null); }
    public String getTableID() { return "PROBE_ROWS"; }
    public String getSelectSQL() { return "SELECT * FROM PROBE_ROWS WHERE ID='A'"; }
    public void runScript(String event,String phase) { }
  }
  static HeaderProbeTable probeHeaderTable(Unsafe unsafe) throws Exception {
    HeaderProbeTable table=(HeaderProbeTable)unsafe.allocateInstance(HeaderProbeTable.class);
    set(table,"keyFieldIDList",new ArrayList<String>());
    return table;
  }
  static HeaderProbe headerProbe(Session session,Unsafe unsafe,java.util.HashMap<String,Object> parameters) throws Exception {
    HeaderProbe dialog=(HeaderProbe)unsafe.allocateInstance(HeaderProbe.class);
    java.util.HashMap<String,Object> returned=new java.util.HashMap<String,Object>(parameters);returned.put("RETURN_CODE","00");
    routingFields(dialog,session,"HEADER_VIEW",returned);set(dialog,"parmMap_",parameters);
    set(dialog,"headerTable_",unsafe.allocateInstance(HeaderProbeTable.class));
    set(dialog,"headerFieldList",new ArrayList<XF300_HeaderField>());set(dialog,"headerReferTableList",new ArrayList<XF300_HeaderReferTable>());
    set(dialog,"messageList",new ArrayList<String>());set(dialog,"disabledButtonNumberList",new ArrayList<String>());
    set(dialog,"jPanelMain",new javax.swing.JPanel());
    javax.swing.JTabbedPane tabs=new javax.swing.JTabbedPane();
    XF300_DetailTable[] tables=new XF300_DetailTable[3];
    SortableDomElementListModel sorted=new SortableDomElementListModel("Order");
    javax.swing.JPopupMenu[] popup=new javax.swing.JPopupMenu[3];javax.swing.JMenuItem[] add=new javax.swing.JMenuItem[3],output=new javax.swing.JMenuItem[3];
    for(int i=0;i<3;i++) {
      org.w3c.dom.Element element=DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(new ByteArrayInputStream((
        "<Detail Order='"+i+"'><Button Position='6' Number='10' Caption='Exit' Action='EXIT'/>"+
        "<Button Position='4' Number='2' Caption='Header' Action='HEADER'/><Button Position='1' Number='3' Caption='Add' Action='ADD'/>"+
        "<Button Position='3' Number='8' Caption='Other' Action='CALL(CHILD)'/></Detail>"
      ).getBytes(StandardCharsets.UTF_8))).getDocumentElement();
      tables[i]=(XF300_DetailTable)unsafe.allocateInstance(XF300_DetailTable.class);set(tables[i],"detailTableElement_",element);
      sorted.addElement(element);tabs.addTab("Tab "+i,new javax.swing.JPanel());popup[i]=new javax.swing.JPopupMenu();add[i]=new javax.swing.JMenuItem();output[i]=new javax.swing.JMenuItem();
    }
    set(dialog,"jTabbedPane",tabs);set(dialog,"detailTabSortingList",sorted);set(dialog,"detailTableArray",tables);
    set(dialog,"detailFunctionIDArray",new String[]{"CHILD","CHILD","CHILD"});set(dialog,"detailInitialListingArray",new String[]{"T","T","T"});
    set(dialog,"headerFunctionID","CHILD");set(dialog,"headerFunctionParm","EXTRA:header;EMPTY:;IGNORED:a:b");
    set(dialog,"firstEditableFilter",new XF300_Filter[3]);
    dialog.filterListArray=new ArrayList[3];for(int i=0;i<3;i++)dialog.filterListArray[i]=new ArrayList<XF300_Filter>();
    set(dialog,"jPopupMenu",popup);set(dialog,"jMenuItemToCallToAdd",add);set(dialog,"jMenuItemToOutput",output);
    set(dialog,"actionToCallToAdd",new String[3]);set(dialog,"buttonReturnRows",new javax.swing.JButton[3]);set(dialog,"functionKeyToSelectRows",new String[3]);
    javax.swing.JButton[] buttons=new javax.swing.JButton[7];ButtonAction[] actions=new ButtonAction[7];
    for(int i=0;i<7;i++){buttons[i]=new javax.swing.JButton();actions[i]=new ButtonAction(buttons[i]);}
    set(dialog,"jButtonArray",buttons);set(dialog,"actionButtonArray",actions);set(dialog,"actionDefinitionArray",new String[7]);
    return dialog;
  }
  static Map<String,Object> headerControlState(HeaderProbe dialog) throws Exception {
    javax.swing.JTabbedPane tabs=(javax.swing.JTabbedPane)get(dialog,"jTabbedPane");List<Object> enabled=new ArrayList<Object>();
    for(int i=0;i<tabs.getTabCount();i++)enabled.add(tabs.isEnabledAt(i));
    List<Object> buttons=new ArrayList<Object>();javax.swing.JButton[] controls=(javax.swing.JButton[])get(dialog,"jButtonArray");String[] actions=(String[])get(dialog,"actionDefinitionArray");
    for(int i=0;i<controls.length;i++) if(controls[i].isVisible())buttons.add(map("position",i,"action",actions[i],"enabled",controls[i].isEnabled()));
    return map("tabs",enabled,"buttons",buttons,"parameters",new LinkedHashMap<String,Object>(dialog.getParmMap()),"returned",new LinkedHashMap<String,Object>(dialog.getReturnMap()));
  }
  static List<Object> headerControls(Session session,Unsafe unsafe) throws Exception {
    List<Object> output=new ArrayList<Object>();
    List<Object> tabValues=Arrays.asList(null,"","0","1","0,2","0,1,2",",,1,,","+1","01",Integer.valueOf(1)," 1","3","-1","x","1.0");
    for(Object tab:tabValues) for(Object button:Arrays.asList(null,"2","2, 3")) {
      java.util.HashMap<String,Object> parameters=new java.util.HashMap<String,Object>();parameters.put("KEEP","context");parameters.put("FOCUS_TAB",2);
      if(tab!=null)parameters.put("DISABLED_TAB_LIST",tab);if(button!=null)parameters.put("DISABLED_BUTTON_LIST",button);
      HeaderProbe dialog=headerProbe(routingSession(session,unsafe),unsafe,parameters);
      Map<String,Object> row=map("disabledTabs",tab,"disabledButtons",button);
      try {
        dialog.fetchHeaderRecord(false);List<Object> first=new ArrayList<Object>();
        for(int i=0;i<3;i++){dialog.setupFunctionKeysAndButtonsForTabIndex(i);first.add(headerControlState(dialog));}
        row.put("afterFirstRead",first);
        dialog.fetchHeaderRecord(true);dialog.setupFunctionKeysAndButtonsForTabIndex(0);row.put("afterSecondRead",headerControlState(dialog));
      } catch(IllegalStateException error) {row.put("error",error.getCause().getClass().getSimpleName());}
      output.add(row);
    }
    return output;
  }
  static List<Object> headerActions(Session session,Connection manual,Connection auto,Unsafe unsafe) throws Exception {
    List<Object> output=new ArrayList<Object>();
    for(String action:Arrays.asList("EXIT","HEADER","ADD","CALL(CHILD,EXTRA:call;EMPTY:;IGNORED:a:b)")) for(String code:Arrays.asList("00","10","20","30","99")) {
      manual.rollback();try(Statement statement=auto.createStatement()){statement.execute("DELETE FROM PROBE_PENDING");}
      try(Statement statement=manual.createStatement()){statement.execute("INSERT INTO PROBE_PENDING VALUES 7");}
      RoutingSession child=routingSession(session,unsafe);child.answer=new java.util.HashMap<String,Object>();child.answer.put("RETURN_CODE",code);child.answer.put("RETURN_MESSAGE","child result");
      java.util.HashMap<String,Object> parameters=new java.util.HashMap<String,Object>();parameters.put("ID","A");parameters.put("INSTANCE_MODE","INQ");parameters.put("DISABLED_TAB_LIST","1");parameters.put("DISABLED_BUTTON_LIST","2");
      HeaderProbe dialog=headerProbe(child,unsafe,parameters);dialog.fetchHeaderRecord(false);dialog.setupFunctionKeysAndButtonsForTabIndex(0);
      dialog.doButtonAction(action);
      Map<String,Object> row=map("action",action,"childCode",code,"child",child.received,"state",headerControlState(dialog),"events",new ArrayList<String>(child.events));
      manual.rollback();row.put("afterRollback",rows(auto,"SELECT * FROM PROBE_PENDING"));output.add(row);
    }
    for(String action:Arrays.asList("HEADER","ADD","CALL(CHILD)")) {
      RoutingSession child=routingSession(session,unsafe);child.answer=new java.util.HashMap<String,Object>();child.answer.put("RETURN_CODE","00");child.mutateParameters=true;
      java.util.HashMap<String,Object> parameters=new java.util.HashMap<String,Object>();parameters.put("ID","A");parameters.put("REMOVE_ME","present");
      HeaderProbe dialog=headerProbe(child,unsafe,parameters);dialog.fetchHeaderRecord(false);dialog.setupFunctionKeysAndButtonsForTabIndex(0);dialog.doButtonAction(action);
      output.add(map("action",action,"mutateParameters",true,"child",child.received,"state",headerControlState(dialog)));
    }
    for(String code:Arrays.asList("00","20","30","99")) {
      manual.rollback();try(Statement statement=auto.createStatement()){statement.execute("DELETE FROM PROBE_PENDING");}
      try(Statement statement=manual.createStatement()){statement.execute("INSERT INTO PROBE_PENDING VALUES 7");}
      RoutingSession owner=routingSession(session,unsafe);HeaderProbe dialog=headerProbe(owner,unsafe,new java.util.HashMap<String,Object>());dialog.getReturnMap().put("RETURN_CODE",code);dialog.closeFunction();
      manual.rollback();output.add(map("action","closeFunction","code",code,"events",new ArrayList<String>(owner.events),"afterRollback",rows(auto,"SELECT * FROM PROBE_PENDING")));
    }
    return output;
  }
  static class PromptDialog extends XF200 {
    String returnTarget;
    PromptDialog() { super(null,0); }
    public String getFunctionID() { return "PROBE_PARENT"; }
    public void returnTo(String id) { returnTarget=id; }
  }
  /** Records entry into listing/clearing calls. Their bodies are deliberately replaced, and
   * cancellation stops at the override instead of observing the original rollback/close. */
  static class TabProbe extends XF300 {
    List<String> listing=new ArrayList<String>();
    List<String> lifecycle=new ArrayList<String>();
    TabProbe() { super(null,0); }
    public java.awt.Dimension getPreferredSize() { return new java.awt.Dimension(1000,700); }
    public void setCursor(java.awt.Cursor cursor) { }
    public void setVisible(boolean visible) { }
    void setMessagesOnPanel() { }
    void selectDetailRecordsAndSetupTableRows(int index,boolean messages) { listing.add("select:"+index+(messages?":msg":":quiet")); }
    void clearTableRows(int index) { listing.add("clear:"+index); }
    public void cancelWithException(Exception error) {
      lifecycle.add("cancelWithException:"+error.getClass().getSimpleName());
      throw new IllegalStateException(error);
    }
    public void cancelWithScriptException(javax.script.ScriptException error,String name) {
      lifecycle.add("cancelWithScriptException:"+error.getClass().getSimpleName());
      throw new IllegalStateException(error);
    }
  }
  /** Tab harness with tabCount details; per-tab InitialListing, an optional visible editable filter
   * (a bare Filter instance: the read condition only checks list size and firstEditableFilter)
   * and preRows rows already in each table model so stateChanged sees a listed tab. */
  static TabProbe tabProbe(Session session,Unsafe unsafe,java.util.HashMap<String,Object> parameters,
      int tabCount,String[] initialListing,boolean[] editableFilter,boolean[] hiddenFilter,int preRows) throws Exception {
    TabProbe dialog=(TabProbe)unsafe.allocateInstance(TabProbe.class);
    dialog.listing=new ArrayList<String>();dialog.lifecycle=new ArrayList<String>();
    java.util.HashMap<String,Object> returned=new java.util.HashMap<String,Object>(parameters);returned.put("RETURN_CODE","00");
    routingFields(dialog,session,"HEADER_VIEW",returned);set(dialog,"parmMap_",parameters);
    set(dialog,"headerTable_",probeHeaderTable(unsafe));
    set(dialog,"headerFieldList",new ArrayList<XF300_HeaderField>());set(dialog,"headerReferTableList",new ArrayList<XF300_HeaderReferTable>());
    set(dialog,"messageList",new ArrayList<String>());set(dialog,"disabledButtonNumberList",new ArrayList<String>());
    set(dialog,"jPanelMain",new javax.swing.JPanel());
    javax.swing.JTabbedPane tabs=new javax.swing.JTabbedPane();
    XF300_DetailTable[] tables=new XF300_DetailTable[tabCount];
    SortableDomElementListModel sorted=new SortableDomElementListModel("Order");
    javax.swing.JPopupMenu[] popup=new javax.swing.JPopupMenu[tabCount];javax.swing.JMenuItem[] add=new javax.swing.JMenuItem[tabCount],output=new javax.swing.JMenuItem[tabCount];
    String[] functions=new String[tabCount];String[] initialMessages=new String[tabCount];
    XF300_Filter[] firstEditable=new XF300_Filter[tabCount];
    TableModelReadOnly[] models=new TableModelReadOnly[tabCount];javax.swing.JTable[] grid=new javax.swing.JTable[tabCount];
    javax.swing.JScrollPane[] filters=new javax.swing.JScrollPane[20];
    dialog.filterListArray=new ArrayList[20];
    for(int i=0;i<tabCount;i++) {
      org.w3c.dom.Element element=DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(new ByteArrayInputStream((
        "<Detail Order='"+i+"'><Button Position='6' Number='10' Caption='Exit' Action='EXIT'/>"+
        "<Button Position='4' Number='2' Caption='Header' Action='HEADER'/><Button Position='1' Number='3' Caption='Add' Action='ADD'/>"+
        "<Button Position='3' Number='8' Caption='Other' Action='CALL(CHILD)'/></Detail>"
      ).getBytes(StandardCharsets.UTF_8))).getDocumentElement();
      tables[i]=(XF300_DetailTable)unsafe.allocateInstance(XF300_DetailTable.class);set(tables[i],"detailTableElement_",element);
      set(tables[i],"orderByFieldIDList",new ArrayList<String>());set(tables[i],"keyFieldIDList",new ArrayList<String>());
      set(tables[i],"dialog_",dialog);set(tables[i],"tabIndex_",Integer.valueOf(i));
      sorted.addElement(element);tabs.addTab("Tab "+i,new javax.swing.JPanel());popup[i]=new javax.swing.JPopupMenu();add[i]=new javax.swing.JMenuItem();output[i]=new javax.swing.JMenuItem();
      functions[i]="CHILD";initialMessages[i]="";
      dialog.filterListArray[i]=new ArrayList<XF300_Filter>();
      if(editableFilter[i]) { dialog.filterListArray[i].add((XF300_Filter)unsafe.allocateInstance(XF300_Filter.class));firstEditable[i]=(XF300_Filter)unsafe.allocateInstance(XF300_Filter.class); }
      if(hiddenFilter[i]) dialog.filterListArray[i].add((XF300_Filter)unsafe.allocateInstance(XF300_Filter.class));
      filters[i]=new javax.swing.JScrollPane();
      models[i]=new TableModelReadOnly();models[i].addColumn("");grid[i]=new javax.swing.JTable(models[i]);
      for(int r=0;r<preRows;r++)models[i].addRow(new Object[]{new XF300_DetailRowNumber(r+1,new java.util.HashMap<String,Object>(),new java.util.HashMap<String,Object>(),new ArrayList<TableCellReadOnly>())});
    }
    set(dialog,"jTabbedPane",tabs);set(dialog,"detailTabSortingList",sorted);set(dialog,"detailTableArray",tables);
    set(dialog,"detailFunctionIDArray",functions);set(dialog,"detailInitialListingArray",initialListing);set(dialog,"initialMsgArray",initialMessages);
    String[] listingMessages=new String[tabCount];for(int i=0;i<tabCount;i++)listingMessages[i]="";
    set(dialog,"listingResultMsgArray",listingMessages);
    set(dialog,"headerFunctionID","CHILD");set(dialog,"headerFunctionParm","EXTRA:header;EMPTY:;IGNORED:a:b");
    set(dialog,"firstEditableFilter",firstEditable);set(dialog,"jScrollPaneFilters",filters);
    set(dialog,"tableModelMainArray",models);set(dialog,"jTableMainArray",grid);set(dialog,"tablesReadyToUse",Boolean.TRUE);
    // stateChanged touches the real layout fields; allocation bypasses their initializers.
    set(dialog,"jPanelCenter",new javax.swing.JPanel());set(dialog,"jPanelTop",new javax.swing.JPanel());
    set(dialog,"jSplitPaneTop",new javax.swing.JSplitPane());set(dialog,"jScrollPaneTable",new javax.swing.JScrollPane());
    set(dialog,"jButtonList",new javax.swing.JButton());set(dialog,"rowsOfDisplayedFilters",new int[20]);
    set(dialog,"jPopupMenu",popup);set(dialog,"jMenuItemToCallToAdd",add);set(dialog,"jMenuItemToOutput",output);
    set(dialog,"actionToCallToAdd",new String[tabCount]);set(dialog,"buttonReturnRows",new javax.swing.JButton[tabCount]);set(dialog,"functionKeyToSelectRows",new String[tabCount]);
    String[] parmTypes=new String[tabCount];String[] additionals=new String[tabCount];for(int i=0;i<tabCount;i++){parmTypes[i]="KEYS";additionals[i]="";}
    set(dialog,"detailParmTypeArray",parmTypes);set(dialog,"detailParmAdditionalArray",additionals);
    javax.swing.JButton[] buttons=new javax.swing.JButton[7];ButtonAction[] actions=new ButtonAction[7];
    for(int i=0;i<7;i++){buttons[i]=new javax.swing.JButton();actions[i]=new ButtonAction(buttons[i]);}
    set(dialog,"jButtonArray",buttons);set(dialog,"actionButtonArray",actions);set(dialog,"actionDefinitionArray",new String[7]);
    return dialog;
  }
  static boolean[] flags(int tabCount,int marked) {
    boolean[] result=new boolean[tabCount];result[marked]=true;return result;
  }
  static List<Object> tabEnabled(TabProbe dialog) throws Exception {
    javax.swing.JTabbedPane tabs=(javax.swing.JTabbedPane)get(dialog,"jTabbedPane");List<Object> enabled=new ArrayList<Object>();
    for(int i=0;i<tabs.getTabCount();i++)enabled.add(tabs.isEnabledAt(i));
    return enabled;
  }
  /** Which tabs the original re-lists or clears: child returns, tab changes, 20-tab limits and
   * malformed disabled tokens. Listing methods are recorded, not executed: this proves CALL
   * TIMING only, not SQL or GUI equivalence. */
  static List<Object> headerTabReads(Session session,Connection manual,Connection auto,Unsafe unsafe) throws Exception {
    List<Object> output=new ArrayList<Object>();
    // Child returns on the reference 3-tab frame (tab 1 disabled, all InitialListing): the loop
    // after fetchHeaderRecord must show every select/clear with its index and override flag.
    for(String action:Arrays.asList("HEADER","ADD","CALL(CHILD)")) for(String code:Arrays.asList("00","10","20","30","99")) {
      manual.rollback();try(Statement statement=auto.createStatement()){statement.execute("DELETE FROM PROBE_PENDING");}
      try(Statement statement=manual.createStatement()){statement.execute("INSERT INTO PROBE_PENDING VALUES 7");}
      RoutingSession child=routingSession(session,unsafe);child.answer=new java.util.HashMap<String,Object>();child.answer.put("RETURN_CODE",code);child.answer.put("RETURN_MESSAGE","child result");
      java.util.HashMap<String,Object> parameters=new java.util.HashMap<String,Object>();parameters.put("ID","A");parameters.put("INSTANCE_MODE","INQ");parameters.put("DISABLED_TAB_LIST","1");parameters.put("DISABLED_BUTTON_LIST","2");
      TabProbe dialog=tabProbe(child,unsafe,parameters,3,new String[]{"T","T","T"},new boolean[3],new boolean[3],0);
      dialog.fetchHeaderRecord(false);dialog.setupFunctionKeysAndButtonsForTabIndex(0);
      dialog.listing.clear();dialog.doButtonAction(action);
      output.add(map("group","childReturn","action",action,"childCode",code,"listing",new ArrayList<String>(dialog.listing),
        "tabsEnabled",tabEnabled(dialog),"parameters",new LinkedHashMap<String,Object>(dialog.getParmMap()),
        "returned",new LinkedHashMap<String,Object>(dialog.getReturnMap()),"events",new ArrayList<String>(child.events)));
    }
    // Readable-tab variations: InitialListing, a visible editable filter and disabled tabs change
    // which tabs refresh after the same child returns.
    for(String[] config:Arrays.asList(
        new String[]{"T;;",":"},       // InitialListing only on the first tab, nothing disabled
        new String[]{";;",":"},        // no InitialListing anywhere
        new String[]{"T;T;T","0:"},    // all InitialListing, visible editable filter on tab 0
        new String[]{"T;T;","1:2"},    // tab 2 disabled, editable filter on tab 1
        new String[]{"T;;","2:1"})) {  // tab 1 disabled, editable filter on tab 2
      // config: per-tab InitialListing ('T' or empty, ';' separated), then editable filter index
      // and disabled token separated by ':' (either may be empty).
      String[] parts=config[0].split(";",-1);String[] options=config[1].split(":",-1);
      String[] listing=new String[3];for(int i=0;i<3;i++)listing[i]=i<parts.length?parts[i]:"";
      boolean[] editable=new boolean[3];if(!options[0].equals(""))editable[Integer.parseInt(options[0])]=true;
      String disabled=options.length>1?options[1]:"";
      for(String action:Arrays.asList("HEADER","ADD","CALL(CHILD)")) {
        String code=action.equals("ADD")?"10":action.equals("HEADER")?"20":"10";
        manual.rollback();
        RoutingSession child=routingSession(session,unsafe);child.answer=new java.util.HashMap<String,Object>();child.answer.put("RETURN_CODE",code);
        java.util.HashMap<String,Object> parameters=new java.util.HashMap<String,Object>();parameters.put("ID","A");
        if(!disabled.equals(""))parameters.put("DISABLED_TAB_LIST",disabled);
        TabProbe dialog=tabProbe(child,unsafe,parameters,3,listing,editable,new boolean[3],0);
        dialog.fetchHeaderRecord(false);dialog.setupFunctionKeysAndButtonsForTabIndex(0);
        dialog.listing.clear();dialog.doButtonAction(action);
        output.add(map("group","childVariation","action",action,"childCode",code,"initialListing",String.join("/",listing),
          "editableFilter",options[0],"disabledTabs",disabled,"tabsEnabledAfterFetch",tabEnabled(dialog),
          "listing",new ArrayList<String>(dialog.listing)));
      }
    }
    // Tab changes: stateChanged lists a zero-row tab only when it is not the first tab and
    // InitialListing is set; tabs with rows and the first tab never re-list here.
    for(int index=0;index<3;index++) for(int rows:new int[]{0,2}) for(String listing:new String[]{"T",""}) {
      RoutingSession child=routingSession(session,unsafe);child.answer=null;
      TabProbe dialog=tabProbe(child,unsafe,new java.util.HashMap<String,Object>(),3,new String[]{listing,listing,listing},new boolean[3],new boolean[3],rows);
      javax.swing.JTabbedPane tabs=(javax.swing.JTabbedPane)get(dialog,"jTabbedPane");tabs.setSelectedIndex(index);
      dialog.listing.clear();dialog.jTabbedPane_stateChanged(null);
      output.add(map("group","tabChange","selectedIndex",index,"preRows",rows,"initialListing",listing,
        "listing",new ArrayList<String>(dialog.listing),"messages",new ArrayList<Object>((List<?>)get(dialog,"messageList"))));
    }
    RoutingSession plain=routingSession(session,unsafe);plain.answer=null;
    TabProbe blocked=tabProbe(plain,unsafe,new java.util.HashMap<String,Object>(),3,new String[]{"T","",""},new boolean[3],flags(3,1),0);
    ((javax.swing.JTabbedPane)get(blocked,"jTabbedPane")).setSelectedIndex(1);
    blocked.listing.clear();blocked.jTabbedPane_stateChanged(null);
    output.add(map("group","tabChange","selectedIndex",1,"preRows",0,"initialListing","hidden filter on tab 1",
      "listing",new ArrayList<String>(blocked.listing),"messages",new ArrayList<Object>((List<?>)get(blocked,"messageList"))));
    // Bounded startup-selection trace after the initial loop: execute itself is not run. The real
    // Swing adapter invokes the original stateChanged once when selection moves off disabled tab 0;
    // execute's explicit stateChanged call then invokes it again. The listing override leaves zero
    // rows, matching the risk case and measuring call entry only (not SQL/GUI/listing bodies).
    TabProbe startup=tabProbe(plain,unsafe,new java.util.HashMap<String,Object>(),3,new String[]{"","T",""},new boolean[3],new boolean[3],0);
    javax.swing.JTabbedPane startupTabs=(javax.swing.JTabbedPane)get(startup,"jTabbedPane");
    startupTabs.setEnabledAt(0,false);
    startupTabs.addChangeListener(new XF300_jTabbedPane_changeAdapter(startup));
    startup.listing.clear();
    int selectedBefore=startupTabs.getSelectedIndex();
    startupTabs.setSelectedIndex(1);
    List<String> afterSwingEvent=new ArrayList<String>(startup.listing);
    startup.jTabbedPane_stateChanged(null);
    output.add(map("group","startupSelection","initialLoopExecuted",Boolean.FALSE,"tabZeroEnabled",Boolean.FALSE,
      "selectedBefore",selectedBefore,"selectedAfter",startupTabs.getSelectedIndex(),"selectedInitialListing","T","preRows",0,
      "afterSwingEvent",afterSwingEvent,"afterExplicitStateChanged",new ArrayList<String>(startup.listing)));
    // Twenty tabs: full-size frame, valid/invalid disabled tokens, and a 21st detail failing loudly.
    String[] twenty=new String[20];boolean[] none=new boolean[20];for(int i=0;i<20;i++)twenty[i]="T";
    for(String token:Arrays.asList("0,5,19","19",",,19,,","20"," 19","-1","x")) {
      RoutingSession child=routingSession(session,unsafe);child.answer=new java.util.HashMap<String,Object>();child.answer.put("RETURN_CODE","20");
      java.util.HashMap<String,Object> parameters=new java.util.HashMap<String,Object>();parameters.put("ID","A");parameters.put("DISABLED_TAB_LIST",token);
      TabProbe dialog=tabProbe(child,unsafe,parameters,20,twenty,none,none,0);
      Map<String,Object> row=map("group","twentyTabs","disabledTabs",token);
      try {
        dialog.fetchHeaderRecord(false);row.put("tabsEnabled",tabEnabled(dialog));row.put("parameters",new LinkedHashMap<String,Object>(dialog.getParmMap()));
        javax.swing.JTabbedPane tabs=(javax.swing.JTabbedPane)get(dialog,"jTabbedPane");tabs.setSelectedIndex(19);
        dialog.listing.clear();dialog.jTabbedPane_stateChanged(null);row.put("stateChangedListing",new ArrayList<String>(dialog.listing));
        dialog.listing.clear();dialog.doButtonAction("HEADER");row.put("childListing",new ArrayList<String>(dialog.listing));
      } catch(IllegalStateException error) {
        Throwable cause=error.getCause();
        row.put("error",(cause==null?error:cause).getClass().getSimpleName());
        row.put("probeLifecycle",new ArrayList<String>(dialog.lifecycle));
      }
      output.add(row);
    }
    RoutingSession overflow=routingSession(session,unsafe);overflow.answer=null;
    TabProbe over=tabProbe(overflow,unsafe,new java.util.HashMap<String,Object>(),20,twenty,none,none,0);
    SortableDomElementListModel sorted=(SortableDomElementListModel)get(over,"detailTabSortingList");
    sorted.addElement(DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(new ByteArrayInputStream(
      ("<Detail Order='20'>"+"</Detail>").getBytes(StandardCharsets.UTF_8))).getDocumentElement());
    Map<String,Object> row=map("group","twentyTabs","disabledTabs","21st detail element");
    try { over.fetchHeaderRecord(false);row.put("tabsEnabled",tabEnabled(over)); }
    catch(IllegalStateException error) {
      Throwable cause=error.getCause();
      row.put("error",(cause==null?error:cause).getClass().getSimpleName());
      row.put("probeLifecycle",new ArrayList<String>(over.lifecycle));
    }
    output.add(row);
    // Row selection: processRow re-lists only the selected tab after child codes 10/20/30.
    for(String code:Arrays.asList("10","20","30")) {
      manual.rollback();
      RoutingSession child=routingSession(session,unsafe);child.answer=new java.util.HashMap<String,Object>();child.answer.put("RETURN_CODE",code);child.answer.put("RETURN_MESSAGE","row result");
      java.util.HashMap<String,Object> parameters=new java.util.HashMap<String,Object>();parameters.put("ID","A");
      TabProbe dialog=tabProbe(child,unsafe,parameters,3,new String[]{"T","T","T"},new boolean[3],new boolean[3],2);
      dialog.fetchHeaderRecord(false);dialog.setupFunctionKeysAndButtonsForTabIndex(0);
      javax.swing.JTable table=((javax.swing.JTable[])get(dialog,"jTableMainArray"))[0];table.setRowSelectionInterval(0,0);
      dialog.listing.clear();dialog.processRow(false);
      output.add(map("group","rowReturn","childCode",code,"listing",new ArrayList<String>(dialog.listing),
        "returned",new LinkedHashMap<String,Object>(dialog.getReturnMap()),"events",new ArrayList<String>(child.events)));
    }
    return output;
  }
  static class RoutingSession extends PromptSession {
    RoutingSession() { super(); }
    public String getFunctionName(String id) { return id; }
    public javax.swing.JScrollPane getMessageComponent() { return null; }
    public void removeMessageComponent(javax.swing.JScrollPane component) { }
    public void writeLogOfFunctionClosed(int sequence,String status,String operations,String errors) { events.add("close:"+status); }
  }
  static class RoutingConsole extends XF000 {
    RoutingConsole() { super(null,0); }
    public boolean isVisible() { return false; }
  }
  static class ClosingList extends XF100 {
    ClosingList() { super(null,0); }
    public void setCursor(java.awt.Cursor cursor) { }
    public void setVisible(boolean visible) { }
    void setMessagesOnPanel() { }
  }
  static RoutingSession routingSession(Session session,Unsafe unsafe) throws Exception {
    RoutingSession result=(RoutingSession)unsafe.allocateInstance(RoutingSession.class);
    for(Field f:Session.class.getDeclaredFields()) if(!Modifier.isStatic(f.getModifiers())) { f.setAccessible(true);f.set(result,f.get(session)); }
    result.events=new ArrayList<String>();return result;
  }
  static void routingFields(Object dialog,Session session,String id,java.util.HashMap<String,Object> returned) throws Exception {
    org.w3c.dom.Element definition=DocumentBuilderFactory.newInstance().newDocumentBuilder().newDocument().createElement("Function");
    definition.setAttribute("ID",id);
    set(dialog,"functionElement_",definition);set(dialog,"session_",session);set(dialog,"returnMap_",returned);
    set(dialog,"parmMap_",new java.util.HashMap<String,Object>());set(dialog,"exceptionLog",new java.io.ByteArrayOutputStream());
    set(dialog,"exceptionHeader","");set(dialog,"processLog",new StringBuffer());
  }
  static List<Object> returnRouting(Session session,Connection manual,Connection auto,Unsafe unsafe) throws Exception {
    List<Object> output=new ArrayList<Object>();
    for(String type:Arrays.asList("XF000","XF200")) for(String target:Arrays.asList("","MIDDLE","ROOT","MENU","UNKNOWN")) {
      manual.rollback();try(Statement statement=auto.createStatement()) { statement.execute("DELETE FROM PROBE_PENDING"); }
      try(Statement statement=manual.createStatement()) { statement.execute("INSERT INTO PROBE_PENDING VALUES 7"); }
      RoutingSession child=routingSession(session,unsafe);child.answer=new java.util.HashMap<String,Object>();
      child.answer.put("RETURN_CODE","10");child.answer.put("RETURN_TO",target);child.answer.put("VALUE","selected");
      XFScriptable middle=type.equals("XF000")?(XFScriptable)unsafe.allocateInstance(RoutingConsole.class):(XFScriptable)unsafe.allocateInstance(PromptDialog.class);
      routingFields(middle,child,"MIDDLE",new java.util.HashMap<String,Object>());
      javax.script.ScriptEngine engine=new ScriptEngineManager().getEngineByName("nashorn");engine.put("instance",middle);
      engine.eval("instance.callFunction('LEAF');instance.getReturnMap().put('AFTER_MIDDLE','ran');");
      Map<String,Object> middleMap=new LinkedHashMap<String,Object>(middle.getReturnMap());
      List<String> middleTrace=new ArrayList<String>(child.events);child.events.clear();child.answer=middle.getReturnMap();
      RoutingConsole root=(RoutingConsole)unsafe.allocateInstance(RoutingConsole.class);
      routingFields(root,child,"ROOT",new java.util.HashMap<String,Object>());engine.put("instance",root);
      engine.eval("instance.callFunction('MIDDLE');instance.getReturnMap().put('AFTER_ROOT','ran');");
      Map<String,Object> result=map("type",type,"target",target,"middle",middleMap,"middleTrace",middleTrace,
        "root",new LinkedHashMap<String,Object>(root.getReturnMap()),"rootTrace",new ArrayList<String>(child.events));
      manual.rollback();result.put("afterRollback",rows(auto,"SELECT * FROM PROBE_PENDING"));output.add(result);
    }
    return output;
  }
  static List<Object> nullReturns(Session session,Connection manual,Connection auto,Unsafe unsafe) throws Exception {
    List<Object> output=new ArrayList<Object>();
    for(String parmType:Arrays.asList("KEYS","COLUMNS")) for(String code:Arrays.asList("00","10","99")) {
      manual.rollback();try(Statement statement=auto.createStatement()) { statement.execute("DELETE FROM PROBE_PENDING"); }
      try(Statement statement=manual.createStatement()) { statement.execute("INSERT INTO PROBE_PENDING VALUES 7"); }
      RoutingSession owner=routingSession(session,unsafe);
      ClosingList dialog=(ClosingList)unsafe.allocateInstance(ClosingList.class);
      java.util.HashMap<String,Object> returned=new java.util.HashMap<String,Object>();returned.put("RETURN_CODE",code);returned.put("RETURN_TO","MENU");returned.put("CONTEXT","keep");
      routingFields(dialog,owner,"SELECT",returned);set(dialog,"messageList",new ArrayList<String>());
      ((org.w3c.dom.Element)get(dialog,"functionElement_")).setAttribute("ParmType",parmType);
      XF100_PrimaryTable table=(XF100_PrimaryTable)unsafe.allocateInstance(XF100_PrimaryTable.class);
      set(table,"tableID","ROWS");set(table,"keyFieldIDList",new ArrayList<String>(Arrays.asList("ID")));set(dialog,"primaryTable_",table);
      ArrayList<XF100_Column> columns=new ArrayList<XF100_Column>();
      String[] names={"ID","LABEL","AMOUNT","DATE","TIME"},types={"INTEGER","VARCHAR","DECIMAL","DATE","TIME"};
      for(int i=0;i<names.length;i++) {
        XF100_Column column=(XF100_Column)unsafe.allocateInstance(XF100_Column.class);
        set(column,"tableID","ROWS");set(column,"tableAlias","ROWS");set(column,"fieldID",names[i]);set(column,"dataType",types[i]);columns.add(column);
      }
      set(dialog,"columnList",columns);dialog.doButtonAction("NULL");
      Map<String,Object> result=map("parmType",parmType,"initialCode",code,"returnMap",returned,"trace",owner.events);
      manual.rollback();result.put("afterRollback",rows(auto,"SELECT * FROM PROBE_PENDING"));output.add(result);
    }
    return output;
  }
  static List<Object> singleSelectionExits(Session session,Connection manual,Connection auto,Unsafe unsafe) throws Exception {
    List<Object> output=new ArrayList<Object>();
    for(String parmType:Arrays.asList("KEYS","COLUMNS")) for(String action:Arrays.asList("row","row-none","exit","close","cancel-then-close","error")) {
      manual.rollback();try(Statement statement=auto.createStatement()) { statement.execute("DELETE FROM PROBE_PENDING"); }
      try(Statement statement=manual.createStatement()) { statement.execute("INSERT INTO PROBE_PENDING VALUES 7"); }
      RoutingSession owner=routingSession(session,unsafe);ClosingList dialog=(ClosingList)unsafe.allocateInstance(ClosingList.class);
      java.util.HashMap<String,Object> returned=new java.util.HashMap<String,Object>();returned.put("RETURN_CODE","00");returned.put("CONTEXT","keep");returned.put("RETURN_TO","ROOT");returned.put("DISABLED_BUTTON_LIST","1,2");
      routingFields(dialog,owner,"SELECT",returned);set(dialog,"messageList",new ArrayList<String>());set(dialog,"detailFunctionID","");
      ((org.w3c.dom.Element)get(dialog,"functionElement_")).setAttribute("ParmType",parmType);
      Object headers=unsafe.allocateInstance(Class.forName("xeadDriver.XF100$TableHeadersRenderer"));set(headers,"isWithCheckBox_",false);set(dialog,"headersRenderer",headers);
      TableModelReadOnly model=new TableModelReadOnly();model.addColumn("");set(dialog,"tableModelMain",model);
      java.util.HashMap<String,Object> keys=new java.util.HashMap<String,Object>();keys.put("ID","A");
      java.util.HashMap<String,Object> values=new java.util.HashMap<String,Object>();values.put("ROWS.ID","rule changed");values.put("ROWS.LABEL",null);values.put("ROWS.AMOUNT","0.0");
      XF100_RowNumber row=new XF100_RowNumber(1,keys,values,new ArrayList<TableCellReadOnly>());model.addRow(new Object[]{row});
      javax.swing.JTable table=new javax.swing.JTable(model);set(dialog,"jTableMain",table);
      if(action.equals("row")) table.setRowSelectionInterval(0,0);
      if(action.startsWith("row")) dialog.processRow(false);
      else if(action.equals("exit")) dialog.doButtonAction("EXIT");
      else if(action.equals("error")) dialog.setErrorAndCloseFunction();
      else { if(action.equals("cancel-then-close")) dialog.cancelWithMessage("");dialog.closeFunction(); }
      Map<String,Object> result=map("parmType",parmType,"action",action,"returnMap",returned,"trace",owner.events);
      manual.rollback();result.put("afterRollback",rows(auto,"SELECT * FROM PROBE_PENDING"));output.add(result);
    }
    return output;
  }
  /** Original request/OK/cancel logic, with only native window operations replaced. */
  static class CheckListWindow extends XFCheckListDialog {
    String action; List<String> selected; List<Object> presented;
    CheckListWindow() { super(null); }
    public void setTitle(String title) { }
    public void setLocation(int x,int y) { }
    public void setPreferredSize(java.awt.Dimension size) { }
    public void pack() { }
    public void setVisible(boolean visible) {
      if(!visible) return;
      try {
        javax.swing.DefaultListModel<javax.swing.JCheckBox> model=(javax.swing.DefaultListModel<javax.swing.JCheckBox>)get(this,"listModel");
        java.util.HashMap<String,String> keys=(java.util.HashMap<String,String>)get(this,"textKeyMap");
        presented=new ArrayList<Object>();
        for(int i=0;i<model.size();i++) {
          javax.swing.JCheckBox box=model.get(i);
          String key=keys.get(box.getText());
          presented.add(map("key",key,"label",box.getText(),"selected",box.isSelected()));
          if(selected!=null) box.setSelected(selected.contains(key));
        }
        if(action.equals("cancel")) jButtonCancel_actionPerformed(null);
        else jButtonOK_actionPerformed(null);
      } catch(Exception error) { throw new IllegalStateException(error); }
    }
  }
  static List<Object> checkLists(Session session,Unsafe unsafe) throws Exception {
    CheckListWindow dialog=(CheckListWindow)unsafe.allocateInstance(CheckListWindow.class);
    javax.swing.DefaultListModel<javax.swing.JCheckBox> model=new javax.swing.DefaultListModel<javax.swing.JCheckBox>();
    set(dialog,"listModel",model);set(dialog,"jList",new javax.swing.JList<javax.swing.JCheckBox>(model));
    set(dialog,"session_",session);set(dialog,"scrSize",new java.awt.Dimension(1024,768));set(dialog,"width_",300);
    set(dialog,"textKeyMap",new java.util.HashMap<String,String>());set(dialog,"initialSelectKeyList",new ArrayList<String>());
    set(dialog,"checkedKeyList","");
    List<Object> output=new ArrayList<Object>();
    for(String scenario:Arrays.asList("initial-ascending","explicit-descending","reused","empty","cancel","duplicate","empty-key")) {
      dialog.clear();dialog.action=scenario.equals("cancel")?"cancel":"ok";dialog.selected=null;
      dialog.addRow(" B ","Beta",true);dialog.addRow("A","Alpha");dialog.addRow("C","Gamma",true);
      if(!scenario.equals("reused")) dialog.sortList(!scenario.equals("explicit-descending"));
      if(scenario.equals("explicit-descending")) { dialog.setListSelected(";A;;unknown;C;");dialog.selected=Arrays.asList("C","B"); }
      if(scenario.equals("empty")) dialog.selected=new ArrayList<String>();
      if(scenario.equals("duplicate")) {
        dialog.addRow("B","ignored",false);dialog.addRow("D","Beta",true);dialog.addRow(" E ","  spaced  ",true);
      }
      if(scenario.equals("empty-key")) { dialog.clear();dialog.addRow("", "Empty", true); }
      int before=dialog.getRowCount(), reply=dialog.request(scenario);
      String selected=dialog.getListSelected();boolean hasB=dialog.isSelected("B");
      dialog.clear();
      output.add(map("case",scenario,"rowsBefore",before,"presented",dialog.presented,"reply",reply,
        "selected",selected,"hasB",hasB,"rowsAfter",dialog.getRowCount(),"selectedAfterClear",dialog.getListSelected()));
    }
    return output;
  }
  static class MultiRowWindow extends XF100 {
    List<String> events;
    MultiRowWindow() { super(null,0); }
    public void setCursor(java.awt.Cursor cursor) { }
    void setMessagesOnPanel() { }
    void closeFunction() { events.add("close"); }
  }
  static List<Object> multiRows(Unsafe unsafe) throws Exception {
    List<Object> output=new ArrayList<Object>();
    for(String scenario:Arrays.asList("two","empty-values","self","parent","none","repeat")) {
      MultiRowWindow dialog=(MultiRowWindow)unsafe.allocateInstance(MultiRowWindow.class);dialog.events=new ArrayList<String>();
      set(dialog,"messageList",new ArrayList<String>());
      java.util.HashMap<String,Object> returned=new java.util.HashMap<String,Object>();returned.put("RETURN_CODE","00");returned.put("CONTEXT","keep");
      if(scenario.equals("self")||scenario.equals("parent")) returned.put("RETURN_TO",scenario.equals("self")?"SELECT":"PARENT");
      set(dialog,"returnMap_",returned);set(dialog,"functionElement_",DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(new ByteArrayInputStream("<Function ID='SELECT'/>".getBytes(StandardCharsets.UTF_8))).getDocumentElement());
      ArrayList<XF100_Column> columns=new ArrayList<XF100_Column>();
      for(String id:Arrays.asList("ID","LABEL","AMOUNT")) {
        XF100_Column column=(XF100_Column)unsafe.allocateInstance(XF100_Column.class);set(column,"tableAlias","ROWS");set(column,"fieldID",id);columns.add(column);
      }
      set(dialog,"columnList",columns);
      TableModelReadOnly model=new TableModelReadOnly();model.addColumn("");set(dialog,"tableModelMain",model);
      ArrayList<XF100_RowNumber> rows=new ArrayList<XF100_RowNumber>();
      for(int i=0;i<3;i++) {
        java.util.HashMap<String,Object> values=new java.util.HashMap<String,Object>();values.put("ROWS.ID",String.valueOf(i+1));
        values.put("ROWS.LABEL",scenario.equals("empty-values")?(i==0?"":"third"):"row"+(i+1));values.put("ROWS.AMOUNT",i==0?"999999999999999999.99":"0.00");
        XF100_RowNumber row=new XF100_RowNumber(i+1,new java.util.HashMap<String,Object>(),values,new ArrayList<TableCellReadOnly>());row.setSelected(i!=1&&!scenario.equals("none"));rows.add(row);model.addRow(new Object[]{row});
      }
      dialog.doButtonAction("RETURN_ROWS");
      Map<String,Object> first=new LinkedHashMap<String,Object>(returned);
      if(scenario.equals("repeat")) { for(XF100_RowNumber row:rows) row.setSelected(false);rows.get(1).setSelected(true);dialog.doButtonAction("RETURN_ROWS"); }
      Map<String,Object> beforeExit=new LinkedHashMap<String,Object>(returned);List<String> eventsBeforeExit=new ArrayList<String>(dialog.events);
      dialog.doButtonAction("EXIT");
      output.add(map("case",scenario,"first",first,"beforeExit",beforeExit,"afterExit",new LinkedHashMap<String,Object>(returned),"eventsBeforeExit",eventsBeforeExit,"events",dialog.events));
    }
    return output;
  }
  static class ColumnOperator extends XFTableOperator {
    Object value;
    ColumnOperator() throws Exception { super(null,null,"Select","PROBE_ROWS"); }
    public Object getValueOf(String field) { return value; }
  }
  static List<Object> columnValues(Unsafe unsafe) throws Exception {
    List<Object> result=new ArrayList<Object>();
    ColumnOperator operator=(ColumnOperator)unsafe.allocateInstance(ColumnOperator.class);
    for(String type:Arrays.asList("CHAR","VARCHAR","INTEGER","BIGINT","DECIMAL","DOUBLE","DATE","TIME","TIMESTAMP")) {
      for(String mode:Arrays.asList("initialize","read-null","read-empty","set-null","set-empty","read-value","set-value")) {
        XF100_Column column=(XF100_Column)unsafe.allocateInstance(XF100_Column.class);
        set(column,"dataType",type);set(column,"tableAlias","ROWS");set(column,"fieldID","VALUE");
        String value=type.equals("DATE")?"2026-09-20":type.equals("TIME")?"12:34:56":type.equals("TIMESTAMP")?"2026-09-20 12:34:56":type.equals("DECIMAL")||type.equals("DOUBLE")?"999999999999999999.99":type.equals("INTEGER")||type.equals("BIGINT")?"42":"  text  ";
        if(mode.equals("initialize")) column.initialize();
        if(mode.startsWith("read")) { operator.value=mode.equals("read-null")?null:mode.equals("read-empty")?"":value;column.setValueOfResultSet(operator); }
        if(mode.startsWith("set")) column.setValue(mode.equals("set-null")?null:mode.equals("set-empty")?"":value);
        Object internal=column.getInternalValue();
        result.add(map("type",type,"mode",mode,"input",mode.endsWith("value")?value:mode.endsWith("empty")?"":null,
          "value",internal,"valueType",internal==null?null:internal.getClass().getName(),"replyText",internal==null?null:internal.toString()));
      }
    }
    return result;
  }
  static XF200_Field promptField(Unsafe unsafe,XF200 dialog,String id,String value) throws Exception {
    XF200_Field field=(XF200_Field)unsafe.allocateInstance(XF200_Field.class);
    set(field,"component",new XFTextField("STRING",60,0,"","","Dialog"));
    set(field,"dataType","CHAR");set(field,"dataTypeOptions","");set(field,"fieldOptions","");set(field,"tabIndex",-1);
    set(field,"dataSourceName","PROBE_ROWS."+id);set(field,"dialog_",dialog);
    field.setValue(value);field.setOldValue(value);
    return field;
  }
  static List<Object> promptActions(Session session,Unsafe unsafe) throws Exception {
    List<Object> output=new ArrayList<Object>();
    for(String scenario:Arrays.asList("selected","cancel","null","return-to")) {
      PromptSession selected=(PromptSession)unsafe.allocateInstance(PromptSession.class);
      for(Field field:Session.class.getDeclaredFields()) if(!Modifier.isStatic(field.getModifiers())) {
        field.setAccessible(true);field.set(selected,field.get(session));
      }
      selected.answer=new java.util.HashMap<String,Object>();
      selected.answer.put("RETURN_CODE",scenario.equals("cancel")?"01":"00");
      selected.answer.put("VALUE",scenario.equals("null")?null:"selected value");
      if(scenario.equals("return-to")) selected.answer.put("RETURN_TO","PROBE_PARENT");
      PromptDialog dialog=(PromptDialog)unsafe.allocateInstance(PromptDialog.class);
      set(dialog,"session_",selected);set(dialog,"referTableList",new ArrayList<XF200_ReferTable>());
      ArrayList<XF200_Field> fields=new ArrayList<XF200_Field>();
      fields.add(promptField(unsafe,dialog,"ID","source key"));fields.add(promptField(unsafe,dialog,"LABEL","unsaved value"));
      set(dialog,"fieldList",fields);
      org.w3c.dom.Element element=DocumentBuilderFactory.newInstance().newDocumentBuilder().newDocument().createElement("Field");
      element.setAttribute("DataSource","PROBE_ROWS.LABEL");
      element.setAttribute("FieldOptions","PROMPT_CALL(PROBE_LOOKUP),PROMPT_CALL_TO_PUT(PROBE_ROWS.ID),PROMPT_CALL_TO_PUT_TO(LOOKUP.ID),PROMPT_CALL_TO_GET(VALUE),PROMPT_CALL_TO_GET_TO(PROBE_ROWS.LABEL)");
      java.lang.reflect.Constructor<?> constructor=XF200_PromptCallField.class.getDeclaredConstructors()[0];
      constructor.setAccessible(true);
      XF200_PromptCallField prompt=(XF200_PromptCallField)(constructor.getParameterCount()==4
        ? constructor.newInstance(element,"PROBE_LOOKUP",true,dialog)
        : constructor.newInstance(element,"PROBE_LOOKUP",true,dialog,""));
      ((javax.swing.JButton)get(prompt,"jButton")).doClick();
      output.add(map("case",scenario,"scope","original prompt component action; injected child call/return and parent fields, no complete GUI/session execution",
        "call",selected.received,"value",fields.get(1).getValue(),"oldValue",fields.get(1).getOldValue(),"returnTo",dialog.returnTarget));
    }
    return output;
  }
  static List<Object> recordRuleCalls(Session session,Connection manual,Connection auto,Unsafe unsafe) throws Exception {
    List<Object> output=new ArrayList<Object>();
    for(String scenario:Arrays.asList("success","cancel","commit","failure-code")) {
      manual.rollback();try(Statement statement=auto.createStatement()) { statement.execute("DELETE FROM PROBE_PENDING"); }
      try(Statement statement=manual.createStatement()) { statement.execute("INSERT INTO PROBE_PENDING VALUES 7"); }
      final PromptSession child=(PromptSession)unsafe.allocateInstance(PromptSession.class);
      for(Field f:Session.class.getDeclaredFields()) if(!Modifier.isStatic(f.getModifiers())) { f.setAccessible(true);f.set(child,f.get(session)); }
      child.answer=new java.util.HashMap<String,Object>();
      child.answer.put("RETURN_CODE",scenario.equals("cancel")?"01":scenario.equals("failure-code")?"99":scenario.equals("commit")?"10":"00");
      child.answer.put("VALUE","child value");
      if(scenario.equals("commit")) child.effect=()->{
        try(Statement statement=manual.createStatement()) { statement.execute("INSERT INTO PROBE_PENDING VALUES 8");child.commit(); }
        catch(Exception error) { throw new IllegalStateException(error); }
      };
      PromptDialog dialog=(PromptDialog)unsafe.allocateInstance(PromptDialog.class);
      set(dialog,"session_",child);set(dialog,"parmMap_",new java.util.HashMap<String,Object>());set(dialog,"variantMap",new java.util.HashMap<String,Object>());
      java.util.HashMap<String,Object> returned=new java.util.HashMap<String,Object>();returned.put("PARENT_ONLY","old");set(dialog,"returnMap_",returned);
      XF200_Field field=promptField(unsafe,dialog,"LABEL","before");
      javax.script.ScriptEngine engine=new ScriptEngineManager().getEngineByName("nashorn");
      engine.put("instance",dialog);engine.put("field",field);
      engine.eval("instance.getParmMap().put('ID','source');instance.setVariant('held',field);field.setValue('draft');instance.callFunction('CHILD');var retained=instance.getVariant('held')===field;var resumed='after child';");
      Map<String,Object> result=map("case",scenario,"scope","original XF200.callFunction from Nashorn; injected child execution and fields, real Session commit and temporary Derby; no input dialog/full GUI",
        "call",child.received,"returnMap",dialog.getReturnMap(),"value",field.getValue(),"oldValue",field.getOldValue(),"sameField",engine.get("retained"),"resumed",engine.get("resumed"));
      manual.rollback();result.put("afterParentRollback",rows(auto,"SELECT * FROM PROBE_PENDING ORDER BY ID"));output.add(result);
    }
    return output;
  }
  static List<Object> recordActions(Session session,Connection manual,Connection auto,Unsafe unsafe) throws Exception {
    List<Object> result=new ArrayList<Object>();
    manual.rollback();
    for(String scenario:Arrays.asList("save","check","invalid","closing")) {
      try(Statement statement=auto.createStatement()) {
        statement.execute("DELETE FROM PROBE_PENDING"); statement.execute("UPDATE PROBE_ROWS SET LABEL='initial' WHERE ID='A'");
      }
      try(Statement statement=manual.createStatement()) { statement.execute("INSERT INTO PROBE_PENDING VALUES 7"); }
      ActionDialog dialog=(ActionDialog)unsafe.allocateInstance(ActionDialog.class);
      dialog.probeSession=session;dialog.connection=manual;dialog.events=new ArrayList<String>();dialog.reject=scenario.equals("invalid");
      ActionTable table=(ActionTable)unsafe.allocateInstance(ActionTable.class);table.owner=dialog;table.closing=scenario.equals("closing");
      set(dialog,"primaryTable_",table); set(dialog,"messageList",new ArrayList<String>());
      java.util.HashMap<String,Object> returned=new java.util.HashMap<String,Object>();returned.put("RETURN_CODE","21");set(dialog,"returnMap_",returned);
      set(dialog,"isCheckOnly",scenario.equals("check"));
      dialog.doButtonActionUpdate();
      Map<String,Object> item=map("case",scenario,"scope","original doButtonActionUpdate; authored SQL, injected validators/events/GUI and commit adapter", "trace",dialog.events,"returnCode",returned.get("RETURN_CODE"),
        "inside",rows(manual,"SELECT LABEL FROM PROBE_ROWS WHERE ID='A'"));
      manual.rollback();
      item.put("afterCallerRollback",rows(auto,"SELECT LABEL FROM PROBE_ROWS WHERE ID='A'"));
      item.put("parentRowsAfterRollback",rows(auto,"SELECT * FROM PROBE_PENDING"));
      result.add(item);
    }
    return result;
  }
  static List<Object> insertActions(Session session,Connection manual,Connection auto,Unsafe unsafe) throws Exception {
    List<Object> result=new ArrayList<Object>();
    for(String scenario:Arrays.asList("save","check","invalid","closing","after-insert","after-failure-code")) {
      manual.rollback();
      try(Statement statement=auto.createStatement()) {
        statement.execute("DELETE FROM PROBE_PENDING");statement.execute("DELETE FROM PROBE_ROWS WHERE ID='INSERTED'");
      }
      try(Statement statement=manual.createStatement()) { statement.execute("INSERT INTO PROBE_PENDING VALUES 7"); }
      ActionDialog dialog=(ActionDialog)unsafe.allocateInstance(ActionDialog.class);
      dialog.probeSession=session;dialog.connection=manual;dialog.events=new ArrayList<String>();dialog.reject=scenario.equals("invalid");
      ActionTable table=(ActionTable)unsafe.allocateInstance(ActionTable.class);table.owner=dialog;table.closing=scenario.equals("closing");
      set(dialog,"primaryTable_",table);set(dialog,"messageList",new ArrayList<String>());
      org.w3c.dom.Element definition=DocumentBuilderFactory.newInstance().newDocumentBuilder().newDocument().createElement("Function");
      definition.setAttribute("ContinueAdd",scenario.startsWith("after-")?"T":"F");
      set(dialog,"functionElement_",definition);set(dialog,"functionAfterInsert",scenario.startsWith("after-")?"PROBE_AFTER":"");
      ArrayList<XF200_Field> fields=new ArrayList<XF200_Field>();
      XF200_Field key=promptField(unsafe,dialog,"ID","INSERTED");
      set(key,"fieldID_","ID");set(key,"isKey",true);set(key,"autoNumberKey","");fields.add(key);
      set(dialog,"fieldList",fields);
      PromptSession child=(PromptSession)unsafe.allocateInstance(PromptSession.class);
      child.answer=new java.util.HashMap<String,Object>();child.answer.put("RETURN_CODE",scenario.equals("after-failure-code")?"99":"00");
      child.answer.put("ID","ignored child key");child.events=dialog.events;set(dialog,"session_",child);
      java.util.HashMap<String,Object> returned=new java.util.HashMap<String,Object>();returned.put("RETURN_CODE","11");set(dialog,"returnMap_",returned);
      set(dialog,"isCheckOnly",scenario.equals("check"));
      dialog.doButtonActionInsert();
      Map<String,Object> item=map("case",scenario,"scope","original doButtonActionInsert; authored SQL, injected validators/events/GUI/commit and child execution; continuation choice not executed",
        "trace",dialog.events,"returnMap",returned,"child",child.received,"inside",rows(manual,"SELECT ID,LABEL FROM PROBE_ROWS WHERE ID='INSERTED'"));
      manual.rollback();
      item.put("afterCallerRollback",rows(auto,"SELECT ID,LABEL FROM PROBE_ROWS WHERE ID='INSERTED'"));
      item.put("parentRowsAfterRollback",rows(auto,"SELECT * FROM PROBE_PENDING"));result.add(item);
    }
    try(Statement statement=auto.createStatement()) { statement.execute("DELETE FROM PROBE_ROWS WHERE ID='INSERTED'"); }
    return result;
  }
  static Map<String,Object> fieldControls(Session session, Unsafe unsafe) throws Exception {
    List<Object> booleans = new ArrayList<Object>();
    for (String options : Arrays.asList("BOOLEAN(T;F)", "BOOLEAN(Y)", "BOOLEAN(1;0)")) {
      XFCheckBox check = new XFCheckBox(options);
      List<Object> values = new ArrayList<Object>();
      for (String value : Arrays.asList(check.getTrueValue(), check.getFalseValue(), "?")) {
        check.setValue(value);
        values.add(map("input",value,"internal",check.getInternalValue(),"selected",check.isSelected()));
      }
      booleans.add(map("options",options,"trueValue",check.getTrueValue(),"falseValue",check.getFalseValue(),"values",values));
    }
    XF200 dialog = (XF200)unsafe.allocateInstance(XF200.class);
    set(dialog,"session_",session); set(dialog,"fieldList",new ArrayList<XF200_Field>());
    set(dialog,"operatorList",new ArrayList<XFTableOperator>()); set(dialog,"processLog",new StringBuffer());
    set(dialog,"exceptionStream",System.err);
    List<Object> choices = new ArrayList<Object>();
    for (String options : Arrays.asList("VALUES(first;second;日本語)","VALUES(first;;second;)","KUBUN(STATUS)")) {
      for (boolean nullable : new boolean[]{false,true}) {
        XF200_ComboBox box = new XF200_ComboBox("PROBE_ROWS.ID",options,dialog,null,nullable);
        javax.swing.JComboBox<?> items = (javax.swing.JComboBox<?>)get(box,"jComboBox");
        List<Object> displayed = new ArrayList<Object>();
        for (int i=0;i<items.getItemCount();i++) {
          box.setSelectedIndex(i);
          displayed.add(map("value",box.getInternalValue(),"label",box.getExternalValue()));
        }
        choices.add(map("options",options,"nullable",nullable,"items",displayed));
      }
    }
    XFTextField text = new XFTextField("STRING",20,0,"","","Dialog");
    text.setEditable(false);
    XF200_Field field = (XF200_Field)unsafe.allocateInstance(XF200_Field.class);
    set(field,"component",text); set(field,"dataType","CHAR");
    set(field,"dialog_",dialog); set(field,"jPanelField",new javax.swing.JPanel());
    set(field,"dataTypeOptions",""); set(field,"fieldOptions",""); set(field,"tabIndex",-1);
    org.w3c.dom.Element element = DocumentBuilderFactory.newInstance().newDocumentBuilder().newDocument().createElement("Field");
    element.setAttribute("DataSource","PROBE_ROWS.ID"); set(field,"functionFieldElement_",element);
    set(field,"jLabelField",new javax.swing.JLabel()); set(field,"errorMessage",""); set(field,"warningMessage","");
    field.setOldValue("before"); field.setValue("after");
    field.setEditable(false); field.setEnabled(false); field.setColor("red");
    field.setValueList(new String[]{"after","other"});
    field.setError("first error"); field.setError("second error"); field.setError("first error");
    field.setWarning("first warning"); field.setWarning("second warning"); field.setWarning("first warning");
    String[] valueList = field.getValueList();
    Map<String,Object> state = map("value",field.getValue(),"oldValue",field.getOldValue(),"changed",field.isValueChanged(),
      "editable",field.isEditable(),"enabled",field.isEnabled(),"color",field.getColor(),"valueList",valueList == null ? null : Arrays.asList(valueList),
      "error",field.getError(),"warning",field.getWarning());
    field.setError(false);
    String clearListError = "";
    try { field.setValueList(null); } catch (Exception error) { clearListError = error.getClass().getSimpleName(); }
    String[] remaining = field.getValueList();
    Map<String,Object> cleared = map("error",field.getError(),"warning",field.getWarning(),"valueList",remaining == null ? null : Arrays.asList(remaining),"clearListError",clearListError);
    return map("booleans",booleans,"choices",choices,"field",state,"cleared",cleared,
      "description",session.getUserVariantDescription("STATUS","A"),"unknownDescription",session.getUserVariantDescription("STATUS","missing"));
  }
  static Map<String, Object> map(Object... pairs) {
    Map<String, Object> map = new LinkedHashMap<String, Object>();
    for (int i = 0; i < pairs.length; i += 2) map.put(String.valueOf(pairs[i]), pairs[i + 1]);
    return map;
  }
  static List<Map<String, Object>> rows(Connection connection, String sql) throws Exception {
    List<Map<String, Object>> rows = new ArrayList<Map<String, Object>>();
    try (Statement statement = connection.createStatement(); ResultSet result = statement.executeQuery(sql)) {
      while (result.next()) {
        Map<String, Object> row = new LinkedHashMap<String, Object>();
        for (int i = 1; i <= result.getMetaData().getColumnCount(); i++)
          row.put(result.getMetaData().getColumnName(i), result.getObject(i));
        rows.add(row);
      }
    }
    return rows;
  }
  static String field(String id, String type, int size, int order) {
    return "<Field ID='" + id + "' Name='" + id + "' Type='" + type + "' Size='" + size
      + "' Decimal='0' Nullable='F' Order='" + order + "'/>";
  }
  static String table(String id, String counter) {
    StringBuilder xml = new StringBuilder("<Table ID='" + id + "' Name='" + id + "' UpdateCounter='" + counter + "'>");
    xml.append(field("ID", "CHAR", 8, 0)).append(field("QUANTITY", "INTEGER", 8, 1)).append(field("LABEL", "VARCHAR", 60, 2));
    xml.append("<Key Type='PK' Fields='ID'/>");
    int order = 0;
    for (String event : Arrays.asList("BR", "AR", "BC", "AC", "BU", "AU", "BD", "AD")) {
      List<String> phases = Arrays.asList("");
      if (Arrays.asList("BC", "BU", "BD", "AR").contains(event)) phases = Arrays.asList("BR()", "AR()");
      for (String phase : phases) {
        String label = event + "/" + phase;
        xml.append("<Script Name='").append(label).append("' EventP='").append(event)
          .append("' EventR='").append(phase).append("' Order='").append(order++)
          .append("' Text=\"instance.setProcessLog('").append(label).append("');\"/>");
        xml.append("<Script Name='held' Hold='T' EventP='").append(event)
          .append("' EventR='").append(phase).append("' Order='").append(order++)
          .append("' Text=\"throw new Error('Hold script must not run');\"/>");
      }
    }
    return xml.append("</Table>").toString();
  }
  static String json(Object value) {
    if (value == null) return "null";
    if (value instanceof Number || value instanceof Boolean) return String.valueOf(value);
    if (value instanceof Map) {
      List<String> entries = new ArrayList<String>();
      for (Object item : ((Map<?, ?>) value).entrySet()) {
        Map.Entry<?, ?> entry = (Map.Entry<?, ?>) item;
        entries.add(json(String.valueOf(entry.getKey())) + ":" + json(entry.getValue()));
      }
      return "{" + String.join(",", entries) + "}";
    }
    if (value instanceof Iterable) {
      List<String> entries = new ArrayList<String>();
      for (Object item : (Iterable<?>) value) entries.add(json(item));
      return "[" + String.join(",", entries) + "]";
    }
    StringBuilder text = new StringBuilder("\"");
    for (char c : String.valueOf(value).toCharArray()) {
      if (c == '"' || c == '\\') text.append('\\').append(c);
      else if (c < 32) text.append(String.format("\\u%04x", (int) c));
      else text.append(c);
    }
    return text.append('"').toString();
  }
  /** Optional outcome profile. Actual Evaluator SQL/counter checks, never authored update SQL.
   * Cancellation here is explicit transaction rollback, NOT a native window Cancel action. */
  static List<Object> evaluatorOutcomes(Session session, Connection auto, Connection manual,
      XFScriptable instance, Document document) throws Exception {
    String name = "OUTCOME_ROWS";
    try (Statement sql = auto.createStatement()) {
      sql.execute("CREATE TABLE " + name + " (ID CHAR(8) PRIMARY KEY, QUANTITY INT, LABEL VARCHAR(60), UPDCOUNTER INT DEFAULT 0)");
      sql.execute("INSERT INTO " + name + " VALUES ('A',3,'initial',0)");
    }
    Document authored = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(
      new ByteArrayInputStream(table(name, "").getBytes(StandardCharsets.UTF_8)));
    document.getDocumentElement().appendChild(document.importNode(authored.getDocumentElement(), true));
    // getElementsByTagName is live, but rebind explicitly so both versions see the authored table.
    set(session, "tableList", document.getElementsByTagName("Table"));
    List<Object> output = new ArrayList<Object>();
    for (String scenario : Arrays.asList("normal", "failure", "cancel", "conflict")) {
      manual.rollback();
      try (Statement sql = auto.createStatement()) {
        sql.execute("UPDATE " + name + " SET LABEL='initial',UPDCOUNTER=0 WHERE ID='A'");
      }
      List<Map<String,Object>> before = rows(auto, "SELECT * FROM " + name + " ORDER BY ID");
      XFTableEvaluator evaluator = new XFTableEvaluator(instance, name);
      evaluator.addKeyValue("ID", "A");
      if (!evaluator.next()) throw new IllegalStateException("Outcome fixture row missing");
      List<Map<String,Object>> otherWriter = null;
      if (scenario.equals("conflict")) {
        // Release Derby read locks but retain the ORIGINAL Evaluator's loaded counter.
        manual.commit();
        try (Statement sql = auto.createStatement()) {
          sql.execute("UPDATE " + name + " SET LABEL='other writer',UPDCOUNTER=UPDCOUNTER+1 WHERE ID='A'");
        }
        otherWriter = rows(auto, "SELECT * FROM " + name + " ORDER BY ID");
      }
      String value = "saved";
      if (scenario.equals("failure")) {
        StringBuilder tooLong = new StringBuilder();
        for (int i=0; i<61; i++) tooLong.append('x');
        value = tooLong.toString();
      }
      evaluator.setValueOf(name + "_LABEL", value);
      trace.clear();
      int count = evaluator.update(false);
      // XFTableEvaluator.isTooLong checks CHAR only (1616-1625). VARCHAR overflow
      // reaches Derby; XFTableOperator.execute catches SQLException and returns -1
      // (630-648), rather than setting a field validation error or invoking AU.
      int expectedCount = scenario.equals("failure") ? -1 : scenario.equals("conflict") ? 0 : 1;
      if (count != expectedCount) throw new IllegalStateException("Unexpected " + scenario + " count: " + count);
      List<String> events = new ArrayList<String>(trace);
      List<Map<String,Object>> inside = rows(manual, "SELECT * FROM " + name + " ORDER BY ID");
      String error = evaluator.getFieldOf(name + "_LABEL").getError();
      if (scenario.equals("failure") && (!error.equals("") || !inside.equals(before)))
        throw new IllegalStateException("VARCHAR DB rejection changed rows or became field validation");
      if (scenario.equals("normal")) manual.commit();
      manual.rollback();
      output.add(map("case",scenario,
        "scope","original XFTableEvaluator read/update/counter SQL; fresh authored Derby table; failure is VARCHAR(60) Derby constraint rejection, not Evaluator CHAR length validation; cancel is explicit transaction rollback, not GUI cancellation; conflict retains a stale evaluator across a second connection commit",
        "expectedCount",expectedCount,"failureBoundary",scenario.equals("failure")?"database constraint":"not applicable",
        "before",before,"otherWriter",otherWriter,"count",count,"trace",events,"fieldError",error,
        "inside",inside,"afterCallerRollback",rows(auto, "SELECT * FROM " + name + " ORDER BY ID")));
    }
    return output;
  }

  /** No windows: only log publication and exception message presentation are injected.
   * execute/runScript/closeFunction and Session transaction methods remain installed code. */
  static class CoreSession extends Session {
    List<Object> closed;
    CoreSession() { super((String[])null,null); }
    public void writeLogOfFunctionClosed(int sequence,String status,String operations,String errors) {
      // Wall-clock log suffixes are not behavior. Keep order/messages, not capture timing.
      // Retain the exact original publication as provenance, even if a future filter is wrong.
      System.out.println("O09_RAW_FUNCTION_LOG "+json(map("returnCode",status,"operations",operations)));
      closed.add(map("returnCode",status,"operations",operations.replaceAll("(?m)(?<=  )\\([0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}\\)$","(<clock>)"),"errorsPresent",!errors.equals("")));
    }
  }
  static class CoreFunction extends XF000 {
    CoreFunction() { super(null,0); }
    public boolean isVisible() { return false; }
    public void cancelWithScriptException(javax.script.ScriptException error,String name) {
      // Original 579-590 minus JOptionPane: retain rollback, error stream and terminal method.
      error.printStackTrace(getExceptionStream()); rollback(); setErrorAndCloseFunction();
    }
    public void cancelWithException(Exception error) {
      error.printStackTrace(getExceptionStream()); rollback(); setErrorAndCloseFunction();
    }
  }
  static List<Object> coreTransactions(Session session,Connection manual,Connection auto,Unsafe unsafe) throws Exception {
    Document document=(Document)get(session,"domDocument");
    org.w3c.dom.Element pending=DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(new ByteArrayInputStream(
      ("<Table ID='PROBE_PENDING' Name='Pending' UpdateCounter='*NONE'>"+field("ID","INTEGER",8,0)+"<Key Type='PK' Fields='ID'/></Table>").getBytes(StandardCharsets.UTF_8))).getDocumentElement();
    document.getDocumentElement().appendChild(document.importNode(pending,true));
    set(session,"tableList",document.getElementsByTagName("Table"));
    List<Object> output=new ArrayList<Object>();
    for(String scenario:Arrays.asList("unconfirmed","commit","rollback","cancel","exception","commit-then-exception","return99")) {
      manual.rollback();
      try(Statement sql=auto.createStatement()) { sql.execute("DELETE FROM PROBE_PENDING"); }
      CoreSession owner=(CoreSession)unsafe.allocateInstance(CoreSession.class);
      for(Field field:Session.class.getDeclaredFields()) if(!Modifier.isStatic(field.getModifiers())) {
        field.setAccessible(true);field.set(owner,field.get(session));
      }
      owner.closed=new ArrayList<Object>();
      CoreFunction function=(CoreFunction)unsafe.allocateInstance(CoreFunction.class);
      set(function,"session_",owner);set(function,"processLog",new StringBuffer());
      set(function,"returnMap_",new java.util.HashMap<String,Object>());
      set(function,"variantMap",new java.util.HashMap<String,Object>());
      String script="instance.createTableOperator('INSERT INTO PROBE_PENDING (ID) VALUES (1)').execute();";
      if(scenario.equals("commit")||scenario.equals("commit-then-exception")) script+="instance.commit();instance.createTableOperator('INSERT INTO PROBE_PENDING (ID) VALUES (2)').execute();";
      if(scenario.equals("rollback")) script+="instance.rollback();instance.createTableOperator('INSERT INTO PROBE_PENDING (ID) VALUES (2)').execute();";
      if(scenario.equals("cancel")) script+="instance.cancelWithMessage('');";
      if(scenario.contains("exception")) script+="throw new Error('dedicated native failure');";
      if(scenario.equals("return99")) script+="instance.getReturnMap().put('RETURN_CODE','99');";
      org.w3c.dom.Element definition=DocumentBuilderFactory.newInstance().newDocumentBuilder().newDocument().createElement("Function");
      definition.setAttribute("ID","CORE");definition.setAttribute("Script",script);
      set(function,"functionElement_",definition);
      java.util.HashMap<String,Object> returned=function.execute(new java.util.HashMap<String,Object>());
      List<Map<String,Object>> inside=rows(manual,"SELECT * FROM PROBE_PENDING ORDER BY ID");
      manual.rollback();
      List<Map<String,Object>> after=rows(auto,"SELECT * FROM PROBE_PENDING ORDER BY ID");
      boolean failed=scenario.equals("cancel")||scenario.contains("exception")||scenario.equals("return99");
      if(!returned.get("RETURN_CODE").equals(failed?"99":"00")||inside.size()!=(scenario.equals("commit")?2:scenario.equals("unconfirmed")||scenario.equals("rollback")||scenario.equals("commit-then-exception")?1:0)||after.size()!=(scenario.startsWith("commit")?1:0))
        throw new IllegalStateException("Core transaction fixture failed to reach intended outcome: "+scenario+" "+returned+" "+inside+" "+after);
      output.add(map("case",scenario,"script",script,"returnMap",returned,"insideAfterClose",inside,
        "afterCallerRollback",after,"closed",owner.closed,
        "scope","actual XF000.execute/runScript/closeFunction and Session commit/rollback; unsafe construction, log sink and visibility injected; exception handlers replace only modal presentation/header wording while retaining original rollback/error-close sequence; explicit caller rollback after close is not a native window cancel"));
    }
    return output;
  }
  static List<Object> evaluatorReferences(Session session,Connection auto,Connection manual,XFScriptable instance,Document document) throws Exception {
    String name="REFER_ROWS";
    try(Statement sql=auto.createStatement()) {
      sql.execute("CREATE TABLE REFER_LOOKUP (ID CHAR(8) PRIMARY KEY, LABEL VARCHAR(60))");
      sql.execute("INSERT INTO REFER_LOOKUP VALUES ('A','reference')");
      sql.execute("CREATE TABLE REFER_ROWS (ID CHAR(8) PRIMARY KEY, QUANTITY INT, LABEL VARCHAR(60), UPDCOUNTER INT DEFAULT 0)");
    }
    String lookup="<Table ID='REFER_LOOKUP' Name='Lookup' UpdateCounter='*NONE'>"+field("ID","CHAR",8,0)+field("LABEL","VARCHAR",60,1)+"<Key Type='PK' Fields='ID'/></Table>";
    String extra="<Refer ToTable='REFER_LOOKUP' TableAlias='LOOK' Fields='LABEL' WithKeyFields='REFER_ROWS.ID' ToKeyFields='ID' Order='0'/>";
    int order=100;
    for(String event:Arrays.asList("AR","BC","BU","BD")) for(String phase:Arrays.asList("BR(LOOK)","AR(LOOK)")) {
      String label=event+"/"+phase;
      extra+="<Script Name='"+label+"' EventP='"+event+"' EventR='"+phase+"' Order='"+(order++)+"' Text=\"instance.setProcessLog('"+label+"');\"/>";
      extra+="<Script Name='held reference' Hold='T' EventP='"+event+"' EventR='"+phase+"' Order='"+(order++)+"' Text=\"throw new Error('held reference');\"/>";
    }
    String xml="<System>"+lookup+table(name,"").replace("</Table>",extra+"</Table>")+"</System>";
    Document authored=DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(new ByteArrayInputStream(xml.getBytes(StandardCharsets.UTF_8)));
    for(int i=0;i<authored.getDocumentElement().getChildNodes().getLength();i++) document.getDocumentElement().appendChild(document.importNode(authored.getDocumentElement().getChildNodes().item(i),true));
    set(session,"tableList",document.getElementsByTagName("Table"));
    List<Object> output=new ArrayList<Object>();
    XFTableEvaluator evaluator=new XFTableEvaluator(instance,name);
    evaluator.setValueOf(name+"_ID","A");evaluator.setValueOf(name+"_QUANTITY",3);evaluator.setValueOf(name+"_LABEL","initial");
    for(String operation:Arrays.asList("insert(true)","insert(false)","select/next","update(true)","update(false)","delete(false)","delete(true)")) {
      trace.clear();int count;
      if(operation.equals("select/next")) {
        evaluator.clear();evaluator.addKeyValue("ID","A");count=evaluator.select();if(!evaluator.next())throw new IllegalStateException("refer row missing");
      } else if(operation.startsWith("insert")) count=evaluator.insert(operation.equals("insert(true)"));
      else if(operation.startsWith("update")) { evaluator.setValueOf(name+"_LABEL","saved");count=evaluator.update(operation.equals("update(true)")); }
      else { // Native update does not refresh its loaded counter; refresh before DELETE.
        evaluator.clear();evaluator.next();trace.clear();count=evaluator.delete(operation.equals("delete(true)"));
      }
      output.add(map("operation",operation,"count",count,"trace",new ArrayList<String>(trace),
        "referenceValue",evaluator.getValueOf("LOOK_LABEL"),"rows",rows(manual,"SELECT * FROM REFER_ROWS ORDER BY ID")));
    }
    manual.rollback();return output;
  }

  static class CloseSession extends CoreSession {
    CloseSession() { super(); }
    public void removeMessageComponent(javax.swing.JScrollPane component) { }
  }
  static class Close110 extends XF110 {
    Close110() { super(null,0); }
    public void setVisible(boolean visible) { }
  }
  static class Close200 extends XF200 {
    Close200() { super(null,0); }
    public void setVisible(boolean visible) { }
    public void setCursor(java.awt.Cursor cursor) { }
    public void setProcessLog(String value) { trace.add(value); }
  }
  static class PhaseRecord extends Close200 {
    PhaseRecord() { super(); }
    synchronized boolean hasNoErrorWithKey(String operation) { return true; } // isolated event probe, not key validation
    // An accidental fixture failure must abort capture, never become a measured native outcome.
    public void cancelWithException(Exception error) { throw new IllegalStateException("Phase fixture failed",error); }
    public void cancelWithScriptException(javax.script.ScriptException error,String name) { throw new IllegalStateException("Phase fixture script failed: "+name,error); }
  }
  static class PhasePrimary extends XF200_PrimaryTable {
    PhasePrimary(org.w3c.dom.Element definition,XF200 owner) { super(definition,owner); }
    public String getSQLToSelect() { return "SELECT * FROM PROBE_ROWS WHERE ID='A'"; }
    String getSQLToUpdate() { return "UPDATE PROBE_ROWS SET LABEL='saved',UPDCOUNTER=UPDCOUNTER+1 WHERE ID='A'"; }
    String getSQLToInsert() { return "INSERT INTO PROBE_ROWS VALUES ('B',3,'created',0)"; }
  }
  static class PhaseRefer extends XF200_ReferTable {
    boolean found;
    PhaseRefer(org.w3c.dom.Element definition,XF200 owner,boolean hit) { super(definition,owner);found=hit; }
    public String getSelectSQL(boolean comboBox) { return "SELECT * FROM PHASE_LOOKUP WHERE ID='"+(found?"A":"ABSENT")+"'"; }
  }
  static List<Object> recordPhases(Session session,Connection manual,Connection auto,Unsafe unsafe,Document document) throws Exception {
    try(Statement sql=auto.createStatement()) {
      sql.execute("CREATE TABLE PHASE_LOOKUP (ID CHAR(8) PRIMARY KEY,LABEL VARCHAR(60))");
      sql.execute("INSERT INTO PHASE_LOOKUP VALUES ('A','reference')");
    }
    Document lookup=DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(new ByteArrayInputStream(("<Table ID='PHASE_LOOKUP' UpdateCounter='*NONE'>"+field("ID","CHAR",8,0)+field("LABEL","VARCHAR",60,1)+"<Key Type='PK' Fields='ID'/></Table>").getBytes(StandardCharsets.UTF_8)));
    document.getDocumentElement().appendChild(document.importNode(lookup.getDocumentElement(),true));
    org.w3c.dom.Element table=session.getTableElement("PROBE_ROWS");
    for(String event:Arrays.asList("AR","BC","BU","BD")) for(String phase:Arrays.asList("BR(LOOK)","AR(LOOK)")) for(boolean held:new boolean[]{false,true}) {
      org.w3c.dom.Element script=document.createElement("Script");script.setAttribute("Name",event+"/"+phase);script.setAttribute("EventP",event);script.setAttribute("EventR",phase);script.setAttribute("Order","900"+(held?"1":"0"));
      script.setAttribute("Text",held?"throw new Error('held reference');":"instance.setProcessLog('"+event+"/"+phase+"');");if(held)script.setAttribute("Hold","T");table.appendChild(script);
    }
    set(session,"tableList",document.getElementsByTagName("Table"));
    List<Object> output=new ArrayList<Object>();
    for(String operation:Arrays.asList("read","BC","BU","BD","update","insert")) for(boolean found:new boolean[]{true,false}) {
      if(!found&&(operation.equals("update")||operation.equals("insert")))continue;
      manual.rollback();try(Statement sql=auto.createStatement()) { sql.execute("DELETE FROM PROBE_ROWS");sql.execute("INSERT INTO PROBE_ROWS VALUES ('A',3,'initial',0)"); }
      CloseSession log=(CloseSession)unsafe.allocateInstance(CloseSession.class);copySession(session,log);log.closed=new ArrayList<Object>();
      PhaseRecord owner=(PhaseRecord)unsafe.allocateInstance(PhaseRecord.class);
      java.util.HashMap<String,Object> returned=new java.util.HashMap<String,Object>();returned.put("RETURN_CODE","00");routingFields(owner,log,"PHASE_RECORD",returned);
      org.w3c.dom.Element definition=(org.w3c.dom.Element)get(owner,"functionElement_");definition.setAttribute("PrimaryTable","PROBE_ROWS");definition.setAttribute("ContinueAdd","F");
      set(owner,"panelMode_",operation.equals("insert")?"ADD":"EDIT");set(owner,"fieldList",new ArrayList<XF200_Field>());
      set(owner,"operatorList",new ArrayList<XFTableOperator>());set(owner,"exceptionStream",System.err);
      set(owner,"messageList",new ArrayList<String>());set(owner,"columnOldValueMap",new java.util.HashMap<String,Object>());set(owner,"columnValueMap",new java.util.HashMap<String,Object>());set(owner,"functionAfterInsert","");
      set(owner,"primaryTable_",new PhasePrimary(definition,owner));
      org.w3c.dom.Element ref=document.createElement("Refer");ref.setAttribute("ToTable","PHASE_LOOKUP");ref.setAttribute("TableAlias","LOOK");ref.setAttribute("Fields","LABEL");ref.setAttribute("ToKeyFields","ID");ref.setAttribute("WithKeyFields","PROBE_ROWS.ID");ref.setAttribute("Optional","T");
      PhaseRefer refer=new PhaseRefer(ref,owner,found);set(refer,"isToBeExecuted",Boolean.TRUE);set(owner,"referTableList",new ArrayList<XF200_ReferTable>(Arrays.asList(refer)));
      javax.script.ScriptEngine engine=session.getScriptEngineManager().getEngineByName("js");javax.script.Bindings bindings=engine.createBindings();bindings.put("instance",owner);set(owner,"scriptEngine",engine);set(owner,"scriptBindings",bindings);
      javax.swing.JButton[] buttons=new javax.swing.JButton[7];for(int i=0;i<7;i++)buttons[i]=new javax.swing.JButton();set(owner,"jButtonArray",buttons);set(owner,"jButtonNumberArray",new String[7]);
      trace.clear();int errors=0;
      if(operation.equals("read"))owner.fetchTableRecord();
      else if(operation.equals("update"))owner.doButtonActionUpdate();
      else if(operation.equals("insert"))owner.doButtonActionInsert();
      else if(operation.equals("BD"))errors=owner.checkDeleteErrors();
      else errors=owner.checkFieldValueErrors(operation);
      List<Map<String,Object>> inside=rows(manual,"SELECT * FROM PROBE_ROWS ORDER BY ID");manual.rollback();
      if(trace.isEmpty()||returned.get("RETURN_CODE").equals("99"))throw new IllegalStateException("Record phase fixture rejected: "+operation+" "+returned+" "+trace);
      output.add(map("operation",operation,"referenceFound",found,"trace",new ArrayList<String>(trace),"errors",errors,"returnCode",returned.get("RETURN_CODE"),"inside",inside,"afterCallerRollback",rows(auto,"SELECT * FROM PROBE_ROWS ORDER BY ID"),
        "scope","actual XF200 read/reference/check/update/insert control flow and native PrimaryTable script selection/evaluation with Hold; authored primary/reference/write SQL and successful key validation injected; no field components/bindings or full execute/GUI; no DELETE confirmation/AD observation"));
    }
    return output;
  }
  static class SummaryHeader extends XF300 {
    TableModelReadOnly model;
    SummaryHeader() { super(null,0); }
    public void setCursor(java.awt.Cursor cursor) { }
    public void setProcessLog(String value) { trace.add(value); }
    void clearTableRows(int index) { model.setRowCount(0); } // presentation/sort cleanup only
    public void cancelWithException(Exception error) { throw new IllegalStateException("Summary fixture failed",error); }
    public void cancelWithScriptException(javax.script.ScriptException error,String name) { throw new IllegalStateException("Summary fixture script failed: "+name,error); }
  }
  static class SummaryTable extends XF300_DetailTable {
    SummaryTable(org.w3c.dom.Element definition,XF300 owner) { super(definition,0,owner); }
    public String getSelectSQL() { return "SELECT * FROM SUMMARY_DETAIL ORDER BY ID"; }
  }
  static class SummaryRefer extends XF300_DetailReferTable {
    boolean found;
    SummaryRefer(org.w3c.dom.Element definition,XF300 owner,boolean hit) { super(definition,0,owner);found=hit; }
    public String getSelectSQL() { return "SELECT * FROM PHASE_LOOKUP WHERE ID='"+(found?"A":"ABSENT")+"'"; }
  }
  static List<Object> summaryEvents(Session session,Connection auto,Connection manual,Unsafe unsafe,Document document) throws Exception {
    try(Statement sql=auto.createStatement()) { sql.execute("CREATE TABLE SUMMARY_DETAIL (ID INT PRIMARY KEY)"); }
    String xml="<Table ID='SUMMARY_DETAIL' Name='Summary detail' UpdateCounter='*NONE'>"+field("ID","INTEGER",8,0)+"<Key Type='PK' Fields='ID'/>";
    int order=0;
    for(String phase:Arrays.asList("BR/","AR/BR()","AR/BR(LOOK)","AR/AR(LOOK)","AR/AR()")) for(boolean held:new boolean[]{false,true}) {
      int slash=phase.indexOf('/');
      xml+="<Script Name='D:"+phase+"' EventP='"+phase.substring(0,slash)+"' EventR='"+phase.substring(slash+1)+"' Order='"+(order++)+"'"+(held?" Hold='T'":"")+" Text=\""+(held?"throw new Error('held summary');":"instance.setProcessLog('D:"+phase+"');")+"\"/>";
    }
    Document authored=DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(new ByteArrayInputStream((xml+"</Table>").getBytes(StandardCharsets.UTF_8)));
    document.getDocumentElement().appendChild(document.importNode(authored.getDocumentElement(),true));
    for(boolean held:new boolean[]{false,true}) {
      org.w3c.dom.Element script=document.createElement("Script");script.setAttribute("Name","summary");script.setAttribute("EventP","AR");script.setAttribute("EventR","AS()");script.setAttribute("Order","9999");script.setAttribute("Text",held?"throw new Error('held AS');":"instance.setProcessLog('H:AR/AS()');");if(held)script.setAttribute("Hold","T");session.getTableElement("PROBE_ROWS").appendChild(script);
    }
    set(session,"tableList",document.getElementsByTagName("Table"));
    List<Object> output=new ArrayList<Object>();
    for(int count:new int[]{0,2}) for(boolean found:new boolean[]{true,false}) {
      manual.rollback();try(Statement sql=auto.createStatement()) { sql.execute("DELETE FROM SUMMARY_DETAIL");for(int i=1;i<=count;i++)sql.execute("INSERT INTO SUMMARY_DETAIL VALUES "+i); }
      SummaryHeader owner=(SummaryHeader)unsafe.allocateInstance(SummaryHeader.class);routingFields(owner,session,"SUMMARY",new java.util.HashMap<String,Object>());
      set(owner,"exceptionStream",System.err);set(owner,"headerFieldList",new ArrayList<XF300_HeaderField>());
      org.w3c.dom.Element definition=(org.w3c.dom.Element)get(owner,"functionElement_");definition.setAttribute("HeaderTable","PROBE_ROWS");set(owner,"headerTable_",new XF300_HeaderTable(definition,owner));
      org.w3c.dom.Element detail=document.createElement("Detail");detail.setAttribute("Table","SUMMARY_DETAIL");detail.setAttribute("HeaderKeyFields","ID");detail.setAttribute("KeyFields","ID");
      set(owner,"detailTableArray",new XF300_DetailTable[]{new SummaryTable(detail,owner)});
      org.w3c.dom.Element ref=document.createElement("Refer");ref.setAttribute("ToTable","PHASE_LOOKUP");ref.setAttribute("TableAlias","LOOK");ref.setAttribute("Fields","LABEL");ref.setAttribute("ToKeyFields","ID");ref.setAttribute("WithKeyFields","SUMMARY_DETAIL.ID");
      SummaryRefer refer=new SummaryRefer(ref,owner,found);set(refer,"isToBeExecuted",Boolean.TRUE);
      set(owner,"detailReferTableListArray",new ArrayList[]{new ArrayList<XF300_DetailReferTable>(Arrays.asList(refer))});
      set(owner,"detailColumnListArray",new ArrayList[]{new ArrayList<XF300_DetailColumn>()});owner.filterListArray=new ArrayList[]{new ArrayList<XF300_Filter>()};
      set(owner,"workingRowListArray",new ArrayList[]{new ArrayList<Object>()});set(owner,"referOperatorList",new ArrayList<XFTableOperator>());
      owner.model=new TableModelReadOnly();owner.model.addColumn("");set(owner,"tableModelMainArray",new TableModelReadOnly[]{owner.model});
      set(owner,"initialReadCountArray",new int[]{0});set(owner,"isListingInNormalOrder",new boolean[]{true});
      javax.script.ScriptEngine engine=session.getScriptEngineManager().getEngineByName("js");javax.script.Bindings bindings=engine.createBindings();bindings.put("instance",owner);set(owner,"scriptEngine",engine);set(owner,"headerScriptBindings",bindings);set(owner,"detailScriptBindingsArray",new javax.script.Bindings[]{bindings});set(owner,"compiledScriptMapArray",new java.util.HashMap[]{new java.util.HashMap<String,javax.script.CompiledScript>()});
      trace.clear();owner.selectDetailRecordsAndSetupTableRows(0,false);
      if(owner.model.getRowCount()!=count||!trace.get(trace.size()-1).equals("H:AR/AS()"))throw new IllegalStateException("Summary fixture path not reached");
      output.add(map("rows",count,"referenceFound",found,"trace",new ArrayList<String>(trace),"listed",owner.model.getRowCount(),"scope","actual XF300 detail listing loop and HeaderTable AR/AS dispatch, native table script selectors/evaluation/Hold, real Derby reads; authored detail/reference SQL, empty field/column/filter components and presentation clear injected; no header fetch/value bindings, sorting, UI or full execute comparison"));
    }
    manual.rollback();return output;
  }
  static class Close310 extends XF310 {
    Close310() { super(null,0); }
    public void setVisible(boolean visible) { }
  }
  static void copySession(Session from,Session to) throws Exception {
    for(Field field:Session.class.getDeclaredFields()) if(!Modifier.isStatic(field.getModifiers())) {
      field.setAccessible(true);field.set(to,field.get(from));
    }
  }
  static void invoke(Object target,String name) throws Exception {
    for(Class<?> type=target.getClass();type!=null;type=type.getSuperclass()) try {
      java.lang.reflect.Method method=type.getDeclaredMethod(name);method.setAccessible(true);method.invoke(target);return;
    } catch(NoSuchMethodException absent) { }
    throw new NoSuchMethodException(name);
  }
  static List<Object> ownerCloses(Session session,Connection manual,Connection auto,Unsafe unsafe) throws Exception {
    List<Object> output=new ArrayList<Object>();
    for(String type:Arrays.asList("XF100","XF110","XF200","XF300","XF310"))
      for(String scenario:Arrays.asList("unconfirmed","commit","rollback","cancel","return99","error-close")) {
        manual.rollback();try(Statement sql=auto.createStatement()) { sql.execute("DELETE FROM PROBE_PENDING"); }
        CloseSession log=(CloseSession)unsafe.allocateInstance(CloseSession.class);copySession(session,log);log.closed=new ArrayList<Object>();
        Class<?> ownerType=type.equals("XF100")?ClosingList.class:type.equals("XF110")?Close110.class:type.equals("XF200")?Close200.class:type.equals("XF300")?HeaderProbe.class:Close310.class;
        Object owner=unsafe.allocateInstance(ownerType);
        // Match execute-entry codes, not an arbitrary return-map seed: XF110:308,
        // XF200 EDIT:352/385, XF310:354 versus XF100:318 and XF300:424.
        java.util.HashMap<String,Object> returned=new java.util.HashMap<String,Object>();returned.put("RETURN_CODE",type.equals("XF100")||type.equals("XF300")?"00":"21");
        routingFields(owner,log,"OWNER_CLOSE",returned);
        if(type.equals("XF200")) { set(owner,"panelMode_","EDIT");set(owner,"messageList",new ArrayList<String>()); }
        try(Statement sql=manual.createStatement()) { sql.execute("INSERT INTO PROBE_PENDING VALUES 1"); }
        if(scenario.equals("commit")||scenario.equals("rollback")) {
          invoke(owner,scenario);try(Statement sql=manual.createStatement()) { sql.execute("INSERT INTO PROBE_PENDING VALUES 2"); }
        }
        if(scenario.equals("cancel")) owner.getClass().getMethod("cancelWithMessage",String.class).invoke(owner,"");
        if(scenario.equals("return99")) returned.put("RETURN_CODE","99");
        if(scenario.equals("error-close")) { invoke(owner,"rollback");invoke(owner,"setErrorAndCloseFunction"); }
        else invoke(owner,"closeFunction");
        List<Map<String,Object>> inside=rows(manual,"SELECT * FROM PROBE_PENDING ORDER BY ID");manual.rollback();
        List<Map<String,Object>> after=rows(auto,"SELECT * FROM PROBE_PENDING ORDER BY ID");
        boolean confirms=type.equals("XF100")||type.equals("XF300");
        int expected=scenario.equals("error-close")||scenario.equals("return99")?0:confirms?(scenario.equals("commit")?2:1):scenario.equals("commit")?1:0;
        if(after.size()!=expected||log.closed.size()!=1) throw new IllegalStateException("Owner close fixture did not reach intended path: "+type+"/"+scenario+" "+after+" "+log.closed);
        output.add(map("owner",type,"case",scenario,"returnCode",returned.get("RETURN_CODE"),"insideAfterClose",inside,"afterCallerRollback",after,"closeLogs",log.closed,
          "scope","actual owner close/commit/rollback/cancelWithMessage(empty)/setErrorAndCloseFunction methods; no screen execute/read/UI validation; error-close explicitly rolls back then invokes original terminal method, NOT an executed modal exception handler; empty-message cancellation is NOT external execution abort; native visibility/message routing/log sink injected"));
      }
    return output;
  }
  /** Control scheduling only, never rewrite a SQL statement/result or the installed algorithm.
   * Both real SELECT ResultSets close before either call may attempt its counter-guarded UPDATE. */
  static Connection afterReadBarrier(final Connection actual,final java.util.concurrent.CyclicBarrier barrier) {
    return (Connection)Proxy.newProxyInstance(DriverProbe.class.getClassLoader(),new Class<?>[]{Connection.class},(proxy,method,args)->{
      try {
        final Object result=method.invoke(actual,args);
        if(!method.getName().equals("createStatement"))return result;
        return Proxy.newProxyInstance(DriverProbe.class.getClassLoader(),new Class<?>[]{Statement.class},(p,m,a)->{
          try {
            final Object value=m.invoke(result,a);
            if(!m.getName().equals("executeQuery"))return value;
            final boolean[] closed={false};
            return Proxy.newProxyInstance(DriverProbe.class.getClassLoader(),new Class<?>[]{ResultSet.class},(rp,rm,ra)->{
              try {
                Object read=rm.invoke(value,ra);
                if(rm.getName().equals("close")&&!closed[0]) { closed[0]=true;barrier.await(10,java.util.concurrent.TimeUnit.SECONDS); }
                return read;
              } catch(java.lang.reflect.InvocationTargetException error) { throw error.getCause(); }
            });
          } catch(java.lang.reflect.InvocationTargetException error) { throw error.getCause(); }
        });
      } catch(java.lang.reflect.InvocationTargetException error) { throw error.getCause(); }
    });
  }
  static List<Object> concurrentNumbers(Session session,Connection auto,Connection manual,Unsafe unsafe,String url) throws Exception {
    List<Object> output=new ArrayList<Object>();
    try(Statement sql=auto.createStatement()) { sql.execute("INSERT INTO PROBE_NUMBERS VALUES ('RACE',7,3,'T','F',0)"); }
    for(boolean overlap:new boolean[]{false,true}) {
      try(Statement sql=auto.createStatement()) { sql.execute("UPDATE PROBE_NUMBERS SET NRCURRENT=7,UPDCOUNTER=0 WHERE IDNUMBER='RACE'"); }
      List<Map<String,Object>> before=rows(auto,"SELECT * FROM PROBE_NUMBERS WHERE IDNUMBER='RACE'");
      List<String> values=new ArrayList<String>();
      try(Connection left=DriverManager.getConnection(url);Connection right=DriverManager.getConnection(url)) {
        Session a=(Session)unsafe.allocateInstance(Session.class),b=(Session)unsafe.allocateInstance(Session.class);copySession(session,a);copySession(session,b);
        java.util.concurrent.CyclicBarrier barrier=new java.util.concurrent.CyclicBarrier(2);
        set(a,"connectionAutoCommit",overlap?afterReadBarrier(left,barrier):left);set(b,"connectionAutoCommit",overlap?afterReadBarrier(right,barrier):right);
        if(overlap) {
          java.util.concurrent.ExecutorService workers=java.util.concurrent.Executors.newFixedThreadPool(2);
          try {
            java.util.concurrent.Future<String> first=workers.submit(()->a.getNextNumber("RACE"));
            java.util.concurrent.Future<String> second=workers.submit(()->b.getNextNumber("RACE"));
            values.add(first.get(15,java.util.concurrent.TimeUnit.SECONDS));values.add(second.get(15,java.util.concurrent.TimeUnit.SECONDS));
          } finally { workers.shutdownNow();if(!workers.awaitTermination(5,java.util.concurrent.TimeUnit.SECONDS))throw new IllegalStateException("Numbering probe did not stop"); }
        } else { values.add(a.getNextNumber("RACE"));values.add(b.getNextNumber("RACE")); }
      }
      List<Map<String,Object>> after=rows(auto,"SELECT * FROM PROBE_NUMBERS WHERE IDNUMBER='RACE'");
      if(!values.equals(overlap?Arrays.asList("T007","T007"):Arrays.asList("T007","T008"))) throw new IllegalStateException("Numbering schedule not reached: "+values);
      output.add(map("case",overlap?"same-counter-interleaving":"serial-control","before",before,"values",values,"after",after,
        "scope",overlap?"two simultaneous installed Session.getNextNumber calls, separate actual auto-commit JDBC connections; barrier after each real SELECT result closes, before counter-guarded UPDATE; SQL/results/algorithm untouched; controlled allowed interleaving, not a natural-load probability measurement":"two installed Session owners and independent real auto-commit JDBC connections, invoked serially"));
    }
    manual.rollback();try(Statement sql=auto.createStatement()) { sql.execute("DELETE FROM PROBE_PENDING"); }
    try(Statement sql=manual.createStatement()) { sql.execute("INSERT INTO PROBE_PENDING VALUES 1"); }
    session.setNextNumber("PLAIN",41);List<Map<String,Object>> reset=rows(auto,"SELECT * FROM PROBE_NUMBERS WHERE IDNUMBER='PLAIN'");
    manual.rollback();String value=session.getNextNumber("PLAIN");manual.rollback();
    output.add(map("case","reset-and-business-cancel","afterReset",reset,"value",value,"after",rows(auto,"SELECT * FROM PROBE_NUMBERS WHERE IDNUMBER='PLAIN'"),"businessRows",rows(auto,"SELECT * FROM PROBE_PENDING"),"scope","original setNextNumber/getNextNumber on independent auto-commit connection; caller transaction rolled back, not a native Cancel button"));
    String missing=session.getNextNumber("ABSENT");
    output.add(map("case","missing-id","value",missing,"controlRows",rows(auto,"SELECT * FROM PROBE_NUMBERS ORDER BY IDNUMBER"),"scope","original absent-row path; headless=true causes its attempted modal message to throw inside the original catch; no window is shown; default empty return and unchanged control rows observed"));
    return output;
  }

  static class OutputSession extends Session {
    java.io.File directory; String japaneseFont;
    OutputSession() { super((String[])null,null); }
    public java.io.File createTempFile(String prefix,String suffix) throws java.io.IOException { return java.io.File.createTempFile(prefix+"-",suffix,directory); }
    public String getUserName() { return "Reference"; }
    public String getImageFileFolder() { return directory.getAbsolutePath()+java.io.File.separator; }
    public com.lowagie.text.pdf.BaseFont getBaseFontWithID(String id) {
      try {
        if(id.equals("JP")) { if(japaneseFont==null)throw new IllegalStateException("JP input font not supplied");return com.lowagie.text.pdf.BaseFont.createFont(japaneseFont,"Identity-H",true); }
        if(!id.equals("BODY"))throw new IllegalArgumentException("Undeclared font input "+id);
        return com.lowagie.text.pdf.BaseFont.createFont("Helvetica","Cp1252",false);
      }
      catch(Exception e) { throw new IllegalStateException(e); }
    }
    public void browseFile(java.net.URI uri) { throw new IllegalStateException("Desktop browsing forbidden in output probe"); }
  }
  static class OutputReport extends XF290 {
    Map<String,String> displays;
    OutputReport() { super(null,0); }
    public String getExternalStringValueOfFieldByName(String name) {
      if(!displays.containsKey(name))throw new IllegalArgumentException("Undeclared display input "+name);
      return displays.get(name);
    }
    public java.awt.Color getColorOfDataSource(String name) { return java.awt.Color.BLACK; }
  }
  static Object invokePrivate(Object target,String name) throws Exception {
    java.lang.reflect.Method method=null;
    for(Class<?> type=target.getClass();type!=null;type=type.getSuperclass()) { try { method=type.getDeclaredMethod(name);break; } catch(NoSuchMethodException missing) { } }
    if(method==null)throw new NoSuchMethodException(name);method.setAccessible(true);
    try { return method.invoke(target); } catch(java.lang.reflect.InvocationTargetException e) { throw new IllegalStateException(name,e.getCause()); }
  }
  static Map<String,Object> artifact(java.io.File file) throws Exception {
    if(!file.isFile()||file.length()==0)throw new IllegalStateException("Missing/empty original artifact: "+file);
    byte[] bytes=Files.readAllBytes(file.toPath());
    byte[] digest=java.security.MessageDigest.getInstance("SHA-256").digest(bytes);StringBuilder hash=new StringBuilder();
    for(byte b:digest)hash.append(String.format("%02x",b&255));
    return map("file",file.getAbsolutePath(),"sha256",hash.toString(),"bytes",bytes.length);
  }
  static org.w3c.dom.Element element(String xml) throws Exception {
    DocumentBuilderFactory factory=DocumentBuilderFactory.newInstance();factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl",true);
    return factory.newDocumentBuilder().parse(new ByteArrayInputStream(xml.getBytes(StandardCharsets.UTF_8))).getDocumentElement();
  }
  static Map<String,Object> phrase(String block,String value) { return map("Block",block,"Value",value,"FontID","BODY","FontSize","12","FontStyle","NORMAL","Alignment","LEFT","SpacingAfter","0"); }
  static Map<String,Object> pdfArtifact(OutputSession session,Unsafe unsafe,String name,List<Map<String,Object>> phrases,Map<String,String> displays) throws Exception {
    OutputReport report=(OutputReport)unsafe.allocateInstance(OutputReport.class);report.displays=displays;
    set(report,"session_",session);set(report,"returnMap_",new java.util.HashMap<String,Object>());
    Map<String,Object> attributes=map("ID","NATIVE_PDF","Name","Native report","PageSize","A5","Direction","LANDSCAPE","Margins","24;24;30;30","WithPageNumber","T");
    org.w3c.dom.Element definition=element("<Function ID='NATIVE_PDF' Name='Native report' PageSize='A5' Direction='LANDSCAPE' Margins='24;24;30;30' WithPageNumber='T'/>");
    set(report,"functionElement_",definition);
    ArrayList<XF290_Phrase> headers=new ArrayList<XF290_Phrase>(),paragraphs=new ArrayList<XF290_Phrase>();
    for(Map<String,Object> values:phrases) {
      org.w3c.dom.Element item=definition.getOwnerDocument().createElement("Phrase");
      for(Map.Entry<String,Object> entry:values.entrySet())item.setAttribute(entry.getKey(),entry.getValue().toString());
      XF290_Phrase parsed=new XF290_Phrase(item);if(parsed.getBlock().equals("HEADER"))headers.add(parsed);else paragraphs.add(parsed);
    }
    set(report,"headerPhraseList",headers);set(report,"paragraphList",paragraphs);
    java.net.URI uri=(java.net.URI)invokePrivate(report,"createPDFFileAndGetURI");
    return map("case",name,"attributes",attributes,"phrases",phrases,"displays",displays,"artifact",artifact(new java.io.File(uri)),
      "scope","actual XF290 phrase parsing, private PDF generation/header/keyword dispatch and XFUtility graphics; Swing/login bypassed; authored external display values, Helvetica font resolution and isolated temp-file allocation injected; no fetch/events/field formatting/execute-close/desktop launch claimed");
  }
  static List<Object> pdfArtifacts(OutputSession session,Unsafe unsafe) throws Exception {
    List<Object> output=new ArrayList<Object>();
    Map<String,String> displays=new LinkedHashMap<String,String>();displays.put("NATIVE_PAPER.AMOUNT","-1,234.50");displays.put("NATIVE_PAPER.LONG","9007199254740993");displays.put("NATIVE_PAPER.PHOTO","mark.png");
    ArrayList<Map<String,Object>> phrases=new ArrayList<Map<String,Object>>();phrases.add(phrase("HEADER","&Text(Native header)"));
    phrases.add(phrase("PARAGRAPH","&Text(Value: )&DataSource(NATIVE_PAPER.AMOUNT)&Text( / )&DataSource(NATIVE_PAPER.LONG)"));
    output.add(pdfArtifact(session,unsafe,"text-numbers",phrases,displays));
    phrases=new ArrayList<Map<String,Object>>();phrases.add(phrase("HEADER","&Text(Page header)"));
    for(int i=0;i<90;i++)phrases.add(phrase("PARAGRAPH",String.format("&Text(Page-row-%03d)",i)));
    output.add(pdfArtifact(session,unsafe,"page-boundaries",phrases,displays));
    phrases=new ArrayList<Map<String,Object>>();phrases.add(phrase("HEADER","&Text(Graphics header)"));
    phrases.add(phrase("PARAGRAPH","&Line(12;20;200;20)&Rect(220;20;260;40)&Text(Anchor)&Image(mark.png;4;-3;40;20)&DataSourceImage(NATIVE_PAPER.PHOTO;-2;5;20;10)"));
    output.add(pdfArtifact(session,unsafe,"geometry-images",phrases,displays));
    String[][] codes={{"EAN8","96385074"},{"EAN13","4006381333931"},{"39","HELLO-123"},{"128","Mixed case 123"},{"NW7","A12345-$:/.+B"},{"PDF417","Offline data 1234567890"}};
    for(String[] code:codes) {
      Map<String,String> fields=new LinkedHashMap<String,String>(displays);fields.put("NATIVE_PAPER.CODE",code[1]);
      phrases=new ArrayList<Map<String,Object>>();phrases.add(phrase("HEADER","&Text(Barcode "+code[0]+")"));phrases.add(phrase("PARAGRAPH","&Barcode(NATIVE_PAPER.CODE;"+code[0]+")"));
      output.add(pdfArtifact(session,unsafe,"barcode-"+code[0],phrases,fields));
    }
    return output;
  }
  static class OutputList extends XF100 {
    OutputList() { super(null,0); }
    public void setErrorAndCloseFunction() { throw new IllegalStateException("Unexpected original column hydration failure"); }
  }
  static Map<String,Object> excelArtifact(OutputSession session,Unsafe unsafe) throws Exception {
    XF100 dialog=(XF100)unsafe.allocateInstance(OutputList.class);set(dialog,"session_",session);
    set(dialog,"functionElement_",element("<Function ID='NATIVE_XLS' Name='Native export'/>"));
    set(dialog,"messageList",new ArrayList<String>());set(dialog,"exceptionStream",System.err);set(dialog,"filterList",new ArrayList<XF100_Filter>());
    ArrayList<XF100_Column> columns=new ArrayList<XF100_Column>();ArrayList<javax.swing.JLabel> labels=new ArrayList<javax.swing.JLabel>();List<Object> specs=new ArrayList<Object>();
    String[] ids={"ID","TITLE","AMOUNT","PRECISE","HIDDEN"},types={"VARCHAR","VARCHAR","DECIMAL","DECIMAL","VARCHAR"},captions={"ID","Title","Amount","Precise","Hidden"};
    for(int i=0;i<ids.length;i++) {
      XF100_Column column=(XF100_Column)unsafe.allocateInstance(XF100_Column.class);set(column,"dialog_",dialog);set(column,"dataType",types[i]);set(column,"dataTypeOptions","");set(column,"dataTypeOptionList",new ArrayList<String>());
      int size=i==0?8:i==2?10:i>=3?20:100;specs.add(map("id",ids[i],"type",types[i],"size",size,"scale",i==2||i==3?2:0,"caption",captions[i],"visible",i<4,"width",150));
      set(column,"dataSize",size);set(column,"decimalSize",i==2||i==3?2:0);set(column,"valueType",i==2||i==3?"NUMERIC":"STRING");set(column,"foreground",java.awt.Color.BLACK);set(column,"isVisibleOnPanel",i<4);set(column,"fieldCaption",captions[i]);set(column,"fieldID",ids[i]);set(column,"tableID","OUTPUT_ROWS");
      columns.add(column);javax.swing.JLabel label=new javax.swing.JLabel(captions[i]);label.setBounds(0,0,150,20);labels.add(label);
    }
    set(dialog,"columnList",columns);
    XF100.TableHeadersRenderer renderer=(XF100.TableHeadersRenderer)unsafe.allocateInstance(XF100.TableHeadersRenderer.class);set(renderer,"numberLabel",new javax.swing.JLabel("No."));set(renderer,"headerList",labels);set(dialog,"headersRenderer",renderer);
    TableModelReadOnly model=new TableModelReadOnly();model.addColumn("Row");set(dialog,"tableModelMain",model);
    String[][] inputs={{"002","=SUM(1,2)","1234.50","999999999999999999.99","hidden-two"},{"001","Japanese \u65e5\u672c\u8a9e\nsecond line","-12.50",null,"hidden-one"}};
    Connection auto=(Connection)get(session,"connectionAutoCommit");
    try(Statement sql=auto.createStatement()) { sql.execute("CREATE TABLE OUTPUT_ROWS (ID VARCHAR(8) PRIMARY KEY,TITLE VARCHAR(100),AMOUNT DECIMAL(10,2),PRECISE DECIMAL(20,2),HIDDEN VARCHAR(20))"); }
    try(java.sql.PreparedStatement insert=auto.prepareStatement("INSERT INTO OUTPUT_ROWS VALUES (?,?,?,?,?)")) {
      for(String[] row:inputs) { for(int j=0;j<row.length;j++) { if(j==2||j==3) { if(row[j]==null)insert.setNull(j+1,java.sql.Types.DECIMAL);else insert.setBigDecimal(j+1,new java.math.BigDecimal(row[j])); }else insert.setString(j+1,row[j]); }insert.executeUpdate(); }
    }
    Document metadata=(Document)get(session,"domDocument");org.w3c.dom.Element table=metadata.createElement("Table");table.setAttribute("ID","OUTPUT_ROWS");table.setAttribute("UpdateCounter","*NONE");metadata.getDocumentElement().appendChild(table);
    for(String id:ids) { org.w3c.dom.Element field=metadata.createElement("Field");field.setAttribute("ID",id);table.appendChild(field); }
    List<Object> databaseRows=new ArrayList<Object>();
    try(Statement sql=auto.createStatement();ResultSet data=sql.executeQuery("SELECT * FROM OUTPUT_ROWS ORDER BY ID DESC")) { while(data.next()) { Map<String,Object> row=new LinkedHashMap<String,Object>();for(String id:ids)row.put(id,data.getString(id));databaseRows.add(row); } }
    XFTableOperator operator=new XFTableOperator(session,new StringBuffer(),"SELECT * FROM OUTPUT_ROWS ORDER BY ID DESC",true);
    List<Object> rows=new ArrayList<Object>();
    for(int i=0;i<inputs.length;i++) {
      if(!operator.next())throw new IllegalStateException("Missing original output row");
      ArrayList<TableCellReadOnly> cells=new ArrayList<TableCellReadOnly>();List<Object> values=new ArrayList<Object>();
      for(int j=0;j<columns.size();j++) { XF100_Column column=columns.get(j);if(!column.setValueOfResultSet(operator))throw new IllegalStateException("Missing output field "+ids[j]);cells.add(column.getCellObject());values.add(map("field",ids[j],"input",inputs[i][j],"operatorText",String.valueOf(operator.getValueOf(ids[j])),"internalText",String.valueOf(column.getInternalValue()),"externalText",String.valueOf(column.getExternalValue()),"internalType",column.getInternalValue()==null?"null":column.getInternalValue().getClass().getName())); }
      model.addRow(new Object[]{new XF100_RowNumber(i+1,new java.util.HashMap<String,Object>(),new java.util.HashMap<String,Object>(),cells)});rows.add(values);
    }
    if(operator.next())throw new IllegalStateException("Unexpected extra output row");
    java.net.URI uri=(java.net.URI)invokePrivate(dialog,"getExcellBookURI");
    if(!((List<?>)get(dialog,"messageList")).contains(XFUtility.RESOURCE.getString("XLSComment1")))throw new IllegalStateException("Original Excel writer did not report success");
    return map("case","list-cells","columns",specs,"databaseRows",databaseRows,"rows",rows,"artifact",artifact(new java.io.File(uri)),"scope","actual fresh Derby SELECT ordered ID DESC, XFTableOperator and XF100 column setValueOfResultSet/getCellObject/external formatting plus private full getExcellBookURI; constructor/column metadata/header bounds injected, no function event/filter/sort construction/OUTPUT admission/UI launch claimed");
  }
  static void outputArtifacts(Session original,Unsafe unsafe,Map<String,Object> output) throws Exception {
    OutputSession session=(OutputSession)unsafe.allocateInstance(OutputSession.class);copySession(original,session);session.directory=Files.createTempDirectory("xtea-driver-output-").toFile();
    java.awt.image.BufferedImage marker=new java.awt.image.BufferedImage(2,1,java.awt.image.BufferedImage.TYPE_INT_RGB);marker.setRGB(0,0,0xff0000);marker.setRGB(1,0,0x00ff00);
    java.io.File image=new java.io.File(session.directory,"mark.png");if(!javax.imageio.ImageIO.write(marker,"png",image))throw new IllegalStateException("PNG input not written");
    output.put("imageInput",artifact(image));output.put("pdfOutputs",pdfArtifacts(session,unsafe));output.put("excelOutputs",Arrays.asList(excelArtifact(session,unsafe)));
  }

  static void fontArtifacts(Session original,Unsafe unsafe,Map<String,Object> output,String fontPath) throws Exception {
    OutputSession session=(OutputSession)unsafe.allocateInstance(OutputSession.class);copySession(original,session);session.directory=Files.createTempDirectory("xtea-driver-output-").toFile();session.japaneseFont=fontPath;
    output.put("fontInput",artifact(new java.io.File(fontPath)));
    List<Object> pdfs=new ArrayList<Object>();
    for(String style:Arrays.asList("NORMAL","BOLD","ITALIC","BOLDITALIC","UNDERLINE")) {
      ArrayList<Map<String,Object>> phrases=new ArrayList<Map<String,Object>>();Map<String,Object> value=phrase("PARAGRAPH","&DataSource(NATIVE_PAPER.CODE)");value.put("FontStyle",style);phrases.add(value);
      Map<String,String> displays=new LinkedHashMap<String,String>();displays.put("NATIVE_PAPER.CODE","Style 123.50");
      pdfs.add(pdfArtifact(session,unsafe,"style-"+style,phrases,displays));
    }
    ArrayList<Map<String,Object>> phrases=new ArrayList<Map<String,Object>>();Map<String,Object> value=phrase("PARAGRAPH","&DataSource(NATIVE_PAPER.CODE)");value.put("FontID","JP");phrases.add(value);
    Map<String,String> displays=new LinkedHashMap<String,String>();displays.put("NATIVE_PAPER.CODE","\u65e5\u672c\u8a9e");
    pdfs.add(pdfArtifact(session,unsafe,"japanese",phrases,displays));output.put("pdfOutputs",pdfs);
  }

  static class FieldOutputSession extends Session {
    java.io.File directory;
    FieldOutputSession(){super((String[])null,null);}
    public java.io.File createTempFile(String prefix,String suffix)throws java.io.IOException{return java.io.File.createTempFile(prefix+"-",suffix,directory);}
    public String getImageFileFolder(){return directory.getAbsolutePath()+java.io.File.separator;}
    public String getUserName(){return "Reference";}
    public void browseFile(java.net.URI uri){throw new IllegalStateException("Desktop forbidden");}
  }
  static class FieldOutputReport extends XF290 {
    FieldOutputReport(){super(null,0);}
    public void setErrorAndCloseFunction(){throw new IllegalStateException("Original field hydration rejected");}
  }
  static List<Object> stringRows(Connection db,String query)throws Exception{
    List<Object> result=new ArrayList<Object>();try(Statement sql=db.createStatement();ResultSet data=sql.executeQuery(query)){while(data.next()){Map<String,Object> row=new LinkedHashMap<String,Object>();for(int i=1;i<=data.getMetaData().getColumnCount();i++)row.put(data.getMetaData().getColumnName(i),data.getString(i));result.add(row);}}return result;
  }
  static void fieldOutputArtifacts(Session original,Unsafe unsafe,Map<String,Object> output,String fontPath)throws Exception{
    FieldOutputSession session=(FieldOutputSession)unsafe.allocateInstance(FieldOutputSession.class);copySession(original,session);session.directory=Files.createTempDirectory("xtea-field-output-").toFile();
    java.util.HashMap<String,com.lowagie.text.pdf.BaseFont> fonts=new java.util.HashMap<String,com.lowagie.text.pdf.BaseFont>();fonts.put("BODY",com.lowagie.text.pdf.BaseFont.createFont("Helvetica","Cp1252",false));fonts.put("JP",com.lowagie.text.pdf.BaseFont.createFont(fontPath,"Identity-H",true));set(session,"baseFontMap",fonts);
    output.put("fontInput",artifact(new java.io.File(fontPath)));
    java.awt.image.BufferedImage marker=new java.awt.image.BufferedImage(2,1,java.awt.image.BufferedImage.TYPE_INT_RGB);marker.setRGB(0,0,0xff0000);marker.setRGB(1,0,0x00ff00);java.io.File image=new java.io.File(session.directory,"mark.png");javax.imageio.ImageIO.write(marker,"png",image);output.put("imageInput",artifact(image));
    Files.write(new java.io.File(session.directory,"bad.png").toPath(),"not an image".getBytes(StandardCharsets.UTF_8));
    String[][] fields={{"ID","VARCHAR","8","0"},{"AMOUNT","DECIMAL","20","2"},{"BIG","BIGINT","20","0"},{"NOTES","VARCHAR","4000","0"},{"JP","VARCHAR","4000","0"},{"PHOTO","VARCHAR","64","0"},{"CODE","VARCHAR","64","0"}};
    List<Object> specs=new ArrayList<Object>();Document doc=(Document)get(session,"domDocument");org.w3c.dom.Element table=doc.createElement("Table");table.setAttribute("ID","OUTPUT_FIELDS");table.setAttribute("Name","Output fields");table.setAttribute("UpdateCounter","*NONE");doc.getDocumentElement().appendChild(table);
    for(String[] f:fields){org.w3c.dom.Element e=doc.createElement("Field");e.setAttribute("ID",f[0]);e.setAttribute("Name",f[0]);e.setAttribute("Type",f[1]);e.setAttribute("Size",f[2]);e.setAttribute("Decimal",f[3]);e.setAttribute("Nullable",f[0].equals("ID")?"F":"T");table.appendChild(e);specs.add(map("id",f[0],"type",f[1],"size",Integer.valueOf(f[2]),"scale",Integer.valueOf(f[3]),"nullable",!f[0].equals("ID")));}
    org.w3c.dom.Element key=doc.createElement("Key");key.setAttribute("Type","PK");key.setAttribute("Fields","ID");table.appendChild(key);set(session,"tableList",doc.getElementsByTagName("Table"));
    Connection db=(Connection)get(session,"connectionAutoCommit");try(Statement sql=db.createStatement()){sql.execute("CREATE TABLE OUTPUT_FIELDS(ID VARCHAR(8) PRIMARY KEY,AMOUNT DECIMAL(20,2),BIG BIGINT,NOTES VARCHAR(4000),JP VARCHAR(4000),PHOTO VARCHAR(64),CODE VARCHAR(64))");}
    List<Object> pdfs=new ArrayList<Object>();
    for(String scenario:Arrays.asList("null-fields","large-fields","long-wrap","japanese-wrap","image-placement","pdf417-unicode","missing-image","blank-image","undecodable-image")){
      Map<String,Object> values=map("ID","one","AMOUNT",scenario.equals("null-fields")?null:"999999999999999999.99","BIG",scenario.equals("null-fields")?null:"9007199254740993","NOTES",scenario.equals("null-fields")?null:String.join("",java.util.Collections.nCopies(12,"Long-wrap abcdefghijklmnopqrstuvwxyz 0123456789 ")),"JP",String.join("",java.util.Collections.nCopies(80,"\u65e5\u672c\u8a9e")),"PHOTO",scenario.equals("blank-image")?"":scenario.equals("missing-image")?"absent.png":scenario.equals("undecodable-image")?"bad.png":"mark.png","CODE","\u65e5\u672c\u8a9e caf\u00e9");
      try(Statement sql=db.createStatement()){sql.execute("DELETE FROM OUTPUT_FIELDS");}try(java.sql.PreparedStatement insert=db.prepareStatement("INSERT INTO OUTPUT_FIELDS VALUES (?,?,?,?,?,?,?)")){int n=0;for(String[] f:fields){Object value=values.get(f[0]);n++;if(value==null)insert.setNull(n,f[1].equals("BIGINT")?java.sql.Types.BIGINT:f[1].equals("DECIMAL")?java.sql.Types.DECIMAL:java.sql.Types.VARCHAR);else if(f[1].equals("BIGINT"))insert.setLong(n,Long.parseLong(value.toString()));else if(f[1].equals("DECIMAL"))insert.setBigDecimal(n,new java.math.BigDecimal(value.toString()));else insert.setString(n,value.toString());}insert.executeUpdate();}
      List<Object> before=stringRows(db,"SELECT * FROM OUTPUT_FIELDS");
      FieldOutputReport report=(FieldOutputReport)unsafe.allocateInstance(FieldOutputReport.class);set(report,"session_",session);set(report,"returnMap_",new java.util.HashMap<String,Object>());set(report,"exceptionStream",System.err);set(report,"referTableList",new ArrayList<XF290_ReferTable>());set(report,"fieldList",new ArrayList<XF290_Field>());
      org.w3c.dom.Element definition=element("<Function ID='FIELD_REPORT' Name='Field report' PrimaryTable='OUTPUT_FIELDS' PageSize='A5' Direction='LANDSCAPE' Margins='24;24;30;30' WithPageNumber='T'/>");set(report,"functionElement_",definition);set(report,"primaryTable_",new XF290_PrimaryTable(definition,report));
      ArrayList<XF290_Field> components=(ArrayList<XF290_Field>)get(report,"fieldList");for(String[] f:fields)components.add(new XF290_Field("OUTPUT_FIELDS","OUTPUT_FIELDS",f[0],report));XFTableOperator data=new XFTableOperator(session,new StringBuffer(),"SELECT * FROM OUTPUT_FIELDS",true);if(!data.next())throw new IllegalStateException("Missing field input");for(XF290_Field f:components)f.setValueOfResultSet(data);if(data.next())throw new IllegalStateException("Extra field input");
      Map<String,Object> formatted=new LinkedHashMap<String,Object>();for(XF290_Field f:components){Map<String,Object> observed=map("internal",f.getInternalValue());try{observed.put("display",report.getExternalStringValueOfFieldByName(f.getDataSourceName()));}catch(Exception error){observed.put("error",error.getClass().getName());}formatted.put(f.getFieldID(),observed);}
      ArrayList<Map<String,Object>> phrases=new ArrayList<Map<String,Object>>();phrases.add(phrase("HEADER","&Text(Field boundary)"));
      if(scenario.equals("null-fields")||scenario.equals("large-fields"))phrases.add(phrase("PARAGRAPH","&Text(Amount[)&DataSource(OUTPUT_FIELDS.AMOUNT)&Text(] Big[)&DataSource(OUTPUT_FIELDS.BIG)&Text(] Notes[)&DataSource(OUTPUT_FIELDS.NOTES)&Text(])"));
      if(scenario.equals("long-wrap")||scenario.equals("japanese-wrap"))for(int i=0;i<8;i++){Map<String,Object> p=phrase("PARAGRAPH",scenario.equals("long-wrap")?"&DataSource(OUTPUT_FIELDS.NOTES)":"&DataSource(OUTPUT_FIELDS.JP)");if(scenario.equals("japanese-wrap"))p.put("FontID","JP");phrases.add(p);}
      if(scenario.equals("image-placement"))phrases.add(phrase("PARAGRAPH","&Text(Anchor)&Image(mark.png;4;-3;0;0)&Text(W)&Image(mark.png;0;0;40;0)&Text(H)&DataSourceImage(OUTPUT_FIELDS.PHOTO;-2;5;0;10)&Text(B)&Image(mark.png;2;-2;40;30)"));
      if(scenario.equals("pdf417-unicode"))phrases.add(phrase("PARAGRAPH","&Barcode(OUTPUT_FIELDS.CODE;PDF417)"));
      if(scenario.contains("-image")){phrases.add(phrase("PARAGRAPH","&Text(before-resource)"));phrases.add(phrase("PARAGRAPH","&DataSourceImage(OUTPUT_FIELDS.PHOTO;0;0;20;10)"));phrases.add(phrase("PARAGRAPH","&Text(after-resource)"));}
      ArrayList<XF290_Phrase> headers=new ArrayList<XF290_Phrase>(),paragraphs=new ArrayList<XF290_Phrase>();for(Map<String,Object> p:phrases){org.w3c.dom.Element e=definition.getOwnerDocument().createElement("Phrase");for(Map.Entry<String,Object> a:p.entrySet())e.setAttribute(a.getKey(),a.getValue().toString());XF290_Phrase parsed=new XF290_Phrase(e);if(parsed.getBlock().equals("HEADER"))headers.add(parsed);else paragraphs.add(parsed);}set(report,"headerPhraseList",headers);set(report,"paragraphList",paragraphs);
      java.net.URI uri=(java.net.URI)invokePrivate(report,"createPDFFileAndGetURI");
      pdfs.add(map("case",scenario,"attributes",map("ID","FIELD_REPORT","Name","Field report","PageSize","A5","Direction","LANDSCAPE","Margins","24;24;30;30","WithPageNumber","T"),"fields",specs,"values",values,"formatted",formatted,"phrases",phrases,"artifact",artifact(new java.io.File(uri)),"rowsBefore",before,"rowsAfter",stringRows(db,"SELECT * FROM OUTPUT_FIELDS"),"scope","actual XF290_Field constructors/JDBC hydration/getExternalStringValueOfFieldByName and private PDF generator; no external-display override. Session original font-map lookup with explicitly loaded BODY/JP fonts, temp allocation and image folder injected; Swing/login/full execute/fetch/events/close not claimed. Missing image inline-modal HeadlessException remains in raw stderr and partial artifact; NOT GUI continuation equivalence."));
    }
    output.put("pdfOutputs",pdfs);List<Object> resources=new ArrayList<Object>();try{com.lowagie.text.pdf.BaseFont.createFont(new java.io.File(session.directory,"missing.ttf").getAbsolutePath(),"Identity-H",false);throw new IllegalStateException("Missing font unexpectedly loaded");}catch(java.io.IOException error){resources.add(map("case","registered-font-file-missing","loadError",error.getClass().getName(),"scope","actual iText registered-file loader failure only; Session.java 676-682 inline modal then Times-Roman fallback is source-backed, not headless-executed or a Web output comparison"));}output.put("resourceBoundaries",resources);
  }

  static List<Object> workbookOwners(Session original,Unsafe unsafe)throws Exception{
    OutputSession session=(OutputSession)unsafe.allocateInstance(OutputSession.class);copySession(original,session);session.directory=Files.createTempDirectory("xtea-owner-workbook-").toFile();set(session,"dateFormat","en01");Connection auto=(Connection)get(session,"connectionAutoCommit"),manual=(Connection)get(session,"connectionManualCommit");
    String xml="<System ID='OwnerWorkbook' Name='Owner workbook' DateFormat='en01'><Table ID='SHEET_ROWS' Name='Rows' UpdateCounter='*NONE'>"+field("ID","VARCHAR",8,0)+field("TITLE","VARCHAR",100,1)+field("AMOUNT","DECIMAL",12,2).replace("Decimal='0'","Decimal='2'").replace("Nullable='F'","Nullable='T'")+field("DAY","DATE",10,3).replace("Nullable='F'","Nullable='T'")+field("SECRET","VARCHAR",20,4)+"<Key Type='PK' Fields='ID'/></Table></System>";
    Document authored=element(xml).getOwnerDocument();org.w3c.dom.Element table=(org.w3c.dom.Element)authored.getElementsByTagName("Table").item(0);Document system=(Document)get(session,"domDocument");system.getDocumentElement().appendChild(system.importNode(table,true));set(session,"tableList",system.getElementsByTagName("Table"));
    try(Statement sql=auto.createStatement()){sql.execute("CREATE TABLE SHEET_ROWS(ID VARCHAR(8) PRIMARY KEY,TITLE VARCHAR(100),AMOUNT DECIMAL(12,2),DAY DATE,SECRET VARCHAR(20))");}
    String[][] inputs={{"001","\u65e5\u672c\u8a9e\n\u4e8c\u884c\u76ee keep",null,"2026-03-04","hidden-one"},{"002","caf\u00e9 keep","1234.50",null,"hidden-two"},{"003","excluded","9.99","2026-01-01","hidden-three"}};
    try(java.sql.PreparedStatement sql=auto.prepareStatement("INSERT INTO SHEET_ROWS VALUES(?,?,?,?,?)")){for(String[] row:inputs){sql.setString(1,row[0]);sql.setString(2,row[1]);if(row[2]==null)sql.setNull(3,java.sql.Types.DECIMAL);else sql.setBigDecimal(3,new java.math.BigDecimal(row[2]));if(row[3]==null)sql.setNull(4,java.sql.Types.DATE);else sql.setDate(4,java.sql.Date.valueOf(row[3]));sql.setString(5,row[4]);sql.executeUpdate();}}
    List<Object> results=new ArrayList<Object>();
    for(String scenario:Arrays.asList("XF110-selected","XF200-one","XF200-two")){
      String clockDay=java.time.LocalDate.now().toString();List<Object> before=stringRows(auto,"SELECT * FROM SHEET_ROWS ORDER BY ID");org.w3c.dom.Element definition=authored.createElement("Function");definition.setAttribute("ID","OWNER_SHEET");definition.setAttribute("Name","Owner sheet");definition.setAttribute("PrimaryTable","SHEET_ROWS");definition.setAttribute("Type",scenario.startsWith("XF110")?"XF110":"XF200");if(scenario.startsWith("XF110"))definition.setAttribute("OrderBy","SHEET_ROWS.ID(D)");authored.getDocumentElement().appendChild(definition);
      String[] order={"TITLE","AMOUNT","DAY","ID"};for(int i=0;i<order.length;i++){org.w3c.dom.Element f=authored.createElement(scenario.startsWith("XF110")?"Column":"Field");f.setAttribute("DataSource","SHEET_ROWS."+order[i]);f.setAttribute("Order",String.valueOf(i));f.setAttribute("FieldOptions",order[i].equals("SECRET")?"HIDDEN":"WIDTH(150)");definition.appendChild(f);}
      java.net.URI uri;List<Object> hydrated=new ArrayList<Object>();Map<String,Object> parameters=new LinkedHashMap<String,Object>();
      if(scenario.startsWith("XF110")){
        Close110 owner=(Close110)unsafe.allocateInstance(Close110.class);routingFields(owner,session,"OWNER_SHEET",new java.util.HashMap<String,Object>());set(owner,"functionElement_",definition);owner.tableModelMain=new TableModelReadOnly();owner.tableModelMain.addColumn("");for(String id:Arrays.asList("002","001")){java.util.HashMap<String,Object> keys=new java.util.HashMap<String,Object>();keys.put("ID",id);XF110_RowNumber r=new XF110_RowNumber(owner.tableModelMain.getRowCount()+1,keys,new java.util.HashMap<String,Object>(),new ArrayList<TableCellReadOnly>());r.setSelected(true);owner.tableModelMain.addRow(new Object[]{r});}
        BatchList list=(BatchList)unsafe.allocateInstance(BatchList.class);list.exceptions=new ArrayList<String>();set(list,"session_",session);set(list,"dialog_",owner);set(list,"functionElement_",definition);set(list,"messageList",new ArrayList<String>());set(list,"reply_","");set(list,"batchKeyList",new ArrayList<String>());set(list,"batchWithKeyList",new ArrayList<String>());set(list,"batchReferTableList",new ArrayList<XF110_SubListBatchReferTable>());set(list,"detailReferTableList",new ArrayList<XF110_SubListDetailReferTable>());set(list,"batchFieldList",new ArrayList<XF110_SubListBatchField>());set(list,"detailColumnList",new ArrayList<XF110_SubListDetailColumn>());set(list,"detailTable",new XF110_SubListDetailTable(definition,list));
        for(int i=0;i<definition.getElementsByTagName("Column").getLength();i++)list.getDetailColumnList().add(new XF110_SubListDetailColumn((org.w3c.dom.Element)definition.getElementsByTagName("Column").item(i),list));
        XF110_SubList.TableHeadersRenderer headers=list.new TableHeadersRenderer();set(list,"headersRenderer",headers);set(list,"cellsEditor",list.new TableCellsEditor(headers));XF110_SubList.TableModelEditableList model=list.new TableModelEditableList();model.addColumn("");set(list,"tableModelMain",model);set(list,"jTableMain",new javax.swing.JTable(model));ScriptEngine engine=new ScriptEngineManager().getEngineByName("JavaScript");Bindings bindings=engine.createBindings();bindings.put("instance",list);set(list,"scriptEngine",engine);set(list,"scriptBindings",bindings);list.selectDetailRecordsAndSetupTableRows();
        if(model.getRowCount()!=2||!list.exceptions.isEmpty())throw new IllegalStateException("Filtered selected rows not reached "+list.exceptions);for(int i=0;i<model.getRowCount();i++)hydrated.add(new LinkedHashMap<String,Object>(((XF110_SubListDetailRowNumber)model.getValueAt(i,0)).getColumnValueMap()));uri=(java.net.URI)invokePrivate(list,"getExcellBookURI");if(!((List<?>)get(list,"messageList")).contains(XFUtility.RESOURCE.getString("XLSComment1")))throw new IllegalStateException("Native sublist writer failed");parameters.put("selectedIDs",Arrays.asList("002","001"));
      }else{
        RecordLoop owner=(RecordLoop)unsafe.allocateInstance(RecordLoop.class);routingFields(owner,session,"OWNER_SHEET",new java.util.HashMap<String,Object>());set(owner,"functionElement_",definition);set(owner,"panelMode_","EDIT");set(owner,"messageList",new ArrayList<String>());set(owner,"columnOldValueMap",new java.util.HashMap<String,Object>());set(owner,"columnValueMap",new java.util.HashMap<String,Object>());set(owner,"fieldList",new ArrayList<XF200_Field>());set(owner,"operatorList",new ArrayList<XFTableOperator>());set(owner,"exceptionStream",System.err);set(owner,"functionAfterInsert","");java.util.HashMap<String,Object> parms=new java.util.HashMap<String,Object>();parms.put("ID",scenario.equals("XF200-one")?"001":"002");parameters.putAll(parms);set(owner,"parmMap_",parms);set(owner,"primaryTable_",new XF200_PrimaryTable(definition,owner));set(owner,"referTableList",new ArrayList<XF200_ReferTable>());
        ArrayList<XF200_Field> fields=(ArrayList<XF200_Field>)get(owner,"fieldList");for(int i=0;i<definition.getElementsByTagName("Field").getLength();i++)fields.add(new XF200_Field((org.w3c.dom.Element)definition.getElementsByTagName("Field").item(i),owner,0));ScriptEngine engine=new ScriptEngineManager().getEngineByName("JavaScript");Bindings bindings=engine.createBindings();bindings.put("instance",owner);set(owner,"scriptEngine",engine);set(owner,"scriptBindings",bindings);javax.swing.JButton[] buttons=new javax.swing.JButton[7];for(int i=0;i<buttons.length;i++)buttons[i]=new javax.swing.JButton();set(owner,"jButtonArray",buttons);set(owner,"jButtonNumberArray",new String[7]);owner.fetchTableRecord();Map<String,Object> values=new LinkedHashMap<String,Object>();for(XF200_Field f:fields)values.put(f.getDataSourceName(),map("internal",f.getInternalValue(),"external",f.getExternalValue()));hydrated.add(values);uri=owner.getExcellBookURI();if(!((List<?>)get(owner,"messageList")).contains(XFUtility.RESOURCE.getString("XLSComment1")))throw new IllegalStateException("Native record writer failed");
      }
      manual.rollback();if(!clockDay.equals(java.time.LocalDate.now().toString()))throw new IllegalStateException("Capture crossed a clock day; null-date export cannot be qualified");results.add(map("case",scenario,"clockDay",clockDay,"definitionXml",xmlOf(authored),"dateFormat","en01","parameters",parameters,"columnOrder",Arrays.asList(order),"rowsBefore",before,"rowsAfter",stringRows(auto,"SELECT * FROM SHEET_ROWS ORDER BY ID"),"hydrated",hydrated,"artifact",artifact(new java.io.File(uri)),"scope","actual XF110 sublist selected-row SQL fetch/real columns/row objects and full workbook writer, or XF200 generated key SQL/real field constructors/fetch and full workbook writer; selected main-list ID set and initial record key/mode injected, no original main-list filter parsing/GUI OUTPUT admission/close claimed; title/header/editor presentation initialized, no copied cell formatter/serializer"));authored.getDocumentElement().removeChild(definition);
    }return results;
  }

  static Map<String,Object> variantCall(Session session,String method,String id,String value){
    try{Object result;if(method.equals("set")){session.setSystemVariant(id,value);result=null;}else if(method.equals("integer"))result=session.getSystemVariantInteger(id);else if(method.equals("float"))result=session.getSystemVariantFloat(id);else result=session.getSystemVariantString(id);return map("returned",true,"value",result,"error",null);}catch(Exception e){return map("returned",false,"value",null,"error",e.getClass().getName());}
  }
  static void systemVariants(Session original,Unsafe unsafe,Connection auto,Connection manual,Map<String,Object> output)throws Exception{
    String control="<Table ID='S14_VARIANTS' Name='Variants'>"+field("IDVARIANT","CHAR",40,0)+field("TXNAME","CHAR",40,1)+field("TXTYPE","CHAR",40,2)+field("TXVALUE","CHAR",200,3)+"<Key Type='PK' Fields='IDVARIANT'/></Table>";
    String business="<Table ID='S14_ITEMS' Name='Items'>"+field("ID","VARCHAR",20,0)+field("LABEL","VARCHAR",60,1)+field("QUANTITY","INTEGER",8,2)+"<Key Type='PK' Fields='ID'/></Table>";
    Document dom=(Document)get(original,"domDocument");for(String xml:Arrays.asList(control,business))dom.getDocumentElement().appendChild(dom.importNode(element(xml),true));set(original,"tableList",dom.getElementsByTagName("Table"));set(original,"variantsTable","S14_VARIANTS");
    try(Statement sql=auto.createStatement()){sql.execute("CREATE TABLE S14_VARIANTS(IDVARIANT CHAR(40) PRIMARY KEY,TXNAME CHAR(40),TXTYPE CHAR(40),TXVALUE CHAR(200),UPDCOUNTER INT DEFAULT 0)");sql.execute("CREATE TABLE S14_ITEMS(ID VARCHAR(20) PRIMARY KEY,LABEL VARCHAR(60),QUANTITY INT,UPDCOUNTER INT DEFAULT 0)");}
    List<Object> outcomes=new ArrayList<Object>();
    for(String scenario:Arrays.asList("normal","failure","cancel","rollback","conflict")){
      manual.rollback();try(Statement sql=auto.createStatement()){sql.execute("DELETE FROM S14_ITEMS");sql.execute("DELETE FROM S14_VARIANTS");sql.execute("INSERT INTO S14_VARIANTS(IDVARIANT,TXNAME,TXTYPE,TXVALUE) VALUES('MARK','Marker','STRING','before')");}
      CoreSession session=(CoreSession)unsafe.allocateInstance(CoreSession.class);for(Field f:Session.class.getDeclaredFields())if(!Modifier.isStatic(f.getModifiers())){f.setAccessible(true);f.set(session,f.get(original));}session.closed=new ArrayList<Object>();List<Object> initial=stringRows(auto,"SELECT * FROM S14_VARIANTS ORDER BY IDVARIANT");Map<String,Object> returned=null;List<Object> inside;Integer staleCount=null;String heldValue=null;
      String script="instance.createTableOperator(\"INSERT INTO S14_ITEMS VALUES('O','operator',1,0),('E','after',2,1)\").execute();instance.getSession().setSystemVariant('MARK','changed');instance.getReturnMap().put('SYSTEM',instance.getSession().getSystemVariantString('MARK'));";
      if(scenario.equals("conflict")){
        script=null;
        XFScriptable caller=(XFScriptable)Proxy.newProxyInstance(DriverProbe.class.getClassLoader(),new Class<?>[]{XFScriptable.class},(proxy,method,values)->{if(method.getName().equals("getSession"))return session;if(method.getName().equals("createTableOperator"))return values.length==1?new XFTableOperator(session,null,(String)values[0]):new XFTableOperator(session,null,(String)values[0],(String)values[1]);if(method.getName().equals("getFunctionID"))return "S14_CALLER";if(method.getName().equals("getExceptionStream"))return System.err;if(method.getName().equals("getProcessLog"))return new StringBuffer();if(method.getName().equals("setProcessLog"))return null;throw new UnsupportedOperationException(method.getName());});
        XFTableEvaluator held=new XFTableEvaluator(caller,"S14_VARIANTS");held.addKeyValue("IDVARIANT","MARK");if(!held.next())throw new IllegalStateException("Missing held variant");heldValue=held.getValueOf("S14_VARIANTS_TXVALUE").toString().trim();manual.commit();session.setSystemVariant("MARK","winner");held.setValueOf("S14_VARIANTS_TXVALUE","loser");staleCount=held.update(false);inside=stringRows(manual,"SELECT * FROM S14_ITEMS ORDER BY ID");
      }else{
        if(scenario.equals("normal"))script+="instance.commit();";if(scenario.equals("failure"))script+="throw Error('O09 late failure after successful definition operations');";if(scenario.equals("cancel"))script+="instance.cancelWithMessage('');";if(scenario.equals("rollback"))script+="instance.rollback();";
        CoreFunction function=(CoreFunction)unsafe.allocateInstance(CoreFunction.class);set(function,"session_",session);set(function,"processLog",new StringBuffer());set(function,"returnMap_",new java.util.HashMap<String,Object>());set(function,"variantMap",new java.util.HashMap<String,Object>());org.w3c.dom.Element definition=element("<Function ID='S14_CALLER' Type='XF000'/>");definition.setAttribute("Script",script);set(function,"functionElement_",definition);returned=function.execute(new java.util.HashMap<String,Object>());inside=stringRows(manual,"SELECT * FROM S14_ITEMS ORDER BY ID");
      }
      manual.rollback();List<Object> durableControl=stringRows(auto,"SELECT * FROM S14_VARIANTS ORDER BY IDVARIANT"),durableCaller=stringRows(auto,"SELECT * FROM S14_ITEMS ORDER BY ID");Map check=(Map)durableControl.get(0);if(!String.valueOf(check.get("TXVALUE")).trim().equals(scenario.equals("conflict")?"winner":"changed")||!String.valueOf(check.get("UPDCOUNTER")).equals("1")||durableCaller.size()!=(scenario.equals("normal")?2:0)||inside.size()!=(scenario.equals("normal")?2:0)||(scenario.equals("conflict")?!Integer.valueOf(0).equals(staleCount):!returned.get("RETURN_CODE").equals(scenario.equals("failure")||scenario.equals("cancel")?"99":"00")))throw new IllegalStateException("S14 intended outcome not reached "+scenario+" "+returned+" "+durableControl+" "+session.closed);
      outcomes.add(map("case",scenario,"script",script,"controlDefinition",control,"businessDefinition",business,"initial",initial,"returnMap",returned,"heldValue",heldValue,"staleCount",staleCount,"callerInsideAfterClose",inside,"callerDurable",stringRows(auto,"SELECT * FROM S14_ITEMS ORDER BY ID"),"controlDurable",stringRows(auto,"SELECT * FROM S14_VARIANTS ORDER BY IDVARIANT"),"closed",session.closed,"scope","real Session system-variant auto-commit APIs, actual XF000 script/failure/cancel/rollback/commit and retained XFTableEvaluator counter conflict. Ordinary pending O/E rows stage the same post-operation data as core selectors; their Operator/Evaluator event/return semantics are not this S14 projection. Unsafe constructor/login/log/modal presentation injected; conflict releases read locks while retaining the loaded Evaluator as real record fetch does. Web journal/version tokens are separate invariants"));
    }
    List<Object> boundaries=new ArrayList<Object>();for(String scenario:Arrays.asList("typed","missing-id","insert-long","insert-short","malformed-integer","malformed-float","wrong-type","missing-table","missing-physical")){
      manual.rollback();try(Statement sql=auto.createStatement()){sql.execute("DELETE FROM S14_VARIANTS");sql.execute("INSERT INTO S14_VARIANTS(IDVARIANT,TXNAME,TXTYPE,TXVALUE) VALUES('COUNT','Count','NUMBER','12'),('FRACTION','Fraction','NUMBER','1.5'),('MARK','Marker','STRING','before')");if(scenario.equals("malformed-integer")||scenario.equals("malformed-float"))sql.execute("UPDATE S14_VARIANTS SET TXVALUE='not-a-number' WHERE IDVARIANT='COUNT'");if(scenario.equals("wrong-type"))sql.execute("UPDATE S14_VARIANTS SET TXTYPE='STRING' WHERE IDVARIANT='COUNT'");}set(original,"variantsTable",scenario.equals("missing-table")?"S14_ABSENT":"S14_VARIANTS");List<Object> before=stringRows(auto,"SELECT * FROM S14_VARIANTS ORDER BY IDVARIANT");Map<String,Object> calls=new LinkedHashMap<String,Object>();String key=scenario.equals("missing-id")?"ABSENT":"COUNT";if(scenario.equals("missing-physical"))try(Statement sql=auto.createStatement()){sql.execute("RENAME TABLE S14_VARIANTS TO S14_UNAVAILABLE");}
      if(scenario.startsWith("insert-"))calls.put("set",variantCall(original,"set",scenario.equals("insert-long")?"ABCDEFGHIJKL":"NEW","created"));else if(scenario.equals("malformed-integer")||scenario.equals("wrong-type"))calls.put("integer",variantCall(original,"integer",key,null));else if(scenario.equals("malformed-float"))calls.put("float",variantCall(original,"float",key,null));else{calls.put("string",variantCall(original,"string",key,null));calls.put("integer",variantCall(original,"integer",key,null));calls.put("float",variantCall(original,"float",scenario.equals("typed")?"FRACTION":key,null));}
      manual.rollback();if(scenario.equals("missing-physical")){for(Object call:calls.values())if(!Boolean.TRUE.equals(((Map)call).get("returned")))throw new IllegalStateException("Missing physical table did not deliver default "+calls);try(Statement sql=auto.createStatement()){sql.execute("RENAME TABLE S14_UNAVAILABLE TO S14_VARIANTS");}}boundaries.add(map("case",scenario,"calls",calls,"before",before,"after",stringRows(auto,"SELECT * FROM S14_VARIANTS ORDER BY IDVARIANT"),"scope","real original getter/setter and auto-commit JDBC; malformed/wrong-type/short-insert/unknown-metadata inline modal throws HeadlessException and GUI post-dialog return is unverified. Only missing-physical keeps configured metadata while SQL table is absent: real TableOperator swallows that SQLException and delivered getter defaults are measured, not inferred. Short-ID row absence is actual and source-proved before INSERT"));
    }set(original,"variantsTable","S14_VARIANTS");output.put("systemVariantOutcomes",outcomes);output.put("systemVariantBoundaries",boundaries);
  }

  static class Read100 extends ClosingList {
    Read100(){super();}
    public void cancelWithException(Exception e){throw new IllegalStateException("Read100 fixture rejected",e);}
    public void cancelWithScriptException(ScriptException e,String script){throw new IllegalStateException("Read100 script rejected "+script,e);}
  }
  static class Read110 extends Close110 {
    Read110(){super();}
    public void setCursor(java.awt.Cursor cursor){}
    void setMessagesOnPanel(){}
    public void cancelWithException(Exception e){throw new IllegalStateException("Read110 fixture rejected",e);}
    public void cancelWithScriptException(ScriptException e,String script){throw new IllegalStateException("Read110 script rejected "+script,e);}
  }
  static String rowTrace(String label){return "var prior=instance.getVariant('TRACE');var next=String(prior)+'"+label+"('+String(READ_ROWS_ID.value)+','+String(LOOK_LABEL.value)+')|';instance.setVariant('TRACE',next);READ_ROWS_TRACE.setValue(next);";}
  static List<Object> rowReferenceLogs(Session session,Unsafe unsafe,Connection auto,Connection manual)throws Exception{
    try(Statement sql=auto.createStatement()){sql.execute("CREATE TABLE READ_LOOKUP(ID INT PRIMARY KEY,LABEL VARCHAR(20))");sql.execute("INSERT INTO READ_LOOKUP VALUES(1,'reference')");sql.execute("CREATE TABLE READ_ROWS(ID INT PRIMARY KEY,LOOK_ID INT,LABEL VARCHAR(20))");}
    List<Object> output=new ArrayList<Object>();
    for(String type:Arrays.asList("XF100","XF110"))for(String scenario:Arrays.asList("hit-held","miss-held","multiple-held","empty-held","hit-released")){
      manual.rollback();try(Statement sql=auto.createStatement()){sql.execute("DELETE FROM READ_ROWS");if(!scenario.equals("empty-held")){if(scenario.equals("miss-held"))sql.execute("INSERT INTO READ_ROWS VALUES(2,99,'missing')");else sql.execute("INSERT INTO READ_ROWS VALUES(1,1,'hit')");if(scenario.equals("multiple-held"))sql.execute("INSERT INTO READ_ROWS VALUES(2,99,'missing'),(3,1,'again')");}}
      String xml="<System ID='RowReferences' Name='Row references'><Table ID='READ_LOOKUP' Name='Lookup' UpdateCounter='*NONE'>"+field("ID","INTEGER",8,0)+field("LABEL","VARCHAR",20,1)+"<Key Type='PK' Fields='ID'/></Table><Table ID='READ_ROWS' Name='Rows' UpdateCounter='*NONE'>"+field("ID","INTEGER",8,0)+field("LOOK_ID","INTEGER",8,1)+field("LABEL","VARCHAR",20,2)+field("TRACE","VARCHAR",4000,3).replace("Nullable='F'","Nullable='T' TypeOptions='VIRTUAL'")+"<Key Type='PK' Fields='ID'/><Refer ToTable='READ_LOOKUP' TableAlias='LOOK' Fields='LABEL' WithKeyFields='READ_ROWS.LOOK_ID' ToKeyFields='ID' Optional='T' Order='0'/></Table></System>";
      Document authored=element(xml).getOwnerDocument();org.w3c.dom.Element table=(org.w3c.dom.Element)authored.getElementsByTagName("Table").item(1);batchScript(authored,table,"BR","BR","",rowTrace("BR"));for(String phase:Arrays.asList("BR()","BR(LOOK)","AR(LOOK)","AR()"))batchScript(authored,table,"AR-"+phase,"AR",phase,rowTrace("AR/"+phase));for(String phase:Arrays.asList("BR()","AR()"))batchScript(authored,table,"BU-"+phase,"BU",phase,rowTrace("BU/"+phase));org.w3c.dom.Element held=batchScript(authored,table,"held-reference","AR","AR(LOOK)",rowTrace("HELD"));held.setAttribute("Hold",scenario.equals("hit-released")?"F":"T");
      org.w3c.dom.Element definition=authored.createElement("Function");definition.setAttribute("ID","ROW_READER");definition.setAttribute("Name","Row reader");definition.setAttribute("Type",type);definition.setAttribute("PrimaryTable","READ_ROWS");definition.setAttribute("OrderBy","READ_ROWS.ID");definition.setAttribute("DetailFunction","NONE");definition.setAttribute("InitialListing","T");authored.getDocumentElement().appendChild(definition);if(type.equals("XF110")){org.w3c.dom.Element next=authored.createElement("Button");next.setAttribute("Action","NEXT");next.setAttribute("Caption","Next");next.setAttribute("Number","8");next.setAttribute("Position","5");definition.appendChild(next);}for(String source:Arrays.asList("READ_ROWS.ID","READ_ROWS.LOOK_ID","READ_ROWS.LABEL","READ_ROWS.TRACE","LOOK.LABEL")){org.w3c.dom.Element c=authored.createElement("Column");c.setAttribute("DataSource",source);c.setAttribute("Order",String.valueOf(definition.getElementsByTagName("Column").getLength()));c.setAttribute("FieldOptions","WIDTH(150)");definition.appendChild(c);}
      Document system=(Document)get(session,"domDocument");java.util.List<org.w3c.dom.Node> stale=new ArrayList<org.w3c.dom.Node>();for(int i=0;i<system.getElementsByTagName("Table").getLength();i++){org.w3c.dom.Element e=(org.w3c.dom.Element)system.getElementsByTagName("Table").item(i);if(e.getAttribute("ID").equals("READ_ROWS")||e.getAttribute("ID").equals("READ_LOOKUP"))stale.add(e);}for(org.w3c.dom.Node e:stale)e.getParentNode().removeChild(e);for(int i=0;i<authored.getElementsByTagName("Table").getLength();i++)system.getDocumentElement().appendChild(system.importNode(authored.getElementsByTagName("Table").item(i),true));set(session,"tableList",system.getElementsByTagName("Table"));
      Object owner=unsafe.allocateInstance(type.equals("XF100")?Read100.class:Read110.class);java.util.HashMap<String,Object> returned=new java.util.HashMap<String,Object>();returned.put("RETURN_CODE",type.equals("XF100")?"00":"21");routingFields(owner,session,"ROW_READER",returned);set(owner,"functionElement_",definition);set(owner,"referElementList",table.getElementsByTagName("Refer"));set(owner,"exceptionStream",System.err);set(owner,"variantMap",new java.util.HashMap<String,Object>());set(owner,"messageList",new ArrayList<String>());set(owner,"filterList",new ArrayList<Object>());set(owner,"columnList",new ArrayList<Object>());set(owner,"referTableList",new ArrayList<Object>());set(owner,"referOperatorList",new ArrayList<XFTableOperator>());set(owner,"workingRowList",new ArrayList<Object>());set(owner,"compiledScriptMap",new java.util.HashMap<String,javax.script.CompiledScript>());set(owner,"initialReadCount",0);set(owner,"isListingInNormalOrder",true);
      TableModelReadOnly model=new TableModelReadOnly();model.addColumn("");set(owner,"tableModelMain",model);javax.swing.JTable grid=new javax.swing.JTable(model);set(owner,"jTableMain",grid);set(owner,"jScrollPaneTable",new javax.swing.JScrollPane(grid));org.w3c.dom.Element refer=(org.w3c.dom.Element)table.getElementsByTagName("Refer").item(0);
      if(type.equals("XF100")){Read100 main=(Read100)owner;set(main,"initialMsg","");set(main,"detailFunctionID","NONE");set(main,"primaryTable_",new XF100_PrimaryTable(definition,main));XF100_ReferTable ref=new XF100_ReferTable(refer,main);set(ref,"isToBeExecuted",true);((List)get(main,"referTableList")).add(ref);for(int i=0;i<definition.getElementsByTagName("Column").getLength();i++)((List)get(main,"columnList")).add(new XF100_Column((org.w3c.dom.Element)definition.getElementsByTagName("Column").item(i),main));set(main,"headersRenderer",main.new TableHeadersRenderer(main,false));}
      else{Read110 main=(Read110)owner;set(main,"functionKeyToGoNext","F8");set(main,"primaryTable_",new XF110_PrimaryTable(definition,main));XF110_ReferTable ref=new XF110_ReferTable(refer,main);set(ref,"isToBeExecuted",true);((List)get(main,"referTableList")).add(ref);for(int i=0;i<definition.getElementsByTagName("Column").getLength();i++)((List)get(main,"columnList")).add(new XF110_Column((org.w3c.dom.Element)definition.getElementsByTagName("Column").item(i),main));set(main,"headersRenderer",main.new TableHeadersRenderer(main));}
      ScriptEngine engine=new ScriptEngineManager().getEngineByName("JavaScript");Bindings bindings=engine.createBindings();bindings.put("instance",owner);for(Object column:(List)get(owner,"columnList"))bindings.put((type.equals("XF100")?((XF100_Column)column).getTableAlias()+"_"+((XF100_Column)column).getFieldID():((XF110_Column)column).getTableAlias()+"_"+((XF110_Column)column).getFieldID()),column);set(owner,"scriptBindings",bindings);set(owner,"scriptEngine",engine);List<Object> before=stringRows(auto,"SELECT * FROM READ_ROWS ORDER BY ID");invoke(owner,"selectRowsAndList");List<Object> mainRows=new ArrayList<Object>();for(int i=0;i<model.getRowCount();i++)mainRows.add(new LinkedHashMap<String,Object>(type.equals("XF100")?((XF100_RowNumber)model.getValueAt(i,0)).getColumnMap():((XF110_RowNumber)model.getValueAt(i,0)).getColumnMap()));String mainTrace=String.valueOf(((Map)get(owner,"variantMap")).getOrDefault("TRACE",""));
      List<Object> detailRows=new ArrayList<Object>();String detailTrace="";
      if(type.equals("XF110")&&model.getRowCount()>0){for(int i=0;i<model.getRowCount();i++)((XF110_RowNumber)model.getValueAt(i,0)).setSelected(true);BatchList list=(BatchList)unsafe.allocateInstance(BatchList.class);list.exceptions=new ArrayList<String>();set(list,"session_",session);set(list,"dialog_",owner);set(list,"functionElement_",definition);set(list,"messageList",new ArrayList<String>());set(list,"reply_","");set(list,"batchKeyList",new ArrayList<String>());set(list,"batchWithKeyList",new ArrayList<String>());set(list,"batchReferTableList",new ArrayList<XF110_SubListBatchReferTable>());set(list,"detailReferTableList",new ArrayList<XF110_SubListDetailReferTable>());set(list,"batchFieldList",new ArrayList<XF110_SubListBatchField>());set(list,"detailColumnList",new ArrayList<XF110_SubListDetailColumn>());set(list,"detailReferElementList",table.getElementsByTagName("Refer"));set(list,"detailTable",new XF110_SubListDetailTable(definition,list));XF110_SubListDetailReferTable ref=new XF110_SubListDetailReferTable(refer,list);set(ref,"isToBeExecuted",true);list.getDetailReferTableList().add(ref);for(int i=0;i<definition.getElementsByTagName("Column").getLength();i++)list.getDetailColumnList().add(new XF110_SubListDetailColumn((org.w3c.dom.Element)definition.getElementsByTagName("Column").item(i),list));XF110_SubList.TableHeadersRenderer headers=list.new TableHeadersRenderer();set(list,"headersRenderer",headers);set(list,"cellsEditor",list.new TableCellsEditor(headers));XF110_SubList.TableModelEditableList edit=list.new TableModelEditableList();edit.addColumn("");set(list,"tableModelMain",edit);set(list,"jTableMain",new javax.swing.JTable(edit));ScriptEngine subEngine=new ScriptEngineManager().getEngineByName("JavaScript");Bindings subBindings=subEngine.createBindings();subBindings.put("instance",list);for(XF110_SubListDetailColumn column:list.getDetailColumnList())subBindings.put(column.getTableAlias()+"_"+column.getFieldID(),column);set(list,"scriptEngine",subEngine);set(list,"scriptBindings",subBindings);list.selectDetailRecordsAndSetupTableRows();if(!list.exceptions.isEmpty())throw new IllegalStateException("Sublist fixture error "+list.exceptions);for(int i=0;i<edit.getRowCount();i++)detailRows.add(new LinkedHashMap<String,Object>(((XF110_SubListDetailRowNumber)edit.getValueAt(i,0)).getColumnValueMap()));detailTrace=String.valueOf(((Map)get(owner,"variantMap")).getOrDefault("TRACE",""));}
      manual.rollback();output.add(map("owner",type,"case",scenario,"definitionXml",xmlOf(authored),"mainRows",mainRows,"mainTrace",mainTrace,"detailRows",detailRows,"detailTrace",detailTrace,"rowsBefore",before,"rowsAfter",stringRows(auto,"SELECT * FROM READ_ROWS ORDER BY ID"),"scope","actual main selectRowsAndList with real primary/reference SQL, column constructors/JDBC hydration/row objects, script selector/eval/bindings/Hold; XF110 selected rows additionally run actual sublist fetch/reference sequence and real detail columns. Constructors/login/initial activation/listing call/UI cursor/messages/header presentation initialized or injected; empty filters/no blocking read dialog; active used reference initialized explicitly. No copied event loop/SQL/row-selection answer; no GUI filter predicate/close/mutation/AS/other-owner claim"));
    }return output;
  }

  static List<Object> dynamicApi(Session original,Unsafe unsafe)throws Exception{
    List<Object> output=new ArrayList<Object>();for(String type:Arrays.asList("XF100","XF200"))for(String scenario:Arrays.asList("cache","first-failure","cancel","identity")){
      Object owner=unsafe.allocateInstance(type.equals("XF100")?Read100.class:RecordLoop.class);java.util.HashMap<String,Object> returned=new java.util.HashMap<String,Object>();returned.put("RETURN_CODE",type.equals("XF100")?"00":"21");routingFields(owner,original,"DYNAMIC_API",returned);set(owner,"variantMap",new java.util.HashMap<String,Object>());set(owner,"exceptionStream",System.err);if(type.equals("XF100"))set(owner,"compiledScriptMap",new java.util.HashMap<String,javax.script.CompiledScript>());else set(owner,"panelMode_","EDIT");ScriptEngine engine=new ScriptEngineManager().getEngineByName("JavaScript");Bindings bindings=engine.createBindings();bindings.put("instance",owner);set(owner,"scriptBindings",bindings);set(owner,"scriptEngine",engine);List<String> scripts=new ArrayList<String>();
      if(scenario.equals("cache")){scripts.add("instance.executeScript(\"instance.setVariant('count',(instance.getVariant('count')||0)+1)\");");scripts.add("instance.executeScript(\"instance.setVariant('count',100)\");instance.getReturnMap().put('COUNT',instance.getVariant('count'));");scripts.add("instance.executeScript(\"throw Error('ignored')\");instance.getReturnMap().put('SURVIVED','yes');");if(type.equals("XF200"))scripts.add("instance.executeScript(\"instance.setVariant('count',101)\");instance.getReturnMap().put('COUNT',instance.getVariant('count'));");}
      if(scenario.equals("identity")){scripts.add("var live={count:1};instance.setVariant('live',live);instance.getReturnMap().put('IDENTICAL',instance.getVariant('live')===live);");scripts.add("var saved=instance.getVariant('live');saved.count++;instance.getReturnMap().put('COUNT',instance.getVariant('live').count);instance.getReturnMap().put('IDENTITY',saved===instance.getVariant('live'));");}
      if(scenario.equals("first-failure")){scripts.add("instance.executeScript(\"throw Error('first failed')\");");scripts.add("instance.executeScript(\"instance.getReturnMap().put('RETRIED','yes')\");");}
      if(scenario.equals("cancel")){String inner="instance.getReturnMap().put('CANCEL_ENTERED',true);instance.cancelWithMessage('')",middle="instance.executeScript("+json(inner)+");instance.setVariant('innerAfter',true)",outer="instance.executeScript("+json(middle)+");instance.setVariant('middleAfter',true)";scripts.add("instance.executeScript("+json(outer)+");instance.setVariant('continued',true)");scripts.add("instance.getReturnMap().put('AFTER',JSON.stringify([instance.getVariant('innerAfter'),instance.getVariant('middleAfter'),instance.getVariant('continued')]));instance.executeScript(\"throw Error('ordinary failure')\");instance.getReturnMap().put('RECOVERED',true);");}
      List<Object> steps=new ArrayList<Object>();for(int i=0;i<scripts.size();i++){String error=null;try{if(type.equals("XF100"))((XF100)owner).evalScript("step"+i,scripts.get(i));else ((XF200)owner).evalScript("step"+i,scripts.get(i));}catch(StackOverflowError e){error=e.getClass().getName();}steps.add(map("script",scripts.get(i),"returned",error==null,"error",error,"returnMap",new LinkedHashMap<String,Object>(returned)));if(error!=null)break;}output.add(map("owner",type,"case",scenario,"steps",steps,"returnMap",returned,"scope","actual native executeScript/evalScript Internal Script cache and instance variants, same owner/engine/bindings; actual empty-message cancellation with deepest CANCEL_ENTERED guard, no desktop/message dismissal or GUI-close completion claim. No child/DB claim; markers distinguish original continuation from the measured Web error/unwind boundary"));
    }return output;
  }
  static Map<String,Object> scalarRows(Connection auto,NodeList tables)throws Exception{
    Map<String,Object> rows=new LinkedHashMap<String,Object>();for(int t=0;t<tables.getLength();t++){org.w3c.dom.Element table=(org.w3c.dom.Element)tables.item(t);String order=((org.w3c.dom.Element)table.getElementsByTagName("Key").item(0)).getAttribute("Fields").replace(';',',');rows.put(table.getAttribute("ID"),stringRows(auto,"SELECT * FROM "+table.getAttribute("ID")+" ORDER BY "+order));}return rows;
  }
  static void sessionScalars(Session original,Connection auto,Connection manual,String input,Map<String,Object> output)throws Exception{
    Document doc=element(new String(Files.readAllBytes(Paths.get(input)),StandardCharsets.UTF_8)).getOwnerDocument();set(original,"domDocument",doc);set(original,"tableList",doc.getElementsByTagName("Table"));set(original,"offDateList",new ArrayList<String>());
    String[][] settings={{"variantsTable","VariantsTable"},{"taxTable","TaxTable"},{"exchangeRateAnnualTable","ExchangeRateAnnualTable"},{"exchangeRateMonthlyTable","ExchangeRateMonthlyTable"},{"userVariantsTable","UserVariantsTable"},{"calendarTable","CalendarTable"}};
    NodeList ddl=doc.getElementsByTagName("ProbeDDL"),tables=doc.getElementsByTagName("Table");for(int i=0;i<ddl.getLength();i++)try(Statement sql=auto.createStatement()){sql.execute(((org.w3c.dom.Element)ddl.item(i)).getAttribute("SQL"));}
    boolean formatMember=false;for(java.lang.reflect.Method method:Session.class.getMethods())if(method.getName().equals("formatDate"))formatMember=true;output.put("publicSessionFormatDate",formatMember);output.put("scalarTimeZone",java.util.TimeZone.getDefault().getID());output.put("scalarLocale",java.util.Locale.getDefault().toString());
    ScriptEngine engine=original.getScriptEngineManager().getEngineByName("JavaScript");List<Object> cases=new ArrayList<Object>();NodeList entries=doc.getElementsByTagName("ProbeScalar");
    for(int i=0;i<entries.getLength();i++){
      manual.rollback();org.w3c.dom.Element entry=(org.w3c.dom.Element)entries.item(i);for(int t=0;t<tables.getLength();t++)try(Statement sql=auto.createStatement()){sql.executeUpdate("DELETE FROM "+((org.w3c.dom.Element)tables.item(t)).getAttribute("ID"));}
      NodeList seedList=doc.getElementsByTagName("ProbeSeed");for(int s=0;s<seedList.getLength();s++){org.w3c.dom.Element seed=(org.w3c.dom.Element)seedList.item(s);NodeList rows=seed.getElementsByTagName("Row");for(int r=0;r<rows.getLength();r++){org.w3c.dom.Element row=(org.w3c.dom.Element)rows.item(r);org.w3c.dom.NamedNodeMap attrs=row.getAttributes();StringBuilder names=new StringBuilder(),marks=new StringBuilder();for(int a=0;a<attrs.getLength();a++){if(a>0){names.append(',');marks.append(',');}names.append(attrs.item(a).getNodeName());marks.append('?');}try(java.sql.PreparedStatement sql=auto.prepareStatement("INSERT INTO "+seed.getAttribute("Table")+"("+names+") VALUES("+marks+")")){for(int a=0;a<attrs.getLength();a++)sql.setString(a+1,attrs.item(a).getNodeValue());sql.executeUpdate();}}}
      for(String[] pair:settings){String value=doc.getDocumentElement().getAttribute(pair[1]);NodeList overrides=entry.getElementsByTagName("Setting");for(int s=0;s<overrides.getLength();s++){org.w3c.dom.Element override=(org.w3c.dom.Element)overrides.item(s);if(override.getAttribute("Name").equals(pair[1]))value=override.getAttribute("Value");}set(original,pair[0],value);}
      NodeList changes=entry.getElementsByTagName("Change");for(int c=0;c<changes.getLength();c++)try(Statement sql=auto.createStatement()){sql.executeUpdate(((org.w3c.dom.Element)changes.item(c)).getAttribute("SQL"));}
      String clockBefore=java.time.LocalDate.now().toString();Map<String,Object> before=scalarRows(auto,tables);boolean returned=false;Object value=null;String error=null,rootError=null;String script=entry.getAttribute("Kind").equals("format-api")?entry.getAttribute("Web"):entry.getAttribute("Native");boolean available=!entry.getAttribute("Kind").equals("format-api")||formatMember;
      if(available){javax.script.Bindings bindings=engine.createBindings();bindings.put("session",original);try{value=engine.eval(script,bindings);returned=true;}catch(Throwable failure){error=failure.getClass().getName();Throwable cause=failure;while(cause.getCause()!=null&&cause.getCause()!=cause)cause=cause.getCause();rootError=cause.getClass().getName();}}
      Map<String,Object> publicFormat=null;if(entry.getAttribute("Kind").equals("formatter")){Object formatted=null;String formatError=null;boolean formatReturned=false;if(formatMember){javax.script.Bindings bindings=engine.createBindings();bindings.put("session",original);try{formatted=engine.eval(entry.getAttribute("Web"),bindings);formatReturned=true;}catch(Throwable failure){Throwable cause=failure;while(cause.getCause()!=null&&cause.getCause()!=cause)cause=cause.getCause();formatError=cause.getClass().getName();}}publicFormat=map("available",formatMember,"returned",formatReturned,"value",formatted,"rootError",formatError);}
      String valueClass=value==null?null:value.getClass().getName();Object floatBits=value instanceof Float?Float.floatToIntBits(((Float)value).floatValue()):null;if(value instanceof Float)value=Double.valueOf(((Float)value).doubleValue());
      Map<String,Object> after=scalarRows(auto,tables);if(!json(before).equals(json(after)))throw new IllegalStateException("Getter changed rows "+entry.getAttribute("ID"));
      String clockAfter=java.time.LocalDate.now().toString();if(!clockBefore.equals(clockAfter))throw new IllegalStateException("Scalar capture crossed midnight");
      cases.add(map("clockDayBefore",clockBefore,"clockDayAfter",clockAfter,"publicFormat",publicFormat,"valueClass",valueClass,"floatBits",floatBits,"case",entry.getAttribute("ID"),"group",entry.getAttribute("Group"),"kind",entry.getAttribute("Kind"),"webExpression",entry.getAttribute("Web"),"nativeExpression",script,"note",entry.getAttribute("Note"),"available",available,"returned",returned,"value",value,"error",error,"rootError",rootError,"rowsBefore",before,"rowsAfter",after));
    }
    output.put("scalarApiCases",cases);output.put("scalarScope","Actual Session public calls via original Nashorn with session binding; actual shared XFUtility formatter for fixed valid dates. Explicit input DDL stores numeric/date lookup values as text (same read representation as SQLite) to admit corrupted-value reader boundaries; not native NUMERIC/DATE DDL or write-admission compatibility. Empty offDateList is initialized, matching missing/empty calendar constructor state; no GUI/login runs. Distribution reflected public Session.formatDate is called; missing pinned1.3.34 member is explicit non-comparison. Actual shared formatter and actual distribution convenience API outcomes are both retained; no fabricated pinned overload.");
  }
  static void apiCore(Session original,Unsafe unsafe,Connection auto,Connection manual,String input,Map<String,Object> output)throws Exception{
    Document doc=element(new String(Files.readAllBytes(Paths.get(input)),StandardCharsets.UTF_8)).getOwnerDocument();set(original,"domDocument",doc);set(original,"tableList",doc.getElementsByTagName("Table"));set(original,"offDateList",new ArrayList<String>());
    String[][] settings={{"variantsTable","VariantsTable"},{"numberingTable","NumberingTable"},{"taxTable","TaxTable"},{"exchangeRateAnnualTable","ExchangeRateAnnualTable"},{"exchangeRateMonthlyTable","ExchangeRateMonthlyTable"},{"userVariantsTable","UserVariantsTable"}};for(String[] pair:settings)set(original,pair[0],doc.getDocumentElement().getAttribute(pair[1]));
    NodeList tables=doc.getElementsByTagName("Table");for(int t=0;t<tables.getLength();t++){org.w3c.dom.Element table=(org.w3c.dom.Element)tables.item(t);StringBuilder ddl=new StringBuilder("CREATE TABLE "+table.getAttribute("ID")+"(");NodeList fields=table.getElementsByTagName("Field");boolean counter=false;for(int f=0;f<fields.getLength();f++){org.w3c.dom.Element field=(org.w3c.dom.Element)fields.item(f);if(f>0)ddl.append(',');String type=field.getAttribute("Type"),size=field.getAttribute("Size"),scale=field.getAttribute("Decimal");if(type.equals("NUMERIC")||type.equals("DECIMAL"))type="DECIMAL("+Math.min(Integer.parseInt(size),31)+","+scale+")";else if(type.equals("CHAR")||type.equals("VARCHAR"))type+="("+size+")";ddl.append(field.getAttribute("ID")+" "+type);if(field.getAttribute("ID").equals("UPDCOUNTER"))counter=true;}if(!counter&&!table.getAttribute("UpdateCounter").equals("*NONE"))ddl.append(",UPDCOUNTER INT DEFAULT 0");NodeList keys=table.getElementsByTagName("Key");for(int k=0;k<keys.getLength();k++){org.w3c.dom.Element key=(org.w3c.dom.Element)keys.item(k);if(key.getAttribute("Type").equals("PK"))ddl.append(",PRIMARY KEY("+key.getAttribute("Fields").replace(';',',')+")");}ddl.append(')');try(Statement sql=auto.createStatement()){sql.execute(ddl.toString());}}
    org.w3c.dom.Element roles=(org.w3c.dom.Element)doc.getElementsByTagName("ProbeRoles").item(0);String items=roles.getAttribute("Items"),variants=roles.getAttribute("Variants"),numbers=roles.getAttribute("Numbers");List<Object> cases=new ArrayList<Object>();NodeList inputs=doc.getElementsByTagName("ProbeCase");CoreFunction last=null;
    for(int i=0;i<inputs.getLength();i++){manual.rollback();try(Statement sql=auto.createStatement()){for(int t=0;t<tables.getLength();t++)sql.execute("DELETE FROM "+((org.w3c.dom.Element)tables.item(t)).getAttribute("ID"));}NodeList seeds=doc.getElementsByTagName("ProbeSeed");for(int s=0;s<seeds.getLength();s++){org.w3c.dom.Element seed=(org.w3c.dom.Element)seeds.item(s);NodeList rs=seed.getElementsByTagName("Row");for(int r=0;r<rs.getLength();r++){org.w3c.dom.Element row=(org.w3c.dom.Element)rs.item(r);org.w3c.dom.NamedNodeMap attrs=row.getAttributes();List<String> columns=new ArrayList<String>(),slots=new ArrayList<String>();for(int a=0;a<attrs.getLength();a++){columns.add(attrs.item(a).getNodeName());slots.add("?");}try(java.sql.PreparedStatement sql=auto.prepareStatement("INSERT INTO "+seed.getAttribute("Table")+"("+String.join(",",columns)+") VALUES("+String.join(",",slots)+")")){for(int a=0;a<attrs.getLength();a++)sql.setString(a+1,attrs.item(a).getNodeValue());sql.executeUpdate();}}}
      CoreSession session=(CoreSession)unsafe.allocateInstance(CoreSession.class);copySession(original,session);session.closed=new ArrayList<Object>();set(session,"attributeMap",new java.util.HashMap<String,String>());CoreFunction function=(CoreFunction)unsafe.allocateInstance(CoreFunction.class);last=function;set(function,"session_",session);set(function,"processLog",new StringBuffer());set(function,"returnMap_",new java.util.HashMap<String,Object>());set(function,"variantMap",new java.util.HashMap<String,Object>());org.w3c.dom.Element entry=(org.w3c.dom.Element)inputs.item(i),definition=element("<Function ID='CORE_API_RUN' Type='XF000'/>");definition.setAttribute("Script",entry.getAttribute("Script"));set(function,"functionElement_",definition);java.util.HashMap<String,Object> returned=function.execute(new java.util.HashMap<String,Object>());List<Object> inside=stringRows(manual,"SELECT * FROM "+items+" ORDER BY ID");manual.rollback();List<Object> durable=stringRows(auto,"SELECT * FROM "+items+" ORDER BY ID");if(!returned.containsKey("Projection")||!returned.get("RETURN_CODE").equals(entry.getAttribute("ID").equals("failure")||entry.getAttribute("ID").equals("cancel")?"99":"00")||durable.size()!=(entry.getAttribute("ID").equals("normal")?2:0))throw new IllegalStateException("Core API body not reached "+entry.getAttribute("ID")+" "+returned+" "+get(function,"exceptionLog")+" "+session.closed);
      cases.add(map("case",entry.getAttribute("ID"),"script",entry.getAttribute("Script"),"returnMap",returned,"inside",inside,"durable",durable,"variants",stringRows(auto,"SELECT * FROM "+variants+" ORDER BY IDVARIANT"),"numbers",stringRows(auto,"SELECT * FROM "+numbers+" ORDER BY IDNUMBER"),"attributes",new LinkedHashMap<String,String>((Map<String,String>)get(session,"attributeMap")),"scope","actual original core selector Operator execute/next/reset, Evaluator CHECK/insert/read/value/old/changed/warning/clear/update, instance variant, Session rates/tax/code/leap-day/independent numbering and native XF000 normal/failure/empty-message cancel/explicit rollback. Same authored input XML/rule/program prefix; physical numeric DDL precision bounded to Derby31 for these exact small lookup seeds (metadata32 retained; no full 32-digit storage claim), explicit var session=instance.getSession binding bridge, native headless cancellation substitutes dismissal-only presentation for Web waiting child form, not GUI admission. DB rows/counters/attributes separately captured; no Web journal/token equality"));
    }output.put("coreApiCases",cases);
    try(Statement sql=auto.createStatement()){sql.execute("INSERT INTO "+items+"(ID,LABEL,QUANTITY) VALUES('A','first',1),('B','second',2)");}XFTableEvaluator retained=new XFTableEvaluator(last,items);retained.addKeyValue("ID","A");retained.clear();retained.addKeyValue("ID","B");output.put("clear",map("sqlAfterClear",retained.getSQLToSelect(),"selected",retained.select(),"scope","actual Evaluator clear retains both predicates; physical SQL spelling is not cross-engine equality"));manual.rollback();
  }

  static class RecordCallSession extends CloseSession {
    Unsafe unsafe;org.w3c.dom.Element child;List<Object> calls;
    RecordCallSession(){super();}
    public java.util.HashMap<String,Object> executeFunction(String id,java.util.HashMap<String,Object> parameters)throws Exception{
      if(!id.equals(child.getAttribute("ID")))throw new IllegalStateException("Unexpected native CALL target "+id);
      Map<String,Object> call=map("id",id,"parameters",new LinkedHashMap<String,Object>(parameters));calls.add(call);
      CoreFunction function=(CoreFunction)unsafe.allocateInstance(CoreFunction.class);set(function,"session_",this);set(function,"processLog",new StringBuffer());set(function,"returnMap_",new java.util.HashMap<String,Object>());set(function,"variantMap",new java.util.HashMap<String,Object>());set(function,"functionElement_",child);
      java.util.HashMap<String,Object> actual=function.execute(parameters);call.put("returned",new LinkedHashMap<String,Object>(actual));return actual;
    }
  }
  static String retainedTrace(String label){return batchTrace(label)+"RECORD_ROWS_TRACE.setValue(String(instance.getReturnMap().get('TRACE')));";}
  static List<Object> recordCalls(Session session,Unsafe unsafe,Connection auto,Connection manual)throws Exception{
    try(Statement sql=auto.createStatement()){sql.execute("CREATE TABLE RECORD_LOOKUP(ID INT PRIMARY KEY,LABEL VARCHAR(20))");sql.execute("INSERT INTO RECORD_LOOKUP VALUES(1,'reference'),(2,'second reference')");sql.execute("CREATE TABLE RECORD_ROWS(ID INT PRIMARY KEY,LOOK_ID INT,LABEL VARCHAR(20))");}
    List<Object> output=new ArrayList<Object>();for(String scenario:Arrays.asList("call20","call20-reference","call10-reference","call00-reference")){
      manual.rollback();try(Statement sql=auto.createStatement()){sql.execute("DELETE FROM RECORD_ROWS");sql.execute("INSERT INTO RECORD_ROWS VALUES(1,1,'initial'),(2,99,'missing')");}
      String xml="<System ID='RecordCalls' Name='Record calls'><Table ID='RECORD_LOOKUP' Name='Lookup' UpdateCounter='*NONE'>"+field("ID","INTEGER",8,0)+field("LABEL","VARCHAR",20,1)+"<Key Type='PK' Fields='ID'/></Table><Table ID='RECORD_ROWS' Name='Records' UpdateCounter='*NONE'>"+field("ID","INTEGER",8,0)+field("LOOK_ID","INTEGER",8,1)+field("LABEL","VARCHAR",20,2)+field("TRACE","VARCHAR",4000,3).replace("Nullable='F'","Nullable='T' TypeOptions='VIRTUAL'")+field("STATE","VARCHAR",100,4).replace("Nullable='F'","Nullable='T' TypeOptions='VIRTUAL'")+"<Key Type='PK' Fields='ID'/><Refer ToTable='RECORD_LOOKUP' TableAlias='LOOK' Fields='LABEL' WithKeyFields='RECORD_ROWS.LOOK_ID' ToKeyFields='ID' Optional='T' Order='0'/></Table></System>";
      Document authored=element(xml).getOwnerDocument();org.w3c.dom.Element table=(org.w3c.dom.Element)authored.getElementsByTagName("Table").item(1);
      batchScript(authored,table,"before-read","BR","",retainedTrace("BR")+"var n=Number(instance.getVariant('visits')||0)+1;instance.setVariant('visits',n);if(!instance.getVariant('field'))instance.setVariant('field',RECORD_ROWS_LABEL);");
      for(String event:Arrays.asList("AR","BU"))for(String phase:Arrays.asList("BR()","BR(LOOK)","AR(LOOK)","AR()"))batchScript(authored,table,event+phase,event,phase,retainedTrace(event+"/"+phase)+(phase.equals("AR()")?"instance.getReturnMap().put('REFERENCE',String(LOOK_LABEL.value));RECORD_ROWS_STATE.setValue(String(instance.getVariant('visits'))+'|'+String(instance.getVariant('field')===RECORD_ROWS_LABEL)+'|'+String(RECORD_ROWS_LABEL.oldValue));":""));
      org.w3c.dom.Element definition=authored.createElement("Function");definition.setAttribute("ID","RECORD_EDIT");definition.setAttribute("Name","Record edit");definition.setAttribute("Type","XF200");definition.setAttribute("PrimaryTable","RECORD_ROWS");authored.getDocumentElement().appendChild(definition);
      for(String source:Arrays.asList("RECORD_ROWS.ID","RECORD_ROWS.LOOK_ID","RECORD_ROWS.LABEL","LOOK.LABEL","RECORD_ROWS.TRACE","RECORD_ROWS.STATE")){org.w3c.dom.Element f=authored.createElement("Field");f.setAttribute("DataSource",source);f.setAttribute("Order",String.valueOf(definition.getElementsByTagName("Field").getLength()));definition.appendChild(f);}
      org.w3c.dom.Element button=authored.createElement("Button");button.setAttribute("Action","CALL(RECORD_CHANGE)");button.setAttribute("Caption","Change and return");button.setAttribute("Number","3");button.setAttribute("Position","1");definition.appendChild(button);
      String code=scenario.startsWith("call10")?"10":scenario.startsWith("call00")?"00":"20";int lookup=scenario.equals("call20")?1:2;
      String childScript="instance.createTableOperator(\"UPDATE RECORD_ROWS SET LABEL='reloaded',LOOK_ID="+lookup+" WHERE ID=1\").execute();instance.commit();instance.getReturnMap().put('RETURN_CODE','"+code+"');";
      org.w3c.dom.Element child=authored.createElement("Function");child.setAttribute("ID","RECORD_CHANGE");child.setAttribute("Name","Change retained record");child.setAttribute("Type","XF000");child.setAttribute("Script",childScript);authored.getDocumentElement().appendChild(child);
      Document system=(Document)get(session,"domDocument");java.util.List<org.w3c.dom.Node> stale=new ArrayList<org.w3c.dom.Node>();for(int i=0;i<system.getElementsByTagName("Table").getLength();i++){org.w3c.dom.Element e=(org.w3c.dom.Element)system.getElementsByTagName("Table").item(i);if(e.getAttribute("ID").equals("RECORD_ROWS")||e.getAttribute("ID").equals("RECORD_LOOKUP"))stale.add(e);}for(org.w3c.dom.Node e:stale)e.getParentNode().removeChild(e);for(int i=0;i<authored.getElementsByTagName("Table").getLength();i++)system.getDocumentElement().appendChild(system.importNode(authored.getElementsByTagName("Table").item(i),true));set(session,"tableList",system.getElementsByTagName("Table"));
      RecordCallSession log=(RecordCallSession)unsafe.allocateInstance(RecordCallSession.class);copySession(session,log);log.closed=new ArrayList<Object>();log.unsafe=unsafe;log.child=child;log.calls=new ArrayList<Object>();RecordLoop owner=(RecordLoop)unsafe.allocateInstance(RecordLoop.class);java.util.HashMap<String,Object> returned=new java.util.HashMap<String,Object>();returned.put("RETURN_CODE","21");routingFields(owner,log,"RECORD_EDIT",returned);set(owner,"functionElement_",definition);set(owner,"panelMode_","EDIT");set(owner,"messageList",new ArrayList<String>());set(owner,"variantMap",new java.util.HashMap<String,Object>());set(owner,"columnOldValueMap",new java.util.HashMap<String,Object>());set(owner,"columnValueMap",new java.util.HashMap<String,Object>());set(owner,"fieldList",new ArrayList<XF200_Field>());set(owner,"operatorList",new ArrayList<XFTableOperator>());set(owner,"exceptionStream",System.err);set(owner,"functionAfterInsert","");
      java.util.HashMap<String,Object> parameters=new java.util.HashMap<String,Object>();parameters.put("ID",1);parameters.put("INSTANCE_MODE","EDIT");set(owner,"parmMap_",parameters);set(owner,"primaryTable_",new XF200_PrimaryTable(definition,owner));org.w3c.dom.Element ref=(org.w3c.dom.Element)table.getElementsByTagName("Refer").item(0);XF200_ReferTable refer=new XF200_ReferTable(ref,owner);set(refer,"isToBeExecuted",true);set(owner,"referTableList",new ArrayList<XF200_ReferTable>(Arrays.asList(refer)));
      ArrayList<XF200_Field> fields=(ArrayList<XF200_Field>)get(owner,"fieldList");for(int i=0;i<definition.getElementsByTagName("Field").getLength();i++)fields.add(new XF200_Field((org.w3c.dom.Element)definition.getElementsByTagName("Field").item(i),owner,0));ScriptEngine engine=new ScriptEngineManager().getEngineByName("JavaScript");Bindings bindings=engine.createBindings();bindings.put("instance",owner);for(XF200_Field f:fields)bindings.put(f.getTableAlias()+"_"+f.getFieldID(),f);set(owner,"scriptEngine",engine);set(owner,"scriptBindings",bindings);
      javax.swing.JButton[] buttons=new javax.swing.JButton[7];for(int i=0;i<buttons.length;i++)buttons[i]=new javax.swing.JButton();set(owner,"jButtonArray",buttons);set(owner,"jButtonNumberArray",new String[7]);
      owner.fetchTableRecord();owner.checkFieldValueErrors("BU");Map<String,Object> initial=new LinkedHashMap<String,Object>(),initialOld=new LinkedHashMap<String,Object>();List<Integer> fieldIds=new ArrayList<Integer>();for(XF200_Field f:fields){initial.put(f.getDataSourceName(),f.getInternalValue());initialOld.put(f.getDataSourceName(),f.getOldValue());fieldIds.add(System.identityHashCode(f));}List<Map<String,Object>> before=rows(auto,"SELECT * FROM RECORD_ROWS ORDER BY ID");
      owner.doButtonActionCall("CALL(RECORD_CHANGE)");
      Map<String,Object> values=new LinkedHashMap<String,Object>(),oldValues=new LinkedHashMap<String,Object>();List<Integer> afterFieldIds=new ArrayList<Integer>();for(XF200_Field f:fields){values.put(f.getDataSourceName(),f.getInternalValue());oldValues.put(f.getDataSourceName(),f.getOldValue());afterFieldIds.add(System.identityHashCode(f));}boolean sameFrame=bindings==get(owner,"scriptBindings")&&engine==get(owner,"scriptEngine")&&fieldIds.equals(afterFieldIds);List<Map<String,Object>> inside=rows(manual,"SELECT * FROM RECORD_ROWS ORDER BY ID");manual.rollback();List<Map<String,Object>> durable=rows(auto,"SELECT * FROM RECORD_ROWS ORDER BY ID");
      if(!sameFrame||log.calls.size()!=1||!returned.get("RETURN_CODE").equals(code)||!values.get("RECORD_ROWS.LABEL").equals(code.equals("00")?"initial":"reloaded")||!durable.get(0).get("LABEL").equals("reloaded")||!String.valueOf(owner.getVariant("visits")).equals(code.equals("00")?"1.0":"2.0")&&!String.valueOf(owner.getVariant("visits")).equals(code.equals("00")?"1":"2"))throw new IllegalStateException("Retained CALL fixture missed path "+scenario+" "+returned+" "+values+" "+log.calls);
      output.add(map("case",scenario,"definitionXml",xmlOf(authored),"childScript",childScript,"childCode",code,"parameters",parameters,"initialFields",initial,"initialOldValues",initialOld,"fields",values,"oldValues",oldValues,"sameOwnerEngineBindingsAndFields",sameFrame,"before",before,"inside",inside,"durable",durable,"returnMap",returned,"calls",log.calls,"scope","actual XF200.doButtonActionCall1819-1857, native real XF000 child execute/update/explicit commit/return through injected Session dispatch, actual conditional fetchTableRecord and references on SAME owner/engine/bindings/field objects. Initial EDIT fetch and entry-BU explicitly initialize the admitted owner. No extra entry-BU is manually added after CALL. Constructor/login/UI title/cursor/messages and Session menu dispatch admission injected; no field/SQL/selector/reread answer override. Native object identity only within run, not cross-platform hash equality"));
    }return output;
  }

  static class RecordLoop extends Close200 {
    RecordLoop(){super();}
    public void setTitle(String value){}
    void setMessagesOnPanel(){}
    public void cancelWithException(Exception error){throw new IllegalStateException("Native record fixture rejected",error);}
    public void cancelWithScriptException(ScriptException error,String script){throw new IllegalStateException("Native record script rejected: "+script,error);}
  }
  static List<Object> recordLoops(Session session,Unsafe unsafe,Connection auto,Connection manual) throws Exception {
    try(Statement sql=auto.createStatement()){sql.execute("CREATE TABLE RECORD_LOOKUP(ID INT PRIMARY KEY,LABEL VARCHAR(20))");sql.execute("INSERT INTO RECORD_LOOKUP VALUES(1,'reference')");sql.execute("CREATE TABLE RECORD_ROWS(ID INT PRIMARY KEY,LOOK_ID INT,LABEL VARCHAR(20))");}
    String xml="<System ID='RecordLoops' Name='Record loops'><Table ID='RECORD_LOOKUP' Name='Lookup' UpdateCounter='*NONE'>"+field("ID","INTEGER",8,0)+field("LABEL","VARCHAR",20,1)+"<Key Type='PK' Fields='ID'/></Table><Table ID='RECORD_ROWS' Name='Records' UpdateCounter='*NONE'>"+field("ID","INTEGER",8,0)+field("LOOK_ID","INTEGER",8,1)+field("LABEL","VARCHAR",20,2)+"<Key Type='PK' Fields='ID'/><Refer ToTable='RECORD_LOOKUP' TableAlias='LOOK' Fields='LABEL' WithKeyFields='RECORD_ROWS.LOOK_ID' ToKeyFields='ID' Optional='T' Order='0'/></Table></System>";
    Document authored=DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(new ByteArrayInputStream(xml.getBytes(StandardCharsets.UTF_8)));org.w3c.dom.Element table=(org.w3c.dom.Element)authored.getElementsByTagName("Table").item(1);
    batchScript(authored,table,"before-read","BR","",batchTrace("BR"));
    for(String event:Arrays.asList("AR","BU"))for(String phase:Arrays.asList("BR()","BR(LOOK)","AR(LOOK)","AR()"))batchScript(authored,table,event+phase,event,phase,batchTrace(event+"/"+phase)+(phase.equals("AR()")?"instance.getReturnMap().put('REFERENCE',String(LOOK_LABEL.value));":""));
    batchScript(authored,table,"after-update","AU","",batchTrace("AU"));
    org.w3c.dom.Element definition=authored.createElement("Function");definition.setAttribute("ID","RECORD_EDIT");definition.setAttribute("Name","Record edit");definition.setAttribute("Type","XF200");definition.setAttribute("PrimaryTable","RECORD_ROWS");authored.getDocumentElement().appendChild(definition);
    for(String source:Arrays.asList("RECORD_ROWS.ID","RECORD_ROWS.LOOK_ID","RECORD_ROWS.LABEL","LOOK.LABEL")){org.w3c.dom.Element f=authored.createElement("Field");f.setAttribute("DataSource",source);f.setAttribute("Order",String.valueOf(definition.getElementsByTagName("Field").getLength()));definition.appendChild(f);}
    Document system=(Document)get(session,"domDocument");for(int i=0;i<authored.getDocumentElement().getChildNodes().getLength();i++)system.getDocumentElement().appendChild(system.importNode(authored.getDocumentElement().getChildNodes().item(i),true));set(session,"tableList",system.getElementsByTagName("Table"));
    List<Object> result=new ArrayList<Object>();
    for(String scenario:Arrays.asList("read-hit","read-miss","reread","check","update")){
      manual.rollback();try(Statement sql=auto.createStatement()){sql.execute("DELETE FROM RECORD_ROWS");sql.execute("INSERT INTO RECORD_ROWS VALUES(1,1,'initial'),(2,99,'missing')");}
      CloseSession log=(CloseSession)unsafe.allocateInstance(CloseSession.class);copySession(session,log);log.closed=new ArrayList<Object>();RecordLoop owner=(RecordLoop)unsafe.allocateInstance(RecordLoop.class);java.util.HashMap<String,Object> returned=new java.util.HashMap<String,Object>();returned.put("RETURN_CODE","21");routingFields(owner,log,"RECORD_EDIT",returned);set(owner,"functionElement_",definition);set(owner,"panelMode_","EDIT");set(owner,"messageList",new ArrayList<String>());set(owner,"columnOldValueMap",new java.util.HashMap<String,Object>());set(owner,"columnValueMap",new java.util.HashMap<String,Object>());set(owner,"fieldList",new ArrayList<XF200_Field>());set(owner,"operatorList",new ArrayList<XFTableOperator>());set(owner,"exceptionStream",System.err);set(owner,"functionAfterInsert","");
      java.util.HashMap<String,Object> parameters=new java.util.HashMap<String,Object>();parameters.put("ID",scenario.equals("read-miss")?2:1);set(owner,"parmMap_",parameters);set(owner,"primaryTable_",new XF200_PrimaryTable(definition,owner));org.w3c.dom.Element ref=(org.w3c.dom.Element)table.getElementsByTagName("Refer").item(0);XF200_ReferTable refer=new XF200_ReferTable(ref,owner);set(refer,"isToBeExecuted",Boolean.TRUE);set(owner,"referTableList",new ArrayList<XF200_ReferTable>(Arrays.asList(refer)));
      ArrayList<XF200_Field> fields=(ArrayList<XF200_Field>)get(owner,"fieldList");for(int i=0;i<definition.getElementsByTagName("Field").getLength();i++)fields.add(new XF200_Field((org.w3c.dom.Element)definition.getElementsByTagName("Field").item(i),owner,0));ScriptEngine engine=new ScriptEngineManager().getEngineByName("JavaScript");Bindings bindings=engine.createBindings();bindings.put("instance",owner);for(XF200_Field f:fields)bindings.put(f.getTableAlias()+"_"+f.getFieldID(),f);set(owner,"scriptEngine",engine);set(owner,"scriptBindings",bindings);
      javax.swing.JButton[] buttons=new javax.swing.JButton[7];for(int i=0;i<buttons.length;i++)buttons[i]=new javax.swing.JButton();set(owner,"jButtonArray",buttons);set(owner,"jButtonNumberArray",new String[7]);
      owner.fetchTableRecord();owner.checkFieldValueErrors("BU");Map<String,Object> initial=new LinkedHashMap<String,Object>();for(XF200_Field f:fields)initial.put(f.getDataSourceName(),f.getInternalValue());
      if(scenario.equals("reread")){try(Statement sql=auto.createStatement()){sql.execute("UPDATE RECORD_ROWS SET LABEL='reloaded' WHERE ID=1");}owner.fetchTableRecord();owner.checkFieldValueErrors("BU");}
      if(scenario.equals("check")||scenario.equals("update")){for(XF200_Field f:fields)if(f.getDataSourceName().equals("RECORD_ROWS.LABEL"))f.setValue("saved");set(owner,"isCheckOnly",scenario.equals("check"));owner.doButtonActionUpdate();}
      Map<String,Object> values=new LinkedHashMap<String,Object>();for(XF200_Field f:fields)values.put(f.getDataSourceName(),f.getInternalValue());List<Map<String,Object>> inside=rows(manual,"SELECT * FROM RECORD_ROWS ORDER BY ID");manual.rollback();List<Map<String,Object>> durable=rows(auto,"SELECT * FROM RECORD_ROWS ORDER BY ID");
      if(!scenario.equals("read-miss")&&!values.get("LOOK.LABEL").equals("reference"))throw new IllegalStateException("Reference field not hydrated");if(scenario.equals("update")&&!durable.get(0).get("LABEL").equals("saved"))throw new IllegalStateException("Native record update not durable");
      result.add(map("case",scenario,"definitionXml",xmlOf(authored),"parameters",parameters,"initialFields",initial,"fields",values,"returnMap",returned,"inside",inside,"durable",durable,"messages",get(owner,"messageList"),"closed",log.closed,"scope","actual XF200 field constructors/bindings, generated primary/reference SQL, read/re-read/entry-BU/check/key validation/update/AU/close. Constructors/login/initial parameters/UI title/visibility/message presentation injected; no copied SQL/key-check answer; no missing-primary/modal/delete/full execute claim"));
    }
    return result;
  }

  static class BatchSession extends CloseSession {
    Unsafe unsafe; org.w3c.dom.Element child; String scenario; List<Object> calls;boolean actualHandlers;OwnerOutcomesProbe.NativeEntry batchEntry;
    BatchSession(){super();}
    public String getFunctionName(String id){return batchEntry!=null?id:super.getFunctionName(id);}
    public java.util.HashMap<String,Object> executeFunction(String id,java.util.HashMap<String,Object> parameters) throws Exception {
      if(id.equals("BATCH_EXEC")&&batchEntry!=null)return batchEntry.enter(parameters);
      calls.add(map("id",id,"parameters",new LinkedHashMap<String,Object>(parameters)));
      if(scenario.equals("dispatch-error")&&calls.size()==2)throw new java.io.IOException("dedicated successor dispatch failure");
      XF000 function=(XF000)unsafe.allocateInstance(actualHandlers?OwnerOutcomesProbe.Function.class:CoreFunction.class);
      set(function,"session_",this);set(function,"processLog",new StringBuffer());set(function,"returnMap_",new java.util.HashMap<String,Object>());set(function,"variantMap",new java.util.HashMap<String,Object>());set(function,"functionElement_",child);
      java.util.HashMap<String,Object> actual=function.execute(parameters);((Map<String,Object>)calls.get(calls.size()-1)).put("returned",new LinkedHashMap<String,Object>(actual));return actual;
    }
  }
  static class BatchList extends XF110_SubList {
    List<String> exceptions;
    BatchList(){super(null);}
    public void setCursor(java.awt.Cursor cursor){}
    public void setVisible(boolean visible){}
    public boolean isVisible(){return false;}
    public void cancelWithException(Exception error){exceptions.add(error.getClass().getName());rollback();setErrorAndCloseFunction();}
    public void cancelWithScriptException(ScriptException error,String script){exceptions.add("ScriptException:"+script);rollback();setErrorAndCloseFunction();}
  }
  static org.w3c.dom.Element batchScript(Document doc,org.w3c.dom.Element parent,String name,String event,String phase,String script){
    org.w3c.dom.Element e=doc.createElement("Script");e.setAttribute("Name",name);e.setAttribute("EventP",event);e.setAttribute("EventR",phase);e.setAttribute("Order",String.valueOf(parent.getElementsByTagName("Script").getLength()));e.setAttribute("Text",script);parent.appendChild(e);return e;
  }
  static String batchTrace(String label){return "instance.getReturnMap().put('TRACE',(instance.getReturnMap().get('TRACE')||'')+'"+label+";');";}
  static String xmlOf(org.w3c.dom.Node node) throws Exception {
    javax.xml.transform.Transformer transform=javax.xml.transform.TransformerFactory.newInstance().newTransformer();transform.setOutputProperty(javax.xml.transform.OutputKeys.OMIT_XML_DECLARATION,"yes");java.io.StringWriter text=new java.io.StringWriter();transform.transform(new javax.xml.transform.dom.DOMSource(node),new javax.xml.transform.stream.StreamResult(text));return text.toString();
  }
  static class NativeBatchList extends XF110_SubList {NativeBatchList(){super(null);}public void setCursor(java.awt.Cursor cursor){}public void setVisible(boolean value){}public boolean isVisible(){return false;}}
  static List<Object> batchWrites(Session session,Unsafe unsafe,Connection auto,Connection manual) throws Exception {return batchWrites(session,unsafe,auto,manual,false);}
  static List<Object> batchWrites(Session session,Unsafe unsafe,Connection auto,Connection manual,boolean actualHandlers) throws Exception {return batchWrites(session,unsafe,auto,manual,actualHandlers,false);}
  static List<Object> batchWrites(Session session,Unsafe unsafe,Connection auto,Connection manual,boolean actualHandlers,boolean endings) throws Exception {
    try(Statement sql=auto.createStatement()){
      sql.execute("CREATE TABLE BATCH_HEADERS(TAG VARCHAR(4) PRIMARY KEY,TOTAL DECIMAL(12,2))");sql.execute("CREATE TABLE BATCH_ROWS(ID INT PRIMARY KEY,TAG VARCHAR(4),AMOUNT DECIMAL(12,3),HEADER_TAG VARCHAR(4))");sql.execute("CREATE TABLE BATCH_AUDIT(TAG VARCHAR(4) PRIMARY KEY)");sql.execute("CREATE TABLE BATCH_PENDING(ID INT PRIMARY KEY)");
    }
    String tables="<System ID='NativeBatch' Name='Native batch'><Table ID='BATCH_HEADERS' Name='Headers' UpdateCounter='*NONE'>"+field("TAG","VARCHAR",4,0)+field("TOTAL","DECIMAL",12,1).replace("Decimal='0'","Decimal='2'").replace("Nullable='F'","Nullable='T'")+"<Key Type='PK' Fields='TAG'/></Table>"+
      "<Table ID='BATCH_ROWS' Name='Rows' UpdateCounter='*NONE'>"+field("ID","INTEGER",8,0)+field("TAG","VARCHAR",4,1)+field("AMOUNT","DECIMAL",12,2).replace("Decimal='0'","Decimal='3'").replace("Nullable='F'","Nullable='T'")+field("HEADER_TAG","VARCHAR",4,3).replace("Nullable='F'","Nullable='T'")+"<Key Type='PK' Fields='ID'/><Refer ToTable='BATCH_HEADERS' TableAlias='batch' WithKeyFields='BATCH_ROWS.HEADER_TAG' ToKeyFields='TAG' Fields='TOTAL' Optional='T' Order='0'/></Table>"+
      "<Table ID='BATCH_AUDIT' Name='Audit' UpdateCounter='*NONE'>"+field("TAG","VARCHAR",4,0)+"<Key Type='PK' Fields='TAG'/></Table><Table ID='BATCH_PENDING' Name='Caller pending' UpdateCounter='*NONE'>"+field("ID","INTEGER",8,0)+"<Key Type='PK' Fields='ID'/></Table></System>";
    Document authored=DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(new ByteArrayInputStream(tables.getBytes(StandardCharsets.UTF_8)));org.w3c.dom.Element header=(org.w3c.dom.Element)authored.getElementsByTagName("Table").item(0),detail=(org.w3c.dom.Element)authored.getElementsByTagName("Table").item(1);
    batchScript(authored,header,"before-create","BC","BR()",batchTrace("BC/BR")+"BATCH_HEADERS_TOTAL.value=0;");batchScript(authored,header,"after-reference","BC","AR()",batchTrace("BC/AR"));
    batchScript(authored,detail,"before-update","BU","BR()",batchTrace("BU/BR"));batchScript(authored,detail,"after-reference","BU","AR()",batchTrace("BU/AR"));batchScript(authored,detail,"after-update","AU","",batchTrace("AU"));
    String sum="var op=instance.createTableOperator('Select','BATCH_ROWS');op.addKeyValue('HEADER_TAG',BATCH_HEADERS_TAG.value);var total=0;while(op.next())total+=Number(op.getValueOf('AMOUNT'));var update=instance.createTableOperator('Update','BATCH_HEADERS');update.addKeyValue('TAG',BATCH_HEADERS_TAG.value);update.setValueOf('TOTAL',Math.round(total*100)/100);update.execute();";
    batchScript(authored,header,"after-create","AC","",batchTrace("AC")+sum);
    org.w3c.dom.Element definition=authored.createElement("Function");authored.getDocumentElement().appendChild(definition);definition.setAttribute("ID","BATCH_EXEC");definition.setAttribute("Name","Native batch");definition.setAttribute("Type","XF110");definition.setAttribute("PrimaryTable","BATCH_ROWS");definition.setAttribute("BatchTable","BATCH_HEADERS");definition.setAttribute("BatchKeyFields","TAG");definition.setAttribute("BatchWithKeyFields","BATCH_ROWS.TAG");definition.setAttribute("BatchRecordFunction","BATCH_FOLLOW");definition.setAttribute("OrderBy","BATCH_ROWS.ID");
    for(String id:Arrays.asList("ID","TAG","AMOUNT","HEADER_TAG")){org.w3c.dom.Element c=authored.createElement("Column");c.setAttribute("DataSource","BATCH_ROWS."+id);c.setAttribute("Order",String.valueOf(definition.getElementsByTagName("Column").getLength()));definition.appendChild(c);}
    for(String id:Arrays.asList("TOTAL")){org.w3c.dom.Element f=authored.createElement("BatchField");f.setAttribute("DataSource","BATCH_HEADERS."+id);f.setAttribute("Order",String.valueOf(definition.getElementsByTagName("BatchField").getLength()));if(id.equals("TAG"))f.setAttribute("FieldOptions","HIDDEN");definition.appendChild(f);}
    org.w3c.dom.Element child=authored.createElement("Function");child.setAttribute("ID","BATCH_FOLLOW");child.setAttribute("Type","XF000");child.setAttribute("Name","Successor");authored.getDocumentElement().appendChild(child);
    Document system=(Document)get(session,"domDocument");for(int i=0;i<authored.getDocumentElement().getChildNodes().getLength();i++)system.getDocumentElement().appendChild(system.importNode(authored.getDocumentElement().getChildNodes().item(i),true));set(session,"tableList",system.getElementsByTagName("Table"));
    List<Object> result=new ArrayList<Object>();
    for(boolean checkpoint:actualHandlers?new boolean[]{false,true}:new boolean[]{false})for(String scenario:endings?BatchUpdateEndingsProbe.scenarios:actualHandlers?Arrays.asList("update-multiple","child99","dispatch-error"):Arrays.asList("check-empty","check-single","check-multiple","check-parent-single","update-empty","update-single","update-multiple","child99","dispatch-error")){
      manual.rollback();try(Statement sql=auto.createStatement()){sql.execute("DELETE FROM BATCH_HEADERS");sql.execute("DELETE FROM BATCH_ROWS");sql.execute("DELETE FROM BATCH_AUDIT");sql.execute("DELETE FROM BATCH_PENDING");sql.execute("INSERT INTO BATCH_ROWS VALUES (1,'A',1.005,NULL),(2,'A',2.675,NULL),(3,'B',-0.005,NULL)");}
      org.w3c.dom.Element phaseScript=endings?BatchUpdateEndingsProbe.script(authored,header,detail,scenario):null;
      org.w3c.dom.Element sessionPhase=phaseScript==null?null:(org.w3c.dom.Element)system.importNode(phaseScript,true);
      if(sessionPhase!=null)session.getTableElement(((org.w3c.dom.Element)phaseScript.getParentNode()).getAttribute("ID")).appendChild(sessionPhase);
      String childScript="var tag=instance.getParmMap().get('TAG');var op=instance.createTableOperator('Insert','BATCH_AUDIT');op.setValueOf('TAG',tag);op.execute();"+(scenario.equals("child99")?"if(String(tag)==='A')throw Error('dedicated child failure');":"");child.setAttribute("Script",childScript);
      BatchSession current=(BatchSession)unsafe.allocateInstance(BatchSession.class);copySession(session,current);current.unsafe=unsafe;current.child=child;current.scenario=scenario;current.calls=new ArrayList<Object>();current.closed=new ArrayList<Object>();current.actualHandlers=actualHandlers;
      Close110 owner=(Close110)unsafe.allocateInstance(endings?BatchUpdateEndingsProbe.Main.class:Close110.class);java.util.HashMap<String,Object> returned=new java.util.HashMap<String,Object>();returned.put("RETURN_CODE","21");routingFields(owner,current,"BATCH_EXEC",returned);set(owner,"functionElement_",definition);set(owner,"exceptionStream",new java.io.PrintStream((java.io.ByteArrayOutputStream)get(owner,"exceptionLog")));owner.tableModelMain=new TableModelReadOnly();owner.tableModelMain.addColumn("");
      int count=scenario.endsWith("empty")?0:scenario.endsWith("single")?1:3;for(int i=1;i<=count;i++){java.util.HashMap<String,Object> key=new java.util.HashMap<String,Object>();key.put("ID",Long.valueOf(i));XF110_RowNumber row=new XF110_RowNumber(i,key,new java.util.HashMap<String,Object>(),new ArrayList<TableCellReadOnly>());row.setSelected(true);owner.tableModelMain.addRow(new Object[]{row});}
      XF110_SubList list=(XF110_SubList)unsafe.allocateInstance(endings?BatchUpdateEndingsProbe.SubList.class:actualHandlers?NativeBatchList.class:BatchList.class);if(!actualHandlers)((BatchList)list).exceptions=new ArrayList<String>();set(list,"session_",current);set(list,"dialog_",owner);set(list,"functionElement_",definition);set(list,"messageList",new ArrayList<String>());set(list,"reply_","");set(list,"batchKeyList",new ArrayList<String>(Arrays.asList("TAG")));set(list,"batchWithKeyList",new ArrayList<String>(Arrays.asList("BATCH_ROWS.TAG")));set(list,"batchFunctionID","BATCH_FOLLOW");set(list,"jCheckBoxToExecuteBatchFunction",new javax.swing.JCheckBox("Follow",true));
      set(list,"batchReferTableList",new ArrayList<XF110_SubListBatchReferTable>());set(list,"detailReferTableList",new ArrayList<XF110_SubListDetailReferTable>());set(list,"batchFieldList",new ArrayList<XF110_SubListBatchField>());set(list,"detailColumnList",new ArrayList<XF110_SubListDetailColumn>());
      set(list,"batchTable",new XF110_SubListBatchTable(definition,list));set(list,"detailTable",new XF110_SubListDetailTable(definition,list));
      for(int i=0;i<definition.getElementsByTagName("BatchField").getLength();i++)list.getBatchFieldList().add(new XF110_SubListBatchField((org.w3c.dom.Element)definition.getElementsByTagName("BatchField").item(i),list));
      // Original setupBatchTableAndFieldsConfiguration adds undeclared key fields through this hidden-field constructor.
      list.getBatchFieldList().add(new XF110_SubListBatchField("BATCH_HEADERS","BATCH_HEADERS","TAG",list));
      for(int i=0;i<definition.getElementsByTagName("Column").getLength();i++)list.getDetailColumnList().add(new XF110_SubListDetailColumn((org.w3c.dom.Element)definition.getElementsByTagName("Column").item(i),list));
      XF110_SubList.TableHeadersRenderer headers=list.new TableHeadersRenderer();set(list,"cellsEditor",list.new TableCellsEditor(headers));XF110_SubList.TableModelEditableList model=list.new TableModelEditableList();model.addColumn("");set(list,"tableModelMain",model);set(list,"jTableMain",new javax.swing.JTable(model));
      ScriptEngine engine=new ScriptEngineManager().getEngineByName("JavaScript");Bindings bindings=engine.createBindings();bindings.put("instance",list);for(XF110_SubListDetailColumn c:list.getDetailColumnList())bindings.put(c.getTableAlias()+"_"+c.getFieldID(),c);for(XF110_SubListBatchField f:list.getBatchFieldList())bindings.put(f.getTableAlias()+"_"+f.getFieldID(),f);set(list,"scriptEngine",engine);set(list,"scriptBindings",bindings);
      if(endings){set(current,"messageComponentList",new ArrayList<javax.swing.JScrollPane>());result.add(BatchUpdateEndingsProbe.measure(current,owner,(BatchUpdateEndingsProbe.SubList)list,authored,scenario,checkpoint,auto,manual));if(phaseScript!=null){phaseScript.getParentNode().removeChild(phaseScript);sessionPhase.getParentNode().removeChild(sessionPhase);}continue;}
      if(scenario.equals("check-parent-single"))try(Statement sql=manual.createStatement()){sql.execute("INSERT INTO BATCH_PENDING VALUES 1");}
      if(actualHandlers&&checkpoint){try(Statement sql=manual.createStatement()){sql.execute("INSERT INTO BATCH_PENDING VALUES 1");}manual.commit();try(Statement sql=manual.createStatement()){sql.execute("INSERT INTO BATCH_PENDING VALUES 2");}}
      int notificationBefore=OwnerOutcomesProbe.notifications();list.selectDetailRecordsAndSetupTableRows();list.setBatchFieldValues();List<Map<String,Object>> before=rows(manual,"SELECT * FROM BATCH_ROWS ORDER BY ID");list.checkErrorsToUpdate(scenario.startsWith("check-"));
      List<Map<String,Object>> afterDetail=rows(manual,"SELECT * FROM BATCH_ROWS ORDER BY ID"),afterHeader=rows(manual,"SELECT * FROM BATCH_HEADERS ORDER BY TAG"),afterAudit=rows(manual,"SELECT * FROM BATCH_AUDIT ORDER BY TAG");manual.rollback();
      if(scenario.equals("check-parent-single")&&rows(auto,"SELECT * FROM BATCH_PENDING").size()!=1)throw new IllegalStateException("Native CHECK caller-prefix commit not observed");
      int expectedHeaders=scenario.equals("update-single")?1:scenario.equals("update-multiple")?2:0;
      int expectedAudit=scenario.equals("update-single")||scenario.equals("child99")?1:scenario.equals("update-multiple")?2:0;
      List<String> exceptions=actualHandlers?new ArrayList<String>():((BatchList)list).exceptions;
      if(afterHeader.size()!=expectedHeaders||afterAudit.size()!=expectedAudit||(!scenario.equals("dispatch-error")&&!exceptions.isEmpty())||(!actualHandlers&&scenario.equals("dispatch-error")&&!exceptions.equals(Arrays.asList("java.awt.HeadlessException"))))throw new IllegalStateException("Native batch branch did not reach intended scenario: "+scenario+" "+afterHeader+" "+afterAudit+" "+exceptions);
      if(scenario.startsWith("check-")&&!afterDetail.equals(before))throw new IllegalStateException("CHECK wrote detail rows");
      if((scenario.equals("update-multiple")||scenario.equals("child99")||scenario.equals("dispatch-error"))&&current.calls.size()!=2)throw new IllegalStateException("Successor loop not reached");
      result.add(map("case",scenario,"selectedCount",count,"definitionXml",xmlOf(authored),"beforeDetails",before,"details",afterDetail,"headers",afterHeader,"audit",afterAudit,"durableDetails",rows(auto,"SELECT * FROM BATCH_ROWS ORDER BY ID"),"durableHeaders",rows(auto,"SELECT * FROM BATCH_HEADERS ORDER BY TAG"),"durableAudit",rows(auto,"SELECT * FROM BATCH_AUDIT ORDER BY TAG"),"durableCallerPending",rows(auto,"SELECT * FROM BATCH_PENDING ORDER BY ID"),"trace",returned.get("TRACE"),"reply",get(list,"reply_"),"messages",get(list,"messageList"),"exceptions",exceptions,"successors",current.calls,"closedChildren",current.closed,"checkpoint",checkpoint,"notifications",OwnerOutcomesProbe.notifications()-notificationBefore,"notificationStacks",OwnerOutcomesProbe.notificationStacks(notificationBefore),"originalHandlers",actualHandlers,"scope",actualHandlers?"Actual original SubList selected read/write/successor loop and error branch/handlers, actual XF000 child execute/handlers. Constructors/log/presentation only; injected IOException before second successor body, notification-only JDK acknowledgment, pending/explicit earlier prefix. No copied handler reducer or actual external transport, GUI/full main execute/caller lifecycle claim.":"actual original selected-row fetch/validation/reference scripts, CHECK/write/sort/key-break/header insert/detail AU/batch AC/sum business script/successor loop/Session commits. Constructors/login/main selection/UI/editor display injected. Session dispatch injected but actual XF000 child execute/close runs. Headless modal exceptions retained explicitly; no native GUI or whole XF110 execute-close claim"));
    }
    return result;
  }

  static class GroupList extends XF110_SubList {
    GroupList() { super(null); }
    public java.io.PrintStream getExceptionStream() { return System.err; }
    public void setErrorAndCloseFunction() { throw new IllegalStateException("Unexpected native grouping hydration failure"); }
  }
  static List<Object> groupCases(Session session,Unsafe unsafe,Connection auto) throws Exception {
    try(Statement sql=auto.createStatement()) {
      sql.execute("CREATE TABLE GROUP_ROWS (ID INT PRIMARY KEY,TAG VARCHAR(4),N DECIMAL(20,2))");
      sql.execute("INSERT INTO GROUP_ROWS VALUES (1,'A',NULL),(2,'A',0),(3,'A',9007199254740992.00),(4,'A',9007199254740993.00),(5,'B',1)");
    }
    Document doc=(Document)get(session,"domDocument");org.w3c.dom.Element table=doc.createElement("Table");table.setAttribute("ID","GROUP_ROWS");doc.getDocumentElement().appendChild(table);
    GroupList list=(GroupList)unsafe.allocateInstance(GroupList.class);set(list,"batchTable",unsafe.allocateInstance(XF110_SubListBatchTable.class));set(list,"batchWithKeyList",new ArrayList<String>(Arrays.asList("GROUP_ROWS.TAG","GROUP_ROWS.N")));
    ArrayList<XF110_SubListDetailColumn> columns=new ArrayList<XF110_SubListDetailColumn>();
    String[] ids={"ID","TAG","N"},types={"INTEGER","VARCHAR","DECIMAL"};
    for(int i=0;i<ids.length;i++) {org.w3c.dom.Element field=doc.createElement("Field");field.setAttribute("ID",ids[i]);table.appendChild(field);
      XF110_SubListDetailColumn column=(XF110_SubListDetailColumn)unsafe.allocateInstance(XF110_SubListDetailColumn.class);set(column,"dialog_",list);set(column,"tableID_","GROUP_ROWS");set(column,"tableAlias_","GROUP_ROWS");set(column,"fieldID_",ids[i]);set(column,"dataType",types[i]);columns.add(column);
    }
    XFTableOperator operator=new XFTableOperator(session,new StringBuffer(),"SELECT * FROM GROUP_ROWS ORDER BY ID",true);
    ArrayList<XF110_SubListDetailRowNumber> all=new ArrayList<XF110_SubListDetailRowNumber>();List<Object> hydrated=new ArrayList<Object>();
    while(operator.next()) {
      java.util.HashMap<String,Object> values=new java.util.HashMap<String,Object>();Map<String,Object> observed=new LinkedHashMap<String,Object>();
      for(XF110_SubListDetailColumn column:columns){column.setValueOfResultSet(operator);Object value=column.getInternalValue();values.put(column.getDataSourceName(),value);observed.put(column.getFieldID(),map("operatorText",String.valueOf(operator.getValueOf(column.getFieldID())),"valueText",String.valueOf(value),"javaType",value.getClass().getName()));}
      all.add(new XF110_SubListDetailRowNumber(all.size()+1,new java.util.HashMap<String,Object>(),values,new java.util.HashMap<String,Object>(),new java.util.HashMap<String,Boolean>(),new java.util.HashMap<String,String>(),new java.util.HashMap<String,String[]>(),list));hydrated.add(observed);
    }
    List<Object> database=new ArrayList<Object>();try(Statement sql=auto.createStatement();ResultSet data=sql.executeQuery("SELECT * FROM GROUP_ROWS ORDER BY ID")){while(data.next())database.add(map("ID",data.getString("ID"),"TAG",data.getString("TAG"),"N",data.getString("N")));}
    List<Object> output=new ArrayList<Object>();String[] names={"empty","single","null-zero","precision","composite"};int[][] selected={{},{0},{0,1},{2,3},{0,1,2,3,4}};
    for(int i=0;i<names.length;i++){
      ArrayList<XF110_SubListDetailRowNumber> rows=new ArrayList<XF110_SubListDetailRowNumber>();for(int index:selected[i])rows.add(all.get(index));java.util.Collections.sort(rows);
      List<Object> groups=new ArrayList<Object>();List<String> current=null;XF110_SubListDetailRowNumber previous=null;
      for(XF110_SubListDetailRowNumber row:rows){if(list.isBatchKeyBreak(previous,row)){current=new ArrayList<String>();groups.add(current);}if(current==null)throw new IllegalStateException("No native first group");current.add(String.valueOf(row.getColumnValueMap().get("GROUP_ROWS.ID")));previous=row;}
      List<Integer> indices=new ArrayList<Integer>();for(int index:selected[i])indices.add(index);
      output.add(map("case",names[i],"selected",indices,"databaseRows",database,"hydrated",hydrated,"groups",groups,"scope","actual fresh Derby/XFTableOperator/XF110 detail-column hydration, RowNumber sorting and isBatchKeyBreak; GUI/column metadata and nonnull batch-table marker injected; no batch writes/sums/successor/transaction outcome claimed"));
    }
    return output;
  }

  public static void main(String[] args) throws Exception {
    Class.forName("org.apache.derby.jdbc.EmbeddedDriver");
    String url = "jdbc:derby:" + Files.createTempDirectory("xtea-driver-probe-").resolve("db").toString() + ";create=true";
    try (Connection auto = DriverManager.getConnection(url); Connection manual = DriverManager.getConnection(url)) {
      manual.setAutoCommit(false);
      try (Statement statement = auto.createStatement()) {
        statement.execute("CREATE TABLE PROBE_NUMBERS (IDNUMBER VARCHAR(16) PRIMARY KEY, NRCURRENT INT, NRNUMDIGIT INT, TXPREFIX VARCHAR(8), FGWITHCD CHAR(1), UPDCOUNTER INT)");
        statement.execute("INSERT INTO PROBE_NUMBERS VALUES ('PLAIN',9,1,'P','F',0),('CHECK',0,3,'C','T',0)");
        statement.execute("CREATE TABLE PROBE_PENDING (ID INT PRIMARY KEY)");
        statement.execute("CREATE TABLE PROBE_CHOICES (IDUSERKUBUN CHAR(16), KBUSERKUBUN CHAR(8), TXUSERKUBUN VARCHAR(40), SQLIST INT, PRIMARY KEY(IDUSERKUBUN,KBUSERKUBUN))");
        statement.execute("INSERT INTO PROBE_CHOICES VALUES ('STATUS','Z',' 最後 ',20),('STATUS','A',' 受付 ',10),('OTHER','A','別区分',1)");
        statement.execute("CREATE TABLE PROBE_AUTO (ID CHAR(8) PRIMARY KEY, QUANTITY INT, LABEL VARCHAR(60), UPDCOUNTER INT DEFAULT 0)");
        for (String name : Arrays.asList("PROBE_ROWS", "PROBE_EXPLICIT", "PROBE_NONE"))
          statement.execute("CREATE TABLE " + name + " (ID CHAR(8) PRIMARY KEY, QUANTITY INT, LABEL VARCHAR(60)" +
            (name.equals("PROBE_NONE") ? "" : "," + (name.equals("PROBE_ROWS") ? "UPDCOUNTER" : "VERSION") + " INT DEFAULT 0") + ")");
      }
      String xml = "<System><Table ID='PROBE_NUMBERS'/><Table ID='PROBE_CHOICES'/>" + table("PROBE_ROWS", "") + table("PROBE_EXPLICIT", "VERSION") + table("PROBE_NONE", "*NONE")
        + table("PROBE_AUTO", "").replace("ID='ID' Name='ID'", "ID='ID' Name='ID' TypeOptions='AUTO_NUMBER(PLAIN)'") + "</System>";
      DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
      factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
      Document document = factory.newDocumentBuilder().parse(new ByteArrayInputStream(xml.getBytes(StandardCharsets.UTF_8)));
      // Bypass only the Swing constructor and login. DB/numbering/evaluator methods remain original.
      Field unsafeField = Unsafe.class.getDeclaredField("theUnsafe");
      unsafeField.setAccessible(true);
      Session session = (Session) ((Unsafe) unsafeField.get(null)).allocateInstance(Session.class);
      for (Field field : Session.class.getDeclaredFields())
        if (!Modifier.isStatic(field.getModifiers()) && field.getType() == String.class) set(session, field.getName(), "");
      set(session, "domDocument", document);
      set(session, "tableList", document.getElementsByTagName("Table"));
      set(session, "databaseName", url);
      set(session, "numberingTable", "PROBE_NUMBERS");
      set(session, "userVariantsTable", "PROBE_CHOICES");
      set(session, "systemFont", "Dialog");
      set(session, "connectionAutoCommit", auto);
      set(session, "connectionManualCommit", manual);
      set(session, "scriptEngineManager", new ScriptEngineManager());
      set(session, "sessionID", "probe");
      XFScriptable instance = (XFScriptable) Proxy.newProxyInstance(DriverProbe.class.getClassLoader(), new Class<?>[] { XFScriptable.class }, (proxy, method, values) -> {
        String name = method.getName();
        if (name.equals("getSession")) return session;
        if (name.equals("createTableOperator")) return values.length == 1
          ? new XFTableOperator(session, null, (String) values[0])
          : new XFTableOperator(session, null, (String) values[0], (String) values[1]);
        if (name.equals("setProcessLog")) { trace.add(String.valueOf(values[0])); return null; }
        if (name.equals("getExceptionStream")) return System.err;
        if (name.startsWith("cancel") || name.equals("setErrorAndCloseFunction")) throw new IllegalStateException(name + ": " + Arrays.toString(values));
        if (name.equals("getFunctionID")) return "PROBE";
        if (name.equals("getProcessLog")) return new StringBuffer();
        if (name.equals("toString")) return "DriverProbe";
        throw new UnsupportedOperationException("Probe does not provide " + name);
      });
      Map<String, Object> output = map("database", "fresh temporary Derby", "scope", "original methods; GUI constructor bypassed",
        "version", DialogAbout.class.getField("VERSION").get(null));
      if(args.length>1&&args[1].equals("--single-selection-actions")){SingleSelectionActionsProbe.run(session,manual,auto,(Unsafe)unsafeField.get(null),output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>1&&args[1].equals("--jdbc-read-endings")){JdbcReadEndingsProbe.run(session,manual,auto,(Unsafe)unsafeField.get(null),output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>1&&args[1].equals("--twenty-tab-rows")){TwentyTabRowsProbe.run(session,manual,auto,(Unsafe)unsafeField.get(null),output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>1&&args[1].equals("--detail-reference-endings")){ReferencePhaseEndingsProbe.run(session,manual,auto,(Unsafe)unsafeField.get(null),output,true);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>1&&args[1].equals("--reference-phase-endings")){ReferencePhaseEndingsProbe.run(session,manual,auto,(Unsafe)unsafeField.get(null),output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>1&&args[1].equals("--later-owner-endings")){AutomaticOwnerEndingsProbe.runLater(session,manual,auto,(Unsafe)unsafeField.get(null),output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>1&&args[1].equals("--record-insert-lifecycle")){RecordInsertLifecycleProbe.run(session,manual,auto,(Unsafe)unsafeField.get(null),output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>1&&args[1].equals("--batch-update-endings")){output.put("batchUpdateEndings",batchWrites(session,(Unsafe)unsafeField.get(null),auto,manual,true,true));Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>1&&args[1].equals("--removal-endings")){RemovalEndingsProbe.run(session,manual,auto,(Unsafe)unsafeField.get(null),output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>1&&args[1].equals("--check-summary-endings")){MixedWriteEndingsProbe.runCheck(session,manual,auto,(Unsafe)unsafeField.get(null),output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>1&&args[1].equals("--jdbc-write-endings")){MixedWriteEndingsProbe.runJdbc(session,manual,auto,(Unsafe)unsafeField.get(null),output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>1&&args[1].equals("--write-summary-endings")){MixedWriteEndingsProbe.run(session,manual,auto,(Unsafe)unsafeField.get(null),output,true);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>1&&args[1].equals("--mixed-write-endings")){MixedWriteEndingsProbe.run(session,manual,auto,(Unsafe)unsafeField.get(null),output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>1&&args[1].equals("--multi-selection")){MultiSelectionProbe.run(session,manual,auto,(Unsafe)unsafeField.get(null),output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>1&&args[1].equals("--automatic-owner-endings")){AutomaticOwnerEndingsProbe.run(session,manual,auto,(Unsafe)unsafeField.get(null),output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>1&&args[1].equals("--header-key-endings")){HeaderKeyEndingsProbe.run(session,manual,auto,(Unsafe)unsafeField.get(null),output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>1&&args[1].equals("--numeric-programs")){if(args.length!=4)throw new IllegalArgumentException("Numeric program and base input required");NumericProgramsProbe.run(session,manual,auto,(Unsafe)unsafeField.get(null),Paths.get(args[2]),Paths.get(args[3]),output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>1&&args[1].equals("--numeric-contracts")){if(args.length!=3)throw new IllegalArgumentException("Numeric input required");NumericContractsProbe.run(session,manual,auto,(Unsafe)unsafeField.get(null),Paths.get(args[2]),output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>1&&args[1].equals("--selection-null-menu")){SelectionNullProbe.run(session,manual,auto,(Unsafe)unsafeField.get(null),output,true);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>1&&args[1].equals("--selection-null")){SelectionNullProbe.run(session,manual,auto,(Unsafe)unsafeField.get(null),output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>1&&args[1].equals("--physical-columns")){PhysicalColumnsProbe.run(session,manual,auto,(Unsafe)unsafeField.get(null),output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>1&&args[1].equals("--header-owner-events")){HeaderOwnerEventsProbe.run(session,manual,auto,(Unsafe)unsafeField.get(null),output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>1&&args[1].equals("--batch-date-export")){BatchDateExportProbe.run(session,(Unsafe)unsafeField.get(null),output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>2&&args[1].equals("--operational-outcomes")){OperationalOutcomesProbe.run(session,(Unsafe)unsafeField.get(null),Paths.get(args[2]),output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>2&&args[1].equals("--timer-outcomes")){TimerOutcomesProbe.run(session,manual,auto,(Unsafe)unsafeField.get(null),Paths.get(args[2]),output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>2&&args[1].equals("--external-outcomes")){ExternalOutcomesProbe.run(session,manual,auto,(Unsafe)unsafeField.get(null),Paths.get(args[2]),output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>2&&args[1].equals("--editor-outcomes")){EditorOutcomesProbe.run(session,(Unsafe)unsafeField.get(null),Paths.get(args[2]),output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>1&&args[1].equals("--record-delete")) {RecordDeleteProbe.run(session,manual,auto,(Unsafe)unsafeField.get(null),output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;}
      if(args.length>1&&args[1].equals("--batch-dispatch")) {
        output.put("batchDispatchOutcomes",batchWrites(session,(Unsafe)unsafeField.get(null),auto,manual,true));Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;
      }
      if(args.length>1&&args[1].equals("--owner-outcomes")) {
        OwnerOutcomesProbe.run(session,manual,auto,(Unsafe)unsafeField.get(null),output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;
      }
      if(args.length>1&&args[1].equals("--prompt-calls")) {
        output.put("xf200Prompts",promptActions(session,(Unsafe)unsafeField.get(null)));Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;
      }
      if(args.length>1&&args[1].equals("--interactive")) {
        InteractiveProbe.run(session,(Unsafe)unsafeField.get(null),output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;
      }
      if(args.length>1&&args[1].equals("--sql-connections")) {
        SQLConnectionsProbe.sqlConnections(session,(Unsafe)unsafeField.get(null),auto,manual,instance,output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;
      }
      if(args.length>1&&args[1].equals("--session-scalars")) {
        if(args.length!=3)throw new IllegalArgumentException("Committed scalar input required");sessionScalars(session,auto,manual,args[2],output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;
      }
      if(args.length>1&&args[1].equals("--api-core")) {
        if(args.length!=3)throw new IllegalArgumentException("Committed API input required");output.put("fieldControls",fieldControls(session,(Unsafe)unsafeField.get(null)));output.put("dynamicApi",dynamicApi(session,(Unsafe)unsafeField.get(null)));apiCore(session,(Unsafe)unsafeField.get(null),auto,manual,args[2],output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;
      }
      if(args.length>1&&args[1].equals("--record-call")) {
        output.put("recordCalls",recordCalls(session,(Unsafe)unsafeField.get(null),auto,manual));Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;
      }
      if(args.length>1&&args[1].equals("--system-variants")) {
        systemVariants(session,(Unsafe)unsafeField.get(null),auto,manual,output);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;
      }
      if(args.length>1&&args[1].equals("--read-events")) {
        output.put("rowReferenceLogs",rowReferenceLogs(session,(Unsafe)unsafeField.get(null),auto,manual));Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;
      }
      if(args.length>1&&args[1].equals("--workbook-owners")) {
        output.put("excelOutputs",workbookOwners(session,(Unsafe)unsafeField.get(null)));Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;
      }
      if(args.length>1&&args[1].equals("--output-fields")) {
        if(args.length!=3)throw new IllegalArgumentException("Explicit test font path required");fieldOutputArtifacts(session,(Unsafe)unsafeField.get(null),output,args[2]);Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;
      }
      if(args.length>1&&args[1].equals("--record")) {
        output.put("recordLoops",recordLoops(session,(Unsafe)unsafeField.get(null),auto,manual));
        Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;
      }
      if(args.length>1&&args[1].equals("--batch")) {
        output.put("batchWrites",batchWrites(session,(Unsafe)unsafeField.get(null),auto,manual));
        Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;
      }
      if(args.length>1&&args[1].equals("--fonts")) {
        if(args.length!=3)throw new IllegalArgumentException("Explicit test font path required");
        fontArtifacts(session,(Unsafe)unsafeField.get(null),output,args[2]);
        Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;
      }
      if(args.length>1&&args[1].equals("--groups")) {
        output.put("groupKeys",groupCases(session,(Unsafe)unsafeField.get(null),auto));
        Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;
      }
      if(args.length>1&&args[1].equals("--outputs")) {
        outputArtifacts(session,(Unsafe)unsafeField.get(null),output);
        output.put("businessRowsAfter",rows(auto,"SELECT * FROM PROBE_PENDING"));
        Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;
      }
      if(args.length>1&&args[1].equals("--owners")) {
        output.put("ownerCloses",ownerCloses(session,manual,auto,(Unsafe)unsafeField.get(null)));
        output.put("numberConcurrency",concurrentNumbers(session,auto,manual,(Unsafe)unsafeField.get(null),url));
        output.put("recordPhases",recordPhases(session,manual,auto,(Unsafe)unsafeField.get(null),document));
        output.put("xf300Summary",summaryEvents(session,auto,manual,(Unsafe)unsafeField.get(null),document));
        Files.write(Paths.get(args[0]),(json(output)+"\n").getBytes(StandardCharsets.UTF_8));return;
      }
      List<Object> numbers = new ArrayList<Object>();
      try (Statement statement = manual.createStatement()) { statement.execute("INSERT INTO PROBE_PENDING VALUES 1"); }
      numbers.add(map("case", "wrap-first", "value", session.getNextNumber("PLAIN")));
      numbers.add(map("case", "wrap-next", "value", session.getNextNumber("PLAIN")));
      numbers.add(map("case", "check-zero", "value", session.getNextNumber("CHECK")));
      manual.rollback();
      numbers.add(map("case", "after-business-rollback", "controlRows", rows(auto, "SELECT * FROM PROBE_NUMBERS ORDER BY IDNUMBER"), "businessRows", rows(auto, "SELECT * FROM PROBE_PENDING")));
      session.setNextNumber("PLAIN", 27);
      manual.rollback();
      numbers.add(map("case", "reset-beyond-width", "value", session.getNextNumber("PLAIN"), "controlRows", rows(auto, "SELECT * FROM PROBE_NUMBERS WHERE IDNUMBER='PLAIN'")));
      output.put("numbering", numbers);
      List<Object> numberEdges = new ArrayList<Object>();
      for (Object[] edge : new Object[][] {
        {"WIDTH0",9,0,"W","F",0}, {"NEGATIVE",-9,3,"N","F",0},
        {"MAXIMUM",2147483647,10,"X","F",0}, {"WRAP3",999,3,"R","F",0},
        {"NEGATIVECD",-1,2,"C","T",0}, {"COUNTERMAX",5,3,"U","F",2147483647}
      }) {
        try (java.sql.PreparedStatement statement = auto.prepareStatement("INSERT INTO PROBE_NUMBERS VALUES (?,?,?,?,?,?)")) {
          for (int i=0; i<edge.length; i++) statement.setObject(i+1, edge[i]);
          statement.executeUpdate();
        }
        String id = String.valueOf(edge[0]);
        List<Map<String,Object>> before = rows(auto, "SELECT * FROM PROBE_NUMBERS WHERE IDNUMBER='" + id + "'");
        String first = session.getNextNumber(id), second = session.getNextNumber(id);
        numberEdges.add(map("id", id, "before", before, "values", Arrays.asList(first, second), "after", rows(auto, "SELECT * FROM PROBE_NUMBERS WHERE IDNUMBER='" + id + "'")));
      }
      output.put("numberEdges", numberEdges);
      XFTableEvaluator automatic = new XFTableEvaluator(instance, "PROBE_AUTO");
      automatic.setValueOf("PROBE_AUTO_QUANTITY", 3); automatic.setValueOf("PROBE_AUTO_LABEL", "auto");
      Map<String,Object> autoNumber = map("before", rows(auto, "SELECT * FROM PROBE_NUMBERS WHERE IDNUMBER='PLAIN'"));
      trace.clear(); int checked = automatic.insert(true);
      autoNumber.put("check", map("count", checked, "trace", new ArrayList<String>(trace), "rows", rows(manual, "SELECT * FROM PROBE_AUTO"), "controlRows", rows(auto, "SELECT * FROM PROBE_NUMBERS WHERE IDNUMBER='PLAIN'")));
      trace.clear(); int created = automatic.insert(false);
      autoNumber.put("create", map("count", created, "trace", new ArrayList<String>(trace), "value", automatic.getValueOf("PROBE_AUTO_ID"), "rows", rows(manual, "SELECT * FROM PROBE_AUTO"), "controlRows", rows(auto, "SELECT * FROM PROBE_NUMBERS WHERE IDNUMBER='PLAIN'")));
      manual.rollback();
      autoNumber.put("rollback", map("rows", rows(auto, "SELECT * FROM PROBE_AUTO"), "controlRows", rows(auto, "SELECT * FROM PROBE_NUMBERS WHERE IDNUMBER='PLAIN'")));
      output.put("autoNumber", autoNumber);
      List<Object> evaluations = new ArrayList<Object>();
      for (String name : Arrays.asList("PROBE_ROWS", "PROBE_EXPLICIT", "PROBE_NONE")) {
        XFTableEvaluator evaluator = new XFTableEvaluator(instance, name);
        evaluator.setValueOf(name + "_ID", "A"); evaluator.setValueOf(name + "_QUANTITY", 3); evaluator.setValueOf(name + "_LABEL", "initial");
        trace.clear();
        int count = evaluator.insert(true);
        evaluations.add(map("table", name, "operation", "insert(true)", "count", count, "trace", new ArrayList<String>(trace), "rows", rows(manual, "SELECT * FROM " + name)));
        trace.clear(); count = evaluator.insert(false);
        evaluations.add(map("table", name, "operation", "insert(false)", "count", count, "trace", new ArrayList<String>(trace), "rows", rows(manual, "SELECT * FROM " + name)));
        manual.commit();
        evaluator.clear(); evaluator.addKeyValue("ID", "A");
        trace.clear(); count = evaluator.select(); boolean next = evaluator.next();
        evaluations.add(map("table", name, "operation", "select/next", "count", count, "next", next, "trace", new ArrayList<String>(trace), "valueType", evaluator.getValueOf(name + "_QUANTITY").getClass().getName()));
        evaluator.setValueOf(name + "_QUANTITY", 4);
        trace.clear(); count = evaluator.update(true);
        evaluations.add(map("table", name, "operation", "update(true)", "count", count, "trace", new ArrayList<String>(trace), "rows", rows(manual, "SELECT * FROM " + name)));
        trace.clear(); count = evaluator.update(false);
        evaluations.add(map("table", name, "operation", "update(false)", "count", count, "trace", new ArrayList<String>(trace), "rows", rows(manual, "SELECT * FROM " + name)));
        manual.commit();
        evaluator.clear(); evaluator.addKeyValue("ID", "A"); evaluator.select(); evaluator.next();
        trace.clear(); count = evaluator.delete(false);
        evaluations.add(map("table", name, "operation", "delete(false)", "count", count, "trace", new ArrayList<String>(trace), "rows", rows(manual, "SELECT * FROM " + name)));
        manual.rollback();
        evaluator.clear(); evaluator.addKeyValue("ID", "A"); evaluator.select(); evaluator.next();
        trace.clear(); count = evaluator.delete(true);
        evaluations.add(map("table", name, "operation", "delete(true)", "count", count, "trace", new ArrayList<String>(trace), "rows", rows(manual, "SELECT * FROM " + name)));
        manual.rollback();
      }
      output.put("evaluator", evaluations);
      XFTableEvaluator retained = new XFTableEvaluator(instance, "PROBE_ROWS");
      retained.addKeyValue("ID", "A"); retained.clear(); retained.addKeyValue("ID", "B");
      output.put("clear", map("sqlAfterClear", retained.getSQLToSelect(), "selected", retained.select()));
      if (args.length > 1 && args[1].equals("--core")) {
        output.put("evaluatorOutcomes",evaluatorOutcomes(session,auto,manual,instance,document));
        output.put("evaluatorReferences",evaluatorReferences(session,auto,manual,instance,document));
        output.put("xf000Transactions",coreTransactions(session,manual,auto,(Unsafe)unsafeField.get(null)));
        manual.rollback();
        Files.write(Paths.get(args[0]), (json(output) + "\n").getBytes(StandardCharsets.UTF_8));
        return;
      }
      output.put("fieldControls",fieldControls(session,(Unsafe)unsafeField.get(null)));
      XFTableEvaluator_Field field = new XFTableEvaluator(instance, "PROBE_ROWS").getFieldOf("PROBE_ROWS_LABEL");
      field.setValue("after"); field.setOldValue("before");
      field.setEditable(false); field.setEnabled(false); field.setColor("red");
      field.setValueList(new String[]{"after","other"});
      field.setError("first error"); field.setError("second error"); field.setError("first error");
      field.setWarning("first warning"); field.setWarning("second warning"); field.setWarning("first warning");
      Map<String,Object> evaluatorField = map("value",field.getValue(),"oldValue",field.getOldValue(),"changed",field.isValueChanged(),
        "editable",field.isEditable(),"enabled",field.isEnabled(),"color",field.getColor(),"valueList",Arrays.asList(field.getValueList()),
        "error",field.getError(),"warning",field.getWarning());
      field.setError(false); field.setValueList(null);
      output.put("evaluatorFieldControls",map("field",evaluatorField,"cleared",map("error",field.getError(),"warning",field.getWarning(),"valueList",Arrays.asList(field.getValueList()))));
      output.put("xf200Buttons",recordButtons(session,(Unsafe)unsafeField.get(null)));
      output.put("xf300Controls",headerControls(session,(Unsafe)unsafeField.get(null)));
      output.put("xf300Actions",headerActions(session,manual,auto,(Unsafe)unsafeField.get(null)));
      output.put("xf300RowActions",headerRowActions(session,manual,auto,(Unsafe)unsafeField.get(null)));
      output.put("xf300TabReads",headerTabReads(session,manual,auto,(Unsafe)unsafeField.get(null)));
      output.put("xf200Actions",recordActions(session,manual,auto,(Unsafe)unsafeField.get(null)));
      output.put("xf200InsertActions",insertActions(session,manual,auto,(Unsafe)unsafeField.get(null)));
      output.put("xf200Prompts",promptActions(session,(Unsafe)unsafeField.get(null)));
      output.put("xf200RuleCalls",recordRuleCalls(session,manual,auto,(Unsafe)unsafeField.get(null)));
      output.put("xf100ColumnValues",columnValues((Unsafe)unsafeField.get(null)));
      output.put("returnRouting",returnRouting(session,manual,auto,(Unsafe)unsafeField.get(null)));
      output.put("xf100NullReturns",nullReturns(session,manual,auto,(Unsafe)unsafeField.get(null)));
      output.put("xf100SingleSelectionExits",singleSelectionExits(session,manual,auto,(Unsafe)unsafeField.get(null)));
      output.put("xf100MultiRows",multiRows((Unsafe)unsafeField.get(null)));
      output.put("checkLists",checkLists(session,(Unsafe)unsafeField.get(null)));
      if (args.length > 1 && args[1].equals("--outcomes"))
        output.put("evaluatorOutcomes",evaluatorOutcomes(session,auto,manual,instance,document));
      manual.rollback();
      Files.write(Paths.get(args[0]), (json(output) + "\n").getBytes(StandardCharsets.UTF_8));
    }
  }
}
