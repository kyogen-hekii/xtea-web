// This code is installed inside the existing script VM, never on the host global.
export const sessionDataEnvironment = String.raw`
  const __installSessionData = (api, parseXml) => {
    const own=Object.hasOwn;
    const quote=value=>'"'+value.replace(/<\/|["\\\u0000-\u001f\u0080-\u009f\u2000-\u20ff\ud800-\udfff]/gu,c=>{
      if(c==='</') return '<\\/';
      const escaped=JSON.stringify(c).slice(1,-1);
      return escaped!==c?escaped:'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0');
    })+'"';
    const bad=()=>{throw new Error('XMLまたはJSONの引数・型・位置を確認してください。');};
    const limit=()=>__transportRefusal('Session XML/JSON size or depth limit');
    const max=256*1024;
    const names=/^[:A-Z_a-z\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u02ff\u0370-\u037d\u037f-\u1fff\u200c-\u200d\u2070-\u218f\u2c00-\u2fef\u3001-\ud7ff\uf900-\ufdcf\ufdf0-\ufffd\u{10000}-\u{effff}][:A-Z_a-z0-9.\-\u00b7\u0300-\u036f\u203f-\u2040\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u02ff\u0370-\u037d\u037f-\u1fff\u200c-\u200d\u2070-\u218f\u2c00-\u2fef\u3001-\ud7ff\uf900-\ufdcf\ufdf0-\ufffd\u{10000}-\u{effff}]*$/u;
    const nameOf=value=>typeof value==='string' && names.test(value) && !/[\r\n]$/.test(value)?value:bad();
    const xmlText=value=>{
      const text=String(value);
      if(text.length>max) limit();
      if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/u.test(text)) bad();
      return text;
    };
    class XmlList {
      #read;
      constructor(items) { this.#read=typeof items==='function'?items:()=>items; }
      size() { return this.#read().length; }
      getLength() { return this.size(); }
      get(i) { return this.item(i) ?? bad(); }
      item(i) { return Number.isInteger(i)&&i>=0?this.#read()[i]??null:null; }
      [Symbol.iterator]() { return this.#read()[Symbol.iterator](); }
    }
    const characterData=['text','cdata','comment','pi'];
    const checkedXmlData=(kind,value)=>{
      const text=xmlText(value);
      if((kind==='comment' && (text.includes('--')||text.endsWith('-'))) ||
        (kind==='cdata'&&text.includes(']]>')) || (kind==='pi'&&text.includes('?>'))) bad();
      return text;
    };
    const xmlUri='http://www.w3.org/XML/1998/namespace', xmlnsUri='http://www.w3.org/2000/xmlns/';
    const uriOf=value=>value==null||value===''?null:String(value);
    const splitName=value=>{const i=value.indexOf(':');return i<0?[null,value]:[value.slice(0,i),value.slice(i+1)];};
    const qualified=(uri,value,attr)=>{
      const [prefix,local]=splitName(nameOf(value));nameOf(local);
      if((prefix!==null&&(!prefix||!uri||!names.test(prefix))) || local.includes(':') ||
        (prefix==='xml'&&uri!==xmlUri) || ((prefix==='xmlns'||value==='xmlns')!==(uri===xmlnsUri)) ||
        (!attr&&uri===xmlnsUri)) bad();
      return [prefix,local];
    };
    class XmlAttributes {
      #element;
      constructor(element) { this.#element=element; }
      get length() { return this.getLength(); }
      getLength() { return this.#element.attributeCount(); }
      item(index) { return this.#element.attributeAt(index); }
      getNamedItem(name) { return this.#element.getAttributeNode(name); }
      getNamedItemNS(uri,local) { return this.#element.getAttributeNodeNS(uri,local); }
      setNamedItem(attr) { return this.#element.setAttributeNode(attr); }
      setNamedItemNS(attr) { return this.#element.setAttributeNodeNS(attr); }
      removeNamedItem(name) { return this.#element.removeAttributeNode(this.getNamedItem(name)); }
      removeNamedItemNS(uri,local) { return this.#element.removeAttributeNode(this.getNamedItemNS(uri,local)); }
    }
    class XmlNode {
      #kind; #doc; #name; #value; #attributes=new Map(); #attributeView; #owner=null; #uri; #children=[]; #parent=null;
      constructor(kind,doc,name,value,attributes,uri,attributeNamespaces) {
        this.#kind=kind;this.#doc=doc;this.#name=name;this.#value=value??'';this.#uri=uri;
        if(attributes) for(const [key,text] of Object.entries(attributes)) {
          const attr=new XmlNode('attribute',doc,key,text,undefined,own(attributeNamespaces??{},key)?attributeNamespaces[key]:undefined);
          attr.#owner=this;this.#attributes.set(key,attr);
        }
      }
      get nodeName() { return this.getNodeName(); }
      get tagName() { return this.#name; }
      get documentElement() { return this.getDocumentElement(); }
      get textContent() { return this.getTextContent(); }
      set textContent(value) { this.setTextContent(value); }
      getNodeName() { return this.#name; }
      getNamespaceURI() { return uriOf(this.#uri); }
      getLocalName() { return this.#uri===undefined?null:splitName(this.#name)[1]; }
      getPrefix() { return this.#uri===undefined?null:splitName(this.#name)[0]; }
      lookupNamespaceURI(prefix) {
        prefix=prefix==null?'':String(prefix);
        if(prefix==='xml') return xmlUri;
        if(prefix==='xmlns') return xmlnsUri;
        for(let node=this.#kind==='document'?this.getDocumentElement():this.#kind==='attribute'?this.#owner:this;node;node=node.#parent) {
          if(node.getNamespaceURI() && (node.getPrefix()??'')===prefix) return node.getNamespaceURI();
          const name=prefix?'xmlns:'+prefix:'xmlns';
          if(node.#attributes.has(name)) return uriOf(node.#attributes.get(name).#value);
        }
        return null;
      }
      getTagName() { return this.#name; }
      getDocumentElement() { return this.#children.find(node=>node.#kind==='element')??null; }
      getOwnerDocument() { return this.#doc; }
      getParentNode() { return this.#parent; }
      #admitChildRead() { if(this.#kind==='attribute') __transportRefusal('DOM Attr child text nodes are not supported; use getValue()'); }
      getChildNodes() { this.#admitChildRead();return new XmlList(()=>this.#children); }
      getFirstChild() { this.#admitChildRead();return this.#children[0]??null; }
      getLastChild() { this.#admitChildRead();return this.#children[this.#children.length-1]??null; }
      getNextSibling() { return this.#parent?.#children[this.#parent.#children.indexOf(this)+1]??null; }
      getPreviousSibling() { return this.#parent?.#children[this.#parent.#children.indexOf(this)-1]??null; }
      hasChildNodes() { this.#admitChildRead();return this.#children.length>0; }
      hasAttributes() { return this.#attributes.size>0; }
      getNodeType() { return {element:1,attribute:2,text:3,cdata:4,pi:7,comment:8,document:9,fragment:11}[this.#kind]; }
      getNodeValue() { return this.#kind==='attribute'||characterData.includes(this.#kind)?this.#value:null; }
      setNodeValue(value) { if(this.#kind==='attribute') this.setValue(value);else if(characterData.includes(this.#kind)) this.setData(value); }
      getData() { if(!characterData.includes(this.#kind)) bad(); return this.#value; }
      setData(value) { if(!characterData.includes(this.#kind)) bad();this.#value=checkedXmlData(this.#kind,value??''); }
      getLength() { return this.getData().length; }
      appendData(value) { this.setData(this.getData()+xmlText(value)); }
      getTarget() { return this.#kind==='pi'?this.#name:bad(); }
      get attributes() { return this.getAttributes(); }
      getAttributes() { return this.#kind==='element'?(this.#attributeView??=new XmlAttributes(this)):null; }
      attributeCount() { return this.#attributes.size; }
      attributeAt(index) { return Number.isInteger(index)&&index>=0?[...this.#attributes.values()][index]??null:null; }
      getAttributeNode(name) { return this.#attributes.get(String(name))??null; }
      getAttributeNodeNS(uri,local) {
        uri=uriOf(uri);
        for(const attr of this.#attributes.values())
          if(attr.getNamespaceURI()===uri&&(attr.getLocalName()??attr.#name)===local) return attr;
        return null;
      }
      getAttribute(name) { return this.getAttributeNode(name)?.#value??''; }
      hasAttribute(name) { return this.getAttributeNode(name)!==null; }
      setAttribute(name,value) {
        if(this.#kind!=='element') bad();
        const attr=this.getAttributeNode(nameOf(name)), text=xmlText(value);
        if(attr) attr.setValue(text);else this.setAttributeNode(new XmlNode('attribute',this.#doc,name,text));
      }
      removeAttribute(name) { const attr=this.getAttributeNode(name);if(attr) this.removeAttributeNode(attr); }
      getAttributeNS(uri,local) { return this.getAttributeNodeNS(uri,local)?.#value??''; }
      hasAttributeNS(uri,local) { return this.getAttributeNodeNS(uri,local)!==null; }
      removeAttributeNS(uri,local) { const attr=this.getAttributeNodeNS(uri,local);if(attr) this.removeAttributeNode(attr); }
      setAttributeNS(uri,name,value) {
        if(this.#kind!=='element') bad();uri=uriOf(uri);
        const [,local]=qualified(uri,name,true), text=xmlText(value), old=this.getAttributeNodeNS(uri,local);
        if(old&&old.#uri!==undefined) {
          const conflict=this.getAttributeNode(name);
          if(conflict&&conflict!==old) bad();
          if(old.#name!==name) {this.#attributes.delete(old.#name);old.#name=name;this.#attributes.set(name,old);}
          old.#value=text;
        } else this.setAttributeNodeNS(new XmlNode('attribute',this.#doc,name,text,undefined,uri));
      }
      #attachAttribute(attr,namespaced) {
        if(this.#kind!=='element'||!(attr instanceof XmlNode)||attr.#kind!=='attribute'||
          attr.#doc!==this.#doc||(attr.#owner&&attr.#owner!==this)) bad();
        const sameName=this.getAttributeNode(attr.#name);
        const old=namespaced?this.getAttributeNodeNS(attr.getNamespaceURI(),attr.getLocalName()??attr.#name):sameName;
        if(sameName&&sameName!==old) bad(); // ambiguous qualified name
        if(!namespaced && attr.#uri!==undefined) {
          const expanded=this.getAttributeNodeNS(attr.getNamespaceURI(),attr.getLocalName());
          if(expanded&&expanded!==old) bad();
        }
        if(old===attr) return attr;
        if(!old && this.#attributes.size>=16384) limit();
        if(old) this.removeAttributeNode(old);
        attr.#owner=this;this.#attributes.set(attr.#name,attr);return old;
      }
      setAttributeNode(attr) { return this.#attachAttribute(attr,false); }
      setAttributeNodeNS(attr) { return this.#attachAttribute(attr,true); }
      removeAttributeNode(attr) {
        if(!(attr instanceof XmlNode)||attr.#owner!==this) bad();
        this.#attributes.delete(attr.#name);attr.#owner=null;return attr;
      }
      getOwnerElement() { return this.#kind==='attribute'?this.#owner:bad(); }
      getName() { return this.#kind==='attribute'?this.#name:bad(); }
      getSpecified() { return this.#kind==='attribute'?true:bad(); }
      isId() { if(this.#kind!=='attribute') bad();return false; }
      getValue() { return this.#kind==='attribute'?this.#value:bad(); }
      setValue(value) { if(this.#kind!=='attribute') bad();this.#value=xmlText(value??''); }
      createAttribute(name) {
        if(this.#kind!=='document') bad();return new XmlNode('attribute',this,nameOf(name));
      }
      createAttributeNS(uri,name) {
        if(this.#kind!=='document') bad();uri=uriOf(uri);qualified(uri,name,true);
        return new XmlNode('attribute',this,name,undefined,undefined,uri);
      }
      createElement(name) { if(this.#kind!=='document') bad(); return new XmlNode('element',this,nameOf(name)); }
      createElementNS(uri,name) {
        if(this.#kind!=='document') bad();uri=uriOf(uri);qualified(uri,name,false);
        return new XmlNode('element',this,name,undefined,undefined,uri);
      }
      #createData(kind,name,value) {
        if(this.#kind!=='document') bad();return new XmlNode(kind,this,name,checkedXmlData(kind,value));
      }
      createDocumentFragment() {
        if(this.#kind!=='document') bad();return new XmlNode('fragment',this,'#document-fragment');
      }
      createTextNode(text) { return this.#createData('text','#text',text); }
      createCDATASection(text) { return this.#createData('cdata','#cdata-section',text); }
      createComment(text) { return this.#createData('comment','#comment',text); }
      createProcessingInstruction(target,data) {
        if(nameOf(target).toLowerCase()==='xml') bad();return this.#createData('pi',target,data);
      }
      #admitChildren(child,replaced=null) {
        if(!(child instanceof XmlNode) || child.#kind==='attribute' || child.#doc!==(this.#doc??this) || !['element','document','fragment'].includes(this.#kind)) bad();
        const fragment=child.#kind==='fragment', items=fragment?child.#children:[child];
        // Check all candidates first; an invalid fragment stays entirely attached to its old parent.
        const moves=new Set(items);
        let depth=0;
        for(let p=this;p;p=p.#parent) {if(child===p||moves.has(p)) bad();if(++depth>64) limit();}
        if(this.#kind==='document') {
          const root=this.getDocumentElement();let elements=root&&root!==replaced&&!moves.has(root)?1:0;
          for(const node of items) {
            if(node.#kind==='text'||node.#kind==='cdata') bad();
            if(node.#kind==='element'&&++elements>1) bad();
          }
        }
        return items.slice();
      }
      appendChild(child) { return this.insertBefore(child,null); }
      insertBefore(child,reference) {
        if(reference!==null && !this.#children.includes(reference)) bad();
        const items=this.#admitChildren(child);
        if(child===reference) return child;
        this.#move(items,reference,0);return child;
      }
      replaceChild(child,old) {
        if(!this.#children.includes(old)) bad();
        const items=this.#admitChildren(child,old);
        if(child===old) return old;
        this.#move(items,old,1);old.#parent=null;return old;
      }
      #move(items,reference,remove) {
        if(items.length>16384) limit();
        for(const node of items) {
          // A fragment has exactly these children; detach it once, below.
          if(node.#parent?.#kind!=='fragment') node.#parent?.removeChild(node);
        }
        const previous=items[0]?.#parent;
        if(previous?.#kind==='fragment') {
          if(items.length===1) previous.removeChild(items[0]);else previous.#children=[];
        }
        const at=reference===null?this.#children.length:this.#children.indexOf(reference);
        this.#children.splice(at,remove,...items);
        for(const node of items) node.#parent=this;
      }
      #clone(owner,deep,depth) {
        if(depth>64) limit();
        const node=new XmlNode(this.#kind,owner,this.#name,this.#value,undefined,this.#uri);
        for(const attr of this.#attributes.values()) node.setAttributeNode(attr.#clone(owner,false,depth+1));
        if(deep) for(const child of this.#children) node.appendChild(child.#clone(owner??node,true,depth+1));
        return node;
      }
      cloneNode(deep) { return this.#clone(this.#doc,Boolean(deep),0); }
      importNode(node,deep) {
        if(this.#kind!=='document' || !(node instanceof XmlNode) || node.#kind==='document') bad();
        return node.#clone(this,Boolean(deep),0);
      }
      removeChild(child) {
        const i=this.#children.indexOf(child);if(i<0) bad();
        this.#children.splice(i,1);child.#parent=null;return child;
      }
      getTextContent() {
        if(this.#kind==='document') return null;
        if(this.#kind!=='element'&&this.#kind!=='fragment') return this.#value;
        let text='';
        this.#walk(node=>{ if(node.#kind==='text'||node.#kind==='cdata') { text+=node.#value;if(text.length>max) limit(); } });
        return text;
      }
      setTextContent(value) {
        if(this.#kind==='document') return;
        if(this.#kind==='attribute') {this.setValue(value);return;}
        if(this.#kind!=='element'&&this.#kind!=='fragment') {this.setData(value);return;}
        const text=value===null?'':xmlText(value);
        for (const child of this.#children) child.#parent=null;
        this.#children=[]; if(text) this.appendChild(this.#doc.createTextNode(text));
      }
      #walk(visit) {
        const walk=(node,depth)=>{ if(depth>64) limit(); for(const child of node.#children){visit(child);walk(child,depth+1);} };
        walk(this,0);
      }
      #matching(name) {
        const items=[];
        this.#walk(node=>{if(node.#kind==='element'&&(name==='*'||node.#name===name)) items.push(node);});
        return items;
      }
      getElementsByTagName(name) { return new XmlList(()=>this.#matching(name)); }
      getElementsByTagNameNS(uri,local) {
        return new XmlList(()=>{
          const items=[];this.#walk(node=>{
            if(node.#kind==='element'&&(uri==='*'||uriOf(uri)===node.getNamespaceURI()) &&
              (local==='*'||node.getLocalName()===local)) items.push(node);
          });return items;
        });
      }
      findElements(name) { return new XmlList(this.#matching(name)); }
      static from(wire) {
        const doc=new XmlNode('document',null,'#document');
        const append=(parent,item)=>{
          const node=new XmlNode(item.kind,doc,item.name??(item.kind==='cdata'?'#cdata-section':'#'+item.kind),item.value,item.attributes,item.namespace,item.attributeNamespaces);
          parent.appendChild(node);if(item.children) for(const child of item.children) append(node,child);
        };
        for(const item of wire) append(doc,item);return doc;
      }
      static serialize(doc) {
        if(!(doc instanceof XmlNode)||doc.#kind!=='document') bad();
        const escape=(s,attr)=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\r/g,'&#13;')
          .replace(attr?/"|\t|\n/g:/$^/g,c=>c==='"'?'&quot;':c==='\t'?'&#9;':'&#10;');
        let text='<?xml version="1.0" encoding="UTF-8" standalone="no"?>';
        const add=part=>{text+=part;if(text.length>max) limit();};
        const emit=(node,depth,inherited)=>{
          if(depth>64) limit();
          const value=node.#value;
          if(node.#kind==='element') {
            const bindings=new Map(inherited), attrs=new Map(), used=new Map();
            for(const [key,attr] of node.#attributes) attrs.set(key,attr.#value);
            for(const [key,v] of attrs) {
              if(key==='xmlns') bindings.set('',uriOf(v));
              else if(key.startsWith('xmlns:')) {
                const prefix=key.slice(6);
                if(!v||prefix==='xmlns'||(prefix==='xml')!==(v===xmlUri)||v===xmlnsUri) bad();
                bindings.set(prefix,v);
              }
            }
            const bind=(prefix,uri)=>{
              const decl=prefix?'xmlns:'+prefix:'xmlns';
              if((used.has(prefix)&&used.get(prefix)!==uri) ||
                 (attrs.has(decl)&&uriOf(attrs.get(decl))!==uri)) bad();
              used.set(prefix,uri);
              if((bindings.get(prefix)??null)!==uri) {attrs.set(decl,uri??'');bindings.set(prefix,uri);}
            };
            const [prefix]=splitName(node.#name);
            if(node.#uri!==undefined) bind(prefix??'',node.getNamespaceURI());
            else if(prefix) {if(!bindings.has(prefix)) bad();used.set(prefix,bindings.get(prefix));}
            let seq=1;
            for(const [key,attr] of node.#attributes) {
              const uri=attr.getNamespaceURI();
              if(!uri||uri===xmlnsUri) continue;
              let [p,local]=splitName(key);
              if(!p) {
                do {p='ns'+seq++;} while(bindings.has(p)||node.#attributes.has(p+':'+local));
                const v=attrs.get(key);attrs.delete(key);attrs.set(p+':'+local,v);
              }
              bind(p,uri);
            }
            for(const key of attrs.keys()) {
              const [p]=splitName(key);if(p&&p!=='xmlns'&&!bindings.has(p)) bad();
            }
            add('<'+node.#name);for(const [key,v] of attrs) add(' '+key+'="'+escape(v,true)+'"');
            if(!node.#children.length) {add('/>');return;}
            add('>');for(const child of node.#children) emit(child,depth+1,bindings);add('</'+node.#name+'>');
          } else if(node.#kind==='text') add(escape(value,false));
          else if(node.#kind==='comment' && !value.includes('--') && !value.endsWith('-')) add('<!--'+value+'-->');
          else if(node.#kind==='pi' && !value.includes('?>')) add('<?'+node.#name+(value?' '+value:'')+'?>');
          else if(node.#kind==='cdata' && !value.includes(']]>')) add('<![CDATA['+value+']]>');
          else bad();
        };
        for(const child of doc.#children) emit(child,0,new Map([['xml',xmlUri]]));return text;
      }
    }
    const xml=value=>value instanceof XmlNode?value:bad();
    api.createXmlDocument=(...args)=>{
      const doc=XmlNode.from([]);if(args.length) doc.appendChild(doc.createElement(args[0]));return doc;
    };
    api.createXmlNode=(doc,name)=>xml(doc).createElement(name);
    api.getXmlNode=(node,name)=>xml(node).getElementsByTagName(name).item(0);
    api.getXmlNodeList=(node,name)=>xml(node).findElements(name); // Java helper copies the DOM NodeList into an ArrayList.
    api.getXmlNodeContent=(node,name)=>(api.getXmlNode(node,name)??bad()).getTextContent();
    api.parseStringToGetXmlDocument=(...args)=>{const wire=parseXml(...args);return wire===null?null:XmlNode.from(wire);};
    api.parseXmlDocumentToGetString=doc=>XmlNode.serialize(doc);

    // org.json's checked accessors are not JS property indexing. Keep wrapper
    // identity in the VM, including after an inserted object is looked up again.
    const jsonNull=Object.freeze({toString:()=> 'null',toJSON:()=>null});
    // Keep parsed floating-point provenance internally for Java Number.intValue().
    class JsonDouble { constructor(value) { this.value=value; } }
    const exposed=value=>value instanceof JsonDouble?value.value:value;
    const doubleToken=/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?[fFdD]?$/;
    const intToken=/^[+-]?\d+$/;
    const javaTrim=s=>s.replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g,'');
    const parseDoubleText=s=>{
      const text=javaTrim(s);
      if(doubleToken.test(text)) return Number(text.replace(/[fFdD]$/,''));
      if(/^[+-]?(?:NaN|Infinity)$/.test(text)) return Number(text.replace(/^\+/,''));
      if(/^[+-]?0x(?:[a-fA-F\d]+\.?[a-fA-F\d]*|\.[a-fA-F\d]+)[pP][+-]?\d+[fFdD]?$/.test(text))
        __transportRefusal('Session JSON hexadecimal floating-point values are not supported');
      return bad();
    };
    class JsonContainer {
      #values; #array;
      constructor(array) { this.#array=array;this.#values=array?[]:Object.create(null); }
      static check(value,array) {
        return value instanceof JsonContainer && value.#array===array?value:bad();
      }
      #key(key) {
        if(!this.#array) return key===null?bad():String(key);
        if(!Number.isSafeInteger(key)) bad();return key;
      }
      #required(key) {
        key=this.#key(key);
        if(!own(this.#values,key)) throw __javaImports().exception('JSONException','JSON value not found');
        return this.#values[key];
      }
      get(key) { return exposed(this.#required(key)); }
      opt(key) { return key===null?null:exposed(this.#values[this.#key(key)]??null); }
      has(key) { return key!==null && own(this.#values,this.#key(key)); }
      length() { return this.#array?this.#values.length:Object.keys(this.#values).length; }
      isNull(key) { const value=this.opt(key);return value===null||value===jsonNull; }
      getString(key) { const v=this.get(key);return typeof v==='string'?v:bad(); }
      getBoolean(key) { const v=this.get(key);if(typeof v==='boolean')return v;if(typeof v==='string'&&v.toLowerCase()==='true')return true;if(typeof v==='string'&&v.toLowerCase()==='false')return false;return bad(); }
      getDouble(key) { const v=this.get(key);if(typeof v==='number')return v;if(__isLongBox(v))return Number(v.text);if(typeof v==='string')return parseDoubleText(v);return bad(); }
      getInt(key) {
        const v=this.#required(key);
        if(v instanceof JsonDouble) return Math.trunc(Math.max(-2147483648,Math.min(2147483647,v.value)))||0;
        if(__isLongBox(v)) return Number(BigInt.asIntN(32,BigInt(v.text)));
        if(typeof v==='number') return v|0;
        if(typeof v==='string'&&intToken.test(v)&&Number(v)>=-2147483648&&Number(v)<=2147483647)return Number(v);
        return bad();
      }
      getLong(key) {
        const v=this.#required(key), min=-(1n<<63n), max=(1n<<63n)-1n;
        let n;
        if(__isLongBox(v)) return v;
        if(typeof v==='string'&&intToken.test(v)) {
          if(v.length>256*1024) limit();
          const digits=v.replace(/^[+-]?0*/,'');if(digits.length>19) bad();
          n=BigInt((v.startsWith('-')?'-':'')+(digits||'0'));
          if(n<min||n>max) bad();
        } else if(typeof exposed(v)==='number') {
          const d=exposed(v);
          n=Number.isNaN(d)?0n:d>=2**63?max:d<=-(2**63)?min:BigInt(Math.trunc(d));
        } else bad();
        const number=Number(n);return Number.isSafeInteger(number)?number:new LongBox(String(n));
      }
      getJSONObject(key) { return JsonContainer.check(this.get(key),false); }
      getJSONArray(key) { return JsonContainer.check(this.get(key),true); }
      #optional(read,key,fallback) { if(this.isNull(key)) return fallback;try{return read.call(this,key);}catch(e){if(e instanceof Error)return fallback;throw e;} }
      optBoolean(key,fallback=false) { return this.#optional(this.getBoolean,key,fallback); }
      optDouble(key,fallback=NaN) { return this.#optional(this.getDouble,key,fallback); }
      optInt(key,fallback=0) { return this.#optional(this.getInt,key,fallback); }
      optLong(key,fallback=0) { return this.#optional(this.getLong,key,fallback); }
      optString(key,fallback='') {
        const v=this.opt(key);return v===null||v===jsonNull?fallback:String(v);
      }
      optJSONObject(key) { return this.#optional(this.getJSONObject,key,null); }
      optJSONArray(key) { return this.#optional(this.getJSONArray,key,null); }
      remove(key) {
        key=this.#key(key);
        if(!own(this.#values,key)) return null;
        const prior=this.#values[key];
        if(this.#array) this.#values.splice(key,1);else delete this.#values[key];
        return exposed(prior);
      }
      names() {
        if(this.#array) bad();
        const keys=Object.keys(this.#values);if(!keys.length) return null;
        const result=new JsonContainer(true);result.#values=keys;return result;
      }
      putOpt(key,value) {
        if(this.#array) bad();return key==null||value==null?this:this.put(key,value);
      }
      putOnce(key,value) {
        if(this.#array) bad();
        if(key==null||value==null) return this;
        if(this.has(key)) bad();return this.put(key,value);
      }
      append(key,value) {
        if(this.#array) bad();
        const current=this.opt(key);
        if(current===null) return this.put(key,new JsonContainer(true).put(value));
        JsonContainer.check(current,true).put(value);return this;
      }
      toJSONArray(names) {
        if(this.#array) bad();
        if(names===null) return null;
        JsonContainer.check(names,true);
        if(!names.length()) return null;
        const array=new JsonContainer(true);
        for(let i=0;i<names.length();i++) array.#values.push(this.#values[names.getString(i)]??jsonNull);
        return array;
      }
      toJSONObject(names) {
        if(!this.#array) bad();
        if(names===null) return null;
        JsonContainer.check(names,true);
        if(!names.length()||!this.length()) return null;
        const object=new JsonContainer(false);
        for(let i=0;i<names.length();i++) {
          const key=names.getString(i);
          if(i<this.length()) object.#values[key]=this.#values[i];else delete object.#values[key];
        }
        return object;
      }
      join(separator) {
        if(!this.#array || (separator!==null&&typeof separator!=='string')) bad();
        return this.#stringify(0,String(separator));
      }
      accumulate(key,value) {
        if(this.#array) bad();key=this.#key(key);
        const prior=this.#values[key];
        if(prior===undefined) return this.put(key,value instanceof JsonContainer&&value.#array?new JsonContainer(true).put(value):value);
        if(prior instanceof JsonContainer&&prior.#array) {prior.put(value);return this;}
        const array=new JsonContainer(true);array.#values=[prior];array.put(value);return this.put(key,array);
      }
      static #wrap(value, seen, depth, budget) {
        if(depth>64 || --budget.left<0) limit();
        if(value===null) return jsonNull;
        if(value===jsonNull || __isLongBox(value) || value instanceof JsonContainer ||
          typeof value==='string' || typeof value==='boolean' || (typeof value==='number'&&Number.isFinite(value))) return value;
        if(!value || typeof value!=='object')
          return __transportRefusal('Unsupported Session JSON collection value');
        const map=__isScriptMap(value);
        if(!map && !__javaImports().isCollection(value))
          return __transportRefusal('Unsupported Session JSON collection value');
        if(seen.has(value)) return __transportRefusal('Cyclic Session JSON collection');
        seen.add(value);
        const result=new JsonContainer(!map);
        if(map) {
          if(__mapExtraSize(value)) return __transportRefusal('Session JSON Map requires String keys');
          for(const [key,item] of Object.entries(__mapBacking(value)))
            if(item!==null) result.#values[key]=JsonContainer.#wrap(item,seen,depth+1,budget);
        } else {
          const items=__javaImports().collectionCopy(value,'Session JSON requires a Java Collection');
          for(const item of items) result.#values.push(JsonContainer.#wrap(item,seen,depth+1,budget));
        }
        seen.delete(value);return result;
      }
      put(...args) {
        if(args.length!==2 && !(this.#array&&args.length===1)) bad();
        let [key,value]=args;if(this.#array&&args.length===1) {value=key;key=this.#values.length;}
        key=this.#key(key);
        if(this.#array&&key<0) bad();
        if(this.#array&&key>16384) limit();
        if(!this.#array&&value===null) {delete this.#values[key];return this;}
        if(value!==null && value!==jsonNull && !__isLongBox(value) && !(value instanceof JsonContainer) &&
           !['boolean','string','number'].includes(typeof value))
          value=JsonContainer.#wrap(value,new Set(),0,{left:16384});
        if(typeof value==='number'&&!Number.isFinite(value)) bad();
        if(this.#array) while(this.#values.length<key) this.#values.push(jsonNull);
        this.#values[key]=value??jsonNull;return this;
      }
      toJSON() {
        if(this.#array) return this.#values.map(exposed);
        const object=Object.create(null);
        for(const key of Object.keys(this.#values)) object[key]=exposed(this.#values[key]);
        return object;
      }
      toString(...args) {
        const indent=args.length?args[0]:0;
        if(args.length>1||!Number.isInteger(indent)) bad();
        if(indent>64) limit();
        try {return this.#stringify(indent);} catch(e) {if(!args.length&&e instanceof Error)return null;throw e;}
      }
      #stringify(indent,separator) {
        const seen=new Set();let result='';
        const add=part=>{result+=part;if(result.length>max) limit();};
        function emit(value,depth,level=0) {
          if(level>64) limit();
          if(value===jsonNull || value===null) add('null');
          else if(__isLongBox(value)) {
            const text=value.text;
            if(typeof text!=='string'||!(/^-?(?:0|[1-9]\d*)$/.test(text))||text.length>20||
              BigInt.asIntN(64,BigInt(text))!==BigInt(text)) bad();
            add(text);
          } else if(value instanceof JsonContainer) {
            if(seen.has(value)) bad();seen.add(value);
            const array=value.#array,keys=Object.keys(value.#values),line=indent>0&&keys.length>1;
            add(array?'[':'{');let first=true;
            for(const key of keys) {
              if(!first) add(',');first=false;
              if(line) add('\n'+' '.repeat(indent*(depth+1)));
              if(!array) add(quote(key)+(indent>0?': ':':'));
              emit(value.#values[key],line?depth+1:depth,level+1);
            }
            if(line) add('\n'+' '.repeat(indent*depth));
            add(array?']':'}');seen.delete(value);
          } else {
            const item=exposed(value);
            if(typeof item==='number'&&!Number.isFinite(item)) bad();
            add(typeof item==='string'?quote(item):Object.is(item,-0)?'-0':JSON.stringify(item));
          }
        }
        if(separator===undefined) emit(this,0);
        else {
          seen.add(this);
          for(let i=0;i<this.#values.length;i++) {if(i) add(separator);emit(this.#values[i],0,1);}
        }
        return result;
      }
      static parse(input,array) {
        if(typeof input!=='string') return null;if(input.length>max) limit();
        const invalid={}, oversized={}, unsupported={};
        let i=0;
        const peek=()=>input[i]??'\0';
        const white=()=>{while(peek()!=='\0'&&peek()<=' ') i++;};
        const escapes=Object.assign(Object.create(null), { b:'\b',t:'\t',n:'\n',f:'\f',r:'\r','/':'/','\\':'\\','"':'"',"'":"'" });
        function quoted(mark) {
          i++;let value='';
          while(peek()!=='\0') {
            const char=input[i++];
            if(char===mark) return value;
            if(char==='\r'||char==='\n') throw invalid;
            if(char!=='\\') {value+=char;continue;}
            const esc=input[i++];
            if(esc==='u') {
              const hex=input.slice(i,i+4);if(!/^[a-fA-F\d]{4}$/.test(hex)) throw invalid;
              value+=String.fromCharCode(parseInt(hex,16));i+=4;
            } else {
              if(!own(escapes,esc)) throw invalid;value+=escapes[esc];
            }
          }
          throw invalid;
        }
        function scalar() {
          const start=i;
          while(peek()>=' ' && !',:]}/\\"[{;=#'.includes(peek())) i++;
          const token=javaTrim(input.slice(start,i));if(!token) throw invalid;
          switch(token.toLowerCase()) {case 'true':return true;case 'false':return false;case 'null':return jsonNull;}
          if(!/^[\d.\-+]/.test(token)) return token;
          if(/^0[xX][+-]?[a-fA-F\d]+$/.test(token)) {
            const hex=token.slice(2), n=parseInt(hex,16);
            if(n>=-2147483648&&n<=2147483647) return n||0;
          }
          if(intToken.test(token)) {
            const normalized=token.replace(/^([+-]?)0+(?=\d)/,'$1');
            if(normalized.length>20) return token;
            const int=BigInt(normalized);
            if(int!==BigInt.asIntN(64,int)) return token; // Original overflows to String.
            const number=Number(int);
            return Number.isSafeInteger(number)?number:new LongBox(int.toString());
          }
          if(/[.eE]/.test(token) && doubleToken.test(token)) return new JsonDouble(Number(token.replace(/[fFdD]$/,'')));
          if(/^0[xX]/.test(token) && /[pP]/.test(token)) throw unsupported;
          return token;
        }
        function value(depth) {
          if(depth>64) throw oversized;white();
          const start=peek();
          if(start==='"'||start==="'") return quoted(start);
          if(start!=='{'&&start!=='[') return scalar();
          const seq=start==='[',end=seq?']':'}',out=new JsonContainer(seq);i++;white();
          if(peek()===end) {i++;return out;}
          while(i<input.length) {
            let key;
            if(seq) {key=out.#values.length;if(key>16384) throw oversized;}
            else {
              const parsedKey=value(depth+1);
              if(parsedKey instanceof JsonContainer || parsedKey instanceof JsonDouble) throw unsupported;
              key=String(parsedKey);if(out.has(key)) throw invalid;white();
              if(peek()==='=') {i++;if(peek()==='>') i++;} else if(peek()===':') i++;else throw invalid;
            }
            const item=seq&&peek()===','?jsonNull:value(depth+1);
            if(!seq && item instanceof JsonDouble&&!Number.isFinite(item.value)) throw invalid;
            out.#values[key]=item;white();
            if(peek()===end){i++;return out;}
            if(peek()!==','&&peek()!==';') throw invalid;
            i++;white();if(peek()===end){i++;return out;}
          }
          throw invalid;
        }
        try {
          white();if(peek()!==(array?'[':'{')) return null;
          // Released String constructors consume one root, not the suffix.
          return value(0);
        } catch(e) {
          if(e===oversized) limit();
          if(e===unsupported) __transportRefusal('Session JSON key or numeric notation is not portable');
          if(e===invalid) return null;throw e;
        }
      }
    }
    function json(args,array) {
      if(args.length>1) bad();
      return args.length ? JsonContainer.parse(args[0],array) : new JsonContainer(array);
    }
    api.createJsonObject=(...args)=>json(args,false);
    api.createJsonArray=(...args)=>json(args,true);
    api.getJsonObject=(object,key)=>JsonContainer.check(object,typeof key==='number').getJSONObject(key);
    api.getJsonArray=(object,key)=>JsonContainer.check(object,false).getJSONArray(key);
  };
`;
