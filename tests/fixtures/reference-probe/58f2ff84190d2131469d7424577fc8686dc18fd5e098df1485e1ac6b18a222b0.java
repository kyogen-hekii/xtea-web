import java.lang.instrument.*;
import java.security.ProtectionDomain;
import jdk.internal.org.objectweb.asm.*;

/** Research-only notification presentation seam. Never transforms Driver/business classes. */
public final class O09MessageAgent {
  public static void premain(String options,Instrumentation instrumentation)throws Exception {
    final boolean choices="choices".equals(options);
    System.setProperty("o09.message.adapter",choices?"JOptionPane-message+scripted-choice-v1":"JOptionPane-message-only-v1");
    instrumentation.addTransformer(new ClassFileTransformer(){
      public byte[] transform(ClassLoader loader,String name,Class<?> type,ProtectionDomain domain,byte[] bytes){
        if(!name.equals("javax/swing/JOptionPane"))return null;
        final int[] matches={0};ClassReader reader=new ClassReader(bytes);ClassWriter writer=new ClassWriter(ClassWriter.COMPUTE_MAXS);
        reader.accept(new ClassVisitor(Opcodes.ASM5,writer){
          public MethodVisitor visitMethod(int access,String method,String descriptor,String signature,String[] exceptions){
            MethodVisitor out=super.visitMethod(access,method,descriptor,signature,exceptions);
            if(choices&&method.equals("showOptionDialog")&&descriptor.equals("(Ljava/awt/Component;Ljava/lang/Object;Ljava/lang/String;IILjavax/swing/Icon;[Ljava/lang/Object;Ljava/lang/Object;)I")){
              matches[0]++;out.visitCode();
              out.visitLdcInsn("o09.choice.options");out.visitVarInsn(Opcodes.ALOAD,6);out.visitMethodInsn(Opcodes.INVOKESTATIC,"java/util/Arrays","toString","([Ljava/lang/Object;)Ljava/lang/String;",false);out.visitMethodInsn(Opcodes.INVOKESTATIC,"java/lang/System","setProperty","(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;",false);out.visitInsn(Opcodes.POP);
              out.visitLdcInsn("o09.choice.stack");out.visitMethodInsn(Opcodes.INVOKESTATIC,"java/lang/Thread","currentThread","()Ljava/lang/Thread;",false);out.visitMethodInsn(Opcodes.INVOKEVIRTUAL,"java/lang/Thread","getStackTrace","()[Ljava/lang/StackTraceElement;",false);out.visitMethodInsn(Opcodes.INVOKESTATIC,"java/util/Arrays","toString","([Ljava/lang/Object;)Ljava/lang/String;",false);out.visitMethodInsn(Opcodes.INVOKESTATIC,"java/lang/System","setProperty","(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;",false);out.visitInsn(Opcodes.POP);
              out.visitLdcInsn("o09.choice.reply");out.visitLdcInsn("0");out.visitMethodInsn(Opcodes.INVOKESTATIC,"java/lang/System","getProperty","(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;",false);out.visitMethodInsn(Opcodes.INVOKESTATIC,"java/lang/Integer","parseInt","(Ljava/lang/String;)I",false);out.visitInsn(Opcodes.IRETURN);out.visitMaxs(0,0);out.visitEnd();return null;
            }
            if(!method.equals("showMessageDialog")||!descriptor.equals("(Ljava/awt/Component;Ljava/lang/Object;Ljava/lang/String;ILjavax/swing/Icon;)V"))return out;
            matches[0]++;out.visitCode();
            // Count and retain the actual calling stack using bootstrap-visible JDK APIs only.
            out.visitLdcInsn("o09.message.count");out.visitLdcInsn("o09.message.count");out.visitLdcInsn("0");out.visitMethodInsn(Opcodes.INVOKESTATIC,"java/lang/System","getProperty","(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;",false);out.visitMethodInsn(Opcodes.INVOKESTATIC,"java/lang/Integer","parseInt","(Ljava/lang/String;)I",false);out.visitInsn(Opcodes.ICONST_1);out.visitInsn(Opcodes.IADD);out.visitMethodInsn(Opcodes.INVOKESTATIC,"java/lang/String","valueOf","(I)Ljava/lang/String;",false);out.visitMethodInsn(Opcodes.INVOKESTATIC,"java/lang/System","setProperty","(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;",false);out.visitInsn(Opcodes.POP);
            out.visitLdcInsn("o09.message.stack");out.visitMethodInsn(Opcodes.INVOKESTATIC,"java/lang/Thread","currentThread","()Ljava/lang/Thread;",false);out.visitMethodInsn(Opcodes.INVOKEVIRTUAL,"java/lang/Thread","getStackTrace","()[Ljava/lang/StackTraceElement;",false);out.visitMethodInsn(Opcodes.INVOKESTATIC,"java/util/Arrays","toString","([Ljava/lang/Object;)Ljava/lang/String;",false);out.visitMethodInsn(Opcodes.INVOKESTATIC,"java/lang/System","setProperty","(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;",false);out.visitInsn(Opcodes.POP);
            out.visitLdcInsn("o09.message.stack.");out.visitLdcInsn("o09.message.count");out.visitMethodInsn(Opcodes.INVOKESTATIC,"java/lang/System","getProperty","(Ljava/lang/String;)Ljava/lang/String;",false);out.visitMethodInsn(Opcodes.INVOKEVIRTUAL,"java/lang/String","concat","(Ljava/lang/String;)Ljava/lang/String;",false);out.visitLdcInsn("o09.message.stack");out.visitMethodInsn(Opcodes.INVOKESTATIC,"java/lang/System","getProperty","(Ljava/lang/String;)Ljava/lang/String;",false);out.visitMethodInsn(Opcodes.INVOKESTATIC,"java/lang/System","setProperty","(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;",false);out.visitInsn(Opcodes.POP);
            out.visitLdcInsn("o09.message.text");out.visitVarInsn(Opcodes.ALOAD,1);out.visitMethodInsn(Opcodes.INVOKESTATIC,"java/lang/String","valueOf","(Ljava/lang/Object;)Ljava/lang/String;",false);out.visitMethodInsn(Opcodes.INVOKESTATIC,"java/lang/System","setProperty","(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;",false);out.visitInsn(Opcodes.POP);
            out.visitInsn(Opcodes.RETURN);out.visitMaxs(0,0);out.visitEnd();return null;
          }
        },0);
        if(matches[0]!=(choices?2:1))throw new IllegalStateException("Presentation adapter signature count="+matches[0]);System.setProperty("o09.message.transformed",name);return writer.toByteArray();
      }
    });
  }
}
