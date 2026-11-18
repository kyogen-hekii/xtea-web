package xeadDriver;

import java.awt.*;
import java.sql.Connection;
import java.util.*;
import java.util.List;
import javax.swing.*;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import static xeadDriver.DriverProbe.*;

/** Actual NEXT -> request/selected-row read -> scripted UPDATE -> original main close and XF000 caller. */
public final class BatchUpdateEndingsProbe {
  static final List<String> scenarios=Arrays.asList("update-multiple","bu-error","au-error","ac-error");

  static class Main extends Close110 {
    public void setCursor(Cursor c){}
    public Dimension getPreferredSize(){return new Dimension(1000,700);}
    public Point getLocation(){return new Point(0,0);}
  }
  static class SubList extends XF110_SubList {
    boolean showing, acted;
    SubList(){super(null);}
    public void setCursor(Cursor c){}
    public void setLocation(int x,int y){}
    public void setPreferredSize(Dimension d){}
    public Dimension getPreferredSize(){return new Dimension(1000,700);}
    public void pack(){}
    public boolean isVisible(){return showing;}
    public void setVisible(boolean visible){
      showing=visible;
      if(!visible)return;
      if(acted)throw new IllegalStateException("Repeated presentation input");
      acted=true;
      checkErrorsToUpdate(false);
    }
  }
  static Element script(Document doc,Element header,Element detail,String scenario)throws Exception {
    if(scenario.equals("update-multiple"))return null;
    String event=scenario.split("-")[0].toUpperCase(Locale.ROOT);
    // BU is also evaluated during admission. Only target the later visit.
    String guard="";
    if(event.equals("BU"))guard="var pass=Number(instance.getReturnMap().get('BU_VISITS')||0)+1;instance.getReturnMap().put('BU_VISITS',pass);if(pass>3)";
    return batchScript(doc,event.equals("AC")?header:detail,"batch-update-ending",event,event.equals("BU")?"BR()":"",guard+"{instance.getReturnMap().put('PHASE_BEFORE','"+event+"');throw Error('actual batch update "+event+" failure');}");
  }
  static Map<String,Object> measure(BatchSession session,Close110 owner,SubList list,Document definition,String scenario,boolean checkpoint,Connection auto,Connection manual)throws Exception {
    set(owner,"subList",list);set(owner,"messageList",new ArrayList<String>());
    set(list,"jPanelBatchFields",new JPanel());set(list,"jTextAreaMessages",new JTextArea());set(list,"jSplitPaneMain",new JSplitPane());
    set(list,"jPanelBottom",new JPanel(new BorderLayout()));set(list,"jPanelInfo",new JPanel());set(list,"jProgressBar",new JProgressBar());
    set(list,"jScrollPaneTable",new JScrollPane());set(list,"jScrollPaneMessages",new JScrollPane());
    set(list,"initialMsg","");set(list,"functionKeyToUpdate","");
    set(list,"firstEditableBatchField",list.getBatchFieldList().get(0));
    JButton[] buttons=new JButton[7];for(int i=0;i<7;i++)buttons[i]=new JButton();set(list,"jButtonArray",buttons);set(list,"actionDefinitionArray",new String[7]);set(list,"actionButtonArray",new Action[7]);
    Element fn=(Element)definition.getElementsByTagName("Function").item(0);
    Element button=definition.createElement("Button");button.setAttribute("Position","0");button.setAttribute("Number","8");button.setAttribute("Caption","Update");button.setAttribute("Action","UPDATE");fn.appendChild(button);
    List<Object> beforeDetails=new ArrayList<Object>(rows(auto,"SELECT * FROM BATCH_ROWS ORDER BY ID"));
    session.batchEntry=params->{
      set(owner,"parmMap_",params);owner.getReturnMap().putAll(params);
      try {owner.doButtonAction("NEXT");} catch(Exception error){error.printStackTrace(System.err);throw error;}
      return owner.getReturnMap();
    };
    String rootScript="instance.createTableOperator(\"INSERT INTO BATCH_PENDING (ID) VALUES(1)\").execute();"+(checkpoint?"instance.commit();":"")+"instance.callFunction('BATCH_EXEC');instance.getReturnMap().put('CALLER_AFTER','yes');instance.rollback();";
    int notice=OwnerOutcomesProbe.notifications();
    OwnerOutcomesProbe.Function root=OwnerOutcomesProbe.function(session,session.unsafe,OwnerOutcomesProbe.definition("BATCH_ROOT",rootScript));
    Map<String,Object> returned=root.execute(new HashMap<String,Object>());
    String exc=get(owner,"exceptionLog").toString();
    if(!list.acted||!"yes".equals(returned.get("CALLER_AFTER"))||(!scenario.equals("update-multiple")&&!exc.contains("actual batch update")))throw new IllegalStateException("Batch target not reached "+scenario+" "+returned+" "+exc+" caller: "+get(root,"exceptionLog"));
    manual.rollback();
    Map<String,Object> result=map("case",scenario+"-"+(checkpoint?"prefix":"pending"),"scenario",scenario,"checkpoint",checkpoint,"definitionXml",xmlOf(definition),"rootScript",rootScript,"beforeDetails",beforeDetails,"durableDetails",rows(auto,"SELECT * FROM BATCH_ROWS ORDER BY ID"),"durableHeaders",rows(auto,"SELECT * FROM BATCH_HEADERS ORDER BY TAG"),"durableAudit",rows(auto,"SELECT * FROM BATCH_AUDIT ORDER BY TAG"),"durableCallerPending",rows(auto,"SELECT * FROM BATCH_PENDING ORDER BY ID"),"reply",get(list,"reply_"),"callerReturn",returned,"closed",session.closed,"notifications",OwnerOutcomesProbe.notifications()-notice,"notificationStacks",OwnerOutcomesProbe.notificationStacks(notice),"exceptionTrace",exc,"successors",session.calls);
    fn.removeChild(button);
    return result;
  }
}
