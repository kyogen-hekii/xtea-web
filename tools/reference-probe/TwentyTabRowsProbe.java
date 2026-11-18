package xeadDriver;

import java.sql.Connection;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import javax.swing.JButton;
import javax.swing.JTable;
import javax.swing.JTabbedPane;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import sun.misc.Unsafe;
import static xeadDriver.DriverProbe.*;

/** Twenty distinct physical details and actual original Swing model/tab/check/return methods. */
public final class TwentyTabRowsProbe {
  static String table(int index){return "RE_T"+index;}
  static Document definition()throws Exception {
    Document doc=HeaderOwnerEventsProbe.definition(false);
    Element fn=(Element)doc.getElementsByTagName("Function").item(0);
    Element template=(Element)fn.getElementsByTagName("Detail").item(0).cloneNode(true);
    while(fn.getElementsByTagName("Detail").getLength()>0)fn.removeChild(fn.getElementsByTagName("Detail").item(0));
    for(String name:new String[]{"RE_ROWS","RE_NOTES"})doc.getDocumentElement().removeChild(ReferencePhaseEndingsProbe.table(doc,name));
    for(int i=0;i<20;i++){
      String table=table(i);
      Element detail=(Element)template.cloneNode(true);
      detail.setAttribute("ID","detail"+i);detail.setAttribute("Order",i<10?"0"+i:Integer.toString(i));detail.setAttribute("Table",table);
      detail.setAttribute("OrderBy",table+".SEQ");detail.removeAttribute("DetailFunction");
      for(int c=0;c<detail.getElementsByTagName("Column").getLength();c++){
        Element column=(Element)detail.getElementsByTagName("Column").item(c);
        column.setAttribute("DataSource",column.getAttribute("DataSource").replace("RE_ROWS.",table+"."));
      }
      Element button=(Element)detail.getElementsByTagName("Button").item(0);
      button.setAttribute("Caption","Return rows");button.setAttribute("Action","RETURN_ROWS");
      fn.appendChild(detail);
      Element definition=(Element)doc.importNode(element("<Table ID='"+table+"' Name='"+table+"' UpdateCounter='*NONE'>"+field("OWNER","CHAR",8,0)+field("SEQ","CHAR",8,1)+field("LOOK_ID","CHAR",8,2)+field("LABEL","VARCHAR",40,3)+"<Key Type='PK' Fields='OWNER;SEQ'/><Refer ToTable='RE_LOOK' TableAlias='DR' Fields='LABEL' WithKeyFields='"+table+".LOOK_ID' ToKeyFields='ID' Optional='T' Order='0'/></Table>"),true);
      doc.getDocumentElement().appendChild(definition);
      HeaderOwnerEventsProbe.scripts(doc,definition,"T"+i,"DR",false);
    }
    SortableDomElementListModel sorted=XFUtility.getSortedListModel(fn.getElementsByTagName("Detail"),"Order");
    for(int i=0;i<sorted.getSize();i++)if(!table(i).equals(((Element)sorted.getElementAt(i)).getAttribute("Table")))throw new IllegalStateException("Declared orders not aligned with actual native sorter");
    return doc;
  }

  static Map<String,Object> data(Connection actual)throws Exception {
    Map<String,Object> result=new LinkedHashMap<String,Object>();
    for(String t:new String[]{"RE_HEAD","RE_LOOK"})result.put(t,rows(actual,"SELECT * FROM "+t+" ORDER BY ID"));
    for(int i=0;i<20;i++)result.put(table(i),rows(actual,"SELECT * FROM "+table(i)+" ORDER BY OWNER,SEQ"));
    return result;
  }

  static void run(Session original,Connection manual,Connection auto,Unsafe unsafe,Map<String,Object> out)throws Exception {
    try(Statement s=auto.createStatement()){
      s.execute("CREATE TABLE RE_LOOK(ID CHAR(8) PRIMARY KEY,LABEL VARCHAR(40))");
      s.execute("INSERT INTO RE_LOOK VALUES('known','reference')");
      s.execute("CREATE TABLE RE_HEAD(ID CHAR(8) PRIMARY KEY,LOOK_ID CHAR(8),LABEL VARCHAR(40))");
      s.execute("INSERT INTO RE_HEAD VALUES('head','known','header')");
      for(int i=0;i<20;i++){
        String t=table(i);
        s.execute("CREATE TABLE "+t+"(OWNER CHAR(8),SEQ CHAR(8),LOOK_ID CHAR(8),LABEL VARCHAR(40),PRIMARY KEY(OWNER,SEQ))");
        s.execute("INSERT INTO "+t+" VALUES('head','1','known','row "+i+"'),('head','2','known','second "+i+"'),('other','1','known','unrelated')");
      }
    }
    Document doc=definition();
    AutomaticOwnerEndingsProbe.install(original,doc);
    List<Object> cases=new ArrayList<Object>();
    for(String mode:new String[]{"forward","reverse-revisit"}){
      Map<String,Object> before=data(auto);
      OwnerOutcomesProbe.SessionAdapter session=OwnerOutcomesProbe.session(original,unsafe);
      HeaderOwnerEventsProbe.Header h=HeaderOwnerEventsProbe.header(session,unsafe,(Element)doc.getElementsByTagName("Function").item(0),true);
      // The first visible selection tab starts at 01 in original execute before user input.
      h.getReturnMap().put("RETURN_CODE","01");
      int notice=OwnerOutcomesProbe.notifications();
      h.fetchHeaderRecord(false);h.setupFunctionKeysAndButtonsForTabIndex(0);h.selectDetailRecordsAndSetupTableRows(0,true);h.jTabbedPane_stateChanged(null);
      JTabbedPane tabs=(JTabbedPane)get(h,"jTabbedPane");
      List<Object> visits=new ArrayList<Object>();
      for(int n=0;n<20;n++){
        int i=mode.equals("forward")?n:19-n;
        tabs.setSelectedIndex(i);
        JTable grid=((JTable[])get(h,"jTableMainArray"))[i];
        if(grid.getRowCount()!=2||!tabs.isEnabledAt(i))throw new IllegalStateException("Tab not listed "+i+" "+get(h,"exceptionLog"));
        JButton button=((JButton[])get(h,"buttonReturnRows"))[i];
        if(button==null||button.isEnabled())throw new IllegalStateException("Empty action mistakenly admitted "+i);
        grid.setRowSelectionInterval(1,1);h.processRow(false);
        if(!button.isEnabled())throw new IllegalStateException("Selection action not admitted "+i);
        h.doButtonAction("RETURN_ROWS");
        visits.add(map("tab",i,"selected",((XF300_DetailRowNumber)grid.getModel().getValueAt(1,0)).isSelected(),"label",h.getReturnMap().get(table(i)+".LABEL"),"trace",h.getVariant("trace")));
      }
      int first=mode.equals("forward")?0:19;
      Object trace=h.getVariant("trace");
      tabs.setSelectedIndex(first);
      JTable revisited=((JTable[])get(h,"jTableMainArray"))[first];
      boolean kept=((XF300_DetailRowNumber)revisited.getModel().getValueAt(1,0)).isSelected();
      if(!kept||!trace.equals(h.getVariant("trace"))||OwnerOutcomesProbe.notifications()!=notice)throw new IllegalStateException("Retained tab did not keep checks without rereading");
      h.doButtonAction("EXIT");
      cases.add(map("case",mode,"definitionXml",xmlOf(doc),"before",before,"durable",data(auto),"visits",visits,"revisitTab",first,"retained",kept,"returnMap",h.getReturnMap(),"closed",session.closed));
      manual.rollback();
    }
    out.put("twentyTabRows",cases);
  }
}
