import java.nio.file.*;
import java.sql.*;
import java.util.*;
import javax.script.*;
import javax.xml.parsers.*;
import org.w3c.dom.*;

/** Offline comparison only. Execute the fingerprinted original rule on a disposable DB copy. */
public final class VerifyDepartmentRules {
  public static final class Cell {
    public String value;
    public String error = "";
    Cell(String value) { this.value = value; }
  }
  public static final class CounterFactory {
    private final Connection connection;
    CounterFactory(Connection connection) { this.connection = connection; }
    public Counter createTableOperator(String operation, String table) {
      if (!operation.equals("Count") || !Arrays.asList("AT011", "AT021").contains(table)) throw new IllegalArgumentException("Unsupported probe operation");
      return new Counter(connection, table);
    }
  }
  public static final class Counter {
    private final Connection connection;
    private final String table;
    private String column;
    private String value;
    Counter(Connection connection, String table) { this.connection = connection; this.table = table; }
    public void addKeyValue(String column, String value) {
      if (!Arrays.asList("CDBUMON", "CDJYOUIBUMON").contains(column)) throw new IllegalArgumentException("Unsupported probe key");
      this.column = column; this.value = value;
    }
    public int execute() throws Exception {
      try (PreparedStatement statement = connection.prepareStatement("SELECT COUNT(*) FROM XEAD." + table + " WHERE " + column + " = ?")) {
        statement.setString(1, value);
        try (ResultSet result = statement.executeQuery()) { result.next(); return result.getInt(1); }
      }
    }
  }
  public static void main(String[] args) throws Exception {
    if (args.length != 3) throw new IllegalArgumentException("Expected disposable DB copy, original xeaf, output.json");
    DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
    factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
    factory.setAttribute("http://javax.xml.XMLConstants/property/accessExternalDTD", "");
    factory.setAttribute("http://javax.xml.XMLConstants/property/accessExternalSchema", "");
    Document xml = factory.newDocumentBuilder().parse(Paths.get(args[1]).toFile());
    String script = null;
    NodeList tables = xml.getElementsByTagName("Table");
    for (int index = 0; index < tables.getLength(); index++) {
      Element table = (Element)tables.item(index);
      if (table.getAttribute("ID").equals("AT010")) script = ((Element)table.getElementsByTagName("Script").item(0)).getAttribute("Text");
    }
    if (script == null || !ExportDepartmentData.sha256(script.getBytes(java.nio.charset.StandardCharsets.UTF_8)).equals("90aadf64e3f5900012ac35a4727416c050ff6bd1f83b25d414024ebbfe5a11dd")) throw new IllegalArgumentException("Only the reviewed original department rule can be probed");
    Class.forName("org.apache.derby.jdbc.EmbeddedDriver");
    Properties props = new Properties();
    props.setProperty("user", System.getenv("XTEA_DB_USER"));
    props.setProperty("password", System.getenv("XTEA_DB_PASSWORD"));
    List<Object> cases = new ArrayList<>();
    try (Connection connection = DriverManager.getConnection("jdbc:derby:" + Paths.get(args[0]).toAbsolutePath(), props)) {
      connection.setReadOnly(true);
      for (String key : new String[]{"00001", "00002", "WEB01"}) {
        ScriptEngine engine = new ScriptEngineManager().getEngineByName("nashorn");
        if (engine == null) throw new IllegalStateException("This offline probe requires the investigation JDK 8");
        Cell field = new Cell(key);
        engine.put("AT010_CDBUMON", field);
        engine.put("instance", new CounterFactory(connection));
        engine.eval(script.replace("#EOL#", "\n"));
        cases.add(ExportDepartmentData.object("key", key, "blocked", !field.error.isEmpty(), "originalMessage", field.error));
      }
    }
    Files.write(Paths.get(args[2]), (ExportDepartmentData.json(cases) + "\n").getBytes(java.nio.charset.StandardCharsets.UTF_8), StandardOpenOption.CREATE_NEW);
  }
}
