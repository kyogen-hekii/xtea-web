package xeadDriver;

import java.io.ByteArrayInputStream;
import java.lang.reflect.Field;
import java.lang.reflect.Modifier;
import java.lang.reflect.Proxy;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import javax.script.ScriptEngineManager;
import javax.xml.parsers.DocumentBuilderFactory;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import sun.misc.Unsafe;

/** Research only: invoke distribution classes against a fresh Derby DB; no application DB or GUI. */
public final class RangeKeyProbe {
  static void set(Object target, String name, Object value) throws Exception {
    Field field = target.getClass().getDeclaredField(name);
    field.setAccessible(true);
    field.set(target, value);
  }
  static String field(String id, String type, String options, int order) {
    return "<Field ID='" + id + "' Name='" + id + "' Type='" + type + "' Size='30' Decimal='0' Nullable='F' Order='" + order + "' TypeOptions='" + options + "'/>";
  }
  static String script(String name, String phase, int order) {
    return "<Script Name='" + name + "' EventP='AR' EventR='" + phase + "' Order='" + order + "' Text=\"instance.setProcessLog('" + name + "');\"/>";
  }
  static void emit(String key, Object value) { System.out.println("U04|" + key + "|" + String.valueOf(value)); }
  static class NullInput extends XFTableOperator {
    String nullField;
    NullInput() throws Exception { super(null, null, "Select", "RANGES"); }
    public Object getValueOf(String field) {
      if (field.equals(nullField)) return null;
      return field.equals("ENTITY") ? "A" : Integer.valueOf(10);
    }
  }
  public static void main(String[] args) throws Exception {
    Class.forName("org.apache.derby.jdbc.EmbeddedDriver");
    String url = "jdbc:derby:" + Files.createTempDirectory("xtea-u04-db-").resolve("db") + ";create=true";
    try (Connection connection = DriverManager.getConnection(url)) {
      try (Statement sql = connection.createStatement()) {
        sql.execute("CREATE TABLE RANGES (ENTITY VARCHAR(20), STARTNO INT, ENDVAL INT, STATUS CHAR(1), TITLE VARCHAR(20), PRIMARY KEY(ENTITY,STARTNO))");
        sql.execute("INSERT INTO RANGES VALUES ('A',10,99,'Y','first'),('A',20,98,'N','inactive'),('A',30,97,'Y','last'),('B',15,96,'Y','other')");
        sql.execute("CREATE TABLE SOURCES (ID VARCHAR(20) PRIMARY KEY, ENTITY VARCHAR(20), ATNO INT)");
        sql.execute("INSERT INTO SOURCES VALUES ('EXACT', 'A',20),('BETWEEN', 'A',15),('FIRST', 'A',10)");
      }
      String xml = "<System><Table ID='RANGES' Name='RANGES' UpdateCounter='*NONE' RangeKey='STARTNO;VEND' ActiveWhere=\"STATUS='Y'\">"
        + field("ENTITY", "VARCHAR", "", 1) + field("STARTNO", "INTEGER", "", 2)
        + field("ENDVAL", "INTEGER", "", 3) + field("STATUS", "CHAR", "", 4)
        + field("TITLE", "VARCHAR", "", 5) + field("VEND", "INTEGER", "VIRTUAL", 6)
        + "<Key Type='PK' Fields='ENTITY;STARTNO'/></Table>"
        + "<Table ID='SOURCES' Name='SOURCES' UpdateCounter='*NONE'>"
        + field("ID", "VARCHAR", "", 1) + field("ENTITY", "VARCHAR", "", 2) + field("ATNO", "INTEGER", "", 3)
        + "<Key Type='PK' Fields='ID'/><Refer ToTable='RANGES' TableAlias='JOINED' Order='1' Fields='TITLE;ENDVAL;VEND' ToKeyFields='ENTITY;STARTNO' WithKeyFields='SOURCES.ENTITY;SOURCES.ATNO' OrderBy='STARTNO(D)' Optional='T'/>"
        + script("primary", "BR()", 1) + script("before", "BR(JOINED)", 2)
        + script("after", "AR(JOINED)", 3) + script("done", "AR()", 4) + "</Table></System>";
      DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
      factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
      Document document = factory.newDocumentBuilder().parse(new ByteArrayInputStream(xml.getBytes(StandardCharsets.UTF_8)));
      Field unsafeField = Unsafe.class.getDeclaredField("theUnsafe"); unsafeField.setAccessible(true);
      Session session = (Session)((Unsafe)unsafeField.get(null)).allocateInstance(Session.class);
      for (Field f : Session.class.getDeclaredFields())
        if (!Modifier.isStatic(f.getModifiers()) && f.getType() == String.class) set(session, f.getName(), "");
      set(session, "domDocument", document); set(session, "tableList", document.getElementsByTagName("Table"));
      set(session, "databaseName", url); set(session, "connectionAutoCommit", connection);
      set(session, "connectionManualCommit", connection); set(session, "scriptEngineManager", new ScriptEngineManager());
      final List<String> trace = new ArrayList<String>();
      XFScriptable instance = (XFScriptable)Proxy.newProxyInstance(RangeKeyProbe.class.getClassLoader(), new Class<?>[]{XFScriptable.class}, (proxy, method, values) -> {
        String name = method.getName();
        if (name.equals("getSession")) return session;
        if (name.equals("createTableOperator")) {
          trace.add("SQL:" + values[0]);
          return values.length == 1 ? new XFTableOperator(session, null, (String)values[0]) : new XFTableOperator(session, null, (String)values[0], (String)values[1]);
        }
        if (name.equals("setProcessLog")) { trace.add("EVENT:" + values[0]); return null; }
        if (name.equals("getExceptionStream")) return System.err;
        if (name.startsWith("cancel") || name.equals("setErrorAndCloseFunction")) throw new IllegalStateException(name + ": " + Arrays.toString(values));
        if (name.equals("getFunctionID")) return "PROBE";
        if (name.equals("getProcessLog")) return new StringBuffer();
        if (name.equals("toString")) return "RangeKeyProbe";
        throw new UnsupportedOperationException(name);
      });
      Element ranges = session.getTableElement("RANGES");
      for (int start : new int[]{10,20,30}) {
        XFTableOperator row = new XFTableOperator(session, null, "select * from RANGES where ENTITY='A' and STARTNO=" + start);
        if (!row.next()) throw new IllegalStateException("fixture row missing");
        emit("helper-active-" + start, XFUtility.calculateExpireValue(ranges, row, session, null));
      }
      ranges.setAttribute("ActiveWhere", "");
      XFTableOperator row = new XFTableOperator(session, null, "select * from RANGES where ENTITY='A' and STARTNO=10"); row.next();
      emit("helper-unfiltered-10", XFUtility.calculateExpireValue(ranges, row, session, null));
      ranges.setAttribute("ActiveWhere", "STATUS='Y'");
      ranges.setAttribute("RangeKey", "STARTNO;ENDVAL");
      emit("helper-physical-second", XFUtility.calculateExpireValue(ranges, row, session, null));
      for (String field : new String[]{"ENTITY", "STARTNO"}) {
        NullInput input = (NullInput)((Unsafe)unsafeField.get(null)).allocateInstance(NullInput.class);
        input.nullField = field;
        try { XFUtility.calculateExpireValue(ranges, input, session, null); emit("helper-null-" + field, "no error"); }
        catch (Exception error) { emit("helper-null-" + field, error.getClass().getSimpleName()); }
      }
      for (String mode : new String[]{"plain", "annotated"}) {
        if (mode.equals("plain")) { ranges.setAttribute("RangeKey", ""); ranges.setAttribute("ActiveWhere", ""); }
        else { ranges.setAttribute("RangeKey", "STARTNO;VEND"); ranges.setAttribute("ActiveWhere", "STATUS='Y'"); }
        XFTableEvaluator primary = new XFTableEvaluator(instance, "RANGES");
        primary.addKeyValue("ENTITY", "A");
        primary.setOrderBy("STARTNO");
        trace.clear(); int count = primary.select(); List<String> primaryRows = new ArrayList<String>();
        while (primary.next()) primaryRows.add(primary.getValueOf("RANGES_STARTNO") + ":" + primary.getValueOf("RANGES_STATUS") + ":" + primary.getValueOf("RANGES_VEND"));
        emit(mode + "-primary", count + " " + primaryRows + " " + trace);
        for (String id : new String[]{"EXACT", "BETWEEN", "FIRST"}) {
          XFTableEvaluator evaluator = new XFTableEvaluator(instance, "SOURCES"); evaluator.addKeyValue("ID", id);
          trace.clear(); int selected = evaluator.select(); boolean found = evaluator.next();
          emit(mode + "-ref-" + id, selected + " " + found + " " + evaluator.getValueOf("JOINED_TITLE") + ":" + evaluator.getValueOf("JOINED_ENDVAL") + ":" + evaluator.getValueOf("JOINED_VEND") + " " + trace);
        }
      }
      // Deliberately non-unique partial key and hypothetical OrderBy XML attribute: diagnostics
      // for the help's multi-row claim, not evidence that Editor accepts either declaration.
      Element refer = (Element)session.getTableElement("SOURCES").getElementsByTagName("Refer").item(0);
      refer.setAttribute("ToKeyFields", "ENTITY"); refer.setAttribute("WithKeyFields", "SOURCES.ENTITY");
      for (String order : new String[]{"STARTNO", "STARTNO(D)"}) {
        refer.setAttribute("OrderBy", order);
        XFTableEvaluator evaluator = new XFTableEvaluator(instance, "SOURCES"); evaluator.addKeyValue("ID", "FIRST");
        trace.clear(); evaluator.select(); evaluator.next();
        emit("partial-" + order, evaluator.getValueOf("JOINED_TITLE") + " " + trace);
      }
      emit("version", DialogAbout.class.getField("VERSION").get(null));
    }
  }
}
