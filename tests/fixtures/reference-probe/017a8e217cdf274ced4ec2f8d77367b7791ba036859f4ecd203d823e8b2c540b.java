import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import javax.script.ScriptEngine;
import javax.script.ScriptEngineFactory;
import javax.script.ScriptEngineManager;

/**
 * Research-only Nashorn numeric boxing probe. It uses a temporary Derby database and never opens
 * an original project. Java is an oracle for this tool, not an ordinary Web runtime dependency.
 */
public final class NumberProvenanceProbe {
  private final List<Object> cases = new ArrayList<Object>();

  public static final class Recorder {
    private final NumberProvenanceProbe owner;
    Recorder(NumberProvenanceProbe owner) { this.owner = owner; }

    /** Object is intentional: this is the same Java conversion point as HashMap.put(String,Object). */
    public void capture(String family, String id, Object value, String scriptType, String zeroSign) {
      owner.capture(family, id, value, scriptType, zeroSign, "nashorn-to-java-object");
    }
  }

  public static final class CallBoundary {
    private final NumberProvenanceProbe owner;
    private final HashMap<String,Object> parmMap = new HashMap<String,Object>();
    CallBoundary(NumberProvenanceProbe owner) { this.owner = owner; }
    public HashMap<String,Object> getParmMap() { return parmMap; }
    public void reset() { parmMap.clear(); }
    public void callFunction(String id) {
      owner.capture("map-call", id, parmMap.get("VALUE"), "host-map-value", "", "HashMap.put/callFunction");
    }
  }

  private static Map<String,Object> map(Object... pairs) {
    Map<String,Object> result = new LinkedHashMap<String,Object>();
    for (int index = 0; index < pairs.length; index += 2)
      result.put(String.valueOf(pairs[index]), pairs[index + 1]);
    return result;
  }

  private static String valueText(Object value) {
    if (value == null) return "null";
    if (value instanceof BigDecimal) return ((BigDecimal)value).toPlainString();
    if (value instanceof Double) return Double.toString(((Double)value).doubleValue());
    if (value instanceof Float) return Float.toString(((Float)value).floatValue());
    return String.valueOf(value);
  }

  private void capture(String family, String id, Object value, String scriptType, String zeroSign,
      String transition) {
    Map<String,Object> item = map(
      "family", family,
      "id", id,
      "javaClass", value == null ? "null" : value.getClass().getName(),
      "javaText", valueText(value),
      "scriptType", scriptType,
      "zeroSign", zeroSign,
      "transition", transition
    );
    if (value instanceof Double)
      item.put("doubleBits", String.format("%016x", Double.doubleToRawLongBits(((Double)value).doubleValue())));
    cases.add(item);
  }

  private void captureHost(String family, String id, Object value, String transition) {
    capture(family, id, value, "host-value", "", transition);
  }

  private static String script() {
    return String.join("\n", Arrays.asList(
      "var HashMap=Java.type('java.util.HashMap');",
      "function zeroSign(value){return value===0?(1/value===Infinity?'positive':(1/value===-Infinity?'negative':'other')):'';}",
      "function cap(family,id,value){probe.capture(family,id,value,String(typeof value),zeroSign(value));}",
      "function mapCap(id,value){var m=new HashMap();m.put('VALUE',value);cap('map-put-get',id,m.get('VALUE'));}",
      "cap('literal','null',null);",
      "cap('literal','integer-zero',0); cap('literal','decimal-zero',0.0); cap('literal','negative-zero',-0);",
      "cap('literal','integer-one',1); cap('literal','decimal-one',1.0); cap('literal','negative-one',-1);",
      "cap('boundary','int32-max',2147483647); cap('boundary','int32-overflow',2147483648);",
      "cap('boundary','unary-int32-min',-2147483648); cap('boundary','below-int32-min',-2147483649);",
      "cap('boundary','unsafe-literal-9007199254740993',9007199254740993); cap('literal','fraction',0.5);",
      "cap('conversion','Number-zero',Number(0)); cap('conversion','Number-string-zero',Number('0'));",
      "cap('conversion','parseInt-zero',parseInt('0',10)); cap('conversion','parseFloat-zero',parseFloat('0'));",
      "cap('conversion','Math-floor-zero',Math.floor(0)); cap('conversion','Math-round-zero',Math.round(0));",
      "cap('operator','subtract-zero',1-1); cap('operator','add-zero',-1+1); cap('operator','multiply-zero',1*0);",
      "cap('operator','divide-one',1/1); cap('operator','remainder-zero',1%1); cap('operator','unary-plus-zero',+0);",
      "cap('operator','unary-minus-zero',-0); cap('operator','bitwise-zero',0|0);",
      "cap('operator','decimal-add-zero',0.0+0); cap('operator','decimal-subtract-zero',0.0-0);",
      "var globalValue=0;cap('variable','global-integer',globalValue);globalValue=0.0;cap('variable','global-double',globalValue);",
      "if(true)globalValue=0;else globalValue=0.0;cap('branch','global-mixed-true',globalValue);",
      "if(false)globalValue=0;else globalValue=0.0;cap('branch','global-mixed-false',globalValue);",
      "function retInt(){return 0;} function retDouble(){return 0.0;} function identity(v){return v;}",
      "function branchReturn(flag){if(flag)return 0;return 0.0;}",
      "function localBranch(flag){var value;if(flag)value=0;else value=0.0;return value;}",
      "function subtract(a,b){return a-b;} function plus(a,b){return a+b;}",
      "cap('function','return-integer',retInt()); cap('function','return-double',retDouble());",
      "cap('function','identity-integer-first',identity(0)); cap('function','identity-double-second',identity(0.0));",
      "cap('function','identity-double-third',identity(0.0)); cap('function','identity-integer-fourth',identity(0));",
      "cap('function','mixed-return-true',branchReturn(true)); cap('function','mixed-return-false',branchReturn(false));",
      "cap('function','mixed-local-true',localBranch(true)); cap('function','mixed-local-false',localBranch(false));",
      "cap('function','parameter-subtract-int',subtract(1,1)); cap('function','parameter-subtract-double',subtract(1.0,1.0));",
      "cap('function','parameter-plus-int',plus(-1,1)); cap('function','parameter-plus-double',plus(-1.0,1.0));",
      "var object={integer:0,decimal:0.0};cap('storage','object-integer',object.integer);cap('storage','object-double',object.decimal);",
      "var mixedArray=[0,0.0];cap('storage','mixed-array-integer-slot',mixedArray[0]);cap('storage','mixed-array-double-slot',mixedArray[1]);",
      "var source=new HashMap();source.put('integer',0);source.put('double',0.0);",
      "cap('map','get-integer',source.get('integer'));cap('map','get-double',source.get('double'));",
      "var copied=new HashMap();copied.putAll(source);cap('map','putAll-integer',copied.get('integer'));cap('map','putAll-double',copied.get('double'));",
      "copied.put('integer',0.0);cap('map','replacement-double',copied.get('integer'));copied.clear();cap('map','clear-missing',copied.get('integer'));",
      "mapCap('literal-integer',0);mapCap('literal-double',0.0);var mapVariable=0.0;mapCap('variable-double',mapVariable);",
      "mapCap('function-integer',retInt());mapCap('function-mixed-return',branchReturn(true));mapCap('subtraction',1-1);",
      "mapCap('map-get-integer',source.get('integer'));mapCap('map-get-double',source.get('double'));",
      "callBoundary.reset();callBoundary.getParmMap().put('VALUE',0);callBoundary.callFunction('literal-integer');",
      "callBoundary.reset();callBoundary.getParmMap().put('VALUE',0.0);callBoundary.callFunction('literal-double');",
      "callBoundary.reset();callBoundary.getParmMap().put('VALUE',-0);callBoundary.callFunction('negative-zero');",
      "var callVariable=0.0;callBoundary.reset();callBoundary.getParmMap().put('VALUE',callVariable);callBoundary.callFunction('variable-double');",
      "callBoundary.reset();callBoundary.getParmMap().put('VALUE',retInt());callBoundary.callFunction('function-integer');",
      "callBoundary.reset();callBoundary.getParmMap().put('VALUE',branchReturn(true));callBoundary.callFunction('function-mixed-return');",
      "callBoundary.reset();callBoundary.getParmMap().put('VALUE',1-1);callBoundary.callFunction('subtraction');",
      "var callCopy=new HashMap();callCopy.put('VALUE',0.0);callBoundary.reset();callBoundary.getParmMap().putAll(callCopy);callBoundary.callFunction('putAll-double');",
      "callBoundary.reset();callBoundary.getParmMap().put('VALUE',null);callBoundary.callFunction('null');",
      "callBoundary.reset();callBoundary.getParmMap().put('VALUE','0');callBoundary.callFunction('string-zero');",
      "callBoundary.reset();callBoundary.getParmMap().put('VALUE',hostExactLong);callBoundary.callFunction('exact-host-Long');",
      "callBoundary.reset();callBoundary.getParmMap().put('VALUE',dbLongExact);callBoundary.callFunction('exact-db-Long');",
      "cap('host','Integer-identity',hostInteger);cap('host','Long-identity',hostLong);cap('host','Double-identity',hostDouble);",
      "cap('host','Long-exact-identity',hostExactLong);cap('host-operation','Long-zero-plus-zero',hostLong+0);",
      "cap('host-operation','Long-zero-minus-zero',hostLong-0);cap('host-operation','Long-exact-plus-zero',hostExactLong+0);",
      "var hostMap=new HashMap();hostMap.put('VALUE',hostExactLong);cap('host-map','Long-exact-map-get',hostMap.get('VALUE'));",
      "cap('db-script','INTEGER-identity',dbInteger);cap('db-script','BIGINT-zero-identity',dbLongZero);",
      "cap('db-script','BIGINT-exact-identity',dbLongExact);cap('db-script','DOUBLE-zero-identity',dbDouble);",
      "cap('db-script','DECIMAL-zero-identity',dbDecimal);cap('db-script','BIGINT-exact-plus-zero',dbLongExact+0);",
      "var inc=0;cap('mutation','pre-increment',++inc);inc=0;cap('mutation','post-increment-result',inc++);cap('mutation','post-increment-value',inc);",
      "var incd=0.0;cap('mutation','double-pre-increment',++incd);incd=0.0;cap('mutation','double-post-increment-result',incd++);cap('mutation','double-post-increment-value',incd);"
    ));
  }

  private Map<String,Object> databaseValues(Path folder) throws Exception {
    Class.forName("org.apache.derby.jdbc.EmbeddedDriver");
    String url = "jdbc:derby:" + folder.resolve("number-provenance-db").toString() + ";create=true";
    Connection connection = DriverManager.getConnection(url);
    try {
      Statement statement = connection.createStatement();
      statement.executeUpdate("create table PROVENANCE (I integer, L0 bigint, LX bigint, D double, N decimal(31,1), NI integer, NL bigint, ND double)");
      PreparedStatement insert = connection.prepareStatement("insert into PROVENANCE values (?,?,?,?,?,?,?,?)");
      insert.setInt(1, 0);
      insert.setLong(2, 0L);
      insert.setLong(3, 9007199254740993L);
      insert.setDouble(4, 0.0d);
      insert.setBigDecimal(5, new BigDecimal("0.0"));
      insert.setNull(6, java.sql.Types.INTEGER);
      insert.setNull(7, java.sql.Types.BIGINT);
      insert.setNull(8, java.sql.Types.DOUBLE);
      insert.executeUpdate();
      ResultSet result = statement.executeQuery("select * from PROVENANCE");
      if (!result.next()) throw new IllegalStateException("Temporary DB row missing");
      Map<String,Object> values = new LinkedHashMap<String,Object>();
      for (String column : Arrays.asList("I", "L0", "LX", "D", "N", "NI", "NL", "ND"))
        values.put(column, result.getObject(column));
      values.put("NATIVE_INTEGER_LONG", Long.valueOf(result.getLong("I")));
      values.put("NATIVE_DOUBLE", Double.valueOf(result.getDouble("D")));
      values.put("NATIVE_DECIMAL_DOUBLE", Double.valueOf(result.getBigDecimal("N").doubleValue()));
      values.put("NATIVE_NULL_INTEGER", "0");
      values.put("NATIVE_NULL_DOUBLE", "0.0");
      result.close();
      statement.close();
      insert.close();
      return values;
    } finally {
      connection.close();
      try { DriverManager.getConnection("jdbc:derby:;shutdown=true"); } catch (Exception expected) { }
    }
  }

  private Map<String,Object> run(Path output) throws Exception {
    Path folder = Files.createTempDirectory(output.toAbsolutePath().getParent(), "number-provenance-");
    Map<String,Object> db = databaseValues(folder);
    for (Map.Entry<String,Object> entry : db.entrySet())
      captureHost("db-host", entry.getKey(), entry.getValue(), "JDBC/native-row");

    ScriptEngine engine = new ScriptEngineManager().getEngineByName("nashorn");
    if (engine == null) throw new IllegalStateException("Nashorn engine unavailable");
    ScriptEngineFactory factory = engine.getFactory();
    engine.put("probe", new Recorder(this));
    engine.put("callBoundary", new CallBoundary(this));
    engine.put("hostInteger", Integer.valueOf(0));
    engine.put("hostLong", Long.valueOf(0L));
    engine.put("hostDouble", Double.valueOf(0.0d));
    engine.put("hostExactLong", Long.valueOf(9007199254740993L));
    engine.put("dbInteger", db.get("I"));
    engine.put("dbLongZero", db.get("L0"));
    engine.put("dbLongExact", db.get("LX"));
    engine.put("dbDouble", db.get("D"));
    engine.put("dbDecimal", db.get("N"));
    engine.eval(script());

    return map(
      "format", "xtea-number-provenance-native-raw",
      "version", Integer.valueOf(1),
      "java", map(
        "version", System.getProperty("java.version"),
        "vendor", System.getProperty("java.vendor"),
        "vm", System.getProperty("java.vm.name")
      ),
      "nashorn", map(
        "engine", factory.getEngineName(),
        "engineVersion", factory.getEngineVersion(),
        "language", factory.getLanguageName(),
        "languageVersion", factory.getLanguageVersion()
      ),
      "caseCount", Integer.valueOf(cases.size()),
      "cases", cases
    );
  }

  private static String json(Object value) {
    if (value == null) return "null";
    if (value instanceof String) return "\"" + escape((String)value) + "\"";
    if (value instanceof Number || value instanceof Boolean) return String.valueOf(value);
    if (value instanceof Map) {
      StringBuilder text = new StringBuilder("{");
      boolean first = true;
      for (Object raw : ((Map<?,?>)value).entrySet()) {
        Map.Entry<?,?> entry = (Map.Entry<?,?>)raw;
        if (!first) text.append(',');
        first = false;
        text.append(json(String.valueOf(entry.getKey()))).append(':').append(json(entry.getValue()));
      }
      return text.append('}').toString();
    }
    if (value instanceof Iterable) {
      StringBuilder text = new StringBuilder("[");
      boolean first = true;
      for (Object item : (Iterable<?>)value) {
        if (!first) text.append(',');
        first = false;
        text.append(json(item));
      }
      return text.append(']').toString();
    }
    throw new IllegalArgumentException("Unsupported JSON value: " + value.getClass().getName());
  }

  private static String escape(String value) {
    StringBuilder text = new StringBuilder();
    for (int index = 0; index < value.length(); index++) {
      char ch = value.charAt(index);
      if (ch == '"' || ch == '\\') text.append('\\').append(ch);
      else if (ch == '\b') text.append("\\b");
      else if (ch == '\f') text.append("\\f");
      else if (ch == '\n') text.append("\\n");
      else if (ch == '\r') text.append("\\r");
      else if (ch == '\t') text.append("\\t");
      else if (ch < 32) text.append(String.format("\\u%04x", Integer.valueOf(ch)));
      else text.append(ch);
    }
    return text.toString();
  }

  public static void main(String[] args) throws Exception {
    if (args.length != 1) throw new IllegalArgumentException("Usage: NumberProvenanceProbe <output.json>");
    Path output = Paths.get(args[0]).toAbsolutePath();
    Map<String,Object> result = new NumberProvenanceProbe().run(output);
    Files.write(output, (json(result) + "\n").getBytes(StandardCharsets.UTF_8));
    System.out.println(json(map("output", output.toString(), "caseCount", result.get("caseCount"))));
  }
}
