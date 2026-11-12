package xeadDriver;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import sun.misc.Unsafe;

/** D17 research input wrapper. Reuses the frozen O09 DriverProbe output adapters;
 * pagination, rendering, phrase parsing and file writing are original Driver/iText. */
public final class ReportBoundaryProbe {
  static Map<String,Object> pdf(DriverProbe.OutputSession session,Unsafe unsafe,int bottom,boolean before) throws Exception {
    DriverProbe.OutputReport report=(DriverProbe.OutputReport)unsafe.allocateInstance(DriverProbe.OutputReport.class);
    report.displays=new LinkedHashMap<String,String>();
    DriverProbe.set(report,"session_",session);
    DriverProbe.set(report,"returnMap_",new java.util.HashMap<String,Object>());
    Map<String,Object> attributes=DriverProbe.map("ID","BOUNDARY_PDF","Name","Boundary report","PageSize","A4","Direction","NORMAL","Margins","50;50;50;"+bottom,"WithPageNumber","F");
    org.w3c.dom.Element definition=DriverProbe.element("<Function/>");
    for(Map.Entry<String,Object> entry:attributes.entrySet())definition.setAttribute(entry.getKey(),entry.getValue().toString());
    DriverProbe.set(report,"functionElement_",definition);
    List<Map<String,Object>> phrases=Arrays.asList(
      DriverProbe.phrase("PARAGRAPH",(before?"&Text(Before\n)":"")+"&Image(mark.png;0;0;40;40)&Text(\nFollowing)"),
      DriverProbe.phrase("PARAGRAPH","&Text(After)"));
    ArrayList<XF290_Phrase> parsed=new ArrayList<XF290_Phrase>();
    for(Map<String,Object> values:phrases) {
      org.w3c.dom.Element item=definition.getOwnerDocument().createElement("Phrase");
      for(Map.Entry<String,Object> entry:values.entrySet())item.setAttribute(entry.getKey(),entry.getValue().toString());
      parsed.add(new XF290_Phrase(item));
    }
    DriverProbe.set(report,"headerPhraseList",new ArrayList<XF290_Phrase>());
    DriverProbe.set(report,"paragraphList",parsed);
    java.net.URI uri=(java.net.URI)DriverProbe.invokePrivate(report,"createPDFFileAndGetURI");
    return DriverProbe.map("case",before?"image-boundary-"+bottom:"image-baseline","attributes",attributes,"phrases",phrases,
      "artifact",DriverProbe.artifact(new java.io.File(uri)),
      "scope","Actual XF290_Phrase and private createPDFFileAndGetURI/header/keyword/image dispatch; original iText pagination. Frozen O09 OutputSession/OutputReport bypass Swing/login, provide Helvetica/Cp1252 and isolated temp files, refuse browsing. No DB, external display values, execute-close or event/transaction equivalence claimed.");
  }
  public static void main(String[] args) throws Exception {
    if(args.length!=2||!args[1].equals("--output-boundaries"))throw new IllegalArgumentException("output.json --output-boundaries required");
    java.lang.reflect.Field field=Unsafe.class.getDeclaredField("theUnsafe");field.setAccessible(true);
    Unsafe unsafe=(Unsafe)field.get(null);
    DriverProbe.OutputSession session=(DriverProbe.OutputSession)unsafe.allocateInstance(DriverProbe.OutputSession.class);
    session.directory=Files.createTempDirectory("xtea-report-boundary-").toFile();
    java.awt.image.BufferedImage marker=new java.awt.image.BufferedImage(4,4,java.awt.image.BufferedImage.TYPE_INT_RGB);
    for(int y=0;y<4;y++)for(int x=0;x<4;x++)marker.setRGB(x,y,0xff0000);
    java.io.File image=new java.io.File(session.directory,"mark.png");
    if(!javax.imageio.ImageIO.write(marker,"png",image))throw new IllegalStateException("PNG input not written");
    List<Object> outputs=new ArrayList<Object>();outputs.add(pdf(session,unsafe,50,false));
    for(int bottom:new int[]{715,716,717})outputs.add(pdf(session,unsafe,bottom,true));
    Map<String,Object> result=DriverProbe.map("version",DialogAbout.class.getField("VERSION").get(null),
      "imageInput",DriverProbe.artifact(image),"pdfOutputs",outputs);
    Files.write(Paths.get(args[0]),(DriverProbe.json(result)+"\n").getBytes(StandardCharsets.UTF_8));
  }
}
