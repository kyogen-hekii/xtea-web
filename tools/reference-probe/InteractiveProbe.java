package xeadDriver;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import javax.swing.*;
import sun.misc.Unsafe;
import static xeadDriver.DriverProbe.*;

/** Native dialog methods and models; constructors/window presentation are explicit research seams. */
public final class InteractiveProbe {
  static Map<String,Object> value(java.util.concurrent.Callable<Object> getter){try{Object result=getter.call();String kind=result==null?null:result.getClass().getName();Object bits=result instanceof Float?Float.floatToIntBits(((Float)result).floatValue()):null;if(result instanceof Float)result=Double.valueOf(((Float)result).doubleValue());return map("returned",true,"value",result,"javaClass",kind,"floatBits",bits,"error",null);}catch(Exception error){Throwable cause=error;while(cause.getCause()!=null&&cause.getCause()!=cause)cause=cause.getCause();return map("returned",false,"value",null,"javaClass",null,"floatBits",null,"error",cause.getClass().getName());}}
  static class OptionWindow extends XFOptionDialog {
    int choice=-1;String caption;List<Object> offered=new ArrayList<Object>();boolean visible;
    OptionWindow(){super(null);}
    public void setTitle(String title){caption=title;}
    public void setLocation(int x,int y){}
    public void pack(){}
    public boolean isVisible(){return visible;}
    public void setVisible(boolean show){visible=show;if(!show)return;try{JList<?> list=(JList<?>)get(this,"jList");List<Object> rows=new ArrayList<Object>();for(int i=0;i<list.getModel().getSize();i++)rows.add(list.getModel().getElementAt(i));offered.add(map("title",caption,"options",rows,"defaultIndex",list.getSelectedIndex(),"effectiveWidth",get(this,"explicitWidth")));if(choice>=0){list.setSelectedIndex(choice);for(java.awt.event.KeyListener listener:list.getKeyListeners())listener.keyPressed(new java.awt.event.KeyEvent(list,java.awt.event.KeyEvent.KEY_PRESSED,0,0,java.awt.event.KeyEvent.VK_ENTER,'\n'));}else visible=false;}catch(Exception error){throw new IllegalStateException(error);}}
  }
  static OptionWindow option(Session session,Unsafe unsafe)throws Exception{
    OptionWindow dialog=(OptionWindow)unsafe.allocateInstance(OptionWindow.class);dialog.offered=new ArrayList<Object>();dialog.choice=-1;set(dialog,"session_",session);set(dialog,"jPanelMain",new JPanel(new java.awt.BorderLayout()));set(dialog,"jLabel",new JLabel());set(dialog,"scrSize",new java.awt.Dimension(1600,900));set(dialog,"optionList",new ArrayList<String>());set(dialog,"selectedIndex",-1);set(dialog,"metrics",new JLabel().getFontMetrics(new java.awt.Font("Dialog",0,XFUtility.FONT_SIZE)));set(dialog,"keyListener",dialog.new XFOptionDialog_keyAdapter());set(dialog,"mouseListener",dialog.new XFOptionDialog_mouseAdapter());return dialog;
  }
  static class InputWindow extends XFInputDialog {
    boolean visible;String caption;int phase;List<Object> presented=new ArrayList<Object>();
    InputWindow(){super(null);}
    public void setTitle(String title){caption=title;}
    public void setLocation(int x,int y){}
    public void pack(){}
    public java.awt.Font getFont(){return new java.awt.Font("Dialog",0,XFUtility.FONT_SIZE);}
    public java.awt.FontMetrics getFontMetrics(java.awt.Font font){return new JLabel().getFontMetrics(font);}
    public boolean isVisible(){return visible;}
    public void setVisible(boolean show){visible=show;if(!show)return;try{
      presented.add(map("title",caption,"fields",fields(this),"width",get(this,"dialogWidth"),"messageHeight",get(this,"messageHeight"),"message",((JTextArea)get(this,"jTextArea")).getText()));
      for(XFInputDialogField field:getFieldList()){
        Object component=get(field,"component");String id=field.getParmID();
        if(id.equals("code"))((JTextField)component).setText(phase==0?"":"last");
        if(id.equals("amount")){JTextField text=(JTextField)component;text.setText("");String typed=phase==0?"":"2.25";for(int i=0;i<typed.length();i++)text.getDocument().insertString(text.getDocument().getLength(),typed.substring(i,i+1),null);}
        if(phase==0){if(id.equals("date"))((XFDateField)component).setValue("");if(id.equals("candidate"))((JComboBox<?>)component).setSelectedIndex(2);if(id.equals("flag"))((JCheckBox)component).setSelected(false);if(id.equals("note"))((JTextArea)component).setText("edited\nnote");}
      }
      if(phase++==0)((JButton)get(this,"jButtonOK")).doClick();else ((JButton)get(this,"jButtonClose")).doClick();
    }catch(Exception error){throw new IllegalStateException(error);}}
  }
  static InputWindow input(Session session,Unsafe unsafe)throws Exception{
    InputWindow d=(InputWindow)unsafe.allocateInstance(InputWindow.class);d.presented=new ArrayList<Object>();set(d,"session_",session);for(String name:Arrays.asList("jPanelMain","jPanelTop","jPanelCenter","jPanelBottom","jPanelButtons"))set(d,name,new JPanel());set(d,"jTextArea",new JTextArea());set(d,"jScrollPane",new JScrollPane());set(d,"fieldList",new ArrayList<XFInputDialogField>());set(d,"areaIndexList",new ArrayList<Integer>());set(d,"scrSize",new java.awt.Dimension(1600,900));set(d,"nextLocationTopY",6);set(d,"nextLocationCenterY",6);set(d,"messageHeight",55);set(d,"dialogWidth",300);JButton ok=new JButton(),close=new JButton();ok.addActionListener(new XFInputDialog_jButtonOK_actionAdapter(d));close.addActionListener(new XFInputDialog_jButtonClose_actionAdapter(d));set(d,"jButtonOK",ok);set(d,"jButtonClose",close);return d;
  }
  static List<Object> fields(XFInputDialog dialog)throws Exception{
    List<Object> result=new ArrayList<Object>();List<Integer> areas=(List<Integer>)get(dialog,"areaIndexList");int index=0;for(XFInputDialogField field:dialog.getFieldList()){
      Object component=get(field,"component"),display=null;if(component instanceof JTextArea)display=((JTextArea)component).getText();else if(component instanceof JTextField)display=((JTextField)component).getText();else if(component instanceof JCheckBox)display=((JCheckBox)component).isSelected();else if(component instanceof JComboBox)display=((JComboBox<?>)component).getSelectedItem();else if(component instanceof XFDateField)display=((XFDateField)component).getInternalValue();
      result.add(map("index",index,"parmID",field.getParmID(),"type",get(field,"inputType_"),"area",areas.get(index++),"size",get(field,"size_"),"decimal",get(field,"decimal_"),"editable",field.isEditable(),"display",display,"getter",value(()->field.getValue()),"item",value(()->field.getItem()),"itemCount",field.getItemCount()));
    }return result;
  }
  static void run(Session session,Unsafe unsafe,Map<String,Object> output)throws Exception{
    set(session,"systemFont","Dialog");set(session,"dateFormat","en11");OptionWindow options=option(session,unsafe);options.addOption("Same");options.addOption("Same");options.addOption("Tail");
    javax.script.ScriptEngine engine=new javax.script.ScriptEngineManager().getEngineByName("JavaScript");javax.script.Bindings bindings=engine.createBindings();bindings.put("option",options);List<Object> indices=new ArrayList<Object>();for(String arg:Arrays.asList("-1","3","99","0.5","'length'")){final String script="option.getOptionAt("+arg+")";indices.add(map("argument",arg,"script",script,"result",value(()->engine.eval(script,bindings))));}output.put("optionIndexCalls",indices);
    List<Object> requests=new ArrayList<Object>();options.choice=1;int first=options.request("Ordered options");requests.add(map("case","first","reply",first,"presented",options.offered.get(0),"countAfter",options.getRowCount()));StringBuilder longLabel=new StringBuilder();for(int i=0;i<30;i++)longLabel.append("長い選択肢");options.addOption(longLabel.toString());options.choice=3;int second=options.request("Ordered options");requests.add(map("case","second","reply",second,"presented",options.offered.get(1),"countAfter",options.getRowCount()));options.setWidth(620);options.choice=-1;int third=options.request("Wide options");requests.add(map("case","cancel","reply",third,"presented",options.offered.get(2),"countAfter",options.getRowCount()));OptionWindow empty=option(session,unsafe);int noChoice=empty.request("Empty options");requests.add(map("case","empty","reply",noChoice,"presented",empty.offered.get(0),"countAfter",empty.getRowCount()));output.put("optionRequests",requests);
    String constructorBoundary=null;try{session.getOptionDialog();}catch(Exception e){constructorBoundary=e.getClass().getName();}
    InputWindow setterWindow=input(session,unsafe);XFInputDialogField setter=setterWindow.addField("Amount","NUMERIC",0,"amount");setter.setSize(10);setter.setDecimal(2);java.io.StringWriter setterStack=new java.io.StringWriter();Map<String,Object> setterResult=value(()->{try{setter.setValue(1.375);return setter.getValue();}catch(Exception error){error.printStackTrace(new java.io.PrintWriter(setterStack));throw error;}});output.put("inputSetterBoundaries",Arrays.asList(map("case","numeric-1.375-scale2","input",1.375,"result",setterResult,"errorStack",setterStack.toString(),"scope","Independent public setter attempt; discard this dialog after inline modal. No post-dialog return/getter/default inferred.")));
    InputWindow d=input(session,unsafe);set(session,"inputDialog",d);ArrayList<XFInputDialogField> live=d.getFieldList();d.addField("Discarded","ALPHA");d.setMessage("discarded");d.setWidth(999);d.setMessageHeight(999);d.clear();XFInputDialog again=session.getInputDialog();boolean sameDialog=again==d,liveCleared=live==d.getFieldList()&&live.size()==0;
    XFInputDialogField center=d.addField("Center","KANJI",1,"center");center.setSize(24);center.setValue("漢字");XFInputDialogField code=d.addField("Code","ALPHA",0,"code");code.setSize(4);code.setValue("abcdef");code.setComment("Four characters");XFInputDialogField zero=d.addField("Padded","ZEROFILL",0,"padded");zero.setSize(4);zero.setValue("12");XFInputDialogField number=d.addField("Amount","NUMERIC",0,"amount");number.setSize(10);number.setDecimal(2);XFInputDialogField date=d.addField("Date","DATE",1,"date");Map<String,Object> emptyDate=value(()->date.getValue());date.setValue("20240229");XFInputDialogField list=d.addField("Candidate","LISTBOX",1,"candidate");list.addItem("Seven",7);list.addItem("False",false);list.addItem("Null",null);list.addItem("Second seven",7);list.setValue("7");code.addItem("ignored",1);XFInputDialogField flag=d.addField("Flag","CHECKBOX",0,"flag");flag.setValue("true");XFInputDialogField note=d.addField("Note","TEXTAREA",1,"note");note.setSize(40);note.setValue("line one\nline two");XFInputDialogField password=d.addField("Password","PASSWORD",1,"password");password.setValue("secret");XFInputDialogField hidden=d.addField("Hidden","ALPHA",-1,"hidden");hidden.setValue("trusted");XFInputDialogField locked=d.addField("Locked","ALPHA",0,"locked");locked.setValue("fixed");locked.setEditable(false);d.addField("Empty list","LISTBOX",1,"emptyList");XFInputDialogField fallback=d.addField("Fallback","ALPHA",99);fallback.setValue(null);
    boolean sameField=d.getFieldList().get(1)==code;d.setMessage("A message below both input areas.");d.setMessageHeight(90);d.setWidth(920);List<Object> initial=fields(d);int accepted=d.request("Typed input");List<Object> acceptedFields=fields(d);int cancelled=d.request("Repeat input");List<Object> cancelledFields=fields(d);boolean sameAfter=d.getFieldList().get(1)==code&&d.getSession()==session;d.clear();output.put("inputFlows",Arrays.asList(map("case","typed-cancel-clear","initial",initial,"presented",d.presented,"afterAccept",acceptedFields,"afterCancel",cancelledFields,"reply",accepted,"cancelReply",cancelled,"sameDialog",sameDialog,"sameLiveListCleared",liveCleared,"sameField",sameField,"sameFieldAfter",sameAfter,"liveCountAfterClear",live.size(),"emptyDate",emptyDate)));
    output.put("dialogBoundaries",map("optionFactoryConstructor",constructorBoundary,"inputVisibleReentry","constructor/real window path not executed","scope","Actual public setters/getters/clear, request bodies, real models and attached original Enter/OK/Close handlers. Unsafe constructor/window title/location/pack/visible seams; user inputs are programmatic component edits (numeric document one-character insertions), not desktop/focus/IME/OS close/file chooser/calendar execution. Flow uses a fresh initially blank numeric field, separately from the discarded setter/modal case. Option session factory reaches actual HeadlessException, not fabricated fresh-instance runtime parity; cached nonvisible Input factory actual clear/reuse runs."));
  }
}
