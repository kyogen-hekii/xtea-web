/** Public BigDecimal value operations. Keep decimal coefficient and scale exact
 * and independent of IEEE-754 or the SQLite/JDBC numeric wire representation. */
export const javaDecimalsEnvironment = String.raw`
      const decimals=new WeakMap(), decimalToken={};
      const roundingNames=['UP','DOWN','CEILING','FLOOR','HALF_UP','HALF_DOWN','HALF_EVEN','UNNECESSARY'];
      const roundingModes=Object.freeze(__fromEntries(__arrayMap(roundingNames,(name,ordinal)=>[name,Object.freeze({
        ordinal:()=>ordinal,name:()=>name,toString:()=>name,
      })])));
      const power=exponent=>{
        if(!integer(exponent) || exponent<0 || exponent>8192) return refuse('BigDecimal expansion limit');
        return 10n**nativeInteger(exponent);
      };
      const scaleValue=scale=>{
        if(!integer(scale)) return refuse('BigDecimal scale argument');
        if(Math.abs(scale)>4096) return refuse('BigDecimal scale limit');
        return scale===0?0:scale;
      };
      const decimalOf=value=>{
        if(value===null) throw new NullPointerException('decimal');
        return __weakMapGet(decimals,value)??refuse('BigDecimal receiver or operand');
      };
      const decimalText=(value)=>{
        if(value===null) throw new NullPointerException('decimal');
        if(typeof value!=='string') return refuse('BigDecimal constructor (requires decimal text)');
        if(value.length>8192) return refuse('BigDecimal input limit');
        if(/[^\x00-\x7f]/.test(value)) return refuse('BigDecimal non-ASCII digits');
        const m=/^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(value);
        if(!m || m[0]!==value) throw new NumberFormatException('Invalid decimal');
        const fraction=m[3]??m[4]??'';
        const exponent=m[5]===undefined?0:Number(m[5]);
        if(!integer(exponent) || exponent<-2147483648 || exponent>2147483647)
          throw new NumberFormatException('Invalid exponent');
        return {n:nativeInteger(m[1]+(m[2]??'')+fraction),s:scaleValue(fraction.length-exponent)};
      };
      const sign=n=>n<0n?-1:n>0n?1:0, magnitude=n=>n<0n?-n:n;
      const rounded=(n,d,rounding)=>{
        if(d===0n) throw new ArithmeticException('Division by zero');
        const q=n/d, rest=magnitude(n%d);
        if(rest===0n) return q;
        const direction=sign(n)*sign(d), cmp=rest*2n-magnitude(d);
        if(rounding===7) throw new ArithmeticException('Rounding necessary');
        const half=rounding>=4 && (cmp>0n || (cmp===0n && (rounding===4 || (rounding===6 && q%2n!==0n))));
        if(rounding===0 || (rounding===2 && direction>0) || (rounding===3 && direction<0) || half)
          return q+nativeInteger(direction);
        return q;
      };
      const roundingIndex=mode=>{
        if(integer(mode) && mode>=0 && mode<=7) return mode;
        for(let i=0;i<roundingNames.length;i++) if(mode===roundingModes[roundingNames[i]]) return i;
        if(mode===null) throw new NullPointerException('roundingMode');
        if(integer(mode)) throw new IllegalArgumentException('Invalid rounding mode');
        return refuse('BigDecimal rounding mode');
      };
      const decimalResult=(n,s)=>new BigDecimal({n,s},decimalToken);
      const atScale=(d,s)=>d.n*power(s-d.s);
      const gcd=(x,y)=>{while(y!==0n){const r=x%y;x=y;y=r;}return x;};
      const plain=(digits,scale)=>scale<=0 ? digits+'0'.repeat(-scale) :
        scale>=digits.length ? '0.'+'0'.repeat(scale-digits.length)+digits :
        digits.slice(0,-scale)+'.'+digits.slice(-scale);
      class BigDecimal {
        constructor(value,token,...extra) {
          if(new.target!==BigDecimal || extra.length || (token!==undefined && token!==decimalToken))
            return refuse('BigDecimal constructor overload');
          const d=token===decimalToken?value:decimalText(value);
          scaleValue(d.s);
          if(integerText(magnitude(d.n)).length>4096) return refuse('BigDecimal coefficient limit');
          __weakMapSet(decimals,this,d);
        }
        static valueOf(value,scale=0,...extra) {
          if(extra.length || !Number.isSafeInteger(value)) return refuse('BigDecimal.valueOf requires a safe integral value');
          return decimalResult(nativeInteger(value),scaleValue(scale));
        }
        add(other,...extra) {
          if(extra.length) return refuse('BigDecimal.add overload');
          const a=decimalOf(this),b=decimalOf(other),s=Math.max(a.s,b.s);
          return decimalResult(atScale(a,s)+atScale(b,s),s);
        }
        subtract(other,...extra) {
          if(extra.length) return refuse('BigDecimal.subtract overload');
          const a=decimalOf(this),b=decimalOf(other),s=Math.max(a.s,b.s);
          return decimalResult(atScale(a,s)-atScale(b,s),s);
        }
        multiply(other,...extra) {
          if(extra.length) return refuse('BigDecimal.multiply overload');
          const a=decimalOf(this),b=decimalOf(other);
          return decimalResult(a.n*b.n,a.s+b.s);
        }
        divide(other,...args) {
          const a=decimalOf(this),b=decimalOf(other);
          if(args.length>2) return refuse('BigDecimal.divide overload');
          if(args.length) {
            const s=args.length===2?scaleValue(args[0]):a.s, rounding=roundingIndex(args[args.length-1]);
            const shift=s-a.s+b.s;
            return decimalResult(rounded(a.n*power(Math.max(shift,0)),b.n*power(Math.max(-shift,0)),rounding),s);
          }
          if(b.n===0n) throw new ArithmeticException('Division by zero');
          const divisor=gcd(magnitude(a.n),magnitude(b.n));
          let den=magnitude(b.n)/divisor, two=0, five=0;
          while(den%2n===0n) {den/=2n;two++;}
          while(den%5n===0n) {den/=5n;five++;}
          if(den!==1n) throw new ArithmeticException('Non-terminating decimal expansion');
          const shift=Math.max(two,five), s=scaleValue(a.s-b.s+shift);
          return decimalResult((a.n*power(shift))/b.n,s);
        }
        setScale(scale,rounding=7,...extra) {
          if(extra.length) return refuse('BigDecimal.setScale overload');
          const s=scaleValue(scale), mode=roundingIndex(rounding), a=decimalOf(this);
          if(s===a.s) return this;
          return decimalResult(s>a.s?atScale(a,s):rounded(a.n,power(a.s-s),mode),s);
        }
        negate(...extra) {
          if(extra.length) return refuse('BigDecimal.negate overload');
          const d=decimalOf(this); return decimalResult(-d.n,d.s);
        }
        abs(...extra) {
          if(extra.length) return refuse('BigDecimal.abs overload');
          return decimalOf(this).n<0n?this.negate():this;
        }
        signum() {return sign(decimalOf(this).n);}
        scale() {return decimalOf(this).s;}
        precision() {return integerText(magnitude(decimalOf(this).n)).length;}
        compareTo(other) {
          const a=decimalOf(this),b=decimalOf(other),s=Math.max(a.s,b.s);
          return sign(atScale(a,s)-atScale(b,s));
        }
        equals(other) {
          const a=decimalOf(this),b=__weakMapGet(decimals,other);
          return b!==undefined && a.n===b.n && a.s===b.s;
        }
        toPlainString() {
          const {n,s}=decimalOf(this);
          return (n<0n?'-':'')+(n===0n && s<=0?'0':plain(integerText(magnitude(n)),s));
        }
        toString() {
          const {n,s}=decimalOf(this), digits=integerText(magnitude(n)), exponent=digits.length-s-1;
          const prefix=n<0n?'-':'';
          if(s>=0 && exponent>=-6) return prefix+plain(digits,s);
          return prefix+digits[0]+(digits.length>1?'.'+digits.slice(1):'')+'E'+(exponent>=0?'+':'')+exponent;
        }
        valueOf() {return refuse('BigDecimal implicit numeric conversion');}
      }
      for(let i=0;i<roundingNames.length;i++) Object.defineProperty(BigDecimal,'ROUND_'+roundingNames[i],{value:i});
`;
