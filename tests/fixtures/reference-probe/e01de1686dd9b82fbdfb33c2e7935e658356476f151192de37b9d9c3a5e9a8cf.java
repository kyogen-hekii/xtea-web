package xeadDriver;

import java.sql.Connection;
import java.sql.Statement;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import sun.misc.Unsafe;
import static xeadDriver.DriverProbe.*;

/** Generated read SQL against retained metadata with a physically absent test relation. */
public final class JdbcReadEndingsProbe {
  static String callerScript(String function, boolean checkpoint) {
    return "instance.createTableOperator(\"INSERT INTO AE_PENDING (ID) VALUES(1)\").execute();"+
      (checkpoint?"instance.commit();":"")+
      "instance.callFunction('"+function+"');var op=instance.createTableOperator('Select','AE_PENDING');op.setOrderBy('ID');var pending=[];while(op.next())pending.push(Number(op.getValueOf('ID')));var audit=instance.createTableOperator('Select','AE_AUDIT');audit.setOrderBy('ID');var auditIds=[];while(audit.next())auditIds.push(Number(audit.getValueOf('ID')));instance.getReturnMap().put('CALLER_INSIDE',JSON.stringify({pending:pending,audit:auditIds}));instance.getReturnMap().put('CALLER_AFTER','yes');instance.rollback();";
  }

  static void run(Session original, Connection manual, Connection auto, Unsafe unsafe, Map<String,Object> out) throws Exception {
    try (Statement s=auto.createStatement()) {
      s.execute("CREATE TABLE AE_ROWS(ID INTEGER PRIMARY KEY,LABEL VARCHAR(40),UPDCOUNTER INTEGER,LOOK_ID CHAR(8))");
      s.execute("CREATE TABLE AE_PENDING(ID INTEGER PRIMARY KEY)");
      s.execute("CREATE TABLE AE_AUDIT(ID INTEGER PRIMARY KEY)");
      s.execute("CREATE TABLE RE_LOOK(ID CHAR(8) PRIMARY KEY,LABEL VARCHAR(40))");
      s.execute("CREATE TABLE RE_HEAD(ID CHAR(8) PRIMARY KEY,LOOK_ID CHAR(8),LABEL VARCHAR(40))");
      for (String id:Arrays.asList("RE_ROWS","RE_NOTES")) s.execute("CREATE TABLE "+id+"(OWNER CHAR(8),SEQ CHAR(8),LOOK_ID CHAR(8),LABEL VARCHAR(40),PRIMARY KEY(OWNER,SEQ))");
      s.execute("INSERT INTO AE_ROWS VALUES(1,'before',0,'known')");
      s.execute("INSERT INTO RE_LOOK VALUES('known','reference')");
      s.execute("INSERT INTO RE_HEAD VALUES('head','known','before')");
      s.execute("INSERT INTO RE_ROWS VALUES('head','1','known','detail')");
    }
    List<Object> results=new ArrayList<Object>();
    for (String type:Arrays.asList("XF100","XF110","XF200","XF300","XF310")) {
      boolean header=ReferencePhaseEndingsProbe.header(type);
      List<String> roles=new ArrayList<String>(Arrays.asList("control","primary","reference"));
      if (header) roles.add("detail");
      for (String role:roles) for (boolean checkpoint:new boolean[]{false,true}) {
        manual.rollback();
        try (Statement s=auto.createStatement()) {
          s.execute("DELETE FROM AE_PENDING");
          s.execute("DELETE FROM AE_AUDIT");
        }
        Document source=ReferencePhaseEndingsProbe.definition(type);
        String primary=header?"RE_HEAD":"AE_ROWS";
        Element table=ReferencePhaseEndingsProbe.table(source,primary);
        batchScript(source,table,"before-reference-effect","AR","BR(HR)","instance.createTableOperator(\"INSERT INTO AE_AUDIT (ID) VALUES(2)\").execute();instance.getReturnMap().put('BEFORE_REFERENCE','yes');");
        String missing=role.equals("primary")?primary:role.equals("reference")?"RE_LOOK":role.equals("detail")?"RE_ROWS":"";
        AutomaticOwnerEndingsProbe.install(original,source);
        OwnerOutcomesProbe.SessionAdapter session=OwnerOutcomesProbe.session(original,unsafe);
        HashMap<String,Object> params=new HashMap<String,Object>();
        params.put("ID",header?"head":Integer.valueOf(1));
        params.put("INSTANCE_MODE","EDIT");
        Element fn=(Element)source.getElementsByTagName("Function").item(0);
        Object owner=AutomaticOwnerEndingsProbe.owner(type,session,unsafe,fn,params);
        session.entry=(parameters)->{
          set(owner,"parmMap_",parameters);
          AutomaticOwnerEndingsProbe.enter(type,owner,session);
          return (HashMap<String,Object>)get(owner,"returnMap_");
        };
        String script=callerScript(fn.getAttribute("ID"),checkpoint);
        Map<String,Object> before=AutomaticOwnerEndingsProbe.data(auto);
        if (!missing.isEmpty()) try (Statement s=auto.createStatement()) {s.execute("RENAME TABLE "+missing+" TO AE_RETAINED");}
        String sqlState="";
        if (!missing.isEmpty()) try (Statement s=auto.createStatement()) {s.executeQuery("SELECT * FROM "+missing).close();}
        catch (SQLException e) {sqlState=e.getSQLState();}
        if (!missing.isEmpty() && !sqlState.equals("42X05")) throw new IllegalStateException("Expected missing relation SQLSTATE42X05, got "+sqlState);
        int notice=OwnerOutcomesProbe.notifications();
        OwnerOutcomesProbe.Function root=OwnerOutcomesProbe.function(session,unsafe,OwnerOutcomesProbe.definition("AE_ROOT",script));
        HashMap<String,Object> returned;
        try {returned=root.execute(params);} finally {
          manual.rollback();
          if (!missing.isEmpty()) try (Statement s=auto.createStatement()) {s.execute("RENAME TABLE AE_RETAINED TO "+missing);}
        }
        String trace=get(owner,"exceptionLog").toString();
        String processLog=get(owner,"processLog").toString();
        if (!missing.isEmpty() && !processLog.contains("Table/View '"+missing+"' does not exist")) throw new IllegalStateException(type+" "+role+" did not log the expected actual JDBC failure: "+processLog+" "+trace+" "+returned);
        if (session.calls.size()!=1 || session.lastChildReturn==null || returned.get("CALLER_AFTER")==null) throw new IllegalStateException("Actual caller did not resume: "+type+" "+role+" "+get(root,"exceptionLog"));
        results.add(map("case",type+"-"+role+"-"+(checkpoint?"prefix":"pending"),"owner",type,"role",role,"missing",missing,"sqlState",sqlState,"checkpoint",checkpoint,"definitionXml",xmlOf(source),"rootScript",script,"parameters",params,"before",before,"durable",AutomaticOwnerEndingsProbe.data(auto),"childReturn",session.lastChildReturn,"callerReturn",returned,"closed",session.closed,"notifications",OwnerOutcomesProbe.notifications()-notice,"notificationStacks",OwnerOutcomesProbe.notificationStacks(notice),"exceptionTrace",trace,"rootException",get(root,"exceptionLog").toString()));
      }
    }
    out.put("jdbcReadEndings",results);
  }
}
