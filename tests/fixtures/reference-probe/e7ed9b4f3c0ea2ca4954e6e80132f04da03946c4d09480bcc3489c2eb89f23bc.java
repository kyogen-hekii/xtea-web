package xeadDriver;

import java.sql.Connection;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import javax.swing.JTable;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import sun.misc.Unsafe;
import static xeadDriver.DriverProbe.*;

/** Actual XF100 single-row, close and native child actions with independent SQL/data observations. */
public final class SingleSelectionActionsProbe {
  static class Dispatch extends OwnerOutcomesProbe.SessionAdapter {
    Element target;
    Map<String,Object> result;
    Dispatch(){super();}
    public HashMap<String,Object> executeFunction(String id,HashMap<String,Object> input)throws Exception {
      if (id.equals("SA_LIST")) return super.executeFunction(id,input);
      if (!id.equals("SA_CHILD")) throw new IllegalArgumentException(id);
      calls.add(map("function",id,"parameters",input==null?null:new LinkedHashMap<String,Object>(input)));
      HashMap<String,Object> value=OwnerOutcomesProbe.function(this,unsafe,target).execute(input);
      result=new LinkedHashMap<String,Object>(value);
      return value;
    }
  }

  static String childScript(String outcome) {
    String record="var p=instance.getParmMap();var op=instance.createTableOperator('Insert','SA_AUDIT');op.setValueOf('ID',2);op.setValueOf('SEEN',JSON.stringify({id:p.get('ID'),label:p.get('SA_ROWS.LABEL'),literal:p.get('LITERAL'),context:p.get('CONTEXT'),dest:p.get('DEST')}));op.execute();var up=instance.createTableOperator(\"UPDATE SA_ROWS SET LABEL='after' WHERE ID='A'\");up.execute();";
    if (outcome.equals("error")) return record+"throw Error('single selection child failure');";
    return record+"instance.commit();instance.getReturnMap().put('RETURN_CODE','20');"+(outcome.equals("menu")?"instance.getReturnMap().put('RETURN_TO','MENU');":"");
  }

  static Document definition(String kind,String action,String child)throws Exception {
    String xml="<System ID='SingleActions' Name='Single actions'><Table ID='SA_ROWS' Name='Rows' UpdateCounter='*NONE'>"+field("ID","VARCHAR",8,0)+field("LABEL","VARCHAR",40,1)+"<Key Type='PK' Fields='ID'/></Table><Table ID='SA_PENDING' Name='Pending' UpdateCounter='*NONE'>"+field("ID","INTEGER",8,0)+"<Key Type='PK' Fields='ID'/></Table><Table ID='SA_AUDIT' Name='Audit' UpdateCounter='*NONE'>"+field("ID","INTEGER",8,0)+field("SEEN","VARCHAR",512,1)+"<Key Type='PK' Fields='ID'/></Table><Function ID='SA_LIST' Name='Single rows' Type='XF100' PrimaryTable='SA_ROWS' InitialListing='T' OrderBy='SA_ROWS.ID' ParmType='"+kind+"' DetailFunction='"+(Arrays.asList("row-child","add").contains(action)?"SA_CHILD":"")+"' ParmAdditional='LITERAL:configured'><Column DataSource='SA_ROWS.ID' Order='0' FieldOptions='WIDTH(150)'/><Column DataSource='SA_ROWS.LABEL' Order='1' FieldOptions='WIDTH(150),LINKED_CALL(SA_CHILD),LINKED_CALL_TO_PUT(SA_ROWS.ID),LINKED_CALL_TO_PUT_TO(DEST)'/><Button Position='0' Number='2' Text='Action' Caption='Action' Action='"+(action.equals("call")?"CALL(SA_CHILD,LITERAL:configured)":action.equals("add")?"ADD":"EXIT")+"'/><Button Position='6' Number='10' Text='Exit' Caption='Exit' Action='EXIT'/></Function></System>";
    Document doc=element(xml).getOwnerDocument();
    Element table=(Element)doc.getElementsByTagName("Table").item(0);
    batchScript(doc,table,"list-observation","AR","AR()","var m=instance.getReturnMap();m.put('LIST_TRACE',String(m.get('LIST_TRACE')||'')+String(SA_ROWS_LABEL.getValue())+'|');"+(action.equals("cancel")?"instance.cancelWithMessage('');":""));
    doc.getDocumentElement().appendChild(doc.importNode(OwnerOutcomesProbe.definition("SA_CHILD",child),true));
    return doc;
  }

  static void run(Session original,Connection manual,Connection auto,Unsafe unsafe,Map<String,Object> out)throws Exception {
    try(Statement s=auto.createStatement()){
      s.execute("CREATE TABLE SA_ROWS(ID VARCHAR(8) PRIMARY KEY,LABEL VARCHAR(40))");
      s.execute("CREATE TABLE SA_PENDING(ID INTEGER PRIMARY KEY)");
      s.execute("CREATE TABLE SA_AUDIT(ID INTEGER PRIMARY KEY,SEEN VARCHAR(512))");
    }
    List<Object> results=new ArrayList<Object>();
    for(String kind:Arrays.asList("KEYS","COLUMNS"))for(String action:Arrays.asList("row","row-none","exit","close","cancel","row-child","add","call","link"))for(String outcome:Arrays.asList("commit","menu","error"))for(boolean checkpoint:new boolean[]{false,true}){
      boolean hasChild=Arrays.asList("row-child","add","call","link").contains(action);
      if(!hasChild&&!outcome.equals("commit"))continue;
      manual.rollback();
      try(Statement s=auto.createStatement()){
        s.execute("DELETE FROM SA_ROWS");s.execute("DELETE FROM SA_PENDING");s.execute("DELETE FROM SA_AUDIT");
        s.execute("INSERT INTO SA_ROWS VALUES('A','before')");
      }
      Document source=definition(kind,action,childScript(outcome));
      AutomaticOwnerEndingsProbe.install(original,source);
      Dispatch session=(Dispatch)unsafe.allocateInstance(Dispatch.class);
      copySession(original,session);session.unsafe=unsafe;session.calls=new ArrayList<Object>();session.closed=new ArrayList<Object>();
      Element fn=(Element)source.getElementsByTagName("Function").item(0);
      session.target=(Element)source.getElementsByTagName("Function").item(1);
      ClosingList list=PhysicalColumnsProbe.owner(session,unsafe,fn);
      set(list,"detailFunctionID",fn.getAttribute("DetailFunction"));
      HashMap<String,Object> params=new HashMap<String,Object>();params.put("CONTEXT","keep");
      if(action.equals("row"))params.put("RETURN_TO","MENU");
      List<Object> stages=new ArrayList<Object>();
      session.entry=(parameters)->{
        set(list,"parmMap_",parameters);list.getReturnMap().putAll(parameters);
        list.selectRowsAndList();
        JTable view=(JTable)get(list,"jTableMain");
        if(view.getRowCount()!=1)throw new IllegalStateException("Native list did not load");
        stages.add(new LinkedHashMap<String,Object>(list.getReturnMap()));
        if(action.equals("row")||action.equals("row-child")){view.setRowSelectionInterval(0,0);list.processRow(false);}
        else if(action.equals("row-none")) {view.clearSelection();list.processRow(false);}
        else if(action.equals("add"))list.doButtonAction("ADD");
        else if(action.equals("call"))list.doButtonAction("CALL(SA_CHILD,LITERAL:configured)");
        else if(action.equals("link"))list.callLinkedFunction(0,1);
        else if(action.equals("exit"))list.doButtonAction("EXIT");
        else if(action.equals("close"))list.closeFunction();
        stages.add(new LinkedHashMap<String,Object>(list.getReturnMap()));
        // Use the actual list owner close after a retained action, never after routing away.
        if(!((Boolean)get(list,"isClosing"))) list.closeFunction();
        return list.getReturnMap();
      };
      String rootScript="instance.createTableOperator(\"INSERT INTO SA_PENDING (ID) VALUES(7)\").execute();"+(checkpoint?"instance.commit();":"")+"instance.callFunction('SA_LIST');instance.getReturnMap().put('CALLER_AFTER','yes');instance.rollback();";
      int notices=OwnerOutcomesProbe.notifications();
      HashMap<String,Object> returned=OwnerOutcomesProbe.function(session,unsafe,OwnerOutcomesProbe.definition("SA_ROOT",rootScript)).execute(params);
      if(!"yes".equals(returned.get("CALLER_AFTER"))||session.calls.size()!=(hasChild?2:1))throw new IllegalStateException("Original action/caller not reached "+action+" "+outcome+" "+returned+" "+get(list,"exceptionLog"));
      manual.rollback();
      results.add(map("case",kind+"-"+action+"-"+outcome+"-"+(checkpoint?"prefix":"pending"),"parmType",kind,"action",action,"outcome",outcome,"checkpoint",checkpoint,"definitionXml",xmlOf(source),"rootScript",rootScript,"parameters",params,"stages",stages,"childReturn",session.result,"callerReturn",returned,"calls",session.calls,"closed",session.closed,"notifications",OwnerOutcomesProbe.notifications()-notices,"rows",rows(auto,"SELECT * FROM SA_ROWS"),"pending",rows(auto,"SELECT * FROM SA_PENDING"),"audit",rows(auto,"SELECT * FROM SA_AUDIT")));
    }
    out.put("singleSelectionActions",results);
  }
}
