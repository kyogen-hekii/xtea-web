package xeadDriver;

import java.sql.Connection;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import sun.misc.Unsafe;
import static xeadDriver.DriverProbe.*;

/** Actual XF310 removeRow BD/AS, scripted confirmation input and original follow-up CHECK. */
public final class RemovalEndingsProbe {
  static void run(Session original,Connection manual,Connection auto,Unsafe unsafe,Map<String,Object> out)throws Exception {
    if(!"JOptionPane-message+scripted-choice-v1".equals(System.getProperty("o09.message.adapter"))) throw new IllegalStateException("Removal choice actor missing");
    try(Statement s=auto.createStatement()){
      s.execute("CREATE TABLE RE_LOOK(ID CHAR(8) PRIMARY KEY,LABEL VARCHAR(40))");
      s.execute("INSERT INTO RE_LOOK VALUES('known','reference')");
      s.execute("CREATE TABLE RE_HEAD(ID CHAR(8) PRIMARY KEY,LOOK_ID CHAR(8),LABEL VARCHAR(40))");
      for(String id:Arrays.asList("RE_ROWS","RE_NOTES"))s.execute("CREATE TABLE "+id+"(OWNER CHAR(8),SEQ CHAR(8),LOOK_ID CHAR(8),LABEL VARCHAR(40),PRIMARY KEY(OWNER,SEQ))");
      s.execute("CREATE TABLE MW_PENDING(ID INTEGER PRIMARY KEY)");
      s.execute("CREATE TABLE MW_AUDIT(ID INTEGER PRIMARY KEY)");
    }
    List<Object> items=new ArrayList<Object>();
    for(String outcome:Arrays.asList("normal","script-error","cancel","return99"))for(boolean prefix:new boolean[]{false,true}){
      manual.rollback();
      try(Statement s=auto.createStatement()){
        for(String id:Arrays.asList("RE_HEAD","RE_ROWS","MW_PENDING","MW_AUDIT"))s.execute("DELETE FROM "+id);
        s.execute("INSERT INTO RE_HEAD VALUES('head','known','before')");
        s.execute("INSERT INTO RE_ROWS VALUES('head','1','known','remove'),('head','2','known','keep'),('other','9','known','unrelated')");
      }
      Document xml=MixedWriteEndingsProbe.definition("normal-update","normal");
      Element header=ReferencePhaseEndingsProbe.table(xml,"RE_HEAD");
      batchScript(xml,header,"removal-ending","BD","AS()",
        "if(!instance.getVariant('removal-once')){instance.setVariant('removal-once',true);instance.createTableOperator(\"INSERT INTO MW_AUDIT (ID) VALUES(2)\").execute();instance.getReturnMap().put('REMOVAL_BEFORE','yes');"+
        (outcome.equals("script-error")?"throw Error('removal BD AS failure');":outcome.equals("cancel")?"instance.cancelWithMessage('');":outcome.equals("return99")?"instance.getReturnMap().put('RETURN_CODE','99');":"")+
        "instance.getReturnMap().put('REMOVAL_AFTER','yes');}");
      AutomaticOwnerEndingsProbe.install(original,xml);
      OwnerOutcomesProbe.SessionAdapter session=OwnerOutcomesProbe.session(original,unsafe);
      HeaderOwnerEventsProbe.Mixed h=HeaderOwnerEventsProbe.mixed(session,unsafe,(Element)xml.getElementsByTagName("Function").item(0));
      Map<String,Object> before=MixedWriteEndingsProbe.data(auto);
      List<Object> stages=new ArrayList<Object>();
      int notice=OwnerOutcomesProbe.notifications();
      System.setProperty("o09.choice.reply","0");System.clearProperty("o09.choice.stack");
      session.entry=(params)->{
        set(h,"parmMap_",params);h.getReturnMap().putAll(params);
        h.fetchHeaderRecord();h.selectDetailRecordsAndSetupTableRows();
        XF310.TableModelEditableList model=(XF310.TableModelEditableList)get(h,"tableModelMain");
        if(model.getRowCount()!=2||!session.closed.isEmpty())throw new IllegalStateException("Original initial read failed");
        stages.add(map("stage","read","state",HeaderOwnerEventsProbe.mixedState(h)));
        HeaderOwnerEventsProbe.remove(h,0);
        stages.add(map("stage","after-removal","state",HeaderOwnerEventsProbe.mixedState(h),"rows",model.getRowCount(),"closed",session.closed.size()));
        if(session.closed.isEmpty())h.closeFunction();
        return h.getReturnMap();
      };
      String rootScript="instance.createTableOperator(\"INSERT INTO MW_PENDING (ID) VALUES(7)\").execute();"+(prefix?"instance.commit();":"")+"instance.callFunction('RE_EDIT');var op=instance.createTableOperator('Select','MW_AUDIT');var count=0;while(op.next())count++;instance.getReturnMap().put('AUDIT_COUNT',count);instance.getReturnMap().put('CALLER_AFTER','yes');instance.rollback();";
      HashMap<String,Object> params=new HashMap<String,Object>();params.put("ID","head");params.put("INSTANCE_MODE","EDIT");
      HashMap<String,Object> returned=OwnerOutcomesProbe.function(session,unsafe,OwnerOutcomesProbe.definition("MW_ROOT",rootScript)).execute(params);
      if(!"yes".equals(returned.get("CALLER_AFTER"))||!"yes".equals(returned.get("REMOVAL_BEFORE"))||stages.size()!=2)throw new IllegalStateException("Actual caller/removal target not reached: "+outcome+" "+returned+" "+get(h,"exceptionLog"));
      manual.rollback();
      items.add(map("case",outcome+"-"+(prefix?"prefix":"pending"),"action",outcome,"checkpoint",prefix,"definitionXml",xmlOf(xml),"rootScript",rootScript,"parameters",params,"before",before,"durable",MixedWriteEndingsProbe.data(auto),"stages",stages,"callerReturn",returned,"choiceStack",System.getProperty("o09.choice.stack"),"closed",session.closed,"exceptionTrace",get(h,"exceptionLog").toString(),"notifications",OwnerOutcomesProbe.notifications()-notice));
    }
    out.put("removalEndings",items);
  }
}
