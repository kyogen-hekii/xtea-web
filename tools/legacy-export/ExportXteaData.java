import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.MessageDigest;
import java.sql.*;
import java.util.*;

/** One-time reader for an isolated, stopped Derby snapshot. Never part of the Web runtime. */
public final class ExportXteaData {
  static String quote(String name) { return "\"" + name.replace("\"", "\"\"") + "\""; }
  static Map<String,Object> object(Object... pairs) {
    Map<String,Object> map = new LinkedHashMap<>();
    for (int i=0; i<pairs.length; i+=2) map.put((String)pairs[i], pairs[i+1]);
    return map;
  }
  static String json(Object value) {
    if (value == null) return "null";
    if (value instanceof String) {
      StringBuilder result = new StringBuilder("\"");
      for (char ch : ((String)value).toCharArray()) {
        if (ch == '"' || ch == '\\') result.append('\\').append(ch);
        else if (ch < 32 || Character.isSurrogate(ch)) result.append(String.format("\\u%04x", (int)ch));
        else result.append(ch);
      }
      return result.append('"').toString();
    }
    if (value instanceof Map) {
      List<String> entries = new ArrayList<>();
      for (Map.Entry<?,?> e : ((Map<?,?>)value).entrySet()) entries.add(json(e.getKey())+":"+json(e.getValue()));
      return "{"+String.join(",", entries)+"}";
    }
    if (value instanceof List) {
      List<String> entries = new ArrayList<>();
      for (Object item : (List<?>)value) entries.add(json(item));
      return "["+String.join(",", entries)+"]";
    }
    if (value instanceof Number || value instanceof Boolean) return value.toString();
    throw new IllegalArgumentException("Unsupported JSON value");
  }
  static String sha256(byte[] bytes) throws Exception {
    StringBuilder hex = new StringBuilder();
    for (byte b : MessageDigest.getInstance("SHA-256").digest(bytes)) hex.append(String.format("%02x", b & 255));
    return hex.toString();
  }
  static String cell(ResultSet result, ResultSetMetaData meta, int index) throws Exception {
    switch(meta.getColumnType(index)) {
      case Types.BINARY: case Types.VARBINARY: case Types.LONGVARBINARY:
        byte[] bytes = result.getBytes(index);
        return bytes == null ? null : Base64.getEncoder().encodeToString(bytes);
      case Types.BLOB:
        Blob blob = result.getBlob(index);
        if (blob == null) return null;
        try {
          long length = blob.length();
          if (length > 750000) throw new IllegalArgumentException("BLOB exceeds transfer cell limit");
          return length == 0 ? "" : Base64.getEncoder().encodeToString(blob.getBytes(1, (int)length));
        } finally { blob.free(); }
      case Types.CLOB:
        Clob clob = result.getClob(index);
        if (clob == null) return null;
        try {
          long length = clob.length();
          if (length > 1000000) throw new IllegalArgumentException("CLOB exceeds transfer cell limit");
          return length == 0 ? "" : clob.getSubString(1, (int)length);
        } finally { clob.free(); }
      case Types.REAL:
        float single = result.getFloat(index);
        if (result.wasNull()) return null;
        if (!Float.isFinite(single) || Float.floatToRawIntBits(single) == Integer.MIN_VALUE)
          throw new IllegalArgumentException("Unsupported REAL carrier");
        return Float.toString(single);
      case Types.FLOAT: case Types.DOUBLE:
        double wide = result.getDouble(index);
        if (result.wasNull()) return null;
        if (!Double.isFinite(wide) || Double.doubleToRawLongBits(wide) == Long.MIN_VALUE)
          throw new IllegalArgumentException("Unsupported DOUBLE carrier");
        return Double.toString(wide);
      case Types.DECIMAL: case Types.NUMERIC:
        java.math.BigDecimal decimal = result.getBigDecimal(index);
        return decimal == null ? null : decimal.toPlainString();
      case Types.CHAR: case Types.VARCHAR: case Types.LONGVARCHAR:
      case Types.SMALLINT: case Types.INTEGER: case Types.BIGINT:
      case Types.DATE: case Types.TIME: case Types.TIMESTAMP: case Types.BOOLEAN:
        return result.getString(index);
      default: throw new IllegalArgumentException("Unsupported JDBC type: "+meta.getColumnTypeName(index));
    }
  }
  public static void main(String[] args) throws Exception {
    if (args.length != 4) throw new IllegalArgumentException("Expected work-copy DB, xeaf, output, snapshot hash");
    Class.forName("org.apache.derby.jdbc.EmbeddedDriver");
    Properties props = new Properties();
    String user = System.getenv("XTEA_DB_USER"), password = System.getenv("XTEA_DB_PASSWORD");
    if (user != null) props.setProperty("user", user);
    if (password != null) props.setProperty("password", password);
    String schema = System.getenv("XTEA_DB_SCHEMA");
    if (schema == null) schema = "XEAD";
    Map<String,Object> output;
    try(Connection connection = DriverManager.getConnection("jdbc:derby:"+args[0], props)) {
      connection.setReadOnly(true);
      connection.setTransactionIsolation(Connection.TRANSACTION_SERIALIZABLE);
      connection.setAutoCommit(false);
      try {
        DatabaseMetaData metadata = connection.getMetaData();
        List<Object> tables = new ArrayList<>();
        javax.xml.parsers.DocumentBuilderFactory factory = javax.xml.parsers.DocumentBuilderFactory.newInstance();
        factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
        factory.setFeature("http://xml.org/sax/features/external-general-entities", false);
        factory.setFeature("http://xml.org/sax/features/external-parameter-entities", false);
        org.w3c.dom.Document definition = factory.newDocumentBuilder().parse(Paths.get(args[1]).toFile());
        org.w3c.dom.NodeList nodes = definition.getDocumentElement().getChildNodes();
        List<String> names = new ArrayList<>();
        for (int n=0; n<nodes.getLength(); n++) {
          org.w3c.dom.Node node = nodes.item(n);
          if (node instanceof org.w3c.dom.Element && node.getNodeName().equals("Table")) names.add(((org.w3c.dom.Element)node).getAttribute("ID"));
        }
        if (names.isEmpty()) throw new IllegalArgumentException("No tables in runtime definition");
        for (String name : names) {
          SortedMap<Integer,Object> columns = new TreeMap<>();
          try (ResultSet result = metadata.getColumns(null, schema, name, "%")) {
            while(result.next()) columns.put(result.getInt("ORDINAL_POSITION"), object(
              "name", result.getString("COLUMN_NAME"), "type", result.getString("TYPE_NAME"),
              "size", result.getInt("COLUMN_SIZE"), "scale", result.getInt("DECIMAL_DIGITS"),
              "nullable", result.getInt("NULLABLE") != DatabaseMetaData.columnNoNulls));
          }
          if (columns.isEmpty()) throw new IllegalArgumentException("Missing table: "+name);
          SortedMap<Integer,String> keys = new TreeMap<>();
          try (ResultSet result = metadata.getPrimaryKeys(null, schema, name)) {
            while(result.next()) keys.put(result.getInt("KEY_SEQ"), result.getString("COLUMN_NAME"));
          }
          if (keys.isEmpty()) throw new IllegalArgumentException("Missing primary key: "+name);
          List<String> order = new ArrayList<>();
          for (String key : keys.values()) order.add(quote(key));
          List<Object> rows = new ArrayList<>();
          try (Statement statement = connection.createStatement();
               ResultSet result = statement.executeQuery("SELECT * FROM "+quote(schema)+"."+quote(name)+" ORDER BY "+String.join(",",order))) {
            ResultSetMetaData meta = result.getMetaData();
            while(result.next()) {
              List<Object> row = new ArrayList<>();
              for(int i=1; i<=meta.getColumnCount(); i++) row.add(cell(result, meta, i));
              rows.add(row);
            }
          }
          tables.add(object("name",name,"columns",new ArrayList<>(columns.values()),"primaryKey",new ArrayList<>(keys.values()),"rows",rows));
        }
        output = object("format","xtea-data","version",1,
          "source",object("database",metadata.getDatabaseProductName(),"databaseVersion",metadata.getDatabaseProductVersion(),
            "schema",schema,"definitionSha256",sha256(Files.readAllBytes(Paths.get(args[1]))),"snapshotSha256",args[3]),"tables",tables);
        connection.commit();
      } catch(Exception failure) { connection.rollback(); throw failure; }
    }
    Files.write(Paths.get(args[2]), (json(output)+"\n").getBytes(StandardCharsets.UTF_8), StandardOpenOption.CREATE_NEW);
  }
}
