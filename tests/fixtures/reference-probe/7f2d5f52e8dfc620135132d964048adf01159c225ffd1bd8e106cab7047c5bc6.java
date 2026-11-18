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

/** Runs actual owner reads and detail-entry AS; only definition/presentation/dispatch setup is supplied. */
public final class ReferencePhaseEndingsProbe {
  static Element table(Document doc, String id) {
    for (int i=0; i<doc.getElementsByTagName("Table").getLength(); i++) {
      Element item=(Element)doc.getElementsByTagName("Table").item(i);
      if (id.equals(item.getAttribute("ID"))) return item;
    }
    throw new IllegalArgumentException(id);
  }

  static boolean header(String owner) {return owner.equals("XF300") || owner.equals("XF310");}

  static Document definition(String type) throws Exception {
    Document source=AutomaticOwnerEndingsProbe.definition(type);
    if (header(type)) return source;
    Element t=table(source,"AE_ROWS");
    t.appendChild(source.importNode(element(field("LOOK_ID","CHAR",8,3)),true));
    t.appendChild(source.importNode(element("<Refer ToTable='RE_LOOK' TableAlias='HR' Fields='LABEL' WithKeyFields='AE_ROWS.LOOK_ID' ToKeyFields='ID' Optional='T' Order='0'/>"),true));
    source.getDocumentElement().appendChild(source.importNode(table(HeaderOwnerEventsProbe.definition(false),"RE_LOOK"),true));
    Element fn=(Element)source.getElementsByTagName("Function").item(0);
    String tag=type.equals("XF200")?"Field":"Column";
    for (String name:Arrays.asList("AE_ROWS.LOOK_ID","HR.LABEL")) {
      Element member=source.createElement(tag);
      member.setAttribute("DataSource",name);
      member.setAttribute("Order",Integer.toString(fn.getElementsByTagName(tag).getLength()));
      fn.appendChild(member);
    }
    for (String phase:Arrays.asList("BR()","BR(HR)","AR(HR)","AR()")) {
      String script="var m=instance.getReturnMap();m.put('TRACE',String(m.get('TRACE')||'')+'AR/"+phase+"|');";
      batchScript(source,t,"trace-"+phase,"AR",phase,script);
    }
    return source;
  }

  static void run(Session original,Connection manual,Connection auto,Unsafe unsafe,Map<String,Object> output) throws Exception {
    run(original,manual,auto,unsafe,output,false);
  }

  static void run(Session original,Connection manual,Connection auto,Unsafe unsafe,Map<String,Object> output,boolean detail) throws Exception {
    try (Statement s=auto.createStatement()) {
      s.execute("CREATE TABLE AE_ROWS(ID INTEGER PRIMARY KEY,LABEL VARCHAR(40),UPDCOUNTER INTEGER,LOOK_ID CHAR(8))");
      s.execute("CREATE TABLE AE_PENDING(ID INTEGER PRIMARY KEY)");
      s.execute("CREATE TABLE AE_AUDIT(ID INTEGER PRIMARY KEY)");
      s.execute("CREATE TABLE RE_LOOK(ID CHAR(8) PRIMARY KEY,LABEL VARCHAR(40))");
      s.execute("INSERT INTO RE_LOOK VALUES('known','reference')");
      s.execute("CREATE TABLE RE_HEAD(ID CHAR(8) PRIMARY KEY,LOOK_ID CHAR(8),LABEL VARCHAR(40))");
      for (String id:Arrays.asList("RE_ROWS","RE_NOTES")) s.execute("CREATE TABLE "+id+"(OWNER CHAR(8),SEQ CHAR(8),LOOK_ID CHAR(8),LABEL VARCHAR(40),PRIMARY KEY(OWNER,SEQ))");
      if (!detail) s.execute("INSERT INTO RE_ROWS VALUES('head','1','known','detail one')");
    }
    List<Object> results=new ArrayList<Object>();
    for (String type:detail?Arrays.asList("XF300","XF310"):Arrays.asList("XF100","XF110","XF200","XF300","XF310")) {
      String alias=detail?"DR":"HR";
      List<String> phases=new ArrayList<String>(Arrays.asList("BR("+alias+")","AR("+alias+")","AR()"));
      if (detail) phases.add(0,"BR()");
      else if (header(type)) phases.add("AS()");
      for (String phase:phases) for (String action:Arrays.asList("normal","script-error","cancel","return99","miss")) for (boolean checkpoint:new boolean[]{false,true}) {
        if (action.equals("miss") && phase.equals("AS()")) continue;
        manual.rollback();
        try (Statement s=auto.createStatement()) {
          for (String name:Arrays.asList("AE_PENDING","AE_AUDIT","AE_ROWS","RE_HEAD")) s.execute("DELETE FROM "+name);
          String key=action.equals("miss")?"missing":"known";
          s.execute("INSERT INTO AE_ROWS VALUES(1,'before',0,'"+key+"')");
          s.execute("INSERT INTO RE_HEAD VALUES('head','"+(detail?"known":key)+"','before')");
          if (detail) {
            s.execute("DELETE FROM RE_ROWS");
            s.execute("INSERT INTO RE_ROWS VALUES('head','1','"+key+"','detail one')");
          }
        }
        Document source=definition(type);
        Element primary=table(source,detail?"RE_ROWS":header(type)?"RE_HEAD":"AE_ROWS");
        String body="instance.createTableOperator(\"INSERT INTO AE_AUDIT (ID) VALUES(2)\").execute();instance.getReturnMap().put('BODY_BEFORE','yes');"+
          (phase.startsWith("BR(")?"":"instance.getReturnMap().put('REF_VALUE',String("+alias+"_LABEL.getValue()));")+
          (action.equals("script-error")?"throw Error('reference phase read failure');":action.equals("cancel")?"instance.cancelWithMessage('');":action.equals("return99")?"instance.getReturnMap().put('RETURN_CODE','99');":"")+
          "instance.getReturnMap().put('BODY_AFTER','yes');";
        batchScript(source,primary,"reference-phase-ending","AR",phase,body);
        AutomaticOwnerEndingsProbe.install(original,source);
        OwnerOutcomesProbe.SessionAdapter session=OwnerOutcomesProbe.session(original,unsafe);
        HashMap<String,Object> params=new HashMap<String,Object>();
        params.put("ID",header(type)?"head":Integer.valueOf(1));
        params.put("INSTANCE_MODE","EDIT");
        Element fn=(Element)source.getElementsByTagName("Function").item(0);
        Object owner=AutomaticOwnerEndingsProbe.owner(type,session,unsafe,fn,params);
        session.entry=(parameters)->{
          set(owner,"parmMap_",parameters);
          AutomaticOwnerEndingsProbe.enter(type,owner,session);
          return (HashMap<String,Object>)get(owner,"returnMap_");
        };
        String script="function view(){var result={pending:[],audit:[]};var tables=['AE_PENDING','AE_AUDIT'];for(var index=0;index<tables.length;index++){var table=tables[index],op=instance.createTableOperator('Select',table);op.setOrderBy('ID');while(op.next())result[table==='AE_PENDING'?'pending':'audit'].push({ID:Number(op.getValueOf('ID'))});}return result;}instance.createTableOperator(\"INSERT INTO AE_PENDING (ID) VALUES(1)\").execute();"+
          (checkpoint?"instance.commit();":"")+
          "instance.callFunction('"+fn.getAttribute("ID")+"');instance.getReturnMap().put('CALLER_AFTER','yes');instance.getReturnMap().put('CALLER_INSIDE',JSON.stringify(view()));instance.rollback();";
        int notices=OwnerOutcomesProbe.notifications();
        Map<String,Object> before=AutomaticOwnerEndingsProbe.data(auto);
        OwnerOutcomesProbe.Function root=OwnerOutcomesProbe.function(session,unsafe,OwnerOutcomesProbe.definition("AE_ROOT",script));
        HashMap<String,Object> returned=root.execute(params);
        if (session.calls.size()!=1 || session.lastChildReturn==null || returned.get("CALLER_AFTER")==null) throw new IllegalStateException("Actual caller did not resume: "+type+" "+phase+" "+action+" "+get(root,"exceptionLog"));
        boolean reached=!(action.equals("miss")&&phase.equals("AR("+alias+")"));
        if (reached!=returned.containsKey("BODY_BEFORE")) throw new IllegalStateException("Unexpected reference admission: "+type+" "+phase+" "+action+" "+get(owner,"exceptionLog")+" "+returned);
        Map<String,Object> inside=AutomaticOwnerEndingsProbe.data(manual);
        manual.rollback();
        results.add(map("case",type+"-"+phase.replace("(","-").replace(")","").replaceAll("-$","")+"-"+action+"-"+(checkpoint?"prefix":"pending"),"owner",type,"phase",phase,"action",action,"checkpoint",checkpoint,"definitionXml",xmlOf(source),"rootScript",script,"parameters",params,"before",before,"inside",inside,"durable",AutomaticOwnerEndingsProbe.data(auto),"childReturn",session.lastChildReturn,"callerReturn",returned,"closed",session.closed,"notifications",OwnerOutcomesProbe.notifications()-notices,"notificationStacks",OwnerOutcomesProbe.notificationStacks(notices),"exceptionTrace",get(owner,"exceptionLog").toString(),"rootException",get(root,"exceptionLog").toString()));
      }
    }
    output.put(detail?"detailReferenceEndings":"referencePhaseEndings",results);
  }
}
