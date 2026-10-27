import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import javax.script.ScriptEngine;
import javax.script.ScriptEngineManager;

/** Research-only Nashorn observation runner. Input scripts and output are explicit files. */
public final class NumberShadowOracle {
  public static final class Probe {
    private final ScriptEngine engine;
    private final List<String> rows = new ArrayList<String>();
    private final Set<String> ids = new HashSet<String>();
    Probe(ScriptEngine engine) { this.engine = engine; }

    public void capture(String id, Object value, String type) {
      if (!ids.add(id)) throw new IllegalArgumentException("duplicate observation: " + id);
      String kind = value == null ? "null" : value.getClass().getName();
      String text = String.valueOf(value);
      String bits = value instanceof Double
        ? String.format("%016x", Double.doubleToRawLongBits(((Double)value).doubleValue())) : "";
      rows.add("{\"id\":" + quote(id) + ",\"javaClass\":" + quote(kind)
        + ",\"javaText\":" + quote(text) + ",\"scriptType\":" + quote(type)
        + ",\"doubleBits\":" + quote(bits) + "}");
    }

    // A re-entrant engine eval, not the Driver's original executeScript method.
    public void executeScript(String text) throws Exception { engine.eval(text); }
  }

  private static String quote(String value) {
    StringBuilder out = new StringBuilder("\"");
    for (int i = 0; i < value.length(); i++) {
      char c = value.charAt(i);
      if (c == '"' || c == '\\') out.append('\\').append(c);
      else if (c < 32) out.append(String.format("\\u%04x", (int)c));
      else out.append(c);
    }
    return out.append('"').toString();
  }

  public static void main(String[] args) throws Exception {
    if (args.length < 2) throw new IllegalArgumentException("Usage: NumberShadowOracle output.json script.js [later-script.js...]");
    ScriptEngine engine = new ScriptEngineManager().getEngineByName("nashorn");
    if (engine == null) throw new IllegalStateException("Nashorn is unavailable");
    Probe probe = new Probe(engine);
    engine.put("probe", probe);
    engine.put("hostMap", new HashMap<String,Object>());
    engine.put("hostLong", Long.valueOf(9007199254740993L));
    engine.put("hostDouble", Double.valueOf(0.0));
    for (int i = 1; i < args.length; i++) {
      String source = new String(Files.readAllBytes(Paths.get(args[i])), StandardCharsets.UTF_8);
      if (i == 1) source = "function capture(id,value){probe.capture(id,value,String(typeof value));}\n" + source;
      engine.eval(source, engine.getContext());
    }
    String json = "{\"format\":\"xtea-number-shadow-oracle\",\"version\":1,\"java\":"
      + quote(System.getProperty("java.version")) + ",\"caseCount\":" + probe.rows.size()
      + ",\"cases\":[" + String.join(",", probe.rows) + "]}\n";
    Path output = Paths.get(args[0]);
    Files.write(output, json.getBytes(StandardCharsets.UTF_8));
    System.out.println("cases=" + probe.rows.size());
  }
}
