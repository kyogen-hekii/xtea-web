/** The public GregorianCalendar → Date → Driver formatter path. Guest objects
 * carry milliseconds only; the formatter reuses the existing Session policy. */
export const javaDatesEnvironment = String.raw`
      const dates=new WeakMap(), calendars=new WeakMap();
      const dateTime=__method(Date.prototype.getTime);
      const yearOf=__method(Date.prototype.getFullYear), monthOf=__method(Date.prototype.getMonth), dayOf=__method(Date.prototype.getDate);
      const setDay=__method(Date.prototype.setFullYear), setClock=__method(Date.prototype.setHours);
      const padStart=__method(String.prototype.padStart);
      const receiverTime=(store,value,name)=>__weakMapGet(store,value)??refuse(name+' receiver');
      const millis=value=>{
        if(__isLongBox(value)) value=Number(value.text);
        if(!Number.isSafeInteger(value) || Math.abs(value)>8640000000000000) return refuse('java.util.Date milliseconds range');
        return value;
      };
      class JavaDate {
        constructor(...args) {
          if(new.target!==JavaDate || args.length>1) return refuse('java.util.Date constructor overload');
          __weakMapSet(dates,this,args.length ? millis(args[0]) : Date.now());
        }
        getTime() {return new LongBox(String(receiverTime(dates,this,'Date')));}
        setTime(value) {receiverTime(dates,this,'Date');__weakMapSet(dates,this,millis(value));}
        equals(other) {return receiverTime(dates,this,'Date')===__weakMapGet(dates,other);}
        toString() {return refuse('java.util.Date.toString locale and zone');}
      }
      class GregorianCalendar {
        constructor(...args) {
          if(new.target!==GregorianCalendar) return refuse('GregorianCalendar subclass');
          if(!args.length) {__weakMapSet(calendars,this,Date.now());return;}
          if(args.length!==3 && args.length!==5 && args.length!==6)
            return refuse('GregorianCalendar constructor overload');
          for(let i=0;i<args.length;i++)
            if(!integer(args[i]) || args[i]<-2147483648 || args[i]>2147483647)
              return refuse('GregorianCalendar integer arguments');
          // Date implements the proleptic Gregorian calendar. Before/around
          // Java's default Julian cutover the two computations may disagree.
          if(args[0]<1583 || args[0]>9999) return refuse('GregorianCalendar cutover or year range');
          const date=new Date(0);
          setClock(date,12,0,0,0);
          setDay(date,args[0],args[1],args[2]);
          setClock(date,args[3]??0,args[4]??0,args[5]??0,0);
          if(!(yearOf(date)>=1583 && yearOf(date)<=9999)) return refuse('GregorianCalendar result range');
          __weakMapSet(calendars,this,dateTime(date));
        }
        getTime() {return new JavaDate(receiverTime(calendars,this,'GregorianCalendar'));}
        getTimeInMillis() {return new LongBox(String(receiverTime(calendars,this,'GregorianCalendar')));}
      }
      const XFUtility=new Proxy({getUserExpressionOfUtilDate(value,format,withTime,...rest){
        if(format===null) throw new NullPointerException('dateFormat');
        if(typeof format!=='string' || withTime!==false || rest.length)
          return refuse('XFUtility.getUserExpressionOfUtilDate overload or timed format');
        if(value===null) return getSession().getToday(format);
        const date=new Date(receiverTime(dates,value,'XFUtility Date'));
        const year=yearOf(date);
        if(!(year>=1583 && year<=9999)) return refuse('XFUtility Date result range');
        const day=[padStart(String(year),4,'0'),padStart(String(monthOf(date)+1),2,'0'),padStart(String(dayOf(date)),2,'0')];
        return getSession().formatDate(day[0]+'-'+day[1]+'-'+day[2],format);
      }},{get(target,key){return own(target,key)?target[key]:refuse('XFUtility.'+String(key));}});
`;
