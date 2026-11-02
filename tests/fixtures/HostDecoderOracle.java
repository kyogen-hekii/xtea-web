// Project-authored observations only; no JDK implementation copied or shipped.
import java.nio.*;
import java.nio.charset.*;
import java.nio.file.*;
import java.security.*;
import java.util.*;
import java.io.*;

public class HostDecoderOracle {
  static String hex(byte[] bytes) { StringBuilder out=new StringBuilder();for(byte b:bytes)out.append(String.format("%02x",b&255));return out.toString(); }
  static String quote(String value) { StringBuilder out=new StringBuilder("\"");for(char c:value.toCharArray()){if(c=='\\'||c=='\"')out.append('\\');if(c<32)out.append(String.format("\\u%04x",(int)c));else out.append(c);}return out.append('"').toString(); }
  static byte[] raw(String hex) {byte[] out=new byte[hex.length()/2];for(int i=0;i<out.length;i++)out[i]=(byte)Integer.parseInt(hex.substring(i*2,i*2+2),16);return out;}
  static String decode(Charset charset, byte[] bytes) throws CharacterCodingException {
    return charset.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString();
  }
  static byte[] wrapped(String prefix, byte[] token) throws Exception {ByteArrayOutputStream out=new ByteArrayOutputStream();out.write(raw(prefix));out.write(token);if(!prefix.isEmpty())out.write(raw("1b2842"));return out.toByteArray();}
  static void observe(Charset charset,String mode,String prefix,byte[] token,StringBuilder table,ByteArrayOutputStream stream,int[] count) throws Exception {
    if(charset.name().equals("ISO-2022-JP"))for(byte b:token)if(b==0x1b||b==0x0e||b==0x0f)return;
    byte[] bytes=wrapped(prefix,token);String decoded;
    try {decoded=decode(charset,bytes);}catch(CharacterCodingException e){return;}
    if(decoded.length()!=1 || Character.isSurrogate(decoded.charAt(0)))return;
    if(count[0]++>0)table.append(',');
    table.append(mode.isEmpty()?"":mode+"/").append(hex(token)).append(':').append(String.format("%04x",(int)decoded.charAt(0)));
    stream.write(bytes);
  }
  public static void main(String[] args) throws Exception {
    String[] names={"ISO-2022-JP","Shift_JIS","windows-31j","EUC-JP","windows-1252"};
    String[] samples={"8191","8160","8790","fa40","1b284a415c1b2842","1b284a7e1b2842","1b284936461b2842","411b2442467c4b5c1b284242","1b2442467c0e360f4b5c1b2842","1b2440467c4b5c1b2842","1b284a410a5c1b2842","8fa2b7","ff","81","1b24","a1c1"};
    StringBuilder tables=new StringBuilder(),refs=new StringBuilder();
    for(String name:names) {
      Charset charset=Charset.forName(name);StringBuilder table=new StringBuilder();ByteArrayOutputStream stream=new ByteArrayOutputStream();int[] count={0};
      String[] modes=name.equals("ISO-2022-JP")?new String[]{"ascii","roman","kana","jis","jis78","jis212"}:new String[]{""};
      String[] prefixes=name.equals("ISO-2022-JP")?new String[]{"1b2842","1b284a","1b2849","1b2442","1b2440","1b242844"}:new String[]{""};
      for(int m=0;m<modes.length;m++) {
        for(int b=0;b<256;b++)observe(charset,modes[m],prefixes[m],new byte[]{(byte)b},table,stream,count);
        if(name.equals("windows-1252") || (name.equals("ISO-2022-JP")&&!modes[m].startsWith("jis")))continue;
        for(int b=0;b<65536;b++)observe(charset,modes[m],prefixes[m],new byte[]{(byte)(b>>8),(byte)b},table,stream,count);
        if(name.equals("EUC-JP"))for(int a=0xa1;a<=0xfe;a++)for(int b=0xa1;b<=0xfe;b++)observe(charset,"","",new byte[]{(byte)0x8f,(byte)a,(byte)b},table,stream,count);
      }
      if(tables.length()>0){tables.append(',');refs.append(',');}
      tables.append(quote(name)).append(':').append(quote(table.toString()));
      refs.append(quote(name)).append(":{\"count\":").append(count[0]).append(",\"streamUtf8Sha256\":").append(quote(hex(MessageDigest.getInstance("SHA-256").digest(decode(charset,stream.toByteArray()).getBytes(StandardCharsets.UTF_8))))).append(",\"samples\":[");
      for(int i=0;i<samples.length;i++){if(i>0)refs.append(',');refs.append("{\"hex\":").append(quote(samples[i])).append(",\"text\":");try{refs.append(quote(decode(charset,raw(samples[i]))));}catch(CharacterCodingException e){refs.append("null");}refs.append('}');}refs.append("]}");
      System.out.println(name+" decoder tokens="+count[0]);
    }
    String metadata="\"schema\":1,\"javaVersion\":"+quote(System.getProperty("java.runtime.version"))+",\"vendor\":"+quote(System.getProperty("java.vendor"));
    TreeMap<String,String> aliases=new TreeMap<String,String>();
    for(String name:new String[]{"UTF-8","US-ASCII","ISO-8859-1","UTF-16","UTF-16LE","UTF-16BE","ISO-2022-JP","Shift_JIS","windows-31j","EUC-JP","windows-1252"}) {
      Charset charset=Charset.forName(name);aliases.put(charset.name().toLowerCase(Locale.ROOT),charset.name());
      for(String alias:charset.aliases())aliases.put(alias.toLowerCase(Locale.ROOT),charset.name());
    }
    StringBuilder aliasJson=new StringBuilder();for(Map.Entry<String,String> alias:aliases.entrySet()){if(aliasJson.length()>0)aliasJson.append(',');aliasJson.append(quote(alias.getKey())).append(':').append(quote(alias.getValue()));}
    Files.write(Paths.get(args[0]),("{"+metadata+",\"aliases\":{"+aliasJson+"},\"tables\":{"+tables+"}}\n").getBytes(StandardCharsets.UTF_8));
    Files.write(Paths.get(args[1]),("{"+metadata+",\"charsets\":{"+refs+"}}\n").getBytes(StandardCharsets.UTF_8));
  }
}
