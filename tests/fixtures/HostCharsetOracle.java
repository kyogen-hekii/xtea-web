// Project-authored observational fixture. Run only to regenerate committed facts;
// production and normal tests do not need a JVM. No OpenJDK implementation copied.
import java.nio.*;
import java.nio.charset.*;
import java.nio.file.*;
import java.security.*;
import java.util.*;

public class HostCharsetOracle {
  static String hex(byte[] bytes) { StringBuilder out=new StringBuilder(); for(byte b:bytes) out.append(String.format("%02x",b&255)); return out.toString(); }
  static byte[] bytes(Charset charset,String value) throws CharacterCodingException {
    ByteBuffer buffer=charset.newEncoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT).encode(CharBuffer.wrap(value));
    byte[] result=new byte[buffer.remaining()];buffer.get(result);return result;
  }
  static String quote(String value) { StringBuilder out=new StringBuilder("\"");for(char c:value.toCharArray()) { if(c=='\\'||c=='\"')out.append('\\'); if(c<32)out.append(String.format("\\u%04x",(int)c));else out.append(c); }return out.append('"').toString(); }
  public static void main(String[] args) throws Exception {
    String[] names={"ISO-2022-JP","Shift_JIS","windows-31j","EUC-JP","windows-1252"};
    String[] samples={"\u301c","\uff5e","\u2016","\u2225","\u2212","\uff0d","\u00a2","\uffe0","\u00a3","\uffe1","\u00ac","\uffe2","\u00a5","\u203e","\u2460","\ue000","\u4e02","\uff76\uff9e","日本語","A〜日本\n¥\\‾~","A日本語B日本語","café €"};
    StringBuilder tables=new StringBuilder(),references=new StringBuilder();
    for(String name:names) {
      Charset charset=Charset.forName(name);StringBuilder entries=new StringBuilder(), all=new StringBuilder();int count=0;
      for(int cp=0;cp<=65535;cp++) {
        if(cp>=0xd800 && cp<=0xdfff)continue;String value=String.valueOf((char)cp);
        try { byte[] encoded=bytes(charset,value); if(count++>0)entries.append(',');entries.append(String.format("%04x",cp)).append(':').append(hex(encoded));all.append(value); } catch(CharacterCodingException ignored) {}
      }
      if(tables.length()>0){tables.append(',');references.append(',');}
      tables.append(quote(name)).append(':').append(quote(entries.toString()));
      references.append(quote(name)).append(":{\"count\":").append(count).append(",\"allBmpSha256\":").append(quote(hex(MessageDigest.getInstance("SHA-256").digest(bytes(charset,all.toString()))))).append(",\"samples\":[");
      for(int i=0;i<samples.length;i++) { if(i>0)references.append(','); references.append("{\"text\":").append(quote(samples[i])).append(",\"hex\":");try{references.append(quote(hex(bytes(charset,samples[i]))));}catch(CharacterCodingException error){references.append("null");}references.append('}'); }
      references.append("]}");
      System.out.println(name+" count="+count);
    }
    String metadata="\"schema\":1,\"javaVersion\":"+quote(System.getProperty("java.runtime.version"))+",\"vendor\":"+quote(System.getProperty("java.vendor"));
    Files.write(Paths.get(args[0]),("{"+metadata+",\"tables\":{"+tables+"}}\n").getBytes(StandardCharsets.UTF_8));
    Files.write(Paths.get(args[1]),("{"+metadata+",\"charsets\":{"+references+"}}\n").getBytes(StandardCharsets.UTF_8));
  }
}
