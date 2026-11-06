import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.LinkedHashMap;
import java.util.Map;
import javax.script.Compilable;
import javax.script.ScriptEngine;
import javax.script.ScriptEngineFactory;
import javax.script.ScriptEngineManager;
import javax.script.ScriptException;

/**
 * E09 native oracle. Invokes the ACTUAL installed Editor method checkSyntaxError(script, false)
 * on an Unsafe-allocated instance: no constructor runs, no window opens, and isShowResult=false
 * never reaches JOptionPane. A second, clearly separate block measures the standard Nashorn
 * compile API (line/column of ScriptException) - that measurement is NOT the Editor method.
 * Nothing here evaluates compiled scripts or runs user code; compilation only.
 *
 * Input: a UTF-8 text file, one case per line: id TAB java-escaped-script
 * (every char outside 0x20..0x7E plus backslash escaped as \\uXXXX, so encoding is irrelevant).
 * Output: NDJSON, one object per case, strings escaped to ASCII.
 */
public final class EditorSyntaxProbe {
  static final sun.misc.Unsafe UNSAFE = unsafe();

  static sun.misc.Unsafe unsafe() {
    try {
      Field field = sun.misc.Unsafe.class.getDeclaredField("theUnsafe");
      field.setAccessible(true);
      return (sun.misc.Unsafe) field.get(null);
    } catch (ReflectiveOperationException error) {
      throw new IllegalStateException(error);
    }
  }

  /** Unescape only \\uXXXX sequences; everything else is literal. */
  static String unescape(String text) {
    StringBuilder out = new StringBuilder(text.length());
    for (int i = 0; i < text.length(); i++) {
      char c = text.charAt(i);
      if (c == '\\' && i + 5 < text.length() && text.charAt(i + 1) == 'u') {
        out.append((char) Integer.parseInt(text.substring(i + 2, i + 6), 16));
        i += 5;
      } else {
        out.append(c);
      }
    }
    return out.toString();
  }

  static String escape(Object value) {
    if (value == null) return "null";
    String text = String.valueOf(value);
    StringBuilder out = new StringBuilder(text.length() + 2);
    out.append('"');
    for (int i = 0; i < text.length(); i++) {
      char c = text.charAt(i);
      if (c == '"' || c == '\\') {
        out.append('\\').append(c);
      } else if (c < 0x20 || c > 0x7E) {
        out.append(String.format("\\u%04x", (int) c));
      } else {
        out.append(c);
      }
    }
    out.append('"');
    return out.toString();
  }

  static int codePoints(String text) {
    return text.codePointCount(0, text.length());
  }

  public static void main(String[] args) throws Exception {
    if (args.length != 1) throw new IllegalStateException("usage: EditorSyntaxProbe <cases-file>");
    Class<?> editorClass = Class.forName("xeadEditor.Editor");
    Method checkSyntaxError = editorClass.getMethod("checkSyntaxError", String.class, boolean.class);
    Object editor = UNSAFE.allocateInstance(editorClass); // No constructor: no GUI construction.

    ScriptEngineManager manager = new ScriptEngineManager();
    ScriptEngine nashorn = manager.getEngineByName("js");
    ScriptEngineFactory factory = nashorn != null ? nashorn.getFactory() : null;

    StringBuilder header = new StringBuilder();
    header.append("{").append("\"record\":\"header\"");
    header.append(",\"javaVersion\":").append(escape(System.getProperty("java.version")));
    header.append(",\"editorClass\":").append(escape(editorClass.getName()));
    header.append(",\"editorMethodInvoked\":true");
    header.append(",\"guiConstructed\":false");
    header.append(",\"compiledScriptsEvaluated\":false");
    header.append(",\"engineName\":").append(escape(factory != null ? factory.getEngineName() : null));
    header.append(",\"engineVersion\":").append(escape(factory != null ? factory.getEngineVersion() : null));
    header.append("}");
    System.out.println(header);

    for (String line : Files.readAllLines(Paths.get(args[0]), StandardCharsets.UTF_8)) {
      if (line.isEmpty()) continue;
      int tab = line.indexOf('\t');
      String id = line.substring(0, tab);
      String script = unescape(line.substring(tab + 1));

      // (1) The original Editor method itself, isShowResult=false.
      String editorMessage;
      try {
        editorMessage = (String) checkSyntaxError.invoke(editor, script, Boolean.FALSE);
      } catch (Exception error) {
        editorMessage = "PROBE_FAILURE: " + error;
      }

      // (2) Standard Nashorn compile API measurement - clearly NOT the Editor method/GUI.
      Map<String, Object> nashornResult = new LinkedHashMap<String, Object>();
      if (nashorn instanceof Compilable) {
        try {
          ((Compilable) nashorn).compile(script); // Compiled script is never evaluated.
          nashornResult.put("message", null);
          nashornResult.put("lineNumber", null);
          nashornResult.put("columnNumber", null);
        } catch (ScriptException ex) {
          nashornResult.put("message", ex.getMessage());
          nashornResult.put("lineNumber", ex.getLineNumber() >= 0 ? (Object) ex.getLineNumber() : null);
          nashornResult.put("columnNumber", ex.getColumnNumber() >= 0 ? (Object) ex.getColumnNumber() : null);
        }
      } else {
        nashornResult.put("message", "engine is not Compilable");
        nashornResult.put("lineNumber", null);
        nashornResult.put("columnNumber", null);
      }

      StringBuilder out = new StringBuilder();
      out.append("{").append("\"record\":\"case\"");
      out.append(",\"id\":").append(escape(id));
      out.append(",\"utf16Length\":").append(script.length());
      out.append(",\"codePoints\":").append(codePoints(script));
      out.append(",\"editorMessage\":").append(escape(editorMessage));
      out.append(",\"nashorn\":{\"message\":").append(escape(nashornResult.get("message")));
      out.append(",\"lineNumber\":").append(nashornResult.get("lineNumber"));
      out.append(",\"columnNumber\":").append(nashornResult.get("columnNumber")).append("}");
      out.append("}");
      System.out.println(out);
    }
    System.out.flush();
  }
}
